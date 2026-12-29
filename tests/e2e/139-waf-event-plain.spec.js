const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

// 「CrowdSec 防護」WAF 事件分頁的白話說明、處理提示、錯誤重試與時間格式（E-950）。
// 共用測試 server（18080）沒有 CrowdSec 設定，回應一律用 page.route 固定；
// 展開列、篩選後重試與表格橫向捲動要真的瀏覽器才看得到。
// 語言固定繁中：英文的「查這個 IP」和「查IP」是同一個字，分不出新舊按鈕。

const IP = '203.0.113.50';
const VPATCH = {
  ruleName: 'crowdsecurity/vpatch-CVE-2023-22515', ruleSource: 'vpatch', category: 'vpatch',
  message: 'Atlassian Confluence - Broken Access Control (CVE-2023-22515)', product: 'Atlassian Confluence', cves: ['CVE-2023-22515'],
};
const LFI = { ruleName: '930130', ruleSource: 'crs', category: 'crs-lfi', message: 'Restricted File Access Attempt' };
const SQLI = { ruleName: '942100', ruleSource: 'crs', category: 'crs-sqli', message: 'SQL Injection Attack Detected' };

const ok = (obj) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj }) });
const failed = (msg) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: false, status: '500', msg }) });

async function currentLang(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
}

async function setLang(page, lang) {
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await res.json()).success).toBe(true);
  expect(await currentLang(page)).toBe(lang);
}

/** 瀏覽器時區的 2026-12-28 14:52:37 */
function localTime(page) {
  return page.evaluate(() => new Date(2026, 11, 28, 14, 52, 37).getTime());
}

const event = (id, eventTime, extra) => ({
  id, eventTime, ip: IP, country: 'TW', host: 'shop.e2e.test', method: 'GET', uri: `/${id}`, userAgent: 'e950-e2e',
  ruleSource: 'crs', action: 'block', message: null, rules: [SQLI], ...extra,
});

async function mockGuard(page, time) {
  await page.route('**/adminPage/crowdsecGuard/servers**', (r) => r.fulfill(ok([])));
  await page.route('**/adminPage/crowdsecGuard/blocked**', (r) => r.fulfill(ok({
    rows: [{ ip: IP, host: 'shop.e2e.test', count: 1, lastTime: time, statuses: { 403: 1 }, ambiguous: false, country: 'TW' }],
    hostSupported: true, truncated: false, readable: true, rowsTruncated: false, maxRows: 200,
  })));
  await page.route('**/adminPage/crowdsecGuard/bans**', (r) => r.fulfill(ok({
    records: [{ id: 1, type: 'ban', scope: 'Ip', value: IP, origin: 'cscli', scenario: 'manual', duration: '4h', country: 'TW' }],
    count: 1, createdAvailable: false,
  })));
  await page.route('**/adminPage/crowdsecGuard/waf/status*', (r) => r.fulfill(ok({
    configured: true, retentionDays: 30, categories: ['crs-sqli'], lastSyncAt: time,
  })));
}

/** records 是事件清單，flags 是頁面層級的旗標（hintsKnown、banStatusKnown） */
function mockEvents(page, records, flags = { hintsKnown: true, banStatusKnown: true }) {
  return page.route('**/adminPage/crowdsecGuard/waf/events*', (r) => r.fulfill(ok({ records, count: records.length, ...flags })));
}

// 帶一個每次不同的查詢字串，頁面才會重新載入
async function openTab(page, hash) {
  await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}${hash}`);
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
  return page.locator('#crowdsecGuardApp');
}

/** 頁面實際載入的字典；{0}、{1} 照前端的 t() 只做位置替換 */
async function translator(page) {
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  return (key, ...args) => {
    expect(messages[key], `字典缺 ${key}`).toBeTruthy();
    return messages[key].replace(/\{(\d+)\}/g, (whole, i) => (args[i] === undefined ? whole : String(args[i])));
  };
}

const rowOf = (app, id) => app.locator(`.waf-table tr.ant-table-row[data-row-key="${id}"]`);
const detailOf = (app, id) => app.locator(`.waf-table tr.ant-table-row[data-row-key="${id}"] + tr.ant-table-expanded-row`);
const activePanel = (app) => app.locator('[role="tabpanel"]').filter({ visible: true });

/** 開頁第一個請求失敗、停在錯誤區，回傳重試鈕 */
async function openFailedTab(page, time) {
  let calls = 0;
  await page.route('**/adminPage/crowdsecGuard/waf/events*', (r) => {
    calls += 1;
    return r.fulfill(calls === 1
      ? failed('e950 database is busy')
      : ok({ records: [event('one', time, { hints: ['noAction'] })], count: 1, hintsKnown: true, banStatusKnown: true }));
  });
  const app = await openTab(page, '#waf');
  const retry = app.locator('.waf-error .waf-retry');
  await expect(retry).toBeVisible();
  return { app, retry };
}

/** 外框真的畫在畫面上（同 42 號）：上緣同一小條，有外框和拿掉外框的截圖必須不同 */
async function expectRingPainted(page, root) {
  const shoot = async () => {
    const box = await root.boundingBox();
    // 左右各內縮 20px，只看上緣，不會拍到左右兩邊的外框
    const clip = { x: Math.ceil(box.x) + 20, y: Math.floor(box.y) - 4, width: Math.floor(box.width) - 40, height: 8 };
    return (await page.screenshot({ clip, animations: 'disabled' })).toString('base64');
  };
  // 連續兩張相同才算版面穩定
  let ring = await shoot();
  await expect.poll(async () => {
    const previous = ring;
    ring = await shoot();
    return ring === previous;
  }, { message: '截圖前版面要先穩定' }).toBe(true);

  await root.evaluate((el) => { el.style.outline = 'none'; });
  const plain = await shoot();
  await root.evaluate((el) => { el.style.outline = ''; });
  expect(await shoot(), '還原外框後畫面和原本相同，差異只來自外框').toBe(ring);
  expect(plain === ring, '拿掉外框後畫面沒有變化，外框沒有畫出來').toBe(false);
}

test.describe('WAF 事件頁的白話說明', () => {
  let time;
  let originalLang;

  test.beforeEach(async ({ page }) => {
    originalLang = undefined;
    await login(page);
    originalLang = await currentLang(page);
    await setLang(page, 'zh_TW');
    await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
    time = await localTime(page);
    await mockGuard(page, time);
  });

  // 語系是共用 server 的設定，測試成功或失敗都還原，才不會影響後面的 spec
  test.afterEach(async ({ page }) => {
    if (originalLang) {
      await setLang(page, originalLang);
    }
  });

  test('plain explanation and rule summary', async ({ page }) => {
    await mockEvents(page, [
      event('two', time, { ruleSource: 'vpatch', rules: [VPATCH, LFI] }),
      event('three', time, { rules: [SQLI, LFI, VPATCH] }),
      event('one', time),
      event('none', time, { rules: [] }),
    ]);
    const app = await openTab(page, '#waf');
    const t = await translator(page);
    await expect(app.locator('.waf-table tbody tr.ant-table-row')).toHaveCount(4);

    // 規則欄只列第一條，其餘用數量表示
    await expect(rowOf(app, 'two').locator('.waf-rule')).toHaveText(['vpatch-CVE-2023-22515']);
    await expect(rowOf(app, 'two').locator('.waf-rule-more')).toHaveText(t('crowdsecGuardStr.wafMoreRuleOne'));
    await expect(rowOf(app, 'three').locator('.waf-rule')).toHaveText(['CRS 942100']);
    await expect(rowOf(app, 'three').locator('.waf-rule-more')).toHaveText(t('crowdsecGuardStr.wafMoreRules', 2));
    await expect(rowOf(app, 'one').locator('.waf-rule')).toHaveText(['CRS 942100']);
    await expect(rowOf(app, 'one').locator('.waf-rule-more')).toHaveCount(0);

    // 說明欄照第一條規則的類別
    for (const [id, key] of [['two', 'plainCatVpatch'], ['three', 'plainCatCrsSqli'], ['one', 'plainCatCrsSqli']]) {
      await expect(rowOf(app, id).locator('.waf-explain-name')).toHaveText(t(`crowdsecWafStr.${key}`));
      await expect(rowOf(app, id).locator('.waf-explain-help')).toHaveText(t(`crowdsecWafStr.${key}Help`));
    }
    await expect(rowOf(app, 'none').locator('.waf-rule')).toHaveCount(0);
    // 前面有展開鈕與勾選框，用欄名找規則欄的位置
    const heads = (await app.locator('.waf-table thead th').allInnerTexts()).map((h) => h.trim());
    const rulesColumn = heads.indexOf(t('crowdsecGuardStr.wafRules'));
    expect(rulesColumn, '表格要有規則欄').toBeGreaterThan(0);
    await expect(rowOf(app, 'none').locator('td').nth(rulesColumn)).toHaveText('—');
    await expect(rowOf(app, 'none').locator('.waf-explain-name')).toHaveCount(0);
    await expect(rowOf(app, 'none').locator('.waf-explain-help')).toHaveText(t('crowdsecWafStr.plainNoRule'));

    // 展開後逐條說明，英文原文要點開才看得到
    await rowOf(app, 'two').locator('.ant-table-row-expand-icon').click();
    const rules = detailOf(app, 'two').locator('.waf-detail-rules li');
    await expect(rules).toHaveCount(2);
    await expect(rules.nth(0).locator('.waf-rule-title')).toHaveText(t('crowdsecWafStr.plainTitleWithProduct', VPATCH.product));
    await expect(rules.nth(0).locator('.waf-rule-help')).toHaveText(t('crowdsecWafStr.plainCatVpatchHelp'));
    await expect(rules.nth(0).locator('.waf-rule-text')).toHaveText(
      t('crowdsecWafStr.plainTextWithProductCve', VPATCH.product, VPATCH.cves[0]),
    );
    await expect(rules.nth(1).locator('.waf-rule-title')).toHaveText(
      t('crowdsecWafStr.plainFamilyTitle', t('crowdsecWafStr.plainCatCrsLfi'), LFI.ruleName),
    );
    await expect(rules.nth(1).locator('.waf-rule-help')).toHaveText(t('crowdsecWafStr.plainCatCrsLfiHelp'));
    await expect(rules.nth(1).locator('.waf-rule-text')).toHaveText(t('crowdsecWafStr.plainCatCrsLfiRule'));
    const original = rules.nth(1).locator('details.waf-rule-original');
    await expect(original.locator('dd')).toBeHidden();
    await original.locator('summary').click();
    await expect(original.locator('dd')).toBeVisible();
    await expect(original.locator('dd')).toHaveText(LFI.message);
    await expect(rules.locator('.waf-tune')).toHaveCount(2);
    await expect(app.locator('a[href^="javascript:"]')).toHaveCount(0);
  });

  test('hints and their explanations', async ({ page }) => {
    const cases = [
      { id: 'ban', action: 'block', hints: ['suggestBan', 'falsePositive'], keys: ['wafSuggestBan', 'wafFalsePositive'] },
      { id: 'logged', action: 'log', hints: ['logged', 'alreadyBanned'], keys: ['wafLogged', 'wafAlreadyBanned'] },
      { id: 'noaction', action: 'block', hints: ['noAction'], keys: ['wafNoAction'] },
    ];
    await mockEvents(page, cases.map((c) => event(c.id, time, { action: c.action, hints: c.hints, rules: [VPATCH, SQLI] })));
    const app = await openTab(page, '#waf');
    const t = await translator(page);
    for (const c of cases) {
      const tags = rowOf(app, c.id).locator('.waf-hint');
      await expect(tags).toHaveText(c.keys.map((k) => t(`crowdsecGuardStr.${k}`)));
      for (const [i, code] of c.hints.entries()) {
        await expect(tags.nth(i)).toHaveAttribute('data-hint', code);
      }
      await expect(rowOf(app, c.id).locator('.waf-action')).toHaveAttribute('data-action', c.action);

      await rowOf(app, c.id).locator('.ant-table-row-expand-icon').click();
      const items = detailOf(app, c.id).locator('.waf-detail-hints li');
      await expect(items.locator('.ant-tag')).toHaveText(c.keys.map((k) => t(`crowdsecGuardStr.${k}`)));
      await expect(items.locator('.waf-hint-help')).toHaveText(c.keys.map((k) => t(`crowdsecGuardStr.${k}Hint`)));
    }
    await expect(app.locator('.waf-hint-unknown')).toHaveCount(0);
    await expect(app.locator('.waf-notice-ban-unknown')).toHaveCount(0);
  });

  test('layout: the table scrolls inside itself without widening the page', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockEvents(page, [
      event('ban', time, { hints: ['suggestBan', 'falsePositive'], rules: [VPATCH, SQLI] }),
      event('logged', time, { action: 'log', hints: ['logged', 'alreadyBanned'] }),
    ]);
    const app = await openTab(page, '#waf');
    await rowOf(app, 'ban').locator('.ant-table-row-expand-icon').click();
    await expect(detailOf(app, 'ban').locator('.waf-detail-rules li')).toHaveCount(2);

    const shoot = async (name) => {
      const file = test.info().outputPath(`${name}.png`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: file, fullPage: true });
      await test.info().attach(name, { path: file, contentType: 'image/png' });
    };
    await shoot('waf-events-left');

    // 表格放不下時只在自己裡面橫向捲動，不撐寬頁面
    const scrolled = await app.locator('.waf-table .ant-table-content').evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
      return el.scrollLeft;
    });
    expect(scrolled).toBeGreaterThan(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await shoot('waf-events-right');
  });

  test('unknown hints and blocklist notice', async ({ page }) => {
    // 舊版回應的形狀：沒有 hints 與 hintsKnown 欄位
    await mockEvents(page, [event('block', time), event('log', time, { action: 'log' })], { banStatusKnown: false });
    const app = await openTab(page, '#waf');
    const t = await translator(page);
    const notice = app.locator('.waf-notice-ban-unknown');
    await expect(notice).toHaveCount(1);
    await expect(notice).toHaveText(t('crowdsecGuardStr.wafBanStatusUnknown'));
    await expect(notice).toHaveAttribute('role', 'status');
    const unknown = t('crowdsecGuardStr.wafHandlingUnknown');
    await expect(app.locator('.waf-hint-unknown')).toHaveText([unknown, unknown]);
    await expect(app.locator('.waf-hint')).toHaveCount(0);
    // 結果欄不受影響
    await expect(rowOf(app, 'block').locator('.waf-action')).toHaveText(t('crowdsecGuardStr.wafActionBlock'));
    await expect(rowOf(app, 'log').locator('.waf-action')).toHaveText(t('crowdsecGuardStr.wafActionLog'));
    await rowOf(app, 'block').locator('.ant-table-row-expand-icon').click();
    await expect(detailOf(app, 'block').locator('.waf-detail-hint-unknown')).toHaveText(unknown);
  });

  test('error then retry with the same filters', async ({ page }) => {
    const reason = 'e950 database is busy';
    const requests = [];
    // 依序是開頁、選類別、重試；只有第 2 個請求失敗
    await page.route('**/adminPage/crowdsecGuard/waf/events*', (r) => {
      requests.push(new URL(r.request().url()).search);
      return r.fulfill(requests.length === 2
        ? failed(reason)
        : ok({ records: [event('one', time, { hints: ['noAction'] })], count: 1, hintsKnown: true, banStatusKnown: true }));
    });
    const app = await openTab(page, '#waf');
    const t = await translator(page);
    await expect(rowOf(app, 'one')).toBeVisible();

    await app.locator('.waf-category').click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: t('crowdsecGuardStr.wafCat_crs_sqli') }).click();
    const error = app.locator('.waf-error');
    await expect(error).toContainText(t('crowdsecGuardStr.wafListError'));
    await expect(error).toContainText(reason);
    await expect(error).toHaveAttribute('role', 'alert');
    await expect(app.locator('.waf-table')).toHaveCount(0);

    await error.locator('.waf-retry').click();
    await expect(rowOf(app, 'one')).toBeVisible();
    await expect(error).toHaveCount(0);
    await expect(app.locator('.waf-live')).toHaveText(t('crowdsecGuardStr.wafListRecovered'));
    // 重試鈕已消失，焦點要留在分頁面板，不能掉到 body
    await expect(activePanel(app)).toBeFocused();
    expect(requests).toHaveLength(3);
    expect(new URLSearchParams(requests[2]).get('category')).toBe('crs-sqli');
    expect(requests[2]).toBe(requests[1]);
  });

  for (const key of ['Enter', 'Space']) {
    test(`keeps a visible focus ring after retrying with ${key}`, async ({ page }) => {
      const { app, retry } = await openFailedTab(page, time);
      // 用 Tab 移到重試鈕，瀏覽器才會當成鍵盤操作
      await retry.focus();
      await page.keyboard.press('Shift+Tab');
      await expect(retry).not.toBeFocused();
      await page.keyboard.press('Tab');
      await expect(retry).toBeFocused();
      await page.keyboard.press(key);

      await expect(rowOf(app, 'one')).toBeVisible();
      await expect(activePanel(app)).toBeFocused();
      const root = app.locator('section.waf');
      await expect(root, '鍵盤重試後要有焦點外框').not.toHaveCSS('outline-style', 'none');
      expect(await root.evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth)), '焦點外框的寬度').toBeGreaterThan(0);
      await expectRingPainted(page, root);
    });
  }

  test('hides the focus ring when retrying with the mouse', async ({ page }) => {
    const { app, retry } = await openFailedTab(page, time);
    await retry.click();
    await expect(rowOf(app, 'one')).toBeVisible();
    await expect(activePanel(app)).toBeFocused();
    await expect(app.locator('section.waf'), '滑鼠重試後不顯示焦點外框').toHaveCSS('outline-style', 'none');
  });

  test('lookup button and minute time', async ({ page }) => {
    await mockEvents(page, [event('one', time, { hints: ['noAction'] })]);
    const t = await translator(page);
    expect(t('crowdsecGuardStr.lookupThis')).not.toBe(t('crowdsecGuardStr.wafLookupIp'));

    await test.step('不變：最近被擋下的 IP 仍是「查這個 IP」', async () => {
      const app = await openTab(page, '');
      await expect(app.locator('.blocked-lookup')).toHaveText([t('crowdsecGuardStr.lookupThis')]);
    });
    await test.step('不變：封鎖名單仍是「查這個 IP」', async () => {
      const app = await openTab(page, '#bans');
      await expect(app.locator('.bans-lookup')).toHaveText([t('crowdsecGuardStr.lookupThis')]);
    });
    const app = await openTab(page, '#waf');
    await test.step('不變：上次同步顯示到秒', async () => {
      await expect(app.locator('.waf-last-sync')).toHaveText(t('crowdsecGuardStr.wafLastSync', '2026-12-28 14:52:37'));
    });
    await test.step('新：事件時間只到分鐘', async () => {
      await expect(rowOf(app, 'one').locator('.waf-time')).toHaveText('2026-12-28 14:52');
    });
    await test.step('新：事件列的按鈕是「查IP」，讀屏名稱帶 IP', async () => {
      const button = rowOf(app, 'one').locator('.waf-lookup');
      await expect(button).toHaveText(t('crowdsecGuardStr.wafLookupIp'));
      await expect(button).toHaveAccessibleName(`${t('crowdsecGuardStr.wafLookupIp')} ${IP}`);
      await button.click();
      await expect.poll(() => new URL(page.url()).hash).toBe(`#ip=${IP}`);
    });
  });
});
