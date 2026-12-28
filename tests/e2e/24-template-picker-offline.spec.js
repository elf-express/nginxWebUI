const { test, expect } = require('@playwright/test');
const { login, BASE_URL } = require('./helpers');

// 驗證:參數模板選取器在離線/內網(封鎖外網 CDN)也能開啟,並列出 seed 的參數模板。
//
// 修復前:選取器從 https://esm.sh CDN 動態 import Vue,離線部署連不到 → 選取器開不起來
// → 使用者無法「呼叫模板 → 選 → 帶入參數」。
// 現在:Vue 已打包進各頁的 js/spa 入口;舊選取器用的 static/lib/vue 隨舊頁移除(E-827)。
//
// 依使用者要求:登入「只做一次」(beforeAll),之後多個檢查共用同一 session。
test.describe.serial('模板選取器離線可用 (本地 Vue, 不靠 esm.sh CDN)', () => {
  let context;
  let page;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
    // 封鎖外網 CDN,模擬離線 / 內網部署。選取器若仍依賴 esm.sh,封鎖後會開不起來。
    await page.route(/esm\.sh|cdn\.jsdelivr\.net|unpkg\.com/, (route) => route.abort());
    await login(page); // 只登入這一次
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('local Vue file is no longer served', async () => {
    const resp = await page.request.get('/lib/vue/vue.esm-browser.prod.js');
    expect(resp.status()).toBe(404);
  });

  test('Vue server params template picker stays offline', async () => {
    const origin = new URL(BASE_URL).origin;
    const external = [];
    await page.route(url => ['http:', 'https:'].includes(url.protocol) && url.origin !== origin, route => {
      external.push(route.request().url());
      return route.abort();
    });
    await page.goto('/adminPage/server');
    await page.locator('[data-action=add-server]').click();
    await page.locator('[data-action=server-params]').click();
    const params = page.locator('[data-dialog=param-list]');
    const messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
    await params.getByRole('button', { name: messages['serverStr.addTemplate'], exact: true }).click();
    const picker = page.locator('.ant-modal:visible:has(.template-picker)');
    await picker.locator('[data-id]').filter({ hasText: 'Proxy Headers' }).click();
    await picker.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(picker).toBeHidden();
    await expect(params.locator('tr.ant-table-row strong')).toContainText('Proxy Headers');
    expect(external).toEqual([]);
  });
});
