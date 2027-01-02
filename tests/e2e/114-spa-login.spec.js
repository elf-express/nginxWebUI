/**
 * E-764：預設網址的 Vue 登入頁與 noServer 整頁行為。
 * E-1010：noServer 是過渡頁，一開就切回本機再到監控頁；它會自己離開，開它時用 waitUntil: 'commit'，不等載完。
 */
const { test, expect, request } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, BASE_URL, fixturePass, loginAs, newSessionAs, apiPost, csrfPost,
  adminIdByName, createLimitedAdmin } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');
const { totpNow } = require('./fixtures/e768-totp');
const { BUILT_IN, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const LOGIN = '/adminPage/login';
const NO_SERVER = '/adminPage/login/noServer';
const CHANGE = '/adminPage/remote/change';
const SSO_HREF = '/adminPage/sso/redirect';
const LOGIN_NAME = /登入|登录/;
const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

let root;
let messages;
const accounts = [];
const contexts = [];
const pageErrors = [];

const watchErrors = (context) => context.on('weberror', (e) => pageErrors.push(e.error().message));

test.beforeEach(async ({ context }) => {
  pageErrors.length = 0;
  watchErrors(context);
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).toBeTruthy();
  messages = (await pageData()).messages;
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
  await root?.dispose();
  expect(pageErrors).toEqual([]);
});

test.afterAll(async () => {
  if (!accounts.length) return;
  const api = await loginAs(TEST_ADMIN, TEST_PASS);
  const failures = [];
  try {
    // 逐筆收集，一筆失敗不影響其他帳號的清理
    for (const name of accounts) {
      try {
        const id = await adminIdByName(api, name);
        if (!id) continue;
        const deleted = await (await apiPost(api, '/adminPage/admin/del', { form: { id } })).json();
        if (!deleted.success) failures.push(`${name}: ${deleted.msg}`);
      } catch (error) {
        failures.push(`${name}: ${error.message}`);
      }
    }
  } finally {
    await api.dispose();
  }
  expect(failures).toEqual([]);
});

async function pageData() {
  return (await (await root.get('/adminPage/login/pageData')).json()).obj;
}

/** 建一個名稱不重複的受限帳號，afterAll 刪除 */
async function createAccount(label) {
  const account = { name: `e764-${label}-${Date.now()}`, pass: fixturePass(`e764-${label}`) };
  accounts.push(account.name);
  account.id = await createLimitedAdmin(root, account);
  return account;
}

/** 開啟兩步驗證並回傳金鑰 */
async function createTotpAccount(label) {
  const account = await createAccount(label);
  const enabled = await apiPost(root, '/adminPage/admin/changePassOver', { form: { id: account.id, pass: '', auth: 'true' } });
  expect((await enabled.json()).success).toBe(true);
  const secret = await (await apiPost(root, '/adminPage/admin/totpSecret', { form: { id: account.id } })).json();
  expect(secret.success).toBe(true);
  return { ...account, key: secret.obj.key };
}

/** 沒登入的新瀏覽器 context */
async function freshPage(browser) {
  const context = await browser.newContext({ baseURL: BASE_URL });
  contexts.push(context);
  watchErrors(context);
  return context.newPage();
}

async function adminPage(browser) {
  const context = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  contexts.push(context);
  watchErrors(context);
  return context.newPage();
}

/** 驗證碼圖載完，代表伺服器的 session 已存好這張圖的答案 */
async function captchaReady(page, id = 'codeImg') {
  await expect.poll(() => page.locator(`#app #${id}`).evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
}

async function openLogin(page) {
  await page.goto(LOGIN);
  await expect(page.locator('#app #name')).toBeVisible();
  await captchaReady(page);
}

async function openInit(page) {
  await mockPageData(page, { initialized: false });
  await page.goto(LOGIN);
  await expect(page.locator('#app #adminName')).toBeVisible();
}

/** 取真回應，只改指定欄位 */
async function mockPageData(page, patch) {
  await page.route('**/adminPage/login/pageData*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    Object.assign(json.obj, patch);
    await route.fulfill({ response, json });
  });
}

/** 由測試回應指定的端點，回傳收到的表單參數 */
async function mockPost(page, action, reply, delay = 0) {
  const calls = [];
  await page.route(`**/adminPage/login/${action}`, async (route) => {
    calls.push(new URLSearchParams(route.request().postData() ?? ''));
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    await route.fulfill({ json: typeof reply === 'function' ? reply(calls.length) : reply });
  });
  return calls;
}

function recordRequests(page, pathname) {
  const requests = [];
  page.on('request', (req) => { if (new URL(req.url()).pathname === pathname) requests.push(req); });
  return requests;
}

async function fillLogin(page, { name, pass }) {
  await page.locator('#app #name').fill(name);
  await page.locator('#app #pass').fill(pass);
  await page.locator('#app #code').fill(TEST_CAPTCHA);
}

const loginButton = (page) => page.locator('#app').getByRole('button', { name: LOGIN_NAME }).first();
const button = (page, name) => page.locator('#app').getByRole('button', { name, exact: true });
const alertBox = (page) => page.locator('#app .ant-alert');
const fieldError = (page, id) => page.locator('#app .ant-form-item')
  .filter({ has: page.locator(`#${id}`) }).locator('.ant-form-item-explain-error');
const atPath = (pathname) => (url) => url.pathname === pathname;
const storedLogin = (page) => page.evaluate(() => [localStorage.getItem('autoKey'), localStorage.getItem('time')]);

async function expectNamed(locator) {
  const all = await locator.all();
  expect(all.length).toBeGreaterThan(0);
  for (const control of all) await expect(control).toHaveAccessibleName(/\S/);
}

const logoutForm = (page) => page.locator('form[data-noserver-logout]');

/** 停在過渡頁：標題與說明都在，沒有後台外框也沒有舊頁 */
async function expectNoServer(page) {
  await expect(page).toHaveURL(atPath(NO_SERVER));
  await expect(page.locator('h1')).toHaveText(messages['commonStr.error']);
  await expect(page.getByText(messages['loginStr.remoteError'], { exact: true })).toBeVisible();
  for (const old of ['.layui-header', '.layui-side', '#adminShellApp']) await expect(page.locator(old), old).toHaveCount(0);
}

async function nodeKind(page) {
  return (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj.node.kind;
}

/** 過渡頁已切回本機：到了監控頁、外框畫好、session 是本機 */
async function expectBackToLocal(page) {
  await page.waitForURL(atPath('/adminPage/monitor'));
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
  expect(await nodeKind(page)).toBe('local');
}

/** 攔住切回本機的請求，回傳放行函式 */
async function holdChange(page) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(`**${CHANGE}`, async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

/** 登記替身節點後執行 run(page, node)；node.select() 把 page 的 session 切到它。結束時刪節點、關替身 */
async function withNode(browser, label, run) {
  const page = await adminPage(browser);
  const stub = await startRemoteStub();
  const descr = `e1010-${label}-${stub.port}`;
  const remote = async (response) => {
    const body = await (await response).json();
    expect(body.success, `remote ${body.msg}`).toBe(true);
  };
  const nodes = async (api) => (await (await api.get('/adminPage/remote/allTable')).json()).data
    .filter((row) => row.descr === descr);
  try {
    await page.goto('/adminPage/remote');
    await page.goto('about:blank');
    await remote(csrfPost(page, '/adminPage/remote/addOver', {
      form: {
        protocol: 'http', ip: stub.host, port: String(stub.port), descr,
        name: 'e1010-stub', pass: fixturePass('e1010-stub'), code: TEST_CAPTCHA, monitor: '0',
      },
    }));
    const [{ id }] = await nodes(page.request);
    const select = async () => {
      // 先離開監控頁：它每秒輪詢，切到節點後會自己轉走
      await page.goto('about:blank');
      await remote(csrfPost(page, CHANGE, { form: { id } }));
      expect(await nodeKind(page)).toBe('remote');
    };
    await run(page, { stub, select });
  } finally {
    // page 可能已經登出，刪節點要另外登入
    try {
      const cleaner = await loginAs(TEST_ADMIN, TEST_PASS);
      try {
        for (const { id } of await nodes(cleaner)) await remote(apiPost(cleaner, '/adminPage/remote/del', { form: { id } }));
      } finally {
        await cleaner.dispose();
      }
    } finally {
      await stub.close();
    }
  }
}

test('login default is Vue', async ({ page }) => {
  const i18n = recordRequests(page, '/adminPage/i18n');
  const entry = recordRequests(page, '/js/spa/login.js');
  await openLogin(page);
  for (const id of ['name', 'pass', 'code', 'codeImg']) await expect(page.locator(`#app #${id}`)).toBeVisible();
  await expect(page.locator('#windowDiv')).toHaveCount(0);
  expect(entry.length).toBeGreaterThan(0);
  expect(i18n).toHaveLength(0);
});

test('shows load failure on login', async ({ browser }) => {
  // 未登入拿不到 /adminPage/i18n，字典取自 login/pageData
  const dictionary = { message: messages['spaStr.loadFailed'], reload: messages['spaStr.reload'] };
  const cases = [
    { pattern: '**/js/spa/login.js*', status: 404, text: dictionary },
    { pattern: '**/adminPage/login/pageData*', status: 500, text: BUILT_IN },
  ];
  for (const { pattern, status, text } of cases) {
    await test.step(pattern, async () => {
      const page = await freshPage(browser);
      const i18n = recordRequests(page, '/adminPage/i18n');
      const failed = recordRequests(page, pattern.replaceAll('*', ''));
      await page.route(pattern, (route) => route.fulfill({ status, body: '' }));
      await expectStaysOnLoadFailure(page, LOGIN, text, '#windowDiv');
      await expect(page.locator('#windowDiv')).toHaveCount(0);
      // 上面已等過 1000ms：失敗的資源沒有重試或重新載入
      expect(failed.length, `${pattern} requests`).toBe(1);
      // 字典隨 pageData 取得，不該請求 i18n
      expect(i18n, pattern).toHaveLength(0);
    });
  }
});

test('noServer returns to local when opened, with the legacy flag and on reload', async ({ browser }) => {
  await withNode(browser, 'open', async (page, node) => {
    for (const url of [NO_SERVER, `${NO_SERVER}?legacy=1`]) {
      await test.step(url, async () => {
        await node.select();
        const cookie = (await page.context().cookies()).find(({ name }) => name === 'NWUI_CSRF')?.value;
        expect(Boolean(cookie), 'NWUI_CSRF cookie present').toBe(true);
        const sent = page.waitForRequest((req) => atPath(CHANGE)(new URL(req.url())), { timeout: 10000 });
        await page.goto(url, { waitUntil: 'commit' });
        const req = await sent;
        expect(req.method()).toBe('POST');
        const form = new URLSearchParams(req.postData() ?? '');
        expect([...form.keys()].sort()).toEqual(['_csrf', 'id']);
        expect(form.get('id')).toBe('local');
        // 只比布林值，失敗訊息才不會印出 token
        expect(form.get('_csrf') === decodeURIComponent(cookie), '_csrf equals NWUI_CSRF').toBe(true);
        await expectBackToLocal(page);
      });
    }

    await test.step('reload', async () => {
      await node.select();
      await page.route(`**${CHANGE}`, (route) => route.fulfill({ status: 500, body: '' }));
      await page.goto(NO_SERVER);
      await expect(logoutForm(page)).toBeVisible();
      expect(await nodeKind(page)).toBe('remote');
      await page.unroute(`**${CHANGE}`);
      await page.reload({ waitUntil: 'commit' });
      await expectBackToLocal(page);
    });

    // 回到本機後頁面真的是本機的，不再轉走
    const server = await page.goto('/adminPage/server');
    expect(server.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe('/adminPage/server');
    await expect(page.locator('#app h1')).toBeVisible();
  });

  const anonymous = await freshPage(browser);
  const changes = recordRequests(anonymous, CHANGE);
  await anonymous.goto(NO_SERVER);
  expect(new URL(anonymous.url()).pathname).toBe(LOGIN);
  expect(changes).toHaveLength(0);
});

const BROKEN_NODES = {
  offline: (stub) => stub.close(),
  // 版本檢查過了，轉發到一半斷線
  interrupted: (stub) => {
    for (const path of ['/adminPage/server', '/adminPage/basic/addOver']) stub.set(path, (req) => req.socket.destroy());
  },
};
for (const [mode, breakNode] of Object.entries(BROKEN_NODES)) {
  test(`noServer keeps the session remote until the switch succeeds (${mode})`, async ({ browser }) => {
    await withNode(browser, mode, async (page, { stub, select }) => {
      await select();
      await breakNode(stub);
      const marker = `e1010_${mode}`;
      const write = await csrfPost(page, '/adminPage/basic/addOver', { form: { name: marker, value: '1' }, maxRedirects: 0 });
      expect(write.status()).toBe(302);
      expect(write.headers().location).toMatch(/\/adminPage\/login\/noServer$/);

      // 只數原操作：監控頁與背景排程可能另外詢問節點版本
      const operations = () => stub.calls.filter(({ path }) => ['/adminPage/server', '/adminPage/basic/addOver'].includes(path)).length;
      const release = await holdChange(page);
      const posts = [];
      const spa = [];
      page.on('request', (req) => {
        const { pathname } = new URL(req.url());
        if (req.method() === 'POST') posts.push(pathname);
        if (pathname.startsWith('/js/spa/')) spa.push(pathname);
      });
      await page.goto('/adminPage/server');
      await expectNoServer(page);
      await expect.poll(() => posts).toEqual([CHANGE]);
      const delivered = operations();
      if (mode === 'interrupted') expect(delivered, 'operations reached the node').toBeGreaterThan(0);
      // 驗「沒有發生」，沒有可等的事件
      await page.waitForTimeout(1000);
      await expectNoServer(page);
      await expect(logoutForm(page)).toHaveCount(1);
      await expect(logoutForm(page)).toBeHidden();
      expect(posts).toEqual([CHANGE]);
      expect(spa).toEqual([]);
      expect(await nodeKind(page)).toBe('remote');

      release();
      await expectBackToLocal(page);
      // 原本的操作沒有重送：節點沒再收到，也沒有寫進本機
      expect(operations()).toBe(delivered);
      expect(posts).not.toContain('/adminPage/basic/addOver');
      const { basicList } = (await (await page.request.get('/adminPage/basic/pageData')).json()).obj;
      expect(basicList.length).toBeGreaterThan(0);
      expect(basicList.map(({ name }) => name)).not.toContain(marker);
    });
  });
}

test('noServer stays and offers logout when the switch fails', async ({ browser }) => {
  const page = await adminPage(browser);
  const replies = {
    'HTTP 500': (route) => route.fulfill({ status: 500, body: '' }),
    'success false': (route) => route.fulfill({ json: { success: false } }),
    'login page html': (route) => route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><html></html>' }),
    aborted: (route) => route.abort(),
  };
  for (const [name, reply] of Object.entries(replies)) {
    await test.step(name, async () => {
      await page.goto('about:blank');
      await page.unrouteAll({ behavior: 'wait' });
      await page.route(`**${CHANGE}`, reply);
      const navigations = [];
      const record = (frame) => { if (frame === page.mainFrame()) navigations.push(new URL(frame.url()).pathname); };
      page.on('framenavigated', record);
      await page.goto(NO_SERVER);
      await expect(logoutForm(page)).toBeVisible();
      await page.waitForTimeout(1000);
      page.off('framenavigated', record);
      expect(navigations).toEqual([NO_SERVER]);
      await expectNoServer(page);
    });
  }

  await test.step('logout', async () => {
    // token 可能在頁面開啟後換過，要到送出當下才讀 cookie：按下前欄位是空的
    const field = logoutForm(page).locator('input[name="_csrf"]');
    expect(await field.evaluate((input) => input.value === ''), '_csrf empty before submit').toBe(true);
    const cookie = (await page.context().cookies()).find(({ name }) => name === 'NWUI_CSRF')?.value;
    const submitted = page.waitForRequest((req) => req.method() === 'POST' && atPath('/adminPage/login/loginOut')(new URL(req.url())));
    const submit = logoutForm(page).getByRole('button');
    await expect(submit).toHaveText(messages['commonStr.exit']);
    await submit.click();
    const sent = new URLSearchParams((await submitted).postData() ?? '').get('_csrf');
    // 只比布林值，失敗訊息才不會印出 token
    expect(Boolean(cookie), 'NWUI_CSRF cookie present').toBe(true);
    expect(Boolean(sent), '_csrf field present').toBe(true);
    expect(sent === decodeURIComponent(cookie), '_csrf equals NWUI_CSRF').toBe(true);
    expect((await (await submitted).response()).status()).toBe(302);
    await page.waitForURL(atPath(LOGIN));

    for (const path of [NO_SERVER, '/adminPage/server']) {
      await page.goto(path);
      expect(new URL(page.url()).pathname, path).toBe(LOGIN);
    }
  });
});

test('controls have accessible names', async ({ browser, page }) => {
  await openLogin(page);
  await expectNamed(page.locator('#app button:visible, #app a.ant-btn:visible, #app input[type="checkbox"]'));

  const init = await freshPage(browser);
  await openInit(init);
  await expectNamed(init.locator('#app button:visible'));
  await init.locator('#app .init-head button').click();
  await expect(init.locator('.ant-modal')).toBeVisible();
  await expectNamed(init.locator('.ant-modal button:visible, .ant-modal input[type="checkbox"]'));
});

test('vue login form', async ({ page }) => {
  const account = await createAccount('form');
  await openLogin(page);
  await expect(page.locator('#app h1')).toHaveText(messages['loginStr.title1']);
  for (const id of ['name', 'pass', 'code']) await expect(page.locator(`#app label[for="${id}"]`)).toBeVisible();

  const toggle = page.locator('#app button#passToggle');
  await expect(toggle).toHaveAttribute('aria-label', messages['loginStr.showPass']);
  await toggle.click();
  await expect(page.locator('#app #pass')).toHaveAttribute('type', 'text');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(page.locator('#app #pass')).toHaveAttribute('type', 'password');

  const image = page.locator('#app #codeImg');
  let before = await image.getAttribute('src');
  await button(page, messages['commonStr.refreshCaptcha']).click();
  await expect(image).not.toHaveAttribute('src', before);
  await captchaReady(page);
  await expect(loginButton(page)).toBeVisible();

  before = await image.getAttribute('src');
  await fillLogin(page, { name: account.name, pass: `${account.pass}x` });
  await loginButton(page).click();
  await expect(alertBox(page)).toHaveText(messages['loginStr.backError2']);
  await expect(image).not.toHaveAttribute('src', before);
  await expect(page.locator('#app #code')).toHaveValue('');
  await captchaReady(page);

  const sent = [];
  page.on('request', (req) => {
    const found = new URL(req.url()).pathname.match(/^\/adminPage\/login\/(getAuth|login)$/);
    if (found) sent.push(found[1]);
  });
  await fillLogin(page, account);
  await loginButton(page).click();
  await page.waitForURL(atPath('/adminPage/monitor'));
  expect(sent).toEqual(['getAuth', 'login']);
});

test('vue two factor second step', async ({ page }) => {
  const account = await createTotpAccount('totp');
  const logins = recordRequests(page, '/adminPage/login/login');
  const images = recordRequests(page, '/adminPage/login/getCode');
  await openLogin(page);
  await fillLogin(page, account);
  await page.locator('#app #code').press('Enter');

  const codeInput = page.locator('#app #codeInput');
  await expect(codeInput).toBeFocused();
  await expect(page.locator('#app .login-step')).toContainText(messages['loginStr.step2']);
  await expect(page.locator('#app .login-step')).toContainText(messages['loginStr.googleAuth']);
  for (const id of ['name', 'pass', 'code']) await expect(page.locator(`#app #${id}`)).toBeHidden();
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(codeInput).toHaveAttribute('inputmode', 'numeric');
  await expect(codeInput).toHaveAttribute('autocomplete', 'one-time-code');
  await expect(codeInput).toHaveAttribute('maxlength', '6');

  await button(page, messages['commonStr.close']).click();
  await expect(page.locator('#app #name')).toHaveValue(account.name);
  await expect(page.locator('#app #pass')).toHaveValue(account.pass);
  await expect(page.locator('#app #code')).toHaveValue(TEST_CAPTCHA);
  await page.waitForTimeout(500);
  expect(logins).toHaveLength(0);
  expect(images).toHaveLength(1);

  await page.locator('#app #code').press('Enter');
  await expect(codeInput).toBeFocused();
  await codeInput.fill(totpNow(account.key));
  await codeInput.press('Enter');
  await page.waitForURL(atPath('/adminPage/monitor'));
});

test('vue two factor retry after wrong code', async ({ page }) => {
  const account = await createTotpAccount('retry');
  await openLogin(page);
  await fillLogin(page, account);
  await page.locator('#app #code').press('Enter');
  const codeInput = page.locator('#app #codeInput');
  await expect(codeInput).toBeVisible();

  const near = [-3, -2, -1, 0, 1, 2, 3].map((step) => totpNow(account.key, step));
  const wrong = ['111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888']
    .find((code) => !near.includes(code));
  const image = page.locator('#app #codeImg');
  const before = await image.getAttribute('src');
  await codeInput.fill(wrong);
  await codeInput.press('Enter');

  await expect(alertBox(page)).toHaveText(messages['loginStr.backError6']);
  await expect(page.locator('#app #name')).toBeVisible();
  await expect(page.locator('#app #code')).toHaveValue('');
  await expect(page.locator('#app #code')).toBeFocused();
  await expect(image).not.toHaveAttribute('src', before);
  await captchaReady(page);

  await page.locator('#app #code').fill(TEST_CAPTCHA);
  await page.locator('#app #code').press('Enter');
  await expect(codeInput).toBeVisible();
  await codeInput.fill(totpNow(account.key));
  await codeInput.press('Enter');
  await page.waitForURL(atPath('/adminPage/monitor'));
});

test('vue enter submits once', async ({ page }) => {
  const calls = await mockPost(page, 'getAuth', { success: false, msg: 'e764-enter' }, 2000);
  await openLogin(page);
  await fillLogin(page, { name: 'e764-enter', pass: 'Abcd1234' });
  const idle = async () => {
    await expect(alertBox(page)).toHaveText('e764-enter');
    await expect(loginButton(page)).toBeEnabled();
  };

  let expected = 0;
  for (const id of ['name', 'pass', 'code']) {
    await page.locator(`#app #${id}`).press('Enter');
    await expect.poll(() => calls.length).toBe(++expected);
    await idle();
  }

  const name = page.locator('#app #name');
  await name.dispatchEvent('compositionstart');
  await name.press('Enter');
  await page.waitForTimeout(500);
  expect(calls).toHaveLength(expected);
  await name.dispatchEvent('compositionend');

  for (let i = 0; i < 3; i++) await name.press('Enter');
  await expect.poll(() => calls.length).toBe(expected + 1);
  await idle();
  expect(calls).toHaveLength(expected + 1);
});

test('vue remember me', async ({ browser }) => {
  const account = await createAccount('remember');
  let key;
  for (const remember of [true, false]) {
    const page = await freshPage(browser);
    let reply;
    let params;
    await page.route('**/adminPage/login/login', async (route) => {
      params = new URLSearchParams(route.request().postData() ?? '');
      const response = await route.fetch();
      reply = await response.json();
      await route.fulfill({ response, json: reply });
    });
    await openLogin(page);
    await page.evaluate(() => { localStorage.setItem('autoKey', 'e764-stale'); localStorage.setItem('time', '1'); });
    await fillLogin(page, account);
    if (remember) await page.locator('#app #remember').check();
    const before = Date.now();
    await loginButton(page).click();
    await page.waitForURL(atPath('/adminPage/monitor'));
    const after = Date.now();

    expect(reply.success).toBe(true);
    expect(params.getAll('remember')).toEqual(remember ? ['1'] : []);
    const [autoKey, time] = await storedLogin(page);
    if (remember) {
      key = reply.obj.autoKey;
      expect(key).toMatch(/\S/);
      expect(autoKey).toBe(key);
      expect(Number(time)).toBeGreaterThanOrEqual(before);
      expect(Number(time)).toBeLessThanOrEqual(after);
    } else {
      expect(reply.obj?.autoKey).toBeUndefined();
      expect([autoKey, time]).toEqual([null, null]);
    }
  }

  // 沒勾的那次登入沒有換掉 DB 的 autoKey：先前那把仍能用
  const api = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await api.post('/adminPage/login/autoLogin', { form: { autoKey: key } });
    expect((await res.json()).success).toBe(true);
  } finally {
    await api.dispose();
  }
});

test('vue auto login', async ({ browser }) => {
  const account = await createAccount('auto');
  const api = await request.newContext({ baseURL: BASE_URL });
  let key;
  try {
    await api.get('/adminPage/login/getCode');
    const body = await (await api.post('/adminPage/login/login', {
      form: { name: b64(account.name), pass: b64(account.pass), code: b64(TEST_CAPTCHA), authCode: '', remember: '1' },
    })).json();
    expect(body.success).toBe(true);
    key = body.obj.autoKey;
  } finally {
    await api.dispose();
  }

  const seeded = async (autoKey) => {
    const page = await freshPage(browser);
    await page.addInitScript((value) => {
      if (sessionStorage.getItem('e764-seeded')) return;
      sessionStorage.setItem('e764-seeded', '1');
      localStorage.setItem('autoKey', value);
      localStorage.setItem('time', String(Date.now()));
    }, autoKey);
    return page;
  };

  const valid = await seeded(key);
  const passwordLogins = recordRequests(valid, '/adminPage/login/login');
  await valid.route('**/adminPage/login/autoLogin', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  await valid.goto(LOGIN);
  await expect(valid.locator('#app .login-loading')).toBeVisible();
  await expect(valid.locator('#app #name')).toHaveCount(0);
  await valid.waitForURL(atPath('/adminPage/monitor'));
  expect(passwordLogins).toHaveLength(0);

  const failures = {
    rejected: null,
    network: (route) => route.abort(),
    server: (route) => route.fulfill({ status: 500, body: '' }),
  };
  for (const [label, handler] of Object.entries(failures)) {
    const page = await seeded('e764-invalid');
    if (handler) await page.route('**/adminPage/login/autoLogin', handler);
    const calls = recordRequests(page, '/adminPage/login/autoLogin');
    await page.goto(LOGIN);
    await expect(page.locator('#app #name'), label).toBeVisible();
    expect(calls, label).toHaveLength(1);
    expect(await storedLogin(page), label).toEqual([null, null]);
    await page.reload();
    await expect(page.locator('#app #name'), label).toBeVisible();
    await page.waitForTimeout(500);
    expect(calls, label).toHaveLength(1);
  }
});

test('vue sso button', async ({ browser }) => {
  for (const ssoConfigured of [true, false]) {
    const page = await freshPage(browser);
    await mockPageData(page, { ssoConfigured });
    await openLogin(page);
    const link = page.locator(`#app a[href="${SSO_HREF}"]`);
    if (ssoConfigured) {
      await expect(link).toBeVisible();
      await expect(link).toHaveText(messages['loginStr.ssoLogin']);
    } else {
      await expect(link).toHaveCount(0);
      await expect(page.locator('#app').getByText(messages['loginStr.ssoLogin'], { exact: true })).toHaveCount(0);
    }
  }
});

test('vue init form', async ({ page }) => {
  const added = await mockPost(page, 'addAdmin', (n) => (n === 1 ? { success: false, msg: 'x' } : { success: true }));
  const langs = await mockPost(page, 'changeLang', { success: true });
  await openInit(page);
  await expect(page.locator('#app h1')).toHaveText(messages['loginStr.title2']);
  for (const id of ['adminName', 'adminPass', 'repeatPass', 'adminCode', 'adminCodeImg']) {
    await expect(page.locator(`#app #${id}`)).toBeVisible();
  }
  await expect(page.locator('#app .ant-form-item-extra')).toHaveText(messages['loginStr.tips']);
  await expect(page.locator('#app .init-head button')).toBeVisible();
  await expect(page.locator('#app #name')).toHaveCount(0);
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  const add = button(page, messages['loginStr.add']);

  await add.click();
  await expect(fieldError(page, 'adminName')).toHaveText(messages['loginStr.error1']);
  await page.locator('#app #adminName').fill('e764-init');
  await add.click();
  await expect(fieldError(page, 'adminPass')).toHaveText(messages['loginStr.error2']);
  await page.locator('#app #adminPass').fill('Abcd1234');
  await page.locator('#app #repeatPass').fill('Abcd12345');
  await add.click();
  await expect(fieldError(page, 'repeatPass')).toHaveText(messages['loginStr.error3']);
  await page.locator('#app #adminPass').fill('abcd1234');
  await page.locator('#app #repeatPass').fill('abcd1234');
  await add.click();
  await expect(fieldError(page, 'adminPass')).toHaveText(messages['loginStr.tips']);
  expect(added).toHaveLength(0);

  await page.locator('#app #adminPass').fill('Abcd1234');
  await page.locator('#app #repeatPass').fill('Abcd1234');
  await page.locator('#app #adminCode').fill(TEST_CAPTCHA);
  await page.evaluate(() => { window.__e764 = 1; });
  await add.click();
  await expect(alertBox(page)).toHaveText('x');
  expect(await page.evaluate(() => window.__e764)).toBe(1);
  expect([added[0].get('name'), added[0].get('pass'), added[0].get('code')]).toEqual(['e764-init', 'Abcd1234', TEST_CAPTCHA]);

  await page.locator('#app #adminCode').fill(TEST_CAPTCHA);
  await add.click();
  await page.waitForFunction(() => window.__e764 === undefined);
  await expect(page.locator('#app #adminName')).toHaveValue('');
  expect(added).toHaveLength(2);

  await page.evaluate(() => { window.__e764 = 1; });
  await page.locator('#app .init-head button').click();
  await page.locator('.ant-modal .ant-radio-wrapper').filter({ hasText: 'English' }).click();
  const posted = page.waitForRequest((req) => new URL(req.url()).pathname === '/adminPage/login/changeLang');
  // 換語言成功後頁面重載；測試結束前要等重載後的 pageData 回來，否則 mockPageData 的 route.fetch 會被頁面關閉打斷
  const reloaded = page.waitForResponse((res) => new URL(res.url()).pathname === '/adminPage/login/pageData');
  await page.locator('.ant-modal').getByRole('button', { name: messages['commonStr.submit'], exact: true }).click();
  expect((await posted).method()).toBe('POST');
  await page.waitForFunction(() => window.__e764 === undefined);
  await reloaded;
  expect(langs.map((form) => form.get('lang'))).toEqual(['en_US']);
});

test('vue login shows messages literally', async ({ page }) => {
  const literal = '<img src=x onerror=window.__x=1>';
  await mockPost(page, 'getAuth', { success: false, msg: literal });
  await openLogin(page);
  await fillLogin(page, { name: 'e764-x', pass: 'Abcd1234' });
  await loginButton(page).click();
  await expect(alertBox(page)).toHaveText(literal);
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
});

test('vue field errors and busy state', async ({ browser, page }) => {
  const captchaError = { success: false, msg: messages['loginStr.backError1'] };
  let authReply = captchaError;
  const auths = await mockPost(page, 'getAuth', () => authReply, 2000);
  await mockPost(page, 'login', { success: false, msg: 'e764-busy' }, 2000);
  await openLogin(page);
  const name = page.locator('#app #name');
  const pass = page.locator('#app #pass');

  await loginButton(page).click();
  await expect(fieldError(page, 'name')).toHaveText(messages['loginStr.error1']);
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(fieldError(page, 'pass')).toHaveText(messages['loginStr.error2']);
  await expect(pass).toHaveAttribute('aria-invalid', 'true');
  expect(auths).toHaveLength(0);

  // 只補帳號、不送出：帳號的錯誤當下消失，密碼的錯誤還在，沒有請求
  await name.fill('e764-busy');
  await expect(fieldError(page, 'name')).toHaveCount(0);
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  await expect(fieldError(page, 'pass')).toHaveText(messages['loginStr.error2']);
  await expect(pass).toHaveAttribute('aria-invalid', 'true');
  // 再補密碼、不送出：密碼的錯誤也消失
  await pass.fill('Abcd1234');
  await expect(fieldError(page, 'pass')).toHaveCount(0);
  await expect(pass).not.toHaveAttribute('aria-invalid', 'true');
  expect(auths).toHaveLength(0);

  const expectBusy = async (target, text) => {
    await expect(target).toBeDisabled();
    await expect(target).toHaveClass(/ant-btn-loading/);
    await expect(target).toContainText(text);
  };

  await loginButton(page).click();
  await expectBusy(loginButton(page), messages['loginStr.login']);
  await expect(loginButton(page)).toHaveAccessibleName(LOGIN_NAME);
  await expect(fieldError(page, 'code')).toHaveText(messages['loginStr.backError1']);
  await expect(page.locator('#app #code')).toHaveAttribute('aria-invalid', 'true');
  await expect(alertBox(page)).toHaveCount(0);
  await expect(loginButton(page)).toBeEnabled();
  // 後端回的驗證碼錯誤在編輯時保留，到下次送出才清除
  await page.locator('#app #code').fill(TEST_CAPTCHA);
  await expect(fieldError(page, 'code')).toHaveText(messages['loginStr.backError1']);
  await expect(page.locator('#app #code')).toHaveAttribute('aria-invalid', 'true');

  authReply = { success: true, obj: { auth: true } };
  await loginButton(page).click();
  await expect(fieldError(page, 'code')).toHaveCount(0);
  const submit = button(page, new RegExp(messages['commonStr.submit']));
  const primary = page.locator('#app button.ant-btn-primary:visible');
  await expect(page.locator('#app #codeInput')).toBeVisible();
  await expect(submit).toBeVisible();
  await primary.click();
  await expectBusy(primary, messages['commonStr.submit']);
  await expect(alertBox(page)).toHaveText('e764-busy');
  await expect(loginButton(page)).toBeEnabled();

  const init = await freshPage(browser);
  const adds = await mockPost(init, 'addAdmin', captchaError, 2000);
  await openInit(init);
  const add = init.locator('#app button.ant-btn-primary');
  const field = (id) => init.locator(`#app #${id}`);
  const expectError = async (id, key) => {
    await expect(fieldError(init, id)).toHaveText(messages[key]);
    await expect(field(id)).toHaveAttribute('aria-invalid', 'true');
  };
  const expectCleared = async (id) => {
    await expect(fieldError(init, id)).toHaveCount(0);
    await expect(field(id)).not.toHaveAttribute('aria-invalid', 'true');
  };
  // 前端檢查一次只標第一個不合的欄位，逐欄驗「編輯該欄就清掉」
  await add.click();
  await expectError('adminName', 'loginStr.error1');
  await field('adminName').fill('e764-init');
  await expectCleared('adminName');
  await add.click();
  await expectError('adminPass', 'loginStr.error2');
  await field('adminPass').fill('Abcd1234');
  await expectCleared('adminPass');
  await add.click();
  await expectError('repeatPass', 'loginStr.error2');
  await field('repeatPass').fill('Abcd1235');
  await expectCleared('repeatPass');
  // 「密碼不一致」只在編輯重複密碼時消失
  await add.click();
  await expectError('repeatPass', 'loginStr.error3');
  await field('adminName').fill('e764-init2');
  await field('adminPass').fill('Abcd1235');
  await expectError('repeatPass', 'loginStr.error3');
  await field('adminPass').fill('Abcd1234');
  await field('repeatPass').fill('Abcd1234');
  await expectCleared('repeatPass');
  expect(adds).toHaveLength(0);
  await add.click();
  await expectBusy(add, messages['loginStr.add']);
  await expect(fieldError(init, 'adminCode')).toHaveText(messages['loginStr.backError1']);
  await expect(init.locator('#app #adminCode')).toHaveAttribute('aria-invalid', 'true');
  await expect(add).toBeEnabled();
  await field('adminCode').fill(TEST_CAPTCHA);
  await expectError('adminCode', 'loginStr.backError1');
  // 下次送出（停在前端檢查）就清掉後端的驗證碼錯誤
  await field('adminName').fill('');
  await add.click();
  await expectError('adminName', 'loginStr.error1');
  await expectCleared('adminCode');
});

test('vue login wording', async ({ browser }) => {
  const wording = {
    zh_TW: {
      name: '帳號', error1: '帳號未填寫', backError2: '帳號或密碼錯誤', backError5: '帳號不存在', remember: '記住我',
      authCode: '兩步驟驗證碼', backError6: '兩步驟驗證碼不正確', googleAuth: 'Google 兩步驟驗證',
      remoteError: '無法連線到遠端服務', repeatPass: '再次輸入密碼',
    },
    en_US: {
      backError2: 'Incorrect username or password.', remember: 'Remember me', repeatPass: 'Confirm password',
      tips: 'The password must be at least 8 characters and include uppercase letters, lowercase letters, and numbers.',
    },
  };
  const setLang = async (lang) => {
    const body = await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang } })).json();
    expect(body.success).toBe(true);
  };
  const original = (await pageData()).lang;
  try {
    for (const [lang, expected] of Object.entries(wording)) {
      await setLang(lang);
      const data = await pageData();
      expect(data.lang).toBe(lang);
      for (const [key, value] of Object.entries(expected)) expect(data.messages[`loginStr.${key}`], `${lang} ${key}`).toBe(value);

      const page = await freshPage(browser);
      await openLogin(page);
      await expect(page.locator('#app .login-remember')).toHaveText(expected.remember);
      if (expected.name) await expect(page.locator('#app label[for="name"]')).toHaveText(expected.name);

      const init = await freshPage(browser);
      await openInit(init);
      await expect(init.locator('#app label[for="repeatPass"]')).toHaveText(expected.repeatPass);
      if (expected.tips) await expect(init.locator('#app .ant-form-item-extra')).toHaveText(expected.tips);
    }
  } finally {
    await setLang(original);
  }
});

test('restricted account uses vue login', async ({ page }) => {
  const account = await createAccount('limited');
  await openLogin(page);
  await fillLogin(page, account);
  await loginButton(page).click();
  await page.waitForURL(atPath('/adminPage/monitor'));
  await page.goto(NO_SERVER, { waitUntil: 'commit' });
  await expectBackToLocal(page);
});

/** 記下這頁送出的登入相關 POST：端點名稱與扣掉 _csrf 的參數（保留順序） */
function recordParams(page) {
  const sent = [];
  page.on('request', (req) => {
    const found = new URL(req.url()).pathname.match(/^\/adminPage\/login\/(getAuth|login|addAdmin|changeLang)$/);
    if (!found || req.method() !== 'POST') return;
    const params = [...new URLSearchParams(req.postData() ?? '')].filter(([key]) => key !== '_csrf');
    sent.push({ action: found[1], params });
  });
  return sent;
}

const answered = (page, action) =>
  page.waitForResponse((res) => new URL(res.url()).pathname === `/adminPage/login/${action}`);

const SENT_CREDENTIALS = [['name', 'WlRjMk5DM211S3pvcWFZdDViaXo2Sm1m'], ['pass', 'UVdKalpERXlNelE9'], ['code', 'TVRJek5BPT0=']];
/** 每種操作送出的 POST：鍵、值、順序都要一樣 */
const EXPECTED_SENT = {
  'remember=false auth=false': [
    { action: 'getAuth', params: SENT_CREDENTIALS },
    { action: 'login', params: [...SENT_CREDENTIALS, ['authCode', '']] },
  ],
  'remember=false auth=true': [
    { action: 'getAuth', params: SENT_CREDENTIALS },
    { action: 'login', params: [...SENT_CREDENTIALS, ['authCode', 'TVRJek5EVTI=']] },
  ],
  'remember=true auth=false': [
    { action: 'getAuth', params: SENT_CREDENTIALS },
    { action: 'login', params: [...SENT_CREDENTIALS, ['authCode', ''], ['remember', '1']] },
  ],
  'remember=true auth=true': [
    { action: 'getAuth', params: SENT_CREDENTIALS },
    { action: 'login', params: [...SENT_CREDENTIALS, ['authCode', 'TVRJek5EVTI='], ['remember', '1']] },
  ],
  addAdmin: [{ action: 'addAdmin', params: [['name', 'e764-測試-帳號'], ['pass', 'Abcd1234'], ['code', '1234']] }],
  changeLang: [{ action: 'changeLang', params: [['lang', 'en_US']] }],
};

test('request params match stored values', async ({ browser }) => {
  const credentials = { name: 'e764-測試-帳號', pass: 'Abcd1234' };
  const authCode = '123456';

  const signIn = async (remember, auth) => {
    const page = await freshPage(browser);
    const sent = recordParams(page);
    await mockPost(page, 'getAuth', { success: true, obj: { auth } });
    // 登入回失敗：參數照送，但不跳頁
    await mockPost(page, 'login', { success: false, msg: 'e764-params' });
    await page.goto('/adminPage/login');
    await expect(page.locator('#app')).toHaveCount(1);
    await page.locator('#app #name').fill(credentials.name);
    await page.locator('#app #pass').fill(credentials.pass);
    await page.locator('#app #code').fill(TEST_CAPTCHA);
    if (remember) await page.locator('#app #remember').check();
    await expect(page.locator('#app #remember')).toBeChecked({ checked: remember });

    const done = answered(page, 'login');
    await loginButton(page).click();
    if (auth) {
      await page.locator('#app #codeInput').fill(authCode);
      await page.locator('#app #codeInput').press('Enter');
    }
    await done;
    return sent;
  };

  const addAdmin = async () => {
    const page = await freshPage(browser);
    const sent = recordParams(page);
    await mockPageData(page, { initialized: false });
    await page.goto('/adminPage/login');
    await mockPost(page, 'addAdmin', { success: false, msg: 'e764-params' });
    await page.locator('#adminName').fill(credentials.name);
    await page.locator('#adminPass').fill(credentials.pass);
    await page.locator('#repeatPass').fill(credentials.pass);
    await page.locator('#adminCode').fill(TEST_CAPTCHA);
    const done = answered(page, 'addAdmin');
    await page.locator('#app button.ant-btn-primary').click();
    await done;
    return sent;
  };

  const changeLang = async () => {
    const page = await freshPage(browser);
    const sent = recordParams(page);
    // 回失敗：參數照送，但不整頁重新載入
    await mockPost(page, 'changeLang', { success: false, msg: 'e764-params' });
    // 語言鈕在初始化表單上
    await mockPageData(page, { initialized: false });
    await page.goto('/adminPage/login');
    const done = answered(page, 'changeLang');
    await page.locator('#app .init-head button').click();
    await page.locator('.ant-modal .ant-radio-wrapper').filter({ hasText: 'English' }).click();
    await page.locator('.ant-modal').getByRole('button', { name: messages['commonStr.submit'], exact: true }).click();
    await done;
    return sent;
  };

  const compare = async (label, actions, run) => {
    const vue = await run();
    expect(vue.map((r) => r.action), label).toEqual(actions);
    expect(vue, label).toEqual(EXPECTED_SENT[label]);
    return Object.fromEntries(vue.map((r) => [r.action, Object.fromEntries(r.params)]));
  };
  const decode = (value) => Buffer.from(Buffer.from(value, 'base64').toString(), 'base64').toString('utf8');

  for (const remember of [false, true]) {
    for (const auth of [false, true]) {
      const label = `remember=${remember} auth=${auth}`;
      const sent = await compare(label, ['getAuth', 'login'], () => signIn(remember, auth));
      for (const params of [sent.getAuth, sent.login]) {
        expect([decode(params.name), decode(params.pass), decode(params.code)], label)
          .toEqual([credentials.name, credentials.pass, TEST_CAPTCHA]);
      }
      expect(decode(sent.login.authCode), label).toBe(auth ? authCode : '');
      // 沒勾記住我時不送 remember
      expect(sent.login.remember, label).toBe(remember ? '1' : undefined);
    }
  }
  // 初始化送原值，不編碼
  const added = await compare('addAdmin', ['addAdmin'], addAdmin);
  expect([added.addAdmin.name, added.addAdmin.pass, added.addAdmin.code]).toEqual([credentials.name, credentials.pass, TEST_CAPTCHA]);
  await compare('changeLang', ['changeLang'], changeLang);
});
