/**
 * E-625：login 家族的免登入範圍、方法與 CSRF 檢查，以及語言、登出、noServer 與匿名頁。
 * 用真的 HTTP 跑：轉址狀態碼、session 失效與轉發到節點與否，JUnit 的 FakeContext 看不到。
 */
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { test, expect, request } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, BASE_URL, fixturePass, projectVersion, loginAs, newSessionAs, apiPost,
  adminIdByName, createLimitedAdmin } = require('./helpers');
const { JAR_PATH, TEST_DATA_DIR } = require('./helpers');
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
  const page = await api.get(LOGIN);
  expect(page.status()).toBe(200);
  const html = await page.text();
  expect(html).toContain('id="app"');
  expect(html).not.toContain(projectVersion());

  const localType = await (await api.post(`${LOGIN}/getLocalType`)).json();
  expect(localType.success).toBe(false);
  expect(localType.obj ?? null).toBeNull();
});

// 另起一個獨立實例（照 102-conf-path-rules.spec.js 的同名函式）：home 由呼叫端建立與清除，stdout 寫到 logFile。
// 回傳 { baseURL, stop }；啟動失敗時自己停掉子程序再丟錯。
async function startSecondInstance(home, logFile) {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const jdk = (name) => (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name) : name);
  const fd = fs.openSync(logFile, 'a');
  const app = spawn(jdk('java'), [
    '-Dfile.encoding=UTF-8', `-Dgeoip.dir=${home}/geoip/`, '-jar', JAR_PATH,
    '--server.host=127.0.0.1', `--server.port=${port}`, `--project.home=${home}/`,
    `--init.admin=${TEST_ADMIN}`, `--init.pass=${TEST_PASS}`, `--project.testCaptcha=${TEST_CAPTCHA}`,
    '--project.skipSeedFetch=true', '--project.skipGeoipFetch=true', '--project.skipKillSelf=true',
  ], { stdio: ['ignore', fd, fd], cwd: home });
  fs.closeSync(fd);
  const stop = async () => {
    if (app.exitCode === null && !app.signalCode) {
      const exited = new Promise((resolve) => app.once('exit', resolve));
      app.kill();
      await exited;
    }
  };
  try {
    let ready = false;
    // 總期限 30 秒：一次測試最多啟動兩次，加總要遠小於測試逾時（120 秒）；fetch 自己也要有逾時
    const deadline = Date.now() + 30000;
    while (!ready && Date.now() < deadline) {
      if (app.exitCode !== null || app.signalCode) throw new Error('second instance exited early');
      try {
        ready = (await fetch(`http://127.0.0.1:${port}/adminPage/login`, { signal: AbortSignal.timeout(2000) })).ok;
      } catch { /* 尚未可連線或逾時 */ }
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!ready) throw new Error('second instance did not start in time');
  } catch (error) {
    await stop();
    throw error;
  }
  return { baseURL: `http://127.0.0.1:${port}`, stop };
}

// E-906（E-828 條件 93）：?v= 每次啟動換一個，不能是版號；真的重新啟動才看得到
test('restart changes asset version', async () => {
  test.setTimeout(120000);
  const home = fs.mkdtempSync(path.join(TEST_DATA_DIR, 'e897-home-'));
  let instance;
  // 用同一個 home 起服務、匿名讀登入頁的 ?v=、停掉
  const assetVersionOfOneRun = async () => {
    instance = await startSecondInstance(home, path.join(home, 'second-instance.log'));
    const api = await request.newContext({ baseURL: instance.baseURL });
    contexts.push(api);
    const page = await api.get(LOGIN, NO_FOLLOW);
    expect(page.status()).toBe(200);
    const html = await page.text();
    expect(html).not.toContain(projectVersion());
    const version = html.match(/login\.css\?v=([0-9a-f]{8})"/)?.[1];
    expect(version, 'login.css ?v=').toBeTruthy();
    await instance.stop();
    return version;
  };
  try {
    const first = await assetVersionOfOneRun();
    expect(await assetVersionOfOneRun()).not.toBe(first);
  } finally {
    await instance?.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
