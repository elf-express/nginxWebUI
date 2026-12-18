const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

test.describe('啟用配置 - 測試連線', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.route('**/conf/loadOrg', route => route.fulfill({
      json: { success: true, obj: { conf: 'events {}', fileList: [] } },
    }));
    await page.goto('/adminPage/conf');
    await page.waitForSelector('.generated-main .CodeMirror');
  });

  test('測試連線按鈕存在', async ({ page }) => {
    const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
    const button = page.locator('[data-action="test-conn"]');
    await expect(button).toBeVisible();
    await expect(button).toHaveText(messages['confStr.testConn']);
  });

  test('空結果顯示提示訊息', async ({ page }) => {
    const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
    await page.route('**/conf/testConnectivity', route => route.fulfill({ json: { success: true, obj: [] } }));
    await page.locator('[data-action="test-conn"]').click();
    await expect(page.locator('.ant-message')).toContainText(messages['confStr.testConnNoTarget']);
  });

  test('結果表格正確渲染 OK 和 FAIL', async ({ page }) => {
    await page.route('**/conf/testConnectivity', route => route.fulfill({
      json: { success: true, obj: [
        { server: 'example.com :443', location: '/', destination: '10.10.10.1:8080', status: 'OK' },
        { server: 'test.com :80', location: '/api', destination: '192.168.1.1:3000', status: 'FAIL' }
      ] },
    }));
    await page.locator('[data-action="test-conn"]').click();

    const layerContent = page.locator('.ant-modal');
    await expect(layerContent).toBeVisible();

    await expect(layerContent.locator('text=10.10.10.1:8080')).toBeVisible();
    // 限定 <td>,避開摘要 <span>1 OK / 1 FAIL</span> (不在 <td> 內) 的 strict-mode 衝突。
    // td 內容是「✓ OK」(含勾號),用 has-text substring 即可,不能用 ^OK$ 嚴格 match。
    await expect(layerContent.locator('td:has-text("OK")')).toBeVisible();

    await expect(layerContent.locator('text=192.168.1.1:3000')).toBeVisible();
    await expect(layerContent.locator('td:has-text("FAIL")')).toBeVisible();
  });

});
