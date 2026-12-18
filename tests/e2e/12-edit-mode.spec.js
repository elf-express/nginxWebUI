const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

test.describe('啟用配置 - 編輯模式', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.route('**/conf/loadOrg', route => route.fulfill({
      json: { success: true, obj: { conf: 'events {}', fileList: [] } },
    }));
    await page.goto('/adminPage/conf');
    await page.waitForSelector('.generated-main .CodeMirror');
  });

  test('編輯模式按鈕可見，退出按鈕隱藏', async ({ page }) => {
    const editBtn = page.locator('[data-action="edit-mode"]');
    const exitBtn = page.locator('[data-action="exit-edit"]');

    await expect(editBtn).toBeVisible();
    await expect(exitBtn).toBeHidden();
  });

  test('進入編輯模式後顯示橫幅與退出按鈕', async ({ page }) => {
    await page.locator('[data-action="edit-mode"]').click();

    await page.locator('.ant-modal-confirm .ant-btn-primary').click();

    // 橫幅可見
    const banner = page.locator('.edit-mode-banner');
    await expect(banner).toBeVisible();

    // 退出按鈕可見，進入按鈕隱藏
    await expect(page.locator('[data-action="exit-edit"]')).toBeVisible();
    await expect(page.locator('[data-action="edit-mode"]')).toBeHidden();
  });

  test('退出編輯模式後恢復正常', async ({ page }) => {
    // 進入
    await page.locator('[data-action="edit-mode"]').click();
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();

    // 退出
    await page.locator('[data-action="exit-edit"]').click();
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();

    await expect(page.locator('[data-action="edit-mode"]')).toBeVisible();
    await expect(page.locator('.edit-mode-banner')).toBeHidden();
  });

  test('編輯模式中左側編輯器有橙色邊框', async ({ page }) => {
    await page.locator('[data-action="edit-mode"]').click();
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();

    // 左側 CodeMirror 的邊框應為 2px solid #FF5722 (瀏覽器轉為 rgb)
    const cmWrap = page.locator('.generated-main .CodeMirror');
    await expect(cmWrap).toHaveCSS('border-top-width', '2px');
    await expect(cmWrap).toHaveCSS('border-top-color', 'rgb(255, 87, 34)');
  });

});
