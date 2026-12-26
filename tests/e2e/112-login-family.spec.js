/**
 * E-625：login 家族的免登入範圍、方法與 CSRF 檢查，以及語言、登出、noServer 與匿名頁。
 * 用真的 HTTP 跑：轉址狀態碼、session 失效與轉發到節點與否，JUnit 的 FakeContext 看不到。
 */
const { test, expect, request } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, BASE_URL, fixturePass, projectVersion, loginAs, newSessionAs, apiPost,
  adminIdByName, createLimitedAdmin } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const LOGIN = '/adminPage/login';
const NO_FOLLOW = { maxRedirects: 0 };
const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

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

/** 沒登入的連線 */
async function anonymous() {
  const api = await request.newContext({ baseURL: BASE_URL });
  contexts.push(api);
  return api;
}

async function csrfCookie(api) {
  return (await api.storageState()).cookies.find((c) => c.name === 'NWUI_CSRF')?.value;
}

function expectRedirect(res, location) {
  expect(res.status()).toBe(302);
  expect(res.headers().location).toBe(location);
}

async function expectLoggedOut(api) {
  expectRedirect(await api.get('/adminPage/basic', NO_FOLLOW), LOGIN);
}

async function expectLoggedIn(api) {
  expect((await api.get('/adminPage/basic', NO_FOLLOW)).status()).toBe(200);
}

test('login family exemption is exact', async () => {
  const api = await anonymous();
  expectRedirect(await api.get('/adminPage/basic/adminpage/login', NO_FOLLOW), LOGIN);

  const data = await api.get(`${LOGIN}/pageData`, NO_FOLLOW);
  expect(data.status()).toBe(200);
  const body = await data.json();
  expect(body.success).toBe(true);
  expect(Object.keys(body.obj).sort()).toEqual(['initialized', 'lang', 'messages', 'ssoConfigured']);
  expect(body.obj.initialized).toBe(true);
});

// 切語言要帶 token：cookie 由頁面回應本身發出，不必等 JS 呼叫 pageData
test('default login HTML issues csrf cookie', async () => {
  const api = await anonymous();
  const page = await api.get(LOGIN, NO_FOLLOW);
  expect(page.status()).toBe(200);
  expect(await page.text()).toContain('id="app"');
  expect(await csrfCookie(api)).toBeTruthy();

  const legacy = await (await api.get(`${LOGIN}?legacy=1`, NO_FOLLOW)).text();
  expect(legacy).toContain('id="windowDiv"');
  expect(legacy).not.toContain('id="app"');
});

test('login endpoints reject get', async () => {
  const api = await anonymous();
  const captcha = await api.get(`${LOGIN}/getCode`);
  expect(captcha.status()).toBe(200);
  expect(captcha.headers()['content-type']).toContain('image/gif');

  const res = await api.get(`${LOGIN}/login`, {
    ...NO_FOLLOW, params: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA) },
  });
  expect(res.status()).toBe(405);
  expect(res.headers().allow).toBe('POST');
  await expectLoggedOut(api);
});

test('change lang requires super admin and csrf', async ({ browser }) => {
  const dictionary = async () => (await (await root.get('/adminPage/i18n')).json()).obj;
  const changeLang = async (api, lang, token) => {
    const res = await api.post(`${LOGIN}/changeLang`, { form: { lang }, headers: token ? { 'X-CSRF-Token': token } : {} });
    return { status: res.status(), body: await res.json() };
  };
  const original = await dictionary();
  const denied = original.messages['loginStr.notPermission'];
  const account = { name: `e625-lang-${Date.now()}`, pass: fixturePass('e625-lang') };
  accounts.push(account.name);
  await createLimitedAdmin(root, account);

  // 先取得 token：createLimitedAdmin 已讓 root 拿到 cookie
  const rootToken = await csrfCookie(root);
  expect(rootToken).toBeTruthy();
  const limited = await newSessionAs(browser, account.name, account.pass);
  try {
    await limited.request.get('/adminPage/basic');
    const byLimited = await changeLang(limited.request, 'en_US', await csrfCookie(limited.request));
    expect(byLimited.body).toMatchObject({ success: false, msg: denied });

    const api = await anonymous();
    await api.get(LOGIN);
    const anonymousToken = await csrfCookie(api);
    expect(anonymousToken).toBeTruthy();
    expect((await changeLang(api, 'en_US', anonymousToken)).body).toMatchObject({ success: false, msg: denied });

    const noToken = await changeLang(root, 'en_US');
    expect(noToken.status).toBe(403);
    expect(noToken.body).toMatchObject({ success: false, msg: original.messages['commonStr.csrfRejected'] });
    expect((await dictionary()).lang).toBe(original.lang);

    expect((await changeLang(root, 'en_US', rootToken)).body.success).toBe(true);
    expect((await dictionary()).lang).toBe('en_US');
    expect((await changeLang(root, 'xx', rootToken)).body.success).toBe(true);
    expect((await dictionary()).lang).toBe('en_US');
  } finally {
    await limited.close();
    expect((await changeLang(root, original.lang, rootToken)).body.success).toBe(true);
  }
  expect((await dictionary()).lang).toBe(original.lang);
});

test('logout requires post with csrf', async () => {
  const get = await root.get(`${LOGIN}/loginOut`, NO_FOLLOW);
  expect(get.status()).toBe(405);
  await expectLoggedIn(root);

  expect((await root.post(`${LOGIN}/loginOut`, NO_FOLLOW)).status()).toBe(403);
  await expectLoggedIn(root);

  expectRedirect(await apiPost(root, `${LOGIN}/loginOut`, NO_FOLLOW), LOGIN);
  await expectLoggedOut(root);

  // 沒有登入也只是回登入頁，不會是 500
  expectRedirect(await (await anonymous()).post(`${LOGIN}/loginOut`, NO_FOLLOW), LOGIN);
});

test('logout in remote mode stays local', async () => {
  const remote = async (api, action, form) => {
    const body = await (await apiPost(api, `/adminPage/remote/${action}`, { form })).json();
    expect(body.success, `remote/${action} ${body.msg}`).toBe(true);
  };
  const stub = await startRemoteStub();
  const descr = `e625-node-${stub.port}`;
  let id;
  try {
    await root.get(`${LOGIN}/getRemoteCode`);
    await remote(root, 'addOver', {
      protocol: 'http', ip: stub.host, port: String(stub.port), descr,
      name: 'e625-stub', pass: fixturePass('e625-stub'), code: TEST_CAPTCHA,
    });
    id = (await (await root.get('/adminPage/remote/allTable')).json()).data.find((row) => row.descr === descr).id;
    await remote(root, 'change', { id });

    const before = stub.calls.length;
    const res = await apiPost(root, `${LOGIN}/loginOut`, NO_FOLLOW);
    expectRedirect(res, LOGIN);
    expect(stub.calls.slice(before)).toEqual([]);
  } finally {
    try {
      if (id) {
        const cleaner = await loginAs(TEST_ADMIN, TEST_PASS);
        contexts.push(cleaner);
        await remote(cleaner, 'del', { id });
      }
    } finally {
      await stub.close();
    }
  }
});

test('no server requires login', async () => {
  const api = await anonymous();
  for (const query of ['', '?legacy=1']) {
    expectRedirect(await api.get(`${LOGIN}/noServer${query}`, NO_FOLLOW), LOGIN);
    expect((await root.get(`${LOGIN}/noServer${query}`, NO_FOLLOW)).status()).toBe(200);
  }
});

test('anonymous pages hide version and node', async () => {
  const api = await anonymous();
  const page = await api.get(`${LOGIN}?legacy=1`);
  expect(page.status()).toBe(200);
  const html = await page.text();
  expect(html).toContain('id="loginForm"');
  expect(html).not.toContain(projectVersion());

  const localType = await (await api.post(`${LOGIN}/getLocalType`)).json();
  expect(localType.success).toBe(false);
  expect(localType.obj ?? null).toBeNull();
});
