const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

// TLSv1 / TLSv1.1 已於 2026-06-30 移除(IETF RFC 8996 deprecated),
// server add-proxy modal 只保留 TLSv1.2 / TLSv1.3,且預設勾選。
test.describe('TLS 版本預設值', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/server');
    await page.locator('[data-action=add-server]').click();
    await page.locator('.ant-select:has(#server-ssl) .ant-select-selector').click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').nth(1).click();
    await expect(page.getByRole('checkbox', { name: 'TLSv1.2', exact: true })).toBeVisible();
  });

  test('TLSv1 和 TLSv1.1 已移除（IETF RFC 8996）', async ({ page }) => {
    // 精確名稱 匹配:'TLSv1' / 'TLSv1.1' 不會誤中 'TLSv1.2'
    await expect(page.getByRole('checkbox', { name: 'TLSv1', exact: true })).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: 'TLSv1.1', exact: true })).toHaveCount(0);
  });

  test('TLSv1.2 和 TLSv1.3 存在且預設勾選', async ({ page }) => {
    const tlsv12 = page.getByRole('checkbox', { name: 'TLSv1.2', exact: true });
    const tlsv13 = page.getByRole('checkbox', { name: 'TLSv1.3', exact: true });
    await expect(tlsv12).toHaveCount(1);
    await expect(tlsv13).toHaveCount(1);
    await expect(tlsv12).toBeChecked();
    await expect(tlsv13).toBeChecked();
  });

});
