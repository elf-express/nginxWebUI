/**
 * E-627：舊登入頁與舊外框登出送出的請求。只斷言舊頁送什麼、最後停在哪頁，後端加固後同一支要照樣通過。
 * 用真的瀏覽器跑，因為整頁表單送出、localStorage 與 layui 核取方塊在 JUnit 看不到。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, BASE_URL, fixturePass, loginAs, newSessionAs, apiPost, adminIdByName,
  createLimitedAdmin } = require('./helpers');

const LOGIN_PAGE = '/adminPage/login?legacy=1';

let root;
const accounts = [];

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).toBeTruthy();
});

test.afterAll(async () => {
  try {
    for (const name of accounts) {
      const id = await adminIdByName(root, name);
      if (id) {
        const deleted = await (await apiPost(root, '/adminPage/admin/del', { form: { id } })).json();
        expect(deleted.success, name).toBe(true);
      }
    }
  } finally {
    await root?.dispose();
  }
});

/** 建一個名稱不重複的受限帳號，afterAll 刪除 */
async function createAccount(label) {
  const account = { name: `e627-${label}-${Date.now()}`, pass: fixturePass(`e627-${label}`) };
  accounts.push(account.name);
  await createLimitedAdmin(root, account);
  return account;
}

/** 記下打到指定路徑的請求 */
function recordRequests(page, pathname) {
  const requests = [];
  page.on('request', (req) => { if (new URL(req.url()).pathname === pathname) requests.push(req); });
  return requests;
}

const formOf = (req) => new URLSearchParams(req.postData() ?? '');
const atPath = (pathname) => (url) => url.pathname === pathname;
const storedLogin = (page) => page.evaluate(() => [localStorage.getItem('autoKey'), localStorage.getItem('time')]);

/** 在舊登入頁填表登入，等到離開登入頁 */
async function legacyLogin(page, { name, pass }, remember) {
  await page.goto(LOGIN_PAGE);
  await expect(page.locator('#windowDiv')).toBeVisible();
  await page.locator('#name').fill(name);
  await page.locator('#pass').fill(pass);
  await page.locator('#code').fill(TEST_CAPTCHA);
  if (remember) {
    // layui 把原生核取方塊藏起來，使用者點的是它後面的替身
    await page.locator('#remember + .layui-form-checkbox').click();
  }
  await expect(page.locator('#remember')).toBeChecked({ checked: remember });
  await page.locator('#loginForm button[onclick="getAuth()"]').click();
  await page.waitForURL(atPath('/adminPage/monitor'));
}

test('legacy header logout posts form', async ({ browser }) => {
  const { name, pass } = await createAccount('logout');
  const context = await newSessionAs(browser, name, pass);
  try {
    const page = await context.newPage();
    const requests = recordRequests(page, '/adminPage/login/loginOut');
    // 新外框載入失敗時留在舊 header
    await page.route('**/js/spa/adminShell.js*', (route) => route.fulfill({ status: 404, body: '' }));
    await page.goto('/adminPage/basic');
    await page.evaluate(() => { localStorage.setItem('autoKey', 'e627'); localStorage.setItem('time', '1'); });

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('.layui-header button[onclick="loginOut()"]').click();
    await page.waitForURL(atPath('/adminPage/login'));

    expect(requests.map((req) => req.method())).toEqual(['POST']);
    expect(formOf(requests[0]).get('_csrf')).toMatch(/\S/);
    expect(await storedLogin(page)).toEqual([null, null]);

    await page.goto('/adminPage/basic');
    await expect(page).toHaveURL(atPath('/adminPage/login'));
  } finally {
    await context.close();
  }
});

test('legacy login sends remember', async ({ browser }) => {
  const account = await createAccount('remember');
  for (const remember of [true, false]) {
    const context = await browser.newContext({ baseURL: BASE_URL });
    try {
      const page = await context.newPage();
      const requests = recordRequests(page, '/adminPage/login/login');
      await legacyLogin(page, account, remember);

      expect(requests).toHaveLength(1);
      expect(formOf(requests[0]).getAll('remember')).toEqual(remember ? ['1'] : []);
      if (remember) {
        const [autoKey, time] = await storedLogin(page);
        expect(autoKey).toMatch(/\S/);
        expect(Number(time)).toBeGreaterThan(0);
      }
    } finally {
      await context.close();
    }
  }
});

test('legacy remember me signs in again', async ({ browser }) => {
  const account = await createAccount('again');
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const page = await context.newPage();
    await legacyLogin(page, account, true);

    await context.clearCookies();
    const passwordLogins = recordRequests(page, '/adminPage/login/login');
    const autoLogins = recordRequests(page, '/adminPage/login/autoLogin');
    await page.goto(LOGIN_PAGE);
    await page.waitForURL(atPath('/adminPage/monitor'));

    expect(autoLogins).toHaveLength(1);
    expect(passwordLogins).toHaveLength(0);
  } finally {
    await context.close();
  }
});

test('legacy init form sends raw code', async ({ page }) => {
  const initPass = fixturePass('e627-init');
  const requests = recordRequests(page, '/adminPage/login/addAdmin');
  await page.route('**/adminPage/login/addAdmin*', (route) => route.fulfill({ json: { success: false, msg: 'e627-x' } }));
  await page.goto(LOGIN_PAGE);
  await expect(page.locator('#windowDiv')).toBeVisible();

  // 測試站已有管理員，初始化表單要自己開；參數同 login/index.js
  await page.evaluate(() => {
    /* global layer, loginStr, $ */
    layer.open({ type: 1, shade: false, title: loginStr.title2, closeBtn: false, area: ['450px', '480px'], content: $('#addUserDiv') });
  });
  await page.locator('#adminName').fill('e627-init');
  await page.locator('#adminPass').fill(initPass);
  await page.locator('#repeatPass').fill(initPass);
  await page.locator('#adminCode').fill(TEST_CAPTCHA);
  const imageBefore = await page.locator('#adminCodeImg').getAttribute('src');
  const addText = await page.evaluate(() => loginStr.add);
  await page.locator('#adminForm').getByRole('button', { name: addText, exact: true }).click();

  await expect(page.locator('.layui-layer-msg')).toHaveText('e627-x');
  expect(requests).toHaveLength(1);
  const form = formOf(requests[0]);
  expect([form.get('name'), form.get('pass'), form.get('code')]).toEqual(['e627-init', initPass, TEST_CAPTCHA]);
  await expect(page.locator('#adminCode')).toHaveValue('');
  const imageAfter = await page.locator('#adminCodeImg').getAttribute('src');
  expect(imageAfter).toMatch(/\/adminPage\/login\/getCode\?t=\d+$/);
  expect(imageAfter).not.toBe(imageBefore);
});
