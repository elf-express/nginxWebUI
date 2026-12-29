const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

// WAF 事件頁的「自動封鎖」面板與封鎖名單的來源（E-943）。
// 共用測試 server（18080）沒有 CrowdSec 設定，後端由別張 Plan 實作，所以用 page.route 攔截造出回應。

const API = '**/adminPage/crowdsecGuard';
const ok = (obj) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj }) });

/** 頁面實際載入的字典；{0}、{1} 照前端的 t() 只做位置替換 */
async function translator(page) {
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  return (key, ...args) => {
    expect(messages[key], `字典缺 ${key}`).toBeTruthy();
    return messages[key].replace(/\{(\d+)\}/g, (whole, i) => (args[i] === undefined ? whole : String(args[i])));
  };
}

/** 攔住設定的讀寫、開面板；saves 收集每次儲存送出的欄位 */
async function openPanel(page) {
  const saves = [];
  await page.route(`${API}/waf/autoBan`, (route) => route.fulfill(ok({
    enabled: false, windowMinutes: 10, threshold: 20, hours: 4, saved: false, available: true,
  })));
  await page.route(`${API}/waf/autoBanSave*`, (route) => {
    saves.push(Object.fromEntries(new URLSearchParams(route.request().postData() || '')));
    return route.fulfill(ok(null));
  });
  await page.goto('/adminPage/crowdsecGuard#waf');
  await page.locator('.waf-auto-ban').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('#waf-auto-ban-threshold')).toHaveValue('20');
  return { dialog, saves };
}

test.describe('WAF 自動封鎖面板', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('saves settings and shows the rule', async ({ page }) => {
    const { dialog, saves } = await openPanel(page);
    const t = await translator(page);
    await expect(dialog).toContainText(t('crowdsecGuardStr.wafAutoBanOff'));
    await expect(dialog).toContainText(t('crowdsecGuardStr.wafAutoBanDefaults'));
    await expect(dialog).toContainText(t('crowdsecGuardStr.wafAutoBanAllowlist'));

    await dialog.getByRole('switch', { name: t('crowdsecGuardStr.wafAutoBanEnable') }).click();
    await dialog.getByLabel(t('crowdsecGuardStr.wafAutoBanThreshold')).fill('30');
    await expect(dialog).toContainText(t('crowdsecGuardStr.wafAutoBanOnRule', 4, 30, 10));
    await dialog.locator('.waf-auto-ban-save').click();

    await expect(page.locator('.ant-message')).toContainText(t('crowdsecGuardStr.wafAutoBanSaved'));
    await expect(dialog).toBeHidden();
    expect(saves).toEqual([{ enabled: 'true', windowMinutes: '10', threshold: '30', hours: '4' }]);
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
  });

  test('rejects zero after blur', async ({ page }) => {
    const { dialog, saves } = await openPanel(page);
    const t = await translator(page);
    const threshold = dialog.locator('#waf-auto-ban-threshold');
    await threshold.fill('0');
    await threshold.press('Tab');
    await expect(threshold).toHaveValue('0');
    await dialog.locator('.waf-auto-ban-save').click();
    const error = dialog.locator('#waf-auto-ban-threshold-error');
    await expect(error).toHaveText(t('crowdsecGuardStr.wafPositiveInteger'));
    await expect(error).toHaveAttribute('role', 'alert');
    expect(saves).toHaveLength(0);

    await threshold.fill('30');
    await expect(error).toHaveCount(0);
    await dialog.locator('.waf-auto-ban-save').click();
    await expect(dialog).toBeHidden();
    expect(saves).toHaveLength(1);
    expect(saves[0].threshold).toBe('30');
  });

  test('ban list shows automatic block source', async ({ page }) => {
    const scenarios = ['nginxwebui:waf-auto-ban', 'nginxwebui:as-ban:123', 'nginxwebui:manual:appsec', 'nginxwebui:manual'];
    await page.route(`${API}/bans**`, (route) => route.fulfill(ok({
      records: scenarios.map((scenario, i) => ({
        id: i + 1, type: 'ban', scope: 'Ip', value: `198.51.100.${i + 1}`, origin: 'cscli', scenario, duration: '4h', country: null,
      })),
      count: scenarios.length,
      createdAvailable: false,
    })));
    await page.goto('/adminPage/crowdsecGuard#bans');
    const t = await translator(page);
    const rows = page.locator('.bans tbody tr.ant-table-row');
    await expect(rows).toHaveCount(4);
    const expected = ['wafAutoBanSource', 'sourceAsn', 'sourceWaf', 'sourceManual'].map((key) => t(`crowdsecGuardStr.${key}`));
    for (const [i, source] of expected.entries()) {
      await expect(rows.nth(i).locator('td').nth(2)).toHaveText(source);
    }
  });
});
