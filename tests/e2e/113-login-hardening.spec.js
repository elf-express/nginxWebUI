/**
 * E-769：記住我只在勾選時核發且多台裝置共用、登入後換 session 識別碼與 CSRF token、缺 code 回錯誤。
 * 用真的 HTTP 跑：cookie 重發與舊 session 失效，JUnit 的 FakeContext 看不到。
 */
const { test, expect, request } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, BASE_URL, fixturePass, loginAs, apiPost, adminIdByName,
  createLimitedAdmin } = require('./helpers');

const LOGIN = '/adminPage/login';
const NO_FOLLOW = { maxRedirects: 0 };
const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');
const ADMIN = { name: TEST_ADMIN, pass: TEST_PASS };

let root;
const contexts = [];
const accounts = [];

test.beforeEach(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).toBeTruthy();
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.dispose();
  await root?.dispose();
});

test.afterAll(async () => {
  if (!accounts.length) return;
  const api = await loginAs(TEST_ADMIN, TEST_PASS);
  try {
    for (const name of accounts) {
      const id = await adminIdByName(api, name);
      if (id) {
        const deleted = await (await apiPost(api, '/adminPage/admin/del', { form: { id } })).json();
        expect(deleted.success, name).toBe(true);
      }
    }
  } finally {
    await api.dispose();
  }
});

/** 沒登入的連線；cookies 給定時只帶這幾個 */
async function anonymous(cookies = []) {
  const api = await request.newContext({ baseURL: BASE_URL, storageState: { cookies, origins: [] } });
  contexts.push(api);
  return api;
}

/** 建一個名稱不重複的受限帳號，afterAll 刪除 */
async function createAccount(label) {
  const account = { name: `e769-${label}-${Date.now()}`, pass: fixturePass(`e769-${label}`) };
  accounts.push(account.name);
  await createLimitedAdmin(root, account);
  return account;
}

/** 驗證碼比對後就銷毀，每次 POST 前都先 GET getCode */
async function login(api, { name, pass }, extra = {}) {
  await api.get(`${LOGIN}/getCode`);
  const res = await api.post(`${LOGIN}/login`, {
    form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA), authCode: b64(''), ...extra },
  });
  const body = await res.json();
  expect(body.success, body.msg).toBe(true);
  return body.obj;
}

async function cookie(api, name) {
  return (await api.storageState()).cookies.find((c) => c.name === name);
}

async function expectLoggedOut(api) {
  const res = await api.get('/adminPage/basic', NO_FOLLOW);
  expect(res.status()).toBe(302);
  expect(res.headers().location).toBe(LOGIN);
}

async function expectLoggedIn(api) {
  expect((await api.get('/adminPage/basic', NO_FOLLOW)).status()).toBe(200);
}

test('remember me only when checked', async () => {
  const account = await createAccount('remember');
  const api = await anonymous();

  expect(await login(api, account)).not.toHaveProperty('autoKey');
  expect((await login(api, account, { remember: '1' })).autoKey).toMatch(/\S/);
});

test('remember me shared across devices', async () => {
  const account = await createAccount('devices');
  const first = await anonymous();
  const second = await anonymous();

  const { autoKey } = await login(first, account, { remember: '1' });
  expect(autoKey).toMatch(/\S/);
  expect((await login(second, account, { remember: '1' })).autoKey).toBe(autoKey);

  const auto = await (await first.post(`${LOGIN}/autoLogin`, { form: { autoKey } })).json();
  expect(auto.success).toBe(true);
  await expectLoggedIn(first);
});

test('session id changes after login', async () => {
  const api = await anonymous();
  await api.get(`${LOGIN}/getCode`);
  const before = await cookie(api, 'SOLONID');
  expect(before?.value).toBeTruthy();

  await login(api, ADMIN);
  const after = await cookie(api, 'SOLONID');
  expect(after.value).not.toBe(before.value);
  await expectLoggedIn(api);
  await expectLoggedOut(await anonymous([before]));

  // 已登入時再登入一次，前一個已登入的識別碼也要失效
  await login(api, ADMIN);
  expect((await cookie(api, 'SOLONID')).value).not.toBe(after.value);
  await expectLoggedIn(api);
  await expectLoggedOut(await anonymous([after]));
});

test('csrf post works right after login', async () => {
  const api = await anonymous();
  await api.get(LOGIN);
  const oldToken = (await cookie(api, 'NWUI_CSRF'))?.value;
  expect(oldToken).toBeTruthy();

  // 登入後不送其他 GET：新 token 只能由登入回應自己重發
  await login(api, ADMIN);
  expect((await cookie(api, 'NWUI_CSRF')).value).not.toBe(oldToken);

  const stale = await api.post('/adminPage/basic/pageData', { headers: { 'X-CSRF-Token': oldToken } });
  expect(stale.status()).toBe(403);

  const fresh = await apiPost(api, '/adminPage/basic/pageData');
  expect(fresh.status()).toBe(200);
  expect((await fresh.json()).success).toBe(true);
});

test('missing code returns captcha error', async () => {
  const { messages } = (await (await root.get('/adminPage/i18n')).json()).obj;
  const api = await anonymous();
  await api.get(`${LOGIN}/getCode`);

  const res = await api.post(`${LOGIN}/login`, { form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS) } });

  expect(res.status()).toBe(200);
  const text = await res.text();
  expect(text, 'response body').not.toBe('');
  expect(JSON.parse(text)).toMatchObject({ success: false, msg: messages['loginStr.backError1'] });
});

// 舊登入頁同時送 autoLogin、getCode、getLocalType：後兩個較晚回來時不能把剛換掉的識別碼蓋回去
test('side requests do not resend session id', async () => {
  const sessionCookies = (res) => res.headersArray()
    .filter((h) => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith('SOLONID='));
  const api = await anonymous();

  expect(sessionCookies(await api.get(`${LOGIN}/getCode`))).toHaveLength(1);
  const issued = await cookie(api, 'SOLONID');

  const code = await api.get(`${LOGIN}/getCode`);
  expect(code.status()).toBe(200);
  expect(sessionCookies(code)).toEqual([]);
  const localType = await api.post(`${LOGIN}/getLocalType`);
  expect(localType.status()).toBe(200);
  expect(sessionCookies(localType)).toEqual([]);
  expect((await cookie(api, 'SOLONID')).value).toBe(issued.value);

  // 識別碼沒重發，驗證碼仍記在同一個 session
  await login(api, ADMIN);
  await expectLoggedIn(api);
});

test('admin name rule', async () => {
  const { messages } = (await (await root.get('/adminPage/i18n')).json()).obj;
  const html = '<img src=x>';
  const tooLong = 'a'.repeat(65);
  // 規則沒擋下時也要清掉
  accounts.push(html, tooLong, 'e769-bob', '  e769-bob  ');
  const add = async (name) => (await apiPost(root, '/adminPage/admin/addOver', { form: { name, api: 'false', type: '1' } })).json();

  for (const name of [html, tooLong]) {
    expect(await add(name), name).toMatchObject({ success: false, msg: messages['adminStr.nameInvalid'] });
    expect(await adminIdByName(root, name), name).toBeNull();
  }
  expect(messages['adminStr.nameInvalid']).toMatch(/\S/);

  expect((await add('  e769-bob  ')).success).toBe(true);
  expect(await adminIdByName(root, 'e769-bob')).toBeTruthy();
  expect(await adminIdByName(root, '  e769-bob  ')).toBeNull();
});

test('lockout after five failures', async () => {
  const { messages } = (await (await root.get('/adminPage/i18n')).json()).obj;
  const account = { name: `e768-lock-${Date.now()}`, pass: fixturePass('e768-lock') };
  accounts.push(account.name);
  await createLimitedAdmin(root, account);
  const api = await anonymous();
  const getAuth = async (pass, code = TEST_CAPTCHA) => {
    await api.get(`${LOGIN}/getCode`);
    return (await api.post(`${LOGIN}/getAuth`, { form: { name: b64(account.name), pass: b64(pass), code: b64(code) } })).json();
  };

  for (let i = 0; i < 5; i++) {
    expect(await getAuth('wrong')).toMatchObject({ success: false, msg: messages['loginStr.backError2'] });
  }
  expect(messages['loginStr.locked']).toContain('{0}');
  const locked = messages['loginStr.locked'].replace('{0}', '15');
  expect(await getAuth(account.pass)).toMatchObject({ success: false, msg: locked });
  expect(await getAuth(account.pass, '9999')).toMatchObject({ success: false, msg: messages['loginStr.backError1'] });

  const other = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(other).toBeTruthy();
  await other.dispose();
});
