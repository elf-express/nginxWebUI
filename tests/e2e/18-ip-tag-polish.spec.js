const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

test.describe('IP 標籤編輯器美化', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  // ─── 獨立頁面 (/adminPage/denyAllow) ───

  test('獨立頁：空狀態有圖示', async ({ page }) => {
    await page.goto('/adminPage/denyAllow');
    await page.waitForSelector('table');

    await page.locator('button', { hasText: /添加|新增|Add/ }).first().click();
    await page.waitForTimeout(500);

    const emptyState = page.locator('.ip-empty-state');
    await expect(emptyState).toBeVisible();
    // 應有 icon
    const icon = emptyState.locator('i.layui-icon');
    await expect(icon).toBeVisible();
  });

  // ─── 合併頁面 (/adminPage/protectionCert) ───

  test('合併頁：pill 標籤樣式正確', async ({ page }) => {
    await page.goto('/adminPage/protectionCert?legacy=1');
    await page.waitForSelector('.layui-tab');

    await page.evaluate(() => { denyAllowNS.add(); });
    await page.waitForTimeout(500);

    await page.locator('#daTagInput').fill('10.0.0.1');
    await page.locator('#daTagInput').press('Enter');
    await page.waitForTimeout(300);

    const tag = page.locator('.ip-tag-valid');
    await expect(tag).toBeVisible();

    // 驗證 pill 樣式 (border-radius: 12px)
    const radius = await tag.evaluate(el => getComputedStyle(el).borderRadius);
    expect(radius).toBe('12px');
  });

});
