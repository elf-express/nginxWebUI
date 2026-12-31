const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

// WAF 事件頁封鎖與放行 IP（E-942）：從事件列、勾選或貼上開同一個視窗，確認後才送出；CrowdSec 不可用時停用。
//
// 保護的行為：勾選的 IP 去重後帶進輸入框、確認畫面的數量、真正送到後端的表單、部分失敗後只重送失敗的項目、
// 狀態讀取失敗後五個入口停用、視窗關閉後焦點回到觸發的按鈕（按鈕已停用時改到分頁面板）。
// 單元測試驗不到：WafEventsTab 的單元測試用 stub 代替視窗，WafTargetDialog 的單元測試沒有接在事件頁上，
// 兩邊都 mock 掉 api.ts；jsdom 也沒有真實的關閉動畫與焦點。
//
// 共用測試 server（18080）沒有 CrowdSec 設定，targets/* 由別張 Plan 實作，所以用 page.route 攔下並記錄表單。

const API = '**/adminPage/crowdsecGuard';
const IP_A = '198.51.100.24';
const IP_B = '198.51.100.51';
const RETENTION_DAYS = 30;

// 前兩列是同一個 IP；網址各不相同，用來認列
const EVENTS = [
  { id: 'e942-1', eventTime: 1700000000000, ip: IP_A, uri: '/e942-first' },
  { id: 'e942-2', eventTime: 1700000060000, ip: IP_A, uri: '/e942-second' },
  { id: 'e942-3', eventTime: 1700000120000, ip: IP_B, uri: '/e942-third' },
].map((e) => ({
  ...e, country: null, host: 'shop.e2e.test', method: 'GET', userAgent: 'Mozilla/5.0 e942-e2e',
  ruleSource: 'crs', action: 'block', message: null, rules: [],
}));

// 五個入口的 class 與頁面上的數量；列內兩個每列各一個
const ENTRY_CLASSES = [
  ['waf-ban-selected', 1],
  ['waf-allow-selected', 1],
  ['waf-paste', 1],
  ['waf-ban-ip', EVENTS.length],
  ['waf-allow-ip', EVENTS.length],
];

const ok = (obj) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, obj }) });
const status = (configured) => ok({ configured, retentionDays: RETENTION_DAYS, categories: [] });
const form = (route) => Object.fromEntries(new URLSearchParams(route.request().postData() ?? ''));
const done = (value) => ({ value, skipped: false, allowExact: true });

async function setLang(page, lang) {
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await res.json()).success).toBe(true);
}

async function dictionary(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj;
}

/** 頁面實際載入的字典；{0}、{1} 照前端的 t() 只做位置替換 */
async function translator(page) {
  const { messages } = await dictionary(page);
  return (key, ...args) => {
    expect(messages[key], `字典缺 ${key}`).toBeTruthy();
    return messages[key].replace(/\{(\d+)\}/g, (whole, i) => (args[i] === undefined ? whole : String(args[i])));
  };
}

/** 開 WAF 事件分頁；readStatus 每次讀狀態都會呼叫，測試可以中途改變結果或回 Promise 讓回應先卡住 */
async function openWafTab(page, readStatus) {
  await page.route(`${API}/waf/status*`, async (route) => route.fulfill(await readStatus()));
  await page.route(`${API}/waf/events*`, (route) => route.fulfill(ok({ records: EVENTS, count: EVENTS.length })));
  await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}#waf`);
  const app = page.locator('#crowdsecGuardApp');
  await expect(app.locator('h2#waf-title')).toBeVisible();
  await expect(app.locator('.waf-table tbody tr.ant-table-row')).toHaveCount(EVENTS.length);
  // 先用 class 確認五個入口都在，之後才查文案：缺功能時失敗原因是按鈕不存在，不是字典缺 key
  for (const [name] of ENTRY_CLASSES) {
    await expect(app.locator(`.${name}`).first(), `按鈕 ${name} 要存在`).toBeVisible();
  }
  return { app, t: await translator(page) };
}

/** 攔預覽與執行，回傳各自收到的表單；applyResult 依送出的項目決定執行結果 */
async function mockTargets(page, applyResult) {
  const sent = { preview: [], apply: [] };
  await page.route(`${API}/targets/preview`, (route) => {
    const body = form(route);
    sent.preview.push(body);
    const items = body.targets.split('\n').map((value) => ({ value, kind: value.includes('/') ? 'range' : 'ip' }));
    const ranges = items.filter((i) => i.kind === 'range').length;
    return route.fulfill(ok({ items, ips: items.length - ranges, ranges }));
  });
  await page.route(`${API}/targets/apply`, (route) => {
    const body = form(route);
    sent.apply.push(body);
    return route.fulfill(ok(applyResult(body.targets.split('\n'))));
  });
  return sent;
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const eventRow = (app, event) => app.locator('.waf-table tbody tr.ant-table-row').filter({ hasText: event.uri });

/** 按視窗的「取消」並等它關閉；antd 會在兩個中文字之間插空格 */
async function cancelDialog(dialog) {
  await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
  await expect(dialog).toBeHidden();
}

/** 勾選指定的事件；勾選框的名稱要帶該列的 IP 與時間欄文字 */
async function selectEvents(app, t, events) {
  const heads = await app.locator('.waf-table thead th').allInnerTexts();
  const timeColumn = heads.findIndex((h) => h.trim() === t('crowdsecGuardStr.wafTime'));
  expect(timeColumn, '表格要有時間欄').toBeGreaterThanOrEqual(0);
  for (const event of events) {
    const row = eventRow(app, event);
    const time = (await row.locator('td').nth(timeColumn).innerText()).trim();
    const checkbox = row.getByRole('checkbox', { name: t('crowdsecGuardStr.wafSelectEvent', event.ip, time), exact: true });
    await checkbox.check();
    await expect(checkbox).toBeChecked();
  }
}

/** 五個入口的按鈕；列內兩個每列各一個 */
function entries(app, t) {
  return [
    [button(app, t('crowdsecGuardStr.wafBanTargets')), 1],
    [button(app, t('crowdsecGuardStr.wafAllowTargets')), 1],
    [button(app, t('crowdsecGuardStr.wafPasteTargets')), 1],
    [button(app, t('crowdsecGuardStr.wafBanIp')), EVENTS.length],
    [button(app, t('crowdsecGuardStr.wafAllowIp')), EVENTS.length],
  ];
}

async function expectEntries(app, t, state) {
  for (const [buttons, count] of entries(app, t)) {
    await expect(buttons).toHaveCount(count);
    for (let i = 0; i < count; i += 1) {
      if (state === 'enabled') await expect(buttons.nth(i)).toBeEnabled();
      else await expect(buttons.nth(i)).toBeDisabled();
    }
  }
}

/** 視窗開著時背景可能是 aria-hidden，getByRole 找不到，改用 class */
async function expectDisabledBehindDialog(app) {
  for (const [name, count] of ENTRY_CLASSES) {
    const buttons = app.locator(`.${name}`);
    await expect(buttons).toHaveCount(count);
    for (let i = 0; i < count; i += 1) await expect(buttons.nth(i)).toBeDisabled();
  }
}

async function expectUnavailable(app, t) {
  await expectEntries(app, t, 'disabled');
  const notice = app.locator('.waf-actions-unavailable');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('目前無法封鎖或放行 IP，請檢查 CrowdSec 連線');
}

/** 從事件列按「封鎖 IP」，走完確認並送出；回傳該列的按鈕 */
async function banFromRow(page, app, t, event) {
  const rowBan = button(eventRow(app, event), t('crowdsecGuardStr.wafBanIp'));
  await rowBan.click();
  const dialog = page.locator('.waf-target-dialog');
  await expect(dialog.locator('#waf-target-lines')).toHaveValue(event.ip);
  await button(dialog, t('crowdsecGuardStr.wafReviewTargets')).click();
  await button(dialog, t('crowdsecGuardStr.wafConfirmBan')).click();
  return rowBan;
}

/** 勾三列後走到確認畫面，回傳視窗 */
async function reviewSelectedBan(page, app, t) {
  await selectEvents(app, t, EVENTS);
  await expect(app.locator('.waf-selected-count')).toHaveText(t('crowdsecGuardStr.wafSelected', EVENTS.length));
  await button(app, t('crowdsecGuardStr.wafBanTargets')).click();
  const dialog = page.locator('.waf-target-dialog');
  await expect(dialog).toBeVisible();
  // 三筆事件只有兩個 IP
  await expect(dialog.locator('#waf-target-lines')).toHaveValue(`${IP_A}\n${IP_B}`);
  await button(dialog, t('crowdsecGuardStr.wafReviewTargets')).click();
  await expect(dialog.locator('.waf-target-item code')).toHaveText([IP_A, IP_B]);
  await expect(dialog.locator('.waf-target-counts')).toHaveText('受影響的 IP：2 · 受影響的網段：0');
  return dialog;
}

test.describe('WAF 事件頁封鎖與放行 IP', () => {
  let originalLang;

  // 規格的文案是繁中；測試 server 的預設語系是簡中，測完還原
  test.beforeEach(async ({ page }) => {
    originalLang = undefined;
    await login(page);
    originalLang = (await dictionary(page)).lang;
    await setLang(page, 'zh_TW');
  });

  test.afterEach(async ({ page }) => {
    if (originalLang !== undefined) await setLang(page, originalLang);
  });

  test('blocks selected IPs after review', async ({ page }) => {
    const sent = await mockTargets(page, (targets) => ({ done: targets.map(done), failed: [] }));
    const { app, t } = await openWafTab(page, () => status(true));

    // 從列內按鈕開視窗再取消：只帶該列 IP、焦點回同一顆按鈕、什麼都沒送出
    const rowBan = button(eventRow(app, EVENTS[2]), t('crowdsecGuardStr.wafBanIp'));
    await rowBan.click();
    const rowDialog = page.locator('.waf-target-dialog');
    await expect(rowDialog.locator('#waf-target-lines')).toHaveValue(IP_B);
    await expect(rowDialog.locator('.waf-target-action')).toContainText(t('crowdsecGuardStr.wafBanIp'));
    await cancelDialog(rowDialog);
    await expect(rowBan).toBeFocused();
    expect(sent.apply).toEqual([]);

    const dialog = await reviewSelectedBan(page, app, t);
    expect(sent.preview).toEqual([{ action: 'ban', targets: `${IP_A}\n${IP_B}` }]);
    // 確認之前不能送出
    expect(sent.apply).toEqual([]);

    await button(dialog, t('crowdsecGuardStr.wafConfirmBan')).click();
    await expect(page.locator('.ant-message').getByText('已處理 2 個項目', { exact: true })).toBeVisible();
    expect(sent.apply).toEqual([{ action: 'ban', targets: `${IP_A}\n${IP_B}`, duration: '4h', reason: '' }]);

    await expect(dialog).toBeHidden();
    await expect(button(app, t('crowdsecGuardStr.wafBanTargets'))).toBeFocused();
  });

  test('refreshes the handling after blocking', async ({ page }) => {
    await mockTargets(page, (targets) => ({ done: targets.map(done), failed: [] }));
    const { app, t } = await openWafTab(page, () => status(true));
    const banned = eventRow(app, EVENTS[2]).locator('.waf-hint[data-hint="alreadyBanned"]');
    await expect(banned).toHaveCount(0);
    // 後加的 route 先比對：封鎖之後再讀，後端會說這幾個 IP 已經封鎖
    await page.route(`${API}/waf/events*`, (route) => route.fulfill(ok({
      records: EVENTS.map((e) => ({ ...e, hints: ['alreadyBanned'] })), count: EVENTS.length, hintsKnown: true,
    })));

    const rowBan = await banFromRow(page, app, t, EVENTS[2]);
    await expect(banned).toBeVisible();
    await expect(page.locator('.waf-target-dialog')).toBeHidden();
    await expect(rowBan).toBeFocused();
  });

  test('english result counts one target', async ({ page }) => {
    await setLang(page, 'en_US');
    await mockTargets(page, (targets) => ({ done: targets.map(done), failed: [] }));
    const { app, t } = await openWafTab(page, () => status(true));

    await banFromRow(page, app, t, EVENTS[2]);
    await expect(page.locator('.ant-message').getByText('Updated 1 target(s)', { exact: true })).toBeVisible();
  });

  test('shows partial result and retries failed only', async ({ page }) => {
    const reason = 'e942 fixture failure';
    let attempts = 0;
    const sent = await mockTargets(page, (targets) => {
      attempts += 1;
      return attempts === 1
        ? { done: [done(IP_A)], failed: [{ value: IP_B, msg: reason }] }
        : { done: targets.map(done), failed: [] };
    });
    const { app, t } = await openWafTab(page, () => status(true));
    const dialog = await reviewSelectedBan(page, app, t);
    const confirm = button(dialog, t('crowdsecGuardStr.wafConfirmBan'));

    await confirm.click();
    await expect(dialog.locator('.waf-target-alert')).toContainText('已處理 1 個項目，有 1 個項目無法處理');
    // 已成功的不在清單，數量跟著重算
    await expect(dialog.locator('.waf-target-item code')).toHaveText([IP_B]);
    await expect(dialog.locator('.waf-target-item')).toContainText(reason);
    await expect(dialog.locator('.waf-target-counts')).toHaveText('受影響的 IP：1 · 受影響的網段：0');

    await confirm.click();
    await expect(page.locator('.ant-message').getByText('已處理 1 個項目', { exact: true })).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(sent.apply.map((f) => f.targets)).toEqual([`${IP_A}\n${IP_B}`, IP_B]);
  });

  test('disables actions when CrowdSec is not configured', async ({ page }) => {
    const { app, t } = await openWafTab(page, () => status(false));
    // 批次按鈕沒勾選時本來就停用，勾了還停用才是因為 CrowdSec
    await selectEvents(app, t, EVENTS.slice(0, 2));
    await expect(app.locator('.waf-selected-count')).toHaveText('已選取 2 筆事件');
    await expectUnavailable(app, t);
  });

  test('disables actions when status reload fails', async ({ page }) => {
    // 設定後，下一次讀狀態會先卡住，呼叫 release 才回 500
    let held = null;
    const holdStatus = () => {
      const hold = { reached: false };
      hold.response = new Promise((resolve) => { hold.release = () => resolve({ status: 500, body: '' }); });
      return hold;
    };
    const saved = [];
    // 攔下保留天數，不改共用 server 的設定
    await page.route(`${API}/waf/retention`, (route) => {
      saved.push(form(route));
      return route.fulfill(ok(null));
    });
    const { app, t } = await openWafTab(page, () => {
      if (!held) return status(true);
      held.reached = true;
      return held.response;
    });
    await selectEvents(app, t, EVENTS.slice(0, 2));
    await expectEntries(app, t, 'enabled');
    await expect(app.locator('.waf-actions-unavailable')).toHaveCount(0);

    held = holdStatus();
    await button(app, t('crowdsecGuardStr.wafRetentionSave')).click();
    await expect.poll(() => held.reached, { message: '儲存後要重讀狀態' }).toBe(true);

    // 狀態還沒回來、按鈕還可用時開視窗，再讓狀態讀取失敗
    await button(eventRow(app, EVENTS[2]), t('crowdsecGuardStr.wafBanIp')).click();
    const dialog = page.locator('.waf-target-dialog');
    await expect(dialog.locator('#waf-target-lines')).toHaveValue(IP_B);
    held.release();
    await expectDisabledBehindDialog(app);
    await expect(dialog).toBeVisible();

    // 觸發的按鈕已停用，不能聚焦；焦點要留在使用中的分頁面板，不能掉到 body
    await cancelDialog(dialog);
    const panel = app.locator('[role="tabpanel"]').filter({ visible: true });
    await expect(panel.locator('h2#waf-title')).toBeVisible();
    await expect(panel).toBeFocused();

    await expectUnavailable(app, t);
    expect(saved).toEqual([{ days: String(RETENTION_DAYS) }]);
    // 勾選還在，停用不是因為選取被清掉
    await expect(app.locator('.waf-selected-count')).toHaveText('已選取 2 筆事件');
  });
});
