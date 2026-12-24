const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

/**
 * ASN 名錄同步的狀態顯示（防護與憑證 → ASN 封鎖）。
 * 不連 GitHub：真的端點只驗 syncStatus 的形狀，同步過程用 page.route 模擬。
 *
 * Vue 版：狀態列是 role="status"，同步鈕以 i18n 文字定位，名錄是表頭含 Handle 的表格。
 */
test.describe('ASN catalog sync status', () => {

  async function openAsnTab(page) {
    const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
    await page.goto('/adminPage/protectionCert#asn');
    const pane = page.locator('#app [role="tabpanel"]').filter({ visible: true });
    const status = pane.getByRole('status');
    await expect(status).toHaveCount(1);
    return {
      status,
      btn: pane.getByRole('button', { name: messages['asnStr.syncMeta'], exact: true }),
      catalog: pane.locator('table').filter({ has: page.locator('th').getByText(messages['asnStr.handle'], { exact: true }) }),
    };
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
    const { status, btn, catalog } = await openAsnTab(page);
    await expect(status).not.toHaveText('');
    const hint = (await status.textContent()).trim();
    // 空表格顯示同一句說明，而不是只有 "--"
    await expect(catalog).toContainText(hint);
    await expect(btn).toBeEnabled();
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

    const { status, btn, catalog } = await openAsnTab(page);
    await expect(status).not.toHaveText('');
    await btn.click();

    // 同步中：顯示已寫入筆數，按鈕不可再按
    await expect(status).toContainText('2500');
    await expect(btn).toBeDisabled();

    // 結束：顯示總筆數、按鈕恢復、名錄自動重新載入
    await expect(status).toContainText('126421', { timeout: 15000 });
    await expect(btn).toBeEnabled();
    await expect(catalog).toContainText('EXAMPLE-NET');
  });

  test('a failed sync shows the error', async ({ page }) => {
    await login(page);
    await page.route('**/adminPage/asn/syncStatus', (route) =>
      route.fulfill(json({ syncing: false, processed: 0, total: 0, lastSyncAt: null, lastSyncError: 'HTTP 503' })));
    const { status, btn } = await openAsnTab(page);
    await expect(status).toContainText('HTTP 503');
    await expect(btn).toBeEnabled();
  });

});
