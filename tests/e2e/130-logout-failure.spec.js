/**
 * E-877：登出沒有成功時留在原頁（Vue 外框頁首與 noServer 提示頁）。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, newSessionAs } = require('./helpers');

const LOGIN = '/adminPage/login';
const BASIC = '/adminPage/basic';
const NO_SERVER = '/adminPage/login/noServer';
const LOGOUT = '/adminPage/login/loginOut';
const LOGOUT_PATTERN = '**/adminPage/login/loginOut';

const fail500 = (route) => route.fulfill({ status: 500, body: '' });
const abort = (route) => route.abort();
const pathnameOf = (page) => new URL(page.url()).pathname;
/** antd 會在兩個中文字的按鈕文字間插入空白 */
const label = (text) => new RegExp(`^${[...text].join('\\s*')}$`);

/** 已登入超管的新頁面；結束時關掉 context */
async function withAdminPage(browser, run) {
  const context = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  try {
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

async function dictionary(page, path) {
  return (await (await page.request.get(path)).json()).obj.messages;
}

/** 按下登出後，等到出現錯誤或離開原頁其中一件事發生，之後才能斷言仍在原頁 */
async function errorOrLeft(page, error, pathname) {
  const shown = error.first().waitFor();
  const left = page.waitForURL((url) => url.pathname !== pathname);
  shown.catch(() => {});
  left.catch(() => {});
  await Promise.race([shown, left]);
}

function recordLogout(page) {
  const seen = { requests: 0, statuses: [] };
  page.on('request', (req) => { if (new URL(req.url()).pathname === LOGOUT) seen.requests += 1; });
  page.on('response', (res) => { if (new URL(res.url()).pathname === LOGOUT) seen.statuses.push(res.status()); });
  return seen;
}

/** 開外框、放好記住我的兩個鍵，回傳字典與「按登出再按確定」 */
async function openShell(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(BASIC);
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
  const messages = await dictionary(page, '/adminPage/shell/bootstrap');
  await page.evaluate(() => { localStorage.setItem('autoKey', 'e877'); localStorage.setItem('time', '1'); });
  const exit = page.locator('#adminShellApp header').getByRole('button', { name: label(messages['commonStr.exit']) });
  const dialog = page.getByRole('dialog');
  const logout = async () => {
    await exit.click();
    await dialog.getByRole('button', { name: label(messages['commonStr.submit']) }).click();
  };
  return { messages, exit, dialog, logout };
}

test('shell logout stays on the page after HTTP 500 and succeeds on retry', async ({ browser }) => {
  await withAdminPage(browser, async (page) => {
    const { messages, exit, dialog, logout } = await openShell(page);
    const seen = recordLogout(page);
    const error = page.locator('.ant-message-error');
    await page.route(LOGOUT_PATTERN, fail500);

    await logout();
    await errorOrLeft(page, error, BASIC);
    expect(pathnameOf(page)).toBe(BASIC);
    await expect(error).toHaveCount(1);
    await expect(error).toHaveText(messages['commonStr.errorInfo']);
    await expect(dialog).toBeHidden();
    await expect(exit).toBeEnabled();
    expect(await page.evaluate(() => [localStorage.getItem('autoKey'), localStorage.getItem('time')])).toEqual([null, null]);

    await page.unroute(LOGOUT_PATTERN);
    await logout();
    await expect(page).toHaveURL((url) => url.pathname === LOGIN);
    expect(seen.requests).toBe(2);
    expect(seen.statuses).toEqual([500, 302]);
  });
});

test('shell logout stays on the page when the request is aborted', async ({ browser }) => {
  await withAdminPage(browser, async (page) => {
    const { logout } = await openShell(page);
    const error = page.locator('.ant-message-error');
    await page.route(LOGOUT_PATTERN, abort);

    await logout();
    await errorOrLeft(page, error, BASIC);
    expect(pathnameOf(page)).toBe(BASIC);
    await expect(error).toHaveCount(1);
  });
});

/** 開過渡頁並讓它切不回本機：停在原頁、出現登出鈕；回傳登出鈕與錯誤訊息 */
async function openNoServer(page) {
  await page.route('**/adminPage/remote/change', fail500);
  await page.goto(NO_SERVER);
  const logout = page.locator('form[data-noserver-logout] button');
  const error = page.locator('[data-noserver-error]');
  await expect(logout).toBeVisible();
  await expect(error).toBeHidden();
  return { logout, error };
}

test('noServer logout stays on the page after HTTP 500 and succeeds on retry', async ({ browser }) => {
  await withAdminPage(browser, async (page) => {
    const { logout, error } = await openNoServer(page);
    const messages = await dictionary(page, '/adminPage/login/pageData');
    const seen = recordLogout(page);
    await page.route(LOGOUT_PATTERN, fail500);

    await logout.click();
    await errorOrLeft(page, error, NO_SERVER);
    expect(pathnameOf(page)).toBe(NO_SERVER);
    await expect(error).toHaveText(messages['commonStr.errorInfo']);
    await expect(logout).toBeEnabled();

    await page.unroute(LOGOUT_PATTERN);
    await logout.click();
    await expect(page).toHaveURL((url) => url.pathname === LOGIN);
    expect(seen.requests).toBe(2);
    expect(seen.statuses).toEqual([500, 302]);
  });
});

test('noServer logout stays on the page when the request is aborted', async ({ browser }) => {
  await withAdminPage(browser, async (page) => {
    const { logout, error } = await openNoServer(page);
    await page.route(LOGOUT_PATTERN, abort);

    await logout.click();
    await errorOrLeft(page, error, NO_SERVER);
    expect(pathnameOf(page)).toBe(NO_SERVER);
    await expect(error).toBeVisible();
    await expect(logout).toBeEnabled();
  });
});
