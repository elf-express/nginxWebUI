const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

/**
 * ASN 名錄同步的狀態顯示（防護與憑證 → ASN 封鎖）。
 * 不連 GitHub：真的端點只驗 syncStatus 的形狀，同步過程用 page.route 模擬。
 *
 * Selectors: #btnAsnSyncMeta | #asnSyncStatus | #asnCatalogBody
 */
test.describe('ASN catalog sync status', () => {

  async function openAsnTab(page) {
    await page.goto('/adminPage/protectionCert');
    await page.waitForSelector('.layui-tab');
    await page.locator('.layui-tab-title li', { hasText: /ASN/ }).click();
    await page.waitForSelector('#asnTabContent', { state: 'visible' });
  }

  const json = (obj) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, obj }) });

  test('syncStatus endpoint reports an unsynced catalog', async ({ page }) => {
    await login(page);
    const res = await csrfPost(page, '/adminPage/asn/syncStatus');
    const body = await res.json();
    expect(body.success).toBeTruthy();
    expect(body.obj.syncing).toBe(false);
    expect(body.obj.total).toBe(0);
    // 沒同步過：序列化會省略 null 欄位
    expect(body.obj.lastSyncAt == null).toBeTruthy();
    expect(body.obj.lastSyncError).toBe('');
  });

  test('syncStatus is not readable with GET', async ({ page }) => {
    await login(page);
    const res = await page.request.get('/adminPage/asn/syncStatus');
    expect(res.status()).toBe(405);
  });

  test('empty catalog explains that it has not been synced', async ({ page }) => {
    await login(page);
    await openAsnTab(page);
    const status = page.locator('#asnSyncStatus');
    await expect(status).not.toHaveText('');
    const hint = (await status.textContent()).trim();
    // 空表格顯示同一句說明，而不是只有 "--"
    await expect(page.locator('#asnCatalogBody')).toContainText(hint);
    await expect(page.locator('#btnAsnSyncMeta')).toBeEnabled();
  });

  test('sync shows progress, then the result and the catalog rows', async ({ page }) => {
    await login(page);
    let started = false;
    let polls = 0;
    await page.route('**/adminPage/asn/syncMeta', (route) => {
      started = true;
      return route.fulfill(json(null));
    });
    await page.route('**/adminPage/asn/syncStatus', (route) => {
      if (!started) {
        return route.fulfill(json({ syncing: false, processed: 0, total: 0, lastSyncAt: null, lastSyncError: '' }));
      }
      polls++;
      if (polls <= 2) {
        return route.fulfill(json({ syncing: true, processed: 2500, total: 0, lastSyncAt: null, lastSyncError: '' }));
      }
      return route.fulfill(json({ syncing: false, processed: 126421, total: 126421, lastSyncAt: 1796700000000, lastSyncError: '' }));
    });
    await page.route('**/adminPage/asn/catalog**', (route) => {
      const done = started && polls > 2;
      const records = done
        ? [{ id: '1', asn: '64500', handle: 'EXAMPLE-NET', description: 'Example Hosting', countryCode: 'TW', category: 'hosting' }]
        : [];
      return route.fulfill(json({ curr: 1, limit: 10, count: records.length, records }));
    });

    await openAsnTab(page);
    const status = page.locator('#asnSyncStatus');
    const btn = page.locator('#btnAsnSyncMeta');
    await expect(status).not.toHaveText('');
    await btn.click();

    // 同步中：顯示已寫入筆數，按鈕不可再按
    await expect(status).toContainText('2500');
    await expect(btn).toBeDisabled();

    // 結束：顯示總筆數、按鈕恢復、名錄自動重新載入
    await expect(status).toContainText('126421', { timeout: 15000 });
    await expect(btn).toBeEnabled();
    await expect(page.locator('#asnCatalogBody')).toContainText('EXAMPLE-NET');
  });

  test('a failed sync shows the error', async ({ page }) => {
    await login(page);
    await page.route('**/adminPage/asn/syncStatus', (route) =>
      route.fulfill(json({ syncing: false, processed: 0, total: 0, lastSyncAt: null, lastSyncError: 'HTTP 503' })));
    await openAsnTab(page);
    await expect(page.locator('#asnSyncStatus')).toContainText('HTTP 503');
    await expect(page.locator('#btnAsnSyncMeta')).toBeEnabled();
  });

});
