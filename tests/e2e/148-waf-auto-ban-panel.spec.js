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

const SETTINGS = { enabled: false, windowMinutes: 10, threshold: 20, hours: 4, saved: true, available: true };
const LOADED = ok(SETTINGS);
const UNAVAILABLE = ok({ ...SETTINGS, available: false });
const FAILED = { status: 200, contentType: 'application/json', body: JSON.stringify({ success: false, status: '500', msg: 'failed' }) };

/**
 * 只用鍵盤開面板；results 是每次讀取依序的回應，儲存一律失敗。
 * 第一次讀取直接回，之後的讀取與儲存等到 release() 才回，才看得到等待中的焦點。
 */
async function openByKeyboard(page, key, results) {
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  let loads = 0;
  await page.route(`${API}/waf/autoBan`, async (route) => {
    const result = results[loads];
    loads += 1;
    if (loads > 1) await released;
    await route.fulfill(result);
  });
  await page.route(`${API}/waf/autoBanSave*`, async (route) => {
    await released;
    await route.fulfill(FAILED);
  });
  await page.goto('/adminPage/crowdsecGuard#waf');
  const cancelText = (await translator(page))('crowdsecGuardStr.wafCancel');
  const trigger = page.locator('.waf-auto-ban');
  await trigger.focus();
  await page.keyboard.press(key);
  const dialog = page.getByRole('dialog');
  const expectFocusInside = (when) => expect.soft(page.locator('[role="dialog"]:focus-within'), `${when}焦點在視窗裡`).toHaveCount(1);
  await expect(dialog.locator(results[0] === FAILED ? '.waf-auto-ban-retry' : '#waf-auto-ban-threshold')).toBeVisible();
  await expectFocusInside('開啟後');
  return {
    dialog,
    trigger,
    retry: dialog.locator('.waf-auto-ban-retry'),
    saveButton: dialog.locator('.waf-auto-ban-save'),
    // antd 會在兩個中文字之間插空格，比對時忽略
    cancel: dialog.getByRole('button', { name: new RegExp(`^${[...cancelText].join('\\s*')}$`) }),
    release,
    loads: () => loads,
    expectFocusInside,
    /** 用 Tab 走到視窗裡的控制項 */
    async tabTo(target) {
      const focused = () => target.evaluate((el) => el === document.activeElement);
      for (let i = 0; i < 12 && !(await focused()); i += 1) await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
    },
    /** 不先按 Tab，直接按 Esc 就要關掉，焦點回到觸發按鈕 */
    async closeByEscape() {
      await expectFocusInside('按 Esc 前');
      await page.keyboard.press('Escape');
      await expect.soft(dialog, 'Esc 關閉視窗').toBeHidden();
      await expect(trigger, '焦點回到觸發按鈕').toBeFocused();
    },
  };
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

  // 焦點行為 jsdom 觀察不到：按下的按鈕會跟著重試消失、跟著儲存停用，焦點掉到頁面上後 Esc 就關不掉視窗。
  // 焦點與 Esc 用 expect.soft，失敗時兩個都看得到。
  for (const key of ['Enter', 'Space']) {
    test(`retry with ${key} keeps focus when settings load`, async ({ page }) => {
      const panel = await openByKeyboard(page, key, [FAILED, LOADED]);
      await panel.tabTo(panel.retry);
      await page.keyboard.press(key);
      await expect(panel.dialog.getByRole('status')).toBeVisible();
      await panel.expectFocusInside('重試等待中');
      panel.release();
      await expect(panel.dialog.locator('#waf-auto-ban-threshold')).toHaveValue('20');
      await expect.soft(panel.dialog.getByRole('switch'), '焦點在開關').toBeFocused();
      await panel.closeByEscape();
    });

    test(`retry with ${key} keeps focus when it fails again`, async ({ page }) => {
      const panel = await openByKeyboard(page, key, [FAILED, FAILED, LOADED]);
      await panel.tabTo(panel.retry);
      await page.keyboard.press(key);
      await expect(panel.dialog.getByRole('status')).toBeVisible();
      await expect(panel.retry).toHaveCount(0);
      panel.release();
      await expect(panel.retry).toBeVisible();
      await expect.soft(panel.retry, '焦點在新的重試鈕').toBeFocused();
      await panel.closeByEscape();
      expect(panel.loads()).toBe(2);
    });

    test(`retry with ${key} keeps focus when blocking is unavailable`, async ({ page }) => {
      const panel = await openByKeyboard(page, key, [FAILED, UNAVAILABLE]);
      const t = await translator(page);
      await panel.tabTo(panel.retry);
      await page.keyboard.press(key);
      await expect(panel.dialog.getByRole('status')).toBeVisible();
      panel.release();
      await expect(panel.dialog).toContainText(t('crowdsecGuardStr.wafAutoBanUnavailable'));
      await expect(panel.dialog.getByRole('switch')).toBeDisabled();
      await expect(panel.saveButton).toBeDisabled();
      await expect.soft(panel.cancel, '開關與儲存都停用，焦點在取消鈕').toBeFocused();
      await panel.closeByEscape();
    });

    test(`save with ${key} keeps focus when it fails`, async ({ page }) => {
      const panel = await openByKeyboard(page, key, [LOADED]);
      const t = await translator(page);
      await panel.tabTo(panel.saveButton);
      await page.keyboard.press(key);
      await expect(panel.saveButton).toBeDisabled();
      await panel.expectFocusInside('儲存中');
      panel.release();
      await expect(panel.dialog).toContainText(t('crowdsecGuardStr.wafAutoBanSaveError'));
      await expect(panel.saveButton).toBeEnabled();
      await expect.soft(panel.saveButton, '焦點回到儲存鈕').toBeFocused();
      await panel.closeByEscape();
    });
  }

  test('retry result does not take focus from another control', async ({ page }) => {
    const panel = await openByKeyboard(page, 'Enter', [FAILED, LOADED]);
    await panel.tabTo(panel.retry);
    await page.keyboard.press('Enter');
    await expect(panel.dialog.getByRole('status')).toBeVisible();
    await panel.tabTo(panel.cancel);
    panel.release();
    await expect(panel.dialog.locator('#waf-auto-ban-threshold')).toHaveValue('20');
    await expect(panel.cancel).toBeFocused();
    await panel.closeByEscape();
  });

  test('retry result after closing does not take focus', async ({ page }) => {
    const panel = await openByKeyboard(page, 'Enter', [FAILED, LOADED]);
    await panel.tabTo(panel.retry);
    await page.keyboard.press('Enter');
    await expect(panel.dialog.getByRole('status')).toBeVisible();
    await panel.closeByEscape();
    const response = page.waitForResponse(`${API}/waf/autoBan`);
    panel.release();
    await (await response).finished();
    // 結果已寫進關著的視窗，焦點仍在觸發按鈕
    await expect(page.locator('#waf-auto-ban-threshold')).toHaveValue('20');
    await expect(panel.trigger).toBeFocused();
  });
});
