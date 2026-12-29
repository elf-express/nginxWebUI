const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

// 一般網址下，登入後的每個後台頁都照原路徑請求自己的樣式與入口腳本（E-892）。
// 要真的瀏覽器才看得到模板輸出的網址被解析成什麼；跳脫的細節由 JUnit AdminTemplateEscapeTest 驗證。
// 登入殼與 noServer 殼的入口由 114-spa-login 驗證。用共用實例（18080），不自起 server。

const PAGES = [
  'monitor', 'basic', 'http', 'stream', 'upstream', 'server', 'conf', 'template', 'protectionCert',
  'crowdsecGuard', 'siteResource', 'log', 'operateLog', 'export', 'remote', 'admin', 'sso',
].map((entry) => [`/adminPage/${entry}`, entry]);
// 進入點不查資料庫，id 不必存在
PAGES.push(['/adminPage/log/tail?id=e892', 'logTail']);

test.describe('Admin page assets', () => {
  for (const [url, entry] of PAGES) {
    test(`requests its own stylesheet and entry: ${entry}`, async ({ page }) => {
      await login(page);

      const isPath = (requested, pathname) => new URL(requested).pathname === pathname;
      const [stylesheet, script] = await Promise.all([
        page.waitForRequest((request) => isPath(request.url(), `/js/spa/${entry}.css`), { timeout: 15000 }),
        page.waitForResponse((response) => isPath(response.url(), `/js/spa/${entry}.js`), { timeout: 15000 }),
        page.goto(url),
      ]);

      const origin = new URL(page.url()).origin;
      expect(new URL(stylesheet.url()).origin).toBe(origin);
      expect(new URL(script.url()).origin).toBe(origin);
      expect(script.status()).toBe(200);
    });
  }
});
