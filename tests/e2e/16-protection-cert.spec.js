const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

/** 開預設網址（Vue 版），等標題與分頁元件出現 */
async function openPage(page) {
  await page.goto('/adminPage/protectionCert');
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.protectionCert']);
  await expect(page.locator('#app .ant-tabs')).toBeVisible();
}

test.describe('防護與證書（合併頁面）', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('防護與證書頁面可正常載入', async ({ page }) => {
    await openPage(page);
  });

  test('有六個 Tab：IP資料庫、黑名單、白名單、國家、ASN、證書（CrowdSec 已搬到獨立頁面）', async ({ page }) => {
    await openPage(page);

    await expect(page.locator('#app [role="tab"]')).toHaveCount(6);
  });

  test('Tab 可切換到國家存取控制（#geo）', async ({ page }) => {
    await openPage(page);

    // 國家存取控制是第 4 個 tab（index 3）
    const tab = page.locator('#app [role="tab"]').nth(3);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/#geo$/);

    const panel = page.locator('#app [role="tabpanel"]').filter({ visible: true });
    await expect(panel).toHaveCount(1);
    await expect(panel.locator('.geo-tab')).toBeVisible();
  });

  test('Tab 可切換到證書管理', async ({ page }) => {
    await openPage(page);

    // 證書是第 6 個 tab（IP資料庫／黑名單／白名單／國家／ASN／證書）→ index 5
    const tab = page.locator('#app [role="tab"]').nth(5);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/#cert$/);

    const panel = page.locator('#app [role="tabpanel"]').filter({ visible: true });
    await expect(panel).toHaveCount(1);
    await expect(panel.locator('.cert-tab')).toBeVisible();
  });

  test('黑白名單 Tab 使用 denyAllowNS 命名空間', async ({ page }) => {
    await page.goto('/adminPage/protectionCert?legacy=1');
    await page.waitForSelector('.layui-tab');

    const content = await page.content();
    expect(content).toContain("denyAllowNS.add('deny')");
    expect(content).toContain("denyAllowNS.add('allow')");
    expect(content).toContain("denyAllowNS.delMany('black')");
  });

  test('選單中有防護與證書連結', async ({ page }) => {
    await page.goto('/adminPage/protectionCert');
    // Vue 外框掛載完成、舊版選單已隱藏後再取導覽
    await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
    // 目前可見的主導覽；隱藏的舊版選單不在無障礙樹內，Vue 頁的麵包屑也是 nav，要排除
    const nav = page.getByRole('navigation').and(page.locator(':not(.spa-breadcrumb)'));
    await expect(nav).toBeVisible();

    const menuLink = nav.locator('a[href*="/adminPage/protectionCert"]');
    await expect(menuLink).toBeVisible();
    await expect(menuLink).toHaveAttribute('href', /\/adminPage\/protectionCert$/);
    await menuLink.click();
    await expect(page).toHaveURL(/\/adminPage\/protectionCert$/);
    await page.waitForSelector('#app h1');
  });

  test('原黑名單頁面仍可訪問（向後相容）', async ({ page }) => {
    const response = await page.goto('/adminPage/denyAllow');
    expect(response.status()).toBe(200);
  });

  test('原證書頁面仍可訪問（向後相容）', async ({ page }) => {
    const response = await page.goto('/adminPage/cert');
    expect(response.status()).toBe(200);
  });

});
