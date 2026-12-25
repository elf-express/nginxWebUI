/**
 * E-603：creditKey 有期限，而且只在核發它的帳號還在時有效。本服務自己當節點，帶 key 的請求一律不帶 session。
 */
const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, projectVersion, loginAs, apiPost, adminIdByName,
  createLimitedAdmin } = require('./helpers');

const VERSION = '/adminPage/remote/version';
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
