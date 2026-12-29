/**
 * E-904：noServer 頁按「切回本機」或「登出」離開後，按瀏覽器上一頁回來，兩個按鈕可以再按。
 *
 * 瀏覽器會把離開的頁面整份留在 bfcache，上一頁時原樣還原（按鈕也停在送出中），不重新載入。
 * jsdom 沒有瀏覽紀錄與 bfcache，單元測試只能自己送 pageshow，所以在這裡用真的瀏覽器按上一頁。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, newSessionAs } = require('./helpers');

const NO_SERVER = '/adminPage/login/noServer';
const LOGIN = { pathname: '/adminPage/login', content: '#name' };
const MONITOR = { pathname: '/adminPage/monitor', content: '#netDiv, #app h1' };
const LOGOUT = '/adminPage/login/loginOut';
const REMOTE_CHANGE = '/adminPage/remote/change';

const LOCAL_BUTTON = '[data-no-server-local]';
const LOGOUT_BUTTON = '[data-no-server-logout]';

// Playwright 啟動 Chromium 時預設關掉 bfcache，拿掉那個參數才會和使用者的瀏覽器一樣
test.use({ channel: 'chromium', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } });

/** 已登入超管、停在 noServer 頁且設好標記的新頁面；結束時關掉 context */
async function withNoServerPage(browser, run) {
  const context = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  try {
    const page = await context.newPage();
    await page.goto(NO_SERVER);
    // 標記只存在這一份文件：還原時還在，重新載入就沒了
    await page.evaluate(() => { window.__e904 = 1; });
    await run(page);
  } finally {
    await context.close();
  }
}

const markOf = (page) => page.evaluate(() => window.__e904);

const waitForPath = (page, pathname) => page.waitForURL((url) => url.pathname === pathname, { waitUntil: 'commit' });

/** 按下按鈕離開，等到目的頁的內容出現；剛換頁就按上一頁，Chromium 會回 Not attached to an active page */
async function leaveBy(page, button, { pathname, content }) {
  await page.locator(button).click();
  await waitForPath(page, pathname);
  await page.locator(content).first().waitFor();
}

async function goBackToNoServer(page) {
  await page.goBack({ waitUntil: 'commit' });
  await waitForPath(page, NO_SERVER);
}

function countRequests(page, pathname) {
  const seen = { requests: 0 };
  page.on('request', (req) => { if (new URL(req.url()).pathname === pathname) seen.requests += 1; });
  return seen;
}

async function expectBothReady(page) {
  for (const selector of [LOCAL_BUTTON, LOGOUT_BUTTON]) {
    const button = page.locator(selector);
    await expect(button).toBeVisible();
    await expect(button).not.toHaveAttribute('disabled');
    await expect(button).not.toHaveClass(/ant-btn-loading/);
  }
}

test('noServer buttons work after Back from back to local', async ({ browser }) => {
  await withNoServerPage(browser, async (page) => {
    const seen = countRequests(page, REMOTE_CHANGE);
    await leaveBy(page, LOCAL_BUTTON, MONITOR);

    await goBackToNoServer(page);
    expect(await markOf(page)).toBe(1);
    await expectBothReady(page);

    await leaveBy(page, LOCAL_BUTTON, MONITOR);
    expect(seen.requests).toBe(2);
  });
});

test('noServer buttons work after Back from logout', async ({ browser }) => {
  await withNoServerPage(browser, async (page) => {
    const seen = countRequests(page, LOGOUT);
    await leaveBy(page, LOGOUT_BUTTON, LOGIN);

    await goBackToNoServer(page);
    expect(await markOf(page)).toBe(1);
    await expectBothReady(page);
    await expect(page.locator('.ant-alert')).toHaveCount(0);

    await leaveBy(page, LOGOUT_BUTTON, LOGIN);
    expect(seen.requests).toBe(2);
  });
});

test('noServer back without bfcache reloads ready', async ({ playwright }) => {
  // 明寫空清單，不沿用上面整檔的設定，讓這個瀏覽器維持 bfcache 關閉
  const reloadBrowser = await playwright.chromium.launch({ channel: 'chromium', ignoreDefaultArgs: [] });
  try {
    await withNoServerPage(reloadBrowser, async (page) => {
      await leaveBy(page, LOCAL_BUTTON, MONITOR);

      await goBackToNoServer(page);
      expect(await markOf(page)).toBeUndefined();
      await expectBothReady(page);
    });
  } finally {
    await reloadBrowser.close();
  }
});
