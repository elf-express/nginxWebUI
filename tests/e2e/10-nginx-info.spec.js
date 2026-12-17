const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

test.describe('Nginx 資訊顯示', () => {

  test('Nginx 資訊 API 回傳正確結構', async ({ page, baseURL }) => {
    await login(page);

    const response = await page.request.get(baseURL + '/adminPage/monitor/nginxInfo');
    const data = await response.json();
    expect(data.success).toBe(true);
    // Windows 環境沒有 nginx，modules 為空陣列，version 可能不存在
    expect(data.obj).toHaveProperty('modules');
    expect(data.obj).toHaveProperty('hasGeoIp2');
    expect(Array.isArray(data.obj.modules)).toBe(true);
  });

  test('基本參數頁面可正常載入', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/basic');
    await expect(page.locator('#app').getByText('worker_processes', { exact: true })).toBeVisible();
    await expect(page.locator('#app').getByText('events', { exact: true })).toBeVisible();
  });

  test('啟用配置頁面可正常載入', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/conf');
    const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
    await expect(page.locator('#app h1')).toHaveText(messages['menuStr.conf']);

    const title = await page.title();
    expect(title).toContain('Nginx Web UI');
  });
});
