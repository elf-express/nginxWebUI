/**
 * E-873：登入在「頁面 HTML 回來之後、外框資料請求送出之前」失效時，外框不畫出載入失敗訊息，直接轉到登入頁。
 * 單元測試看不到真實瀏覽器裡「換頁前原頁還在跑」的那一小段時間，所以要在瀏覽器裡驗。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const BOOTSTRAP = '**/adminPage/shell/bootstrap*';
const pathOf = (url) => new URL(url).pathname;

test.describe('Admin shell on an expired session', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('shows no load failure before the login redirect', async ({ page, context }) => {
    // 往登入頁的導覽被扣住後，page.evaluate 與 locator 都會卡住，所以由原頁自己回報
    let report;
    const reported = new Promise((resolve) => { report = resolve; });
    await page.exposeFunction('__reportShell', (snapshot) => {
      if (snapshot.path === '/adminPage/basic') report(snapshot);
    });
    // 每個文件一開始就裝上：記下外框位置出現過的失敗訊息文字；
    // 外框資料請求的回應結束、畫面再更新一輪後回報當下狀態
    await page.addInitScript(() => {
      const failures = [];
      new MutationObserver(() => {
        const failed = document.querySelector('#adminShellApp [data-load-failed]');
        if (failed) failures.push(failed.textContent);
      }).observe(document, { childList: true, subtree: true });
      new PerformanceObserver((list) => {
        if (!list.getEntries().some((entry) => new URL(entry.name).pathname === '/adminPage/shell/bootstrap')) return;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const root = document.getElementById('adminShellApp');
          window.__reportShell({
            path: location.pathname,
            failures,
            hidden: root.hidden,
            shellFailed: root.dataset.shellFailed ?? null,
            adminShell: document.body.dataset.adminShell ?? null,
          });
        }));
      }).observe({ type: 'resource' });
    });
    await login(page);
    await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);

    // 扣住主框架往登入頁的文件導覽，斷言要在還活著的原頁上做
    const held = [];
    let releaseNavigation = false;
    await page.route('**/adminPage/login', async (route) => {
      const request = route.request();
      if (!releaseNavigation && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        held.push(route);
        return;
      }
      await route.continue();
    });
    // 伺服器每個回應都會重設 SOLONID；頁面自己的請求還在途中就清 cookie，它們的回應會把登入寫回來
    const inflight = new Set();
    page.on('request', (request) => inflight.add(request));
    page.on('requestfinished', (request) => inflight.delete(request));
    page.on('requestfailed', (request) => inflight.delete(request));
    let intercepted = 0;
    let bootstrapRequest = null;
    await page.route(BOOTSTRAP, async (route) => {
      intercepted += 1;
      bootstrapRequest = route.request();
      await expect(page.locator('#app table').first()).toBeVisible();
      await expect.poll(() => [...inflight].filter((r) => r !== bootstrapRequest).length).toBe(0);
      await context.clearCookies();
      await route.continue();
    });
    const redirected = page.waitForEvent('requestfinished', (request) => {
      const from = request.redirectedFrom();
      return from !== null && from === bootstrapRequest;
    });

    await page.goto('/adminPage/basic', { waitUntil: 'commit' });
    const finished = await redirected;
    expect(pathOf(finished.url())).toBe('/adminPage/login');
    expect(intercepted).toBe(1);

    const snapshot = await reported;
    expect(snapshot.failures).toEqual([]);
    expect(snapshot).toMatchObject({ hidden: true, shellFailed: null, adminShell: null });

    releaseNavigation = true;
    // 後來的導覽會取消先前的，已取消的 route 放行會丟錯，略過
    await Promise.all(held.splice(0).map((route) => route.continue().catch(() => {})));
    await page.waitForURL((url) => url.pathname === '/adminPage/login');
  });
});
