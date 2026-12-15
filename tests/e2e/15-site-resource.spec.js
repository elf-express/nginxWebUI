const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

let messages;
/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function label(key) {
  const text = messages[key];
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}

test.describe('站點資源（合併頁面）', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  });

  test('站點資源頁面可正常載入', async ({ page }) => {
    await page.goto('/adminPage/siteResource');
    await page.waitForSelector('#app .ant-tabs');
    const tab = page.locator('#app .ant-tabs');
    await expect(tab).toBeVisible();
  });

  test('有兩個 Tab：靜態網頁和密碼文件', async ({ page }) => {
    await page.goto('/adminPage/siteResource');
    await page.waitForSelector('#app .ant-tabs');

    const tabs = page.locator('#app .ant-tabs-tab');
    await expect(tabs).toHaveCount(2);
  });

  test('Tab 可正常切換到密碼文件', async ({ page }) => {
    await page.goto('/adminPage/siteResource');
    await page.waitForSelector('#app .ant-tabs');

    // 點擊第二個 tab（密碼文件）
    await page.locator('#app .ant-tabs-tab').nth(1).click();
    await page.waitForTimeout(500);

    // 第二個 tab-item 變為可見
    const secondTab = page.locator('#app .ant-tabs-tabpane').nth(1);
    const isActive = await secondTab.evaluate(el => el.classList.contains('ant-tabs-tabpane-active'));
    expect(isActive).toBe(true);
  });

  test('靜態網頁 Tab 有新增按鈕', async ({ page }) => {
    await page.goto('/adminPage/siteResource');
    await page.waitForSelector('#app .ant-tabs');

    // WWW tab 中應有新增按鈕
    const add = page.locator('#app .ant-tabs-tabpane-active').getByRole('button', { name: label('wwwStr.add'), exact: true });
    await expect(add).toBeVisible();
  });

  test('密碼文件 Tab 有新增按鈕', async ({ page }) => {
    await page.goto('/adminPage/siteResource');
    await page.waitForSelector('#app .ant-tabs');

    await page.locator('#app .ant-tabs-tab').nth(1).click();
    const add = page.locator('#app .ant-tabs-tabpane-active').getByRole('button', { name: label('commonStr.add'), exact: true });
    await expect(add).toBeVisible();
  });

  test('選單中有站點資源連結', async ({ page }) => {
    await page.goto('/adminPage/siteResource');
    // Vue 外框掛載完成、舊版選單已隱藏後再取導覽
    await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
    // 目前可見的主導覽；隱藏的舊版選單不在無障礙樹內，Vue 頁的麵包屑也是 nav，排除
    const nav = page.getByRole('navigation').and(page.locator(':not(.spa-breadcrumb)'));
    await expect(nav).toBeVisible();

    const menuLink = nav.locator('a[href*="/adminPage/siteResource"]');
    await expect(menuLink).toBeVisible();
    await expect(menuLink).toHaveAttribute('href', /\/adminPage\/siteResource$/);
    await menuLink.click();
    await expect(page).toHaveURL(/\/adminPage\/siteResource$/);
    await page.waitForSelector('#app h1');
  });

  test('原 WWW 頁面仍可訪問（向後相容）', async ({ page }) => {
    const response = await page.goto('/adminPage/www');
    expect(response.status()).toBe(200);
  });

  test('原密碼文件頁面仍可訪問（向後相容）', async ({ page }) => {
    const response = await page.goto('/adminPage/password');
    expect(response.status()).toBe(200);
  });

});
