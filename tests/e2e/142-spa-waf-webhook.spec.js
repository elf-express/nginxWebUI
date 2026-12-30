const { test, expect } = require('@playwright/test');
const { csrfPost, login } = require('./helpers');

// 「CrowdSec 防護」WAF 事件分頁的 Webhook 通知對話框（E-936）：載入、行內提醒、儲存、測試傳送與非超管。
// 三個端點都用 page.route 替身：這裡只驗畫面與送出的參數，真實的收件、權限與儲存由後端測試驗。

const URL_OK = 'https://hooks.example.test/waf';
const SAVED = { enabled: true, url: URL_OK, windowMinutes: 10, threshold: 25 };
const urlOfLength = (n) => `${URL_OK}/`.padEnd(n, 'a');

const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const ok = (obj) => json({ success: true, obj });
const fail = (status) => json({ success: false, status, msg: 'stub failure' });

/** antd 會在兩個中文字的按鈕文字間插入空白 */
const label = (text) => new RegExp(`^${[...text].join('\\s*')}$`);

/** 可以晚一點才放行的回應 */
function held(response) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  return { response: gate.then(() => response), release };
}

/** 三個端點的替身：回應可隨時換，calls 記下每個請求的參數 */
async function stubWebhook(page, settings = SAVED) {
  const server = { settings: ok(settings), save: ok(), test: ok({ ok: true }), calls: { settings: 0, save: [], test: [] } };
  await page.route('**/adminPage/crowdsecGuard/wafWebhook/settings*', async (route) => {
    server.calls.settings += 1;
    await route.fulfill(await server.settings);
  });
  for (const name of ['save', 'test']) {
    await page.route(`**/adminPage/crowdsecGuard/wafWebhook/${name}`, async (route) => {
      expect(route.request().method()).toBe('POST');
      server.calls[name].push(Object.fromEntries(new URLSearchParams(route.request().postData() ?? '')));
      await route.fulfill(await server[name]);
    });
  }
  return server;
}

async function openWafTab(page) {
  await page.route('**/adminPage/crowdsecGuard/waf/status*', (route) =>
    route.fulfill(ok({ configured: true, retentionDays: 30, categories: [] })),
  );
  await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}#waf`);
  await expect(page.locator('#crowdsecGuardApp h2#waf-title')).toBeVisible();
}

/** 頁面實際載入的字典；{0}、{1} 照前端的 t() 只做位置替換 */
async function translator(page) {
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  return (key, ...args) => {
    expect(messages[key], `字典缺 ${key}`).toBeTruthy();
    return messages[key].replace(/\{(\d+)\}/g, (whole, i) => (args[i] === undefined ? whole : String(args[i])));
  };
}

/** 對話框的常用元素 */
function parts(page) {
  const dialog = page.getByRole('dialog');
  return {
    dialog,
    enabled: dialog.locator('#waf-webhook-enabled'),
    url: dialog.locator('#waf-webhook-url'),
    window: dialog.locator('#waf-webhook-window'),
    threshold: dialog.locator('#waf-webhook-threshold'),
    save: dialog.locator('.waf-webhook-save'),
    test: dialog.locator('.waf-webhook-test'),
    result: dialog.locator('.waf-webhook-result'),
    hint: (field) => dialog.locator(`.waf-webhook-${field}-hint`),
  };
}

const openDialog = (page) => page.locator('#crowdsecGuardApp .waf-webhook-open').click();

async function closeDialog(page) {
  await parts(page).dialog.locator('.waf-webhook-cancel').click();
  await expect(parts(page).dialog).toBeHidden();
}

/** 關掉再開：重讀設定，三欄與提醒都回到剛載入的樣子 */
async function reopen(page, server) {
  const before = server.calls.settings;
  await closeDialog(page);
  await openDialog(page);
  await expect(parts(page).url).toBeVisible();
  expect(server.calls.settings).toBe(before + 1);
}

async function fillAndLeave(field, value) {
  await field.fill(value);
  await field.blur();
}

async function expectForm(d, { enabled = true, url = URL_OK, window = '10', threshold = '25' } = {}) {
  await expect(d.enabled).toHaveAttribute('aria-checked', String(enabled));
  await expect(d.url).toHaveValue(url);
  await expect(d.window).toHaveValue(window);
  await expect(d.threshold).toHaveValue(threshold);
}

async function expectButtons(d, { save, test: send }) {
  await expect(d.save).toBeEnabled({ enabled: save });
  await expect(d.test).toBeEnabled({ enabled: send });
}

/**
 * 照真人的按法：游標先移到按鈕上，按下與放開之間不再找按鈕；欄位到按下時才失焦。
 * locator.click() 按下和放開太快，提醒不一定來得及出現，所以分開按，中間等 whilePressed。
 */
async function press(page, button, whilePressed) {
  await button.hover();
  const before = await button.boundingBox();
  await page.mouse.down();
  await whilePressed();
  const after = await button.boundingBox();
  await page.mouse.up();
  return { before, after };
}

test.describe('WAF Webhook 通知對話框', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('opens with saved settings', async ({ page }) => {
    const server = await stubWebhook(page);
    await openWafTab(page);
    const t = await translator(page);
    // 瀏覽器時區的 16:10:42，畫面只到分鐘
    const lastFailureAt = await page.evaluate(() => new Date(2026, 11, 29, 16, 10, 42).getTime());
    server.settings = ok({ ...SAVED, lastFailureAt, lastFailure: 'timeout' });
    const d = parts(page);

    await expect(page.locator('.waf-webhook-open')).toHaveText(t('crowdsecGuardStr.wafWebhookSettings'));
    await openDialog(page);
    await expect(page.getByRole('dialog', { name: t('crowdsecGuardStr.wafWebhookSettings') })).toBeVisible();
    await expectForm(d);
    for (const [id, key] of [
      ['enabled', 'wafWebhookEnable'],
      ['url', 'wafWebhookUrl'],
      ['window', 'wafWebhookWindow'],
      ['threshold', 'wafWebhookThreshold'],
    ]) {
      await expect(d.dialog.locator(`label[for="waf-webhook-${id}"]`)).toHaveText(t(`crowdsecGuardStr.${key}`));
    }
    await expect(d.dialog).toContainText(t('crowdsecGuardStr.wafWebhookJson'));
    await expect(d.dialog.locator('.waf-webhook-summary')).toHaveText(t('crowdsecGuardStr.wafWebhookRule', 25, 10));
    const failure = d.dialog.locator('.waf-webhook-failure');
    await expect(failure).toContainText(t('crowdsecGuardStr.wafWebhookLastFailure'));
    await expect(failure).toContainText(
      t('crowdsecGuardStr.wafWebhookFailureAt', '2026-12-29 16:10', t('crowdsecGuardStr.wafWebhookTimeout')),
    );
    await expect(d.save).toHaveText(label(t('crowdsecGuardStr.wafSettingsSave')));
    await expect(d.save).toBeDisabled();
    await expect(d.dialog.locator('a[href^="javascript:"]')).toHaveCount(0);

    server.settings = ok({ enabled: false });
    await reopen(page, server);
    await expectForm(d, { enabled: false, url: '', window: '', threshold: '' });
    await expect(d.dialog.locator('.waf-webhook-summary')).toHaveText(t('crowdsecGuardStr.wafWebhookOff'));
    await expect(failure).toContainText(t('crowdsecGuardStr.wafWebhookNoFailure'));
    await expect(d.save).toBeDisabled();
  });

  test('loading, load error and retry', async ({ page }) => {
    const server = await stubWebhook(page);
    const first = held(fail('500'));
    server.settings = first.response;
    await openWafTab(page);
    const t = await translator(page);
    const d = parts(page);

    await openDialog(page);
    const loading = d.dialog.locator('.waf-webhook-loading');
    await expect(loading).toHaveAttribute('aria-busy', 'true');
    await expect(loading.getByRole('status')).toHaveText(t('crowdsecGuardStr.wafWebhookLoading'));
    await expect(d.url).toHaveCount(0);
    await expect(d.save).toBeDisabled();

    first.release();
    const error = d.dialog.locator('.waf-webhook-load-error');
    await expect(error).toContainText(t('crowdsecGuardStr.wafWebhookLoadError'));
    await expect(error).toHaveAttribute('role', 'alert');
    await expect(loading).toHaveCount(0);
    await expect(d.save).toBeDisabled();

    server.settings = ok(SAVED);
    const retry = d.dialog.locator('.waf-webhook-retry');
    await expect(retry).toHaveText(label(t('commonStr.wafRetry')));
    await retry.click();
    await expectForm(d);
    await expect(error).toHaveCount(0);
    expect(server.calls).toEqual({ settings: 2, save: [], test: [] });
  });

  test('field hints follow the rules table', async ({ page }) => {
    const server = await stubWebhook(page);
    await openWafTab(page);
    const t = await translator(page);
    const d = parts(page);
    const REQUIRED = t('crowdsecGuardStr.wafWebhookUrlRequired');
    const INVALID = t('crowdsecGuardStr.wafWebhookUrlInvalid');
    const POSITIVE = t('crowdsecGuardStr.wafPositiveInteger');
    const range = (max) => t('crowdsecGuardStr.wafWebhookRange', 1, max);
    await openDialog(page);
    await expectForm(d);

    await test.step('情境一：門檻 0 有提醒、不能儲存；改 30 就恢復', async () => {
      await d.threshold.fill('0');
      await expect(d.hint('threshold')).toHaveCount(0);
      await d.threshold.blur();
      await expect(d.hint('threshold')).toHaveText(POSITIVE);
      await expect(d.threshold).toHaveAttribute('aria-invalid', 'true');
      await expect(d.save).toBeDisabled();
      await d.threshold.fill('30');
      await expect(d.hint('threshold')).toHaveCount(0);
      await expect(d.save).toBeEnabled();
    });

    await test.step('情境二：網址清空或格式不對，兩顆按鈕都停用', async () => {
      await reopen(page, server);
      await fillAndLeave(d.url, '');
      await expect(d.hint('url')).toHaveText(REQUIRED);
      await expectButtons(d, { save: false, test: false });
      await fillAndLeave(d.url, 'https://');
      await expect(d.hint('url')).toHaveText(INVALID);
      await expectButtons(d, { save: false, test: false });
    });

    await test.step('情境三：時間窗 1441 超過上限', async () => {
      await reopen(page, server);
      await fillAndLeave(d.window, '1441');
      await expect(d.hint('window')).toHaveText(range(1440));
      await expect(d.save).toBeDisabled();
    });
    expect([server.calls.save, server.calls.test]).toEqual([[], []]);

    // 開關開著、其他兩欄是載入的有效值；sent 是按測試後該欄應帶的值，undefined 表示不帶，null 表示不能按測試
    const cases = [
      ['url', '', REQUIRED, null],
      ['url', '0', INVALID, null],
      ['url', urlOfLength(2049), INVALID, null],
      ['url', urlOfLength(2048), '', urlOfLength(2048)],
      ['window', '', POSITIVE, undefined],
      ['window', '0', POSITIVE, undefined],
      ['window', '1441', range(1440), undefined],
      ['window', '1440.5', POSITIVE, undefined],
      ['window', '1440', '', '1440'],
      ['threshold', '', POSITIVE, undefined],
      ['threshold', '0', POSITIVE, undefined],
      ['threshold', '1000001', range(1000000), undefined],
      ['threshold', '1000000', '', '1000000'],
    ];
    const PARAM = { url: 'url', window: 'windowMinutes', threshold: 'threshold' };
    for (const [field, value, hint, sent] of cases) {
      await test.step(`${field} = ${value.length > 40 ? `${value.length} 字` : JSON.stringify(value)}`, async () => {
        await reopen(page, server);
        await expectForm(d);
        await expect(d.result).toHaveCount(0);
        await fillAndLeave(d[field], value);
        await expect(d.hint(field)).toHaveCount(hint ? 1 : 0);
        if (hint) await expect(d.hint(field)).toHaveText(hint);
        await expectButtons(d, { save: !hint, test: sent !== null });

        const before = server.calls.test.length;
        if (sent !== null) {
          await d.test.click();
          await expect(d.result).toContainText(t('crowdsecGuardStr.wafWebhookTestOk'));
          const params = { url: URL_OK, windowMinutes: '10', threshold: '25', [PARAM[field]]: sent };
          if (sent === undefined) delete params[PARAM[field]];
          expect(server.calls.test.slice(before)).toEqual([params]);
        }
        await expectForm(d, { [field]: value });
        expect(server.calls.test).toHaveLength(before + (sent === null ? 0 : 1));
        expect(server.calls.save).toEqual([]);
      });
    }

    await test.step('關著時空白不提醒，打開開關三欄都提醒', async () => {
      server.settings = ok({ enabled: false });
      await reopen(page, server);
      for (const field of ['url', 'window', 'threshold']) {
        await d[field].focus();
        await d[field].blur();
        await expect(d.hint(field)).toHaveCount(0);
      }
      await d.enabled.click();
      await expect(d.hint('url')).toHaveText(REQUIRED);
      await expect(d.hint('window')).toHaveText(POSITIVE);
      await expect(d.hint('threshold')).toHaveText(POSITIVE);
      await expectButtons(d, { save: false, test: false });
      expect(server.calls.save).toEqual([]);
    });
  });

  test('save states', async ({ page }) => {
    const server = await stubWebhook(page);
    await openWafTab(page);
    const t = await translator(page);
    const d = parts(page);
    await openDialog(page);
    await expectForm(d);
    await expect(d.save).toBeDisabled();

    await fillAndLeave(d.threshold, '30');
    await expectButtons(d, { save: true, test: true });
    const saving = held(ok());
    server.save = saving.response;
    await d.save.click();
    await expect(d.result).toContainText(t('crowdsecGuardStr.wafSaving'));
    await expectButtons(d, { save: false, test: false });
    expect(server.calls.save).toEqual([{ enabled: 'true', url: URL_OK, windowMinutes: '10', threshold: '30' }]);

    server.settings = ok({ ...SAVED, threshold: 30 });
    saving.release();
    await expect(d.result).toContainText(t('crowdsecGuardStr.wafWebhookSaved'));
    await expectForm(d, { threshold: '30' });
    await expectButtons(d, { save: false, test: true });
    expect(server.calls.settings).toBe(2);

    server.save = fail('WAF_WEBHOOK_INVALID');
    await fillAndLeave(d.url, 'https://refused.example.test/');
    await fillAndLeave(d.window, '15');
    await d.save.click();
    await expect(d.result).toContainText(t('crowdsecGuardStr.wafWebhookSaveError'));
    await expectForm(d, { url: 'https://refused.example.test/', window: '15', threshold: '30' });
    await expectButtons(d, { save: true, test: true });
    expect(server.calls.save).toHaveLength(2);
    expect(server.calls.settings).toBe(2);
  });

  test('test send', async ({ page }) => {
    const server = await stubWebhook(page);
    await openWafTab(page);
    const t = await translator(page);
    const d = parts(page);
    const failed = (reason) => t('crowdsecGuardStr.wafWebhookTestError', reason);
    await openDialog(page);
    await expectForm(d);
    await expectButtons(d, { save: false, test: true });

    await test.step('合法雙數字都帶，傳送中停用，成功顯示已送出', async () => {
      const sending = held(ok({ ok: true }));
      server.test = sending.response;
      await d.test.click();
      await expect(d.result).toContainText(t('crowdsecGuardStr.wafWebhookTesting'));
      await expect(d.test).toBeDisabled();
      sending.release();
      await expect(d.result).toContainText(t('crowdsecGuardStr.wafWebhookTestOk'));
      await expect(d.test).toBeEnabled();
      expect(server.calls.test).toEqual([{ url: URL_OK, windowMinutes: '10', threshold: '25' }]);
    });

    for (const [response, key, ...args] of [
      [ok({ ok: false, reason: 'http', httpStatus: 503 }), 'wafWebhookHttpStatus', 503],
      [ok({ ok: false, reason: 'timeout' }), 'wafWebhookTimeout'],
      [ok({ ok: false, reason: 'unreachable' }), 'wafWebhookUnreachable'],
      [ok({ ok: false, reason: 'blocked' }), 'wafWebhookBlockedAddress'],
      [fail('WAF_WEBHOOK_INVALID'), 'wafWebhookUrlInvalid'],
    ]) {
      await test.step(`失敗原因：${key}`, async () => {
        server.test = response;
        await d.test.click();
        await expect(d.result).toContainText(failed(t(`crowdsecGuardStr.${key}`, ...args)));
        await expect(d.test).toBeEnabled();
      });
    }

    await test.step('情境二：不合格的數字不帶，表單不變', async () => {
      server.test = ok({ ok: true });
      server.calls.test.length = 0;
      await fillAndLeave(d.threshold, '0');
      await expectButtons(d, { save: false, test: true });
      await d.test.click();
      await expect(d.result).toContainText(t('crowdsecGuardStr.wafWebhookTestOk'));
      await expectForm(d, { threshold: '0' });

      await fillAndLeave(d.threshold, '');
      await fillAndLeave(d.window, '1441');
      await d.test.click();
      await expect.poll(() => server.calls.test.length).toBe(2);
      await expect(d.test).toBeEnabled();
      expect(server.calls.test).toEqual([{ url: URL_OK, windowMinutes: '10' }, { url: URL_OK }]);
      await expectForm(d, { window: '1441', threshold: '' });
    });

    await test.step('關著、表單沒改也能測試，不會打開開關', async () => {
      server.settings = ok({ enabled: false, url: URL_OK });
      server.calls.test.length = 0;
      await reopen(page, server);
      await expectButtons(d, { save: false, test: true });
      await d.test.click();
      await expect(d.result).toContainText(t('crowdsecGuardStr.wafWebhookTestOk'));
      expect(server.calls.test).toEqual([{ url: URL_OK }]);
      await expectForm(d, { enabled: false, window: '', threshold: '' });
    });
    expect(server.calls.save).toEqual([]);
  });

  test('non super admin', async ({ page }) => {
    const server = await stubWebhook(page);
    server.settings = fail('401');
    await openWafTab(page);
    const t = await translator(page);
    const d = parts(page);

    await openDialog(page);
    await expect(d.dialog.locator('.waf-webhook-unavailable')).toContainText(t('crowdsecGuardStr.wafWebhookUnavailable'));
    for (const control of [d.enabled, d.url, d.window, d.threshold, d.save, d.test]) {
      await expect(control).toBeDisabled();
    }
    await expect(d.dialog.locator('.waf-webhook-retry')).toHaveCount(0);
    expect(server.calls).toEqual({ settings: 1, save: [], test: [] });
  });

  // 英文提醒較長，窄畫面折更多行，多跑一個 360
  for (const [lang, width] of [['en_US', 1440], ['zh_TW', 1440], ['zh', 1440], ['en_US', 360]]) {
    test(`first press works while a wrong field still has focus (${lang}, ${width})`, async ({ page }) => {
      const setLang = async (value) =>
        expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: value } })).json()).success).toBe(true);
      const { lang: original } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
      await setLang(lang);
      try {
        const server = await stubWebhook(page);
        const d = parts(page);

        /** 重新開啟、填錯一欄，焦點留在欄位裡，提醒還沒出現 */
        const openAndFill = async (field, value) => {
          await openDialog(page);
          await expectForm(d);
          await d[field].fill(value);
          await expect(d[field]).toBeFocused();
          await expect(d.hint(field)).toHaveCount(0);
        };

        await page.setViewportSize({ width, height: 900 });
        await openWafTab(page);
        const t = await translator(page);
        const REQUIRED = t('crowdsecGuardStr.wafWebhookUrlRequired');
        const INVALID = t('crowdsecGuardStr.wafWebhookUrlInvalid');
        const POSITIVE = t('crowdsecGuardStr.wafPositiveInteger');
        const range = (max) => t('crowdsecGuardStr.wafWebhookRange', 1, max);

        // sent 是按測試該帶的參數；null 表示網址不合格，測試傳送必須停用
        for (const [field, value, hint, sent] of [
          ['threshold', '0', POSITIVE, { url: URL_OK, windowMinutes: '10' }],
          ['threshold', '1000001', range(1000000), { url: URL_OK, windowMinutes: '10' }],
          ['threshold', '', POSITIVE, { url: URL_OK, windowMinutes: '10' }],
          ['window', '0', POSITIVE, { url: URL_OK, threshold: '25' }],
          ['window', '1440.5', POSITIVE, { url: URL_OK, threshold: '25' }],
          ['window', '1441', range(1440), { url: URL_OK, threshold: '25' }],
          ['window', '', POSITIVE, { url: URL_OK, threshold: '25' }],
          ['url', '', REQUIRED, null],
          ['url', 'https://', INVALID, null],
        ]) {
          await test.step(`${field} = ${JSON.stringify(value)}`, async () => {
            server.calls.test.length = 0;
            const hintShown = () => expect(d.hint(field)).toHaveText(hint);

            await openAndFill(field, value);
            if (sent) {
              const { before, after } = await press(page, d.test, hintShown);
              await expect.poll(() => server.calls.test, '第一下就要送出').toEqual([sent]);
              await expect(d.result).toContainText(t('crowdsecGuardStr.wafWebhookTestOk'));
              expect(after).toEqual(before);
              await expectForm(d, { [field]: value });

              // 只有一欄有提醒時，兩個輸入框仍對齊，提醒也不蓋到下面的說明
              const [windowBox, thresholdBox, hintBox, noteBox] = await Promise.all(
                [d.window, d.threshold, d.hint(field), d.dialog.locator('.waf-webhook-note').first()].map((el) => el.boundingBox()),
              );
              expect(thresholdBox.y).toBeCloseTo(windowBox.y, 0);
              expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(noteBox.y);
            } else {
              await expect(d.test).toBeDisabled();
              await press(page, d.test, () => expect(d.test).toBeDisabled());
              await expect(d.dialog).toBeVisible();
              await expect(d.result).toHaveCount(0);
            }
            await closeDialog(page);

            await openAndFill(field, value);
            const { before, after } = await press(page, d.dialog.locator('.waf-webhook-cancel'), hintShown);
            await expect(d.dialog, '第一下就要關閉').toBeHidden();
            expect(after).toEqual(before);
            expect(server.calls.test).toEqual(sent ? [sent] : []);
            expect(server.calls.save).toEqual([]);
          });
        }
      } finally {
        await setLang(original);
      }
    });
  }

  // 按下後「重試」會消失，「儲存」「測試傳送」會停用；焦點要是掉到 body，對話框就收不到 Esc
  const FOCUS_PRESS = {
    Enter: async (page, button) => {
      await button.focus();
      await page.keyboard.press('Enter');
    },
    Space: async (page, button) => {
      await button.focus();
      await page.keyboard.press('Space');
    },
    mouse: (page, button) => button.click(),
  };
  const RETRY = { button: '.waf-webhook-retry', reply: 'settings', busy: 'wafWebhookLoading' };
  const SAVE = { button: '.waf-webhook-save', reply: 'save', busy: 'wafSaving' };
  const TEST = { button: '.waf-webhook-test', reply: 'test', busy: 'wafWebhookTesting' };
  // done 是有結果後才出現的文字；lands 是焦點該到的控制項，存好後「儲存」沒有內容可存，所以到「取消」
  const FOCUS_CASES = [
    { name: 'retry loads', ...RETRY, response: ok(SAVED), done: 'wafWebhookJson', lands: '#waf-webhook-enabled' },
    { name: 'retry fails again', ...RETRY, response: fail('500'), done: 'wafWebhookLoadError', lands: '.waf-webhook-retry' },
    { name: 'save succeeds', ...SAVE, response: ok(), done: 'wafWebhookSaved', lands: '.waf-webhook-cancel' },
    { name: 'save fails', ...SAVE, response: fail('WAF_WEBHOOK_INVALID'), done: 'wafWebhookSaveError', lands: '.waf-webhook-save' },
    { name: 'test succeeds', ...TEST, response: ok({ ok: true }), done: 'wafWebhookTestOk', lands: '.waf-webhook-test' },
    { name: 'test fails', ...TEST, response: ok({ ok: false, reason: 'timeout' }), done: 'wafWebhookTimeout', lands: '.waf-webhook-test' },
  ];

  /** 開對話框、按下按鈕，停在等待回應的畫面；finish 放行回應並等結果出現 */
  async function pressAndWait(page, way, { button, reply, busy, response, done }) {
    const server = await stubWebhook(page);
    await openWafTab(page);
    const t = await translator(page);
    const d = parts(page);
    if (reply === 'settings') server.settings = fail('500');
    await openDialog(page);
    // Modal 開啟動畫結束、接手焦點時才記住關閉後要還焦給誰；太早按，它就記不到入口按鈕
    await expect.poll(() => d.dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    if (reply !== 'settings') await expectForm(d);
    if (reply === 'save') {
      await fillAndLeave(d.threshold, '30');
      server.settings = ok({ ...SAVED, threshold: 30 });
    }
    const waiting = held(response);
    server[reply] = waiting.response;
    await FOCUS_PRESS[way](page, d.dialog.locator(button));
    await expect(d.dialog).toContainText(t(`crowdsecGuardStr.${busy}`));
    const finish = async () => {
      waiting.release();
      await expect(d.dialog).toContainText(t(`crowdsecGuardStr.${done}`));
      await expect(d.dialog).not.toContainText(t(`crowdsecGuardStr.${busy}`));
    };
    return { d, finish };
  }

  /** 不先按 Tab，直接按 Esc 就要關閉，焦點回到開啟對話框的按鈕 */
  async function expectEscapeCloses(page, d) {
    await page.keyboard.press('Escape');
    await expect(d.dialog, '直接按 Esc 就要關閉').toBeHidden();
    await expect(page.locator('#crowdsecGuardApp .waf-webhook-open')).toBeFocused();
  }

  for (const c of FOCUS_CASES) {
    for (const way of Object.keys(FOCUS_PRESS)) {
      test(`keeps focus in the dialog after ${c.name} (${way})`, async ({ page }) => {
        const { d, finish } = await pressAndWait(page, way, c);
        await finish();
        await expect(d.dialog.locator(c.lands)).toBeFocused();
        await expectEscapeCloses(page, d);
      });
    }
  }

  for (const [c, moveTo] of [[FOCUS_CASES[0], '.waf-webhook-cancel'], [FOCUS_CASES[3], '#waf-webhook-url'], [FOCUS_CASES[5], '#waf-webhook-url']]) {
    test(`leaves focus where the user moved it while waiting (${c.name})`, async ({ page }) => {
      const { d, finish } = await pressAndWait(page, 'Enter', c);
      await d.dialog.locator(moveTo).focus();
      await finish();
      await expect(d.dialog.locator(moveTo)).toBeFocused();
      await expectEscapeCloses(page, d);
    });
  }
});
