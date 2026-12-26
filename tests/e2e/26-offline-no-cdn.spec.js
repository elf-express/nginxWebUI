const { test, expect } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, login } = require('./helpers');

// 離線守門:主要頁面「載入時」都不應對外網 CDN(esm.sh / jsdelivr / unpkg / cdnjs)發請求。
// 背景:此 fork 常跑離線/內網部署。曾有「模板選取器」「SpecSnap Inspector」從 esm.sh
// 載 Vue,離線即失效。此測試守「頁面載入即打 CDN」的回歸;「lazy 觸發才打」(如點開
// 選取器)由 24-template-picker-offline 守(實際點開 picker + 封鎖 esm.sh)。
//
// 登入只做一次(beforeAll),連續巡覽主要頁面後一次斷言。
test.describe.serial('離線守門:前端不依賴外網 CDN', () => {
  let context;
  let page;
  let loadingSpa;
  const cdnHits = [];
  const externalOrigins = [];
  const appOrigin = new URL(BASE_URL).origin;
  const CDN = /esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/;

  function externalHttpOrigin(url) {
    const { protocol, origin } = new URL(url);
    return (protocol === 'http:' || protocol === 'https:') && origin !== appOrigin ? origin : null;
  }

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
    // request 事件也會記到下方擋掉的 CDN 請求。
    page.on('request', (req) => {
      if (CDN.test(req.url())) {
        cdnHits.push(req.url());
      }
      const origin = externalHttpOrigin(req.url());
      if (loadingSpa && origin) externalOrigins.push(`${loadingSpa} → ${origin}`);
    });
    await context.route('**/*', route => externalHttpOrigin(route.request().url()) ? route.abort() : route.continue());
    await login(page); // 只登入這一次
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('主要頁面載入皆不請求外網 CDN', async () => {
    // Vue 版頁面要等內容掛載完才算載入完，新遷移的頁面加進這裡
    const SPA_PAGES = ['/adminPage/monitor', '/adminPage/basic', '/adminPage/export', '/adminPage/operateLog', '/adminPage/log', '/adminPage/sso', '/adminPage/admin', '/adminPage/template', '/adminPage/siteResource', '/adminPage/upstream', '/adminPage/stream', '/adminPage/remote', '/adminPage/server', '/adminPage/http', '/adminPage/conf', '/adminPage/protectionCert'];
    const pages = ['/adminPage/monitor?legacy=1', '/adminPage/server?legacy=1', '/adminPage/http?legacy=1', '/adminPage/conf?legacy=1', '/adminPage/protectionCert?legacy=1', ...SPA_PAGES];
    for (const path of pages) {
      loadingSpa = SPA_PAGES.includes(path) ? path : null;
      await page.goto(path);
      await page.waitForLoadState('domcontentloaded');
      if (loadingSpa) {
        await expect(page.locator('#app h1')).toBeVisible();
        if (path === '/adminPage/admin') {
          await expect(page.locator('#account-panel').getByRole('cell', { name: TEST_ADMIN, exact: true })).toBeVisible();
          await expect(page.locator('#logoPreview')).toBeVisible();
          await expect(page.locator('#aiTimeout')).toBeEnabled();
        }
        if (path === '/adminPage/protectionCert') {
          // h1 比 pageData 早出現，等分頁內容掛上才算載入完
          await expect(page.locator('#app .geoip-tab')).toBeVisible();
        }
      } else {
        await page.waitForTimeout(600); // 給 module import / 動態載入一點時間觸發
      }
    }
    expect(cdnHits, `不應有任何外網 CDN 請求,實際: ${cdnHits.join(', ')}`).toHaveLength(0);
    expect(externalOrigins, `Vue 頁面不應請求外部來源,實際: ${externalOrigins.join(', ')}`).toHaveLength(0);
  });

  test('login page loads without external requests', async ({ browser }) => {
    const anonymous = await browser.newContext(); // 未登入
    const cdn = [];
    const external = [];
    try {
      anonymous.on('request', (req) => {
        if (CDN.test(req.url())) cdn.push(req.url());
        const origin = externalHttpOrigin(req.url());
        if (origin) external.push(origin);
      });
      await anonymous.route('**/*', route => externalHttpOrigin(route.request().url()) ? route.abort() : route.continue());
      const loginPage = await anonymous.newPage();
      await loginPage.goto('/adminPage/login');
      await expect(loginPage.locator('#app #name')).toBeVisible();
      await loginPage.waitForLoadState('load');
      await loginPage.waitForTimeout(600);
      expect(cdn, `不應有任何外網 CDN 請求,實際: ${cdn.join(', ')}`).toHaveLength(0);
      expect(external, `登入頁不應請求外部來源,實際: ${external.join(', ')}`).toHaveLength(0);
    } finally {
      await anonymous.close();
    }
  });
});
