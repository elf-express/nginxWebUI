/**
 * E-764：預設網址的 Vue 登入頁與 noServer 整頁行為。
 */
const { test, expect, request } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, BASE_URL, fixturePass, loginAs, newSessionAs, apiPost, csrfPost,
  adminIdByName, createLimitedAdmin } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');
const { totpNow } = require('./fixtures/e768-totp');
const { BUILT_IN, expectLoadFailed, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const LOGIN = '/adminPage/login';
const NO_SERVER = '/adminPage/login/noServer';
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

async function expectNoServer(page) {
  await expect(page.locator('#app .ant-result h1')).toHaveText(messages['commonStr.error']);
  await expect(page.locator('#app .ant-result-subtitle')).toHaveText(messages['loginStr.remoteError']);
}

test('login and noServer default are Vue', async ({ browser, page }) => {
  const i18n = recordRequests(page, '/adminPage/i18n');
  const entry = recordRequests(page, '/js/spa/login.js');
  await openLogin(page);
  for (const id of ['name', 'pass', 'code', 'codeImg']) await expect(page.locator(`#app #${id}`)).toBeVisible();
  await expect(page.locator('#windowDiv')).toHaveCount(0);
  expect(entry.length).toBeGreaterThan(0);
  expect(i18n).toHaveLength(0);

  const admin = await adminPage(browser);
  const shell = recordRequests(admin, '/js/spa/adminShell.js');
  await admin.goto(NO_SERVER);
  await expectNoServer(admin);
  await expect(admin.locator('#app button')).toHaveCount(2);
  for (const old of ['.layui-header', '.layui-side', '#adminShellApp']) await expect(admin.locator(old), old).toHaveCount(0);
  expect(shell).toHaveLength(0);
});

test('legacy flag keeps old pages', async ({ page }) => {
  await page.goto('/adminPage/login?legacy=1');
  await expect(page.locator('#windowDiv')).toBeVisible();
  await expect(page.locator('#app')).toHaveCount(0);
  await page.locator('#name').fill(TEST_ADMIN);
  await page.locator('#pass').fill(TEST_PASS);
  await page.locator('#code').fill(TEST_CAPTCHA);
  await page.locator('#loginForm button[onclick="getAuth()"]').click();
  await page.waitForURL(atPath('/adminPage/monitor'));

  await page.goto('/adminPage/login/noServer?legacy=1');
  await expect(page.locator('.layui-body legend')).toHaveText(messages['commonStr.error']);
  await expect(page.locator('#app')).toHaveCount(0);
});

test('shows load failure on login and noServer', async ({ browser }) => {
  // 未登入拿不到 /adminPage/i18n，字典取自 login/pageData
  const dictionary = { message: messages['spaStr.loadFailed'], reload: messages['spaStr.reload'] };
  const cases = [
    { pattern: '**/js/spa/login.js*', status: 404, path: '/adminPage/login', old: '#windowDiv', make: freshPage, text: dictionary },
    { pattern: '**/adminPage/login/pageData*', status: 500, path: '/adminPage/login', old: '#windowDiv', make: freshPage, text: BUILT_IN },
    { pattern: '**/js/spa/noServer.js*', status: 404, path: '/adminPage/login/noServer', old: '.layui-body legend', make: adminPage, text: dictionary },
  ];
  for (const { pattern, status, path, old, make, text } of cases) {
    await test.step(pattern, async () => {
      const page = await make(browser);
      const i18n = recordRequests(page, '/adminPage/i18n');
      const failed = recordRequests(page, pattern.replaceAll('*', ''));
      await page.route(pattern, (route) => route.fulfill({ status, body: '' }));
      await expectStaysOnLoadFailure(page, path, text, old);
      await expect(page.locator('#windowDiv')).toHaveCount(0);
      // 上面已等過 1000ms：失敗的資源沒有重試或重新載入
      expect(failed.length, `${pattern} requests`).toBe(1);
      // 兩個 Vue 入口的字典都隨 pageData 取得，不該請求 i18n
      expect(i18n, pattern).toHaveLength(0);
    });
  }
});

test('noServer load failure offers reload and logout', async ({ browser }) => {
  const logoutForm = (page) => page.locator('form[data-noserver-logout]');
  const oldPage = '.layui-body legend';

  await test.step('normal load keeps the form hidden', async () => {
    const page = await adminPage(browser);
    await page.goto(NO_SERVER);
    await expectNoServer(page);
    await expect(logoutForm(page)).toHaveCount(1);
    await expect(logoutForm(page)).toBeHidden();
    await expect(page.locator('#app [data-load-failed]')).toHaveCount(0);
  });

  await test.step('entry 404, then reload recovers', async () => {
    const page = await adminPage(browser);
    const i18n = recordRequests(page, '/adminPage/i18n');
    const entry = '**/js/spa/noServer.js*';
    await page.route(entry, (route) => route.fulfill({ status: 404, body: '' }));
    await expectStaysOnLoadFailure(page, NO_SERVER,
      { message: messages['spaStr.loadFailed'], reload: messages['spaStr.reload'] }, oldPage);
    await expect(logoutForm(page)).toBeVisible();
    expect(i18n.length, '/adminPage/i18n requests').toBe(0);

    await page.unroute(entry);
    await page.locator('#app [data-load-failed] button').click();
    await expectNoServer(page);
    await expect(page).toHaveURL(NO_SERVER);
    await expect(logoutForm(page)).toBeHidden();
  });

  await test.step('failure shown before the form script runs', async () => {
    const page = await adminPage(browser);
    // 入口也回 404：spaLoadFailed 只做一次，之後 #app 不再變動，觀察器不會被觸發，只剩註冊時那次檢查
    await page.route('**/js/spa/noServer.js*', (route) => route.fulfill({ status: 404, body: '' }));
    let injected = false;
    await page.route(atPath(NO_SERVER), async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const body = source.replace('<form data-noserver-logout', '<script>spaLoadFailed();</script>$&');
      injected = body !== source;
      await route.fulfill({ response, body });
    });
    await page.goto(NO_SERVER);
    expect(injected, 'early failure injected').toBe(true);
    await expectLoadFailed(page, { message: messages['spaStr.loadFailed'], reload: messages['spaStr.reload'] });
    await expect(logoutForm(page)).toBeVisible();
  });

  await test.step('pageData 500, then logout', async () => {
    const page = await adminPage(browser);
    const reads = recordRequests(page, '/adminPage/login/pageData');
    // 舊外框的 base.js 載入時與送出時都會替所有 POST 表單填 _csrf；讓它失效，才驗得到表單自己的 script
    await page.route('**/js/adminPage/base.js*', async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const body = source.replace('function addCsrfField(form) {', '$& return;');
      expect(body !== source, 'addCsrfField disabled').toBe(true);
      await route.fulfill({ response, body });
    });
    await page.route('**/adminPage/login/pageData*', (route) => route.fulfill({ status: 500, body: '' }));
    // 內含：開頁前就記錄主框架導覽，等 1000ms 後只有開頁那一次，所以沒有轉去 legacy=1
    await expectStaysOnLoadFailure(page, NO_SERVER, BUILT_IN, oldPage);
    expect(reads.length, '/adminPage/login/pageData requests').toBe(1);
    await expect(logoutForm(page)).toBeVisible();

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
    await page.waitForURL(atPath(LOGIN));

    await page.goto(NO_SERVER);
    expect(new URL(page.url()).pathname).toBe(LOGIN);
  });
});

test('noServer stays put on a dead node', async ({ browser }) => {
  const page = await adminPage(browser);
  const stub = await startRemoteStub();
  const descr = `e764-node-${stub.port}`;
  const remote = async (action, form) => {
    const body = await (await csrfPost(page, `/adminPage/remote/${action}`, { form })).json();
    expect(body.success, `remote/${action} ${body.msg}`).toBe(true);
  };
  const nodes = async () => (await (await page.request.get('/adminPage/remote/allTable')).json()).data
    .filter((row) => row.descr === descr);
  let failure;
  try {
    await page.goto('/adminPage/remote');
    await page.goto('about:blank');
    await remote('addOver', {
      protocol: 'http', ip: stub.host, port: String(stub.port), descr,
      name: 'e764-stub', pass: fixturePass('e764-stub'), code: TEST_CAPTCHA, monitor: '0',
    });
    await remote('change', { id: (await nodes())[0].id });
    await stub.close();

    await page.goto('/adminPage/monitor');
    await page.waitForURL(atPath('/adminPage/login/noServer'));
    await expectNoServer(page);
    const navigations = [];
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
    await page.waitForTimeout(3000);
    expect(navigations).toEqual([]);
  } catch (error) {
    failure = error;
  }
  // 不論停在哪一步都要清：每一步各自收錯，切回本機失敗仍刪節點，最先發生的錯誤優先拋出
  for (const step of [
    () => stub.close(),
    () => page.goto('about:blank'),
    () => remote('change', { id: 'local' }),
    async () => { for (const row of await nodes()) await remote('del', { id: row.id }); },
  ]) {
    try {
      await step();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
});

test('noServer has back to local and logout', async ({ browser }) => {
  const page = await adminPage(browser);
  const stub = await startRemoteStub();
  const descr = `e819-node-${stub.port}`;
  const remote = async (response) => {
    const body = await (await response).json();
    expect(body.success, `remote ${body.msg}`).toBe(true);
  };
  const nodes = async (api) => (await (await api.get('/adminPage/remote/allTable')).json()).data
    .filter((row) => row.descr === descr);
  const buttons = page.locator('#app button');
  /** 按下按鈕並取得它送出的 POST；_csrf 只比布林值，失敗訊息才不會印出 token */
  const clickAndCapture = async (selector, pathname) => {
    const cookie = (await page.context().cookies()).find(({ name }) => name === 'NWUI_CSRF')?.value;
    expect(Boolean(cookie), 'NWUI_CSRF cookie present').toBe(true);
    // 自訂上限：沒送出請求時先在這裡失敗，finally 才有時間刪節點
    const sent = page.waitForRequest((req) => atPath(pathname)(new URL(req.url())), { timeout: 10000 });
    await page.locator(`#app ${selector}`).click();
    const req = await sent;
    expect(req.method(), pathname).toBe('POST');
    const form = new URLSearchParams(req.postData() ?? '');
    expect(form.get('_csrf') === decodeURIComponent(cookie), `${pathname} _csrf equals NWUI_CSRF`).toBe(true);
    return { req, form };
  };
  try {
    await page.goto('/adminPage/remote');
    await page.goto('about:blank');
    await remote(csrfPost(page, '/adminPage/remote/addOver', {
      form: {
        protocol: 'http', ip: stub.host, port: String(stub.port), descr,
        name: 'e819-stub', pass: fixturePass('e819-stub'), code: TEST_CAPTCHA, monitor: '0',
      },
    }));
    await remote(csrfPost(page, '/adminPage/remote/change', { form: { id: (await nodes(page.request))[0].id } }));
    await stub.close();

    let shellRequests = 0;
    const countShell = (req) => { if (req.url().includes('adminShell')) shellRequests += 1; };
    page.on('request', countShell);
    await page.goto('/adminPage/server');
    await page.waitForURL(atPath(NO_SERVER));
    await expectNoServer(page);
    await expect(buttons).toHaveCount(2);
    expect(shellRequests, 'adminShell requests').toBe(0);
    page.off('request', countShell);

    const change = await clickAndCapture('[data-no-server-local]', '/adminPage/remote/change');
    expect([...change.form.keys()].sort()).toEqual(['_csrf', 'id']);
    expect(change.form.get('id')).toBe('local');
    await page.waitForURL(atPath('/adminPage/monitor'));

    // noServer 頁也回 200、也有 #app h1，所以要連網址一起看
    const server = await page.goto('/adminPage/server');
    expect(server.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe('/adminPage/server');
    await expect(page.locator('#app h1')).toBeVisible();

    await page.goto(NO_SERVER);
    await expect(buttons).toHaveCount(2);
    const logout = await clickAndCapture('[data-no-server-logout]', '/adminPage/login/loginOut');
    expect((await logout.req.response()).status()).toBe(302);
    await page.waitForURL(atPath(LOGIN));

    await page.goto('/adminPage/server');
    expect(new URL(page.url()).pathname).toBe(LOGIN);
  } finally {
    // 登出後 page 的 session 已失效，刪節點要另外登入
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
  await page.locator('.ant-modal').getByRole('button', { name: messages['commonStr.submit'], exact: true }).click();
  expect((await posted).method()).toBe('POST');
  await page.waitForFunction(() => window.__e764 === undefined);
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
      remoteError: '無法連線到遠端服務', repeatPass: '再次輸入密碼', error4: '密碼複雜度太低',
    },
    en_US: {
      backError2: 'Incorrect username or password.', remember: 'Remember me', repeatPass: 'Confirm password',
      error4: 'The password is not complex enough.',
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
  await page.goto(NO_SERVER);
  await expect(page.locator('#app .ant-result h1')).toHaveText(messages['commonStr.error']);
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
