/**
 * E-603：creditKey 有期限，而且只在核發它的帳號還在時有效。本服務自己當節點，帶 key 的請求一律不帶 session。
 */
const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, projectVersion, loginAs, apiPost, adminIdByName,
  createLimitedAdmin } = require('./helpers');
const { enableTotp } = require('./fixtures/e1007-totp');

// 會經手兩步驗證金鑰，失敗時不留 trace 與錄影
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const VERSION = '/adminPage/remote/version';
const RENEW = '/adminPage/login/renewCredit';
const PASS = 'Limited1234';
const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

let root;
let accounts = [];

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).toBeTruthy();
});

test.afterEach(async () => {
  for (const name of accounts) {
    const id = await adminIdByName(root, name);
    if (id) await deleteAccount(id);
  }
  accounts = [];
});

test.afterAll(async () => {
  await root?.dispose();
});

/** 建受限帳號，測試結束自動刪除 */
async function createAccount(label) {
  const name = `e603-${label}-${Date.now()}`;
  accounts.push(name);
  return { id: await createLimitedAdmin(root, { name, pass: PASS }), name, pass: PASS };
}

async function deleteAccount(id) {
  expect((await (await apiPost(root, '/adminPage/admin/del', { form: { id } })).json()).success).toBe(true);
}

async function getKey({ name, pass }) {
  const api = await request.newContext({ baseURL: BASE_URL });
  try {
    await api.get('/adminPage/login/getRemoteCode');
    const body = await (await api.post('/adminPage/login/getCredit', {
      form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA) },
    })).json();
    expect(body.success).toBe(true);
    expect(typeof body.obj.creditKey).toBe('string');
    return body.obj.creditKey;
  } finally {
    await api.dispose();
  }
}

/** 以全新的 context（沒有 cookie）帶 key 送 POST，不跟隨轉址 */
async function postWithKey(path, creditKey, form = {}) {
  const api = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await api.post(path, { form: { creditKey, ...form }, maxRedirects: 0 });
    return { status: res.status(), location: res.headers().location, text: await res.text() };
  } finally {
    await api.dispose();
  }
}

async function expectKeyAccepted(key) {
  const res = await postWithKey(VERSION, key);
  expect(res.status).toBe(200);
  expect(JSON.parse(res.text).version).toBe(projectVersion());
}

async function expectKeyRejected(key) {
  const res = await postWithKey(VERSION, key);
  expect(res.status).toBe(302);
  expect(res.location).toMatch(/\/adminPage\/login$/);
  expect(res.text).not.toContain('"version"');
}

test('api limited account gets seven day key', async () => {
  const key = await getKey(await createAccount('limited'));
  await expectKeyAccepted(key);

  const { messages } = (await (await root.get('/adminPage/i18n')).json()).obj;
  const res = await postWithKey('/adminPage/remote/setAsycPack', key, { json: '{}' });
  expect(JSON.parse(res.text)).toMatchObject({ success: false, msg: messages['remoteStr.noPermission'] });
});

test('api key of deleted account rejected', async () => {
  const deleted = await createAccount('deleted');
  const kept = await createAccount('kept');
  const deletedKey = await getKey(deleted);
  const keptKey = await getKey(kept);
  await expectKeyAccepted(deletedKey);

  await deleteAccount(deleted.id);

  await expectKeyRejected(deletedKey);
  await expectKeyAccepted(keptKey);
});

/** key 放表單內容送 renewCredit，query 是另外接在網址上的查詢字串 */
async function renew(key, query = '') {
  const res = await postWithKey(RENEW + query, key);
  expect(res.status).toBe(200);
  return JSON.parse(res.text);
}

async function i18n() {
  return (await (await root.get('/adminPage/i18n')).json()).obj;
}

test('api renew credit', async () => {
  const invalid = (await i18n()).messages['loginStr.creditInvalid'];
  expect(invalid).toBeTruthy();
  // 只比較這兩欄：該拒絕的請求若意外成功，失敗訊息才不會印出 key
  const expectRejected = ({ success, msg }) => expect({ success, msg }).toEqual({ success: false, msg: invalid });
  const oldKey = await getKey(await createAccount('renew'));

  // 方法不對或查詢字串帶 creditKey：不換新，原本的 key 照常有效。
  // 查詢字串要放有效的 key：伺服器先取查詢字串的值，放假值的話沒有檢查也會被拒絕
  const api = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await api.get(RENEW, { params: { creditKey: oldKey }, maxRedirects: 0 });
    expectRejected(await res.json());
  } finally {
    await api.dispose();
  }
  for (const name of ['?creditKey=', '?a=1&%63reditKey=']) {
    expectRejected(await renew(oldKey, name + oldKey));
  }
  expectRejected(await renew('e603-no-such-key'));
  await expectKeyAccepted(oldKey);

  // creditKey 只出現在 a 的值裡，要照常換新；檢查若拿到解碼後的查詢字串會誤判成參數名稱
  const renewed = await renew(oldKey, '?a=1%26creditKey%3Dx');
  expect(renewed.success).toBe(true);
  expect(Object.keys(renewed.obj)).toEqual(['creditKey']);
  const newKey = renewed.obj.creditKey;
  expect(typeof newKey).toBe('string');
  expect(newKey === oldKey).toBe(false);
  await expectKeyAccepted(newKey);

  // 寬限內舊 key 仍可用，再換一次拿到同一把
  await expectKeyAccepted(oldKey);
  expect((await renew(oldKey)).obj.creditKey === newKey).toBe(true);
});

test('english renew error has no cjk', async () => {
  const setLang = async (lang) => {
    expect((await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
  };
  const original = (await i18n()).lang;
  try {
    await setLang('en_US');
    const body = await renew('e603-no-such-key');
    expect(body.success).toBe(false);
    expect(body.msg).toBe('The credential is invalid or has expired');
    expect(body.msg).not.toMatch(/[\u3400-\u9fff]/);
  } finally {
    await setLang(original);
  }
});

/** 由超管在管理員頁的端點修改帳號 */
async function editAdmin(action, form) {
  expect((await (await apiPost(root, `/adminPage/admin/${action}`, { form })).json()).success).toBe(true);
}

test('api password change revokes key', async () => {
  const account = await createAccount('pass');
  const oldKey = await getKey(account);

  // 只開關兩步驗證，不作廢
  await enableTotp(root, account.id);
  await expectKeyAccepted(oldKey);
  await editAdmin('totpDisable', { id: account.id });
  await expectKeyAccepted(oldKey);

  const pass = 'Changed1234';
  await editAdmin('changePassOver', { id: account.id, pass, auth: 'false' });
  await expectKeyRejected(oldKey);
  await expectKeyAccepted(await getKey({ name: account.name, pass }));
});

test('api other accounts keep keys', async () => {
  const changed = await createAccount('changed');
  const kept = await createAccount('kept');
  const keptKey = await getKey(kept);

  await editAdmin('changePassOver', { id: changed.id, pass: 'Changed1234', auth: 'false' });
  await expectKeyAccepted(keptKey);
  await editAdmin('addOver', { id: changed.id, name: changed.name, api: 'false', type: '0' });
  await expectKeyAccepted(keptKey);
  await deleteAccount(changed.id);
  await expectKeyAccepted(keptKey);

  // 自己只改名稱也不作廢
  const renamed = `${kept.name}-renamed`;
  accounts.push(renamed);
  await editAdmin('addOver', { id: kept.id, name: renamed, api: 'false', type: '1' });
  expect(await adminIdByName(root, renamed)).toBe(kept.id);
  await expectKeyAccepted(keptKey);
});
