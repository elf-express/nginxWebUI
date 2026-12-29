/**
 * E-937：首頁儀表板「WAF 攔截趨勢」自訂區間的瀏覽器驗收。
 * E2E 的獨立 server 沒有 CrowdSec，snapshot、servers、qps、wafTrend 一律以 page.route 攔截並記下參數，只作用在該測試的 page。
 * 真的瀏覽器才驗得到：antd 的單選與下拉、圖表容器的顯示與隱藏、重新整理頁面、三個語系實際畫出的文字。
 * 圖是 canvas，只驗看得見、aria-label 與區間標籤；桶寬與畫進圖的點由後端 JUnit 與前端 Vitest 負責。
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { PROJECT_ROOT, login, closeNginxGuide, csrfPost } = require('./helpers');

const SNAPSHOT = '/adminPage/dashboard/snapshot';
const SERVERS = '/adminPage/dashboard/servers';
const QPS = '/adminPage/dashboard/qps';
const WAF_TREND = '/adminPage/dashboard/wafTrend';
const MESSAGE_FILES = { zh: 'messages.properties', zh_TW: 'messages_zh_TW.properties', en_US: 'messages_en_US.properties' };
const SITE = { id: 'srv-1', name: 'site-a.e2e.test' };

const HOUR = 3600;
const DAY = 86400;
const WEEK = 604800;

// ---- 文案 ----

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function unescapeProperty(text) {
  return text.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (whole, esc) => {
    if (esc[0] === 'u' && esc.length === 5) return String.fromCharCode(parseInt(esc.slice(1), 16));
    return { t: '\t', n: '\n', r: '\r', f: '\f' }[esc] ?? esc;
  });
}

/** 讀 ISO-8859-1 的 properties 檔，處理續行、註解與 \uXXXX 等跳脫 */
function parseProperties(file) {
  const lines = fs.readFileSync(file, 'latin1').split(/\r?\n/);
  const result = {};
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/^[ \t\f]+/, '');
    if (line === '' || line[0] === '#' || line[0] === '!') continue;
    while (/(^|[^\\])(\\\\)*\\$/.test(line) && i + 1 < lines.length) {
      line = line.slice(0, -1) + lines[++i].replace(/^[ \t\f]+/, '');
    }
    let k = 0;
    while (k < line.length && !'=: \t\f'.includes(line[k])) k += line[k] === '\\' ? 2 : 1;
    const key = unescapeProperty(line.slice(0, k));
    let rest = line.slice(k).replace(/^[ \t\f]*/, '');
    if (rest[0] === '=' || rest[0] === ':') rest = rest.slice(1).replace(/^[ \t\f]*/, '');
    result[key] = unescapeProperty(rest);
  }
  return result;
}

/** 目前語系（以後端字典端點為準）與對應 properties 檔的字串；照計畫 3.1 比對磁碟上的語系檔，不拿伺服器回的字典當預期值 */
async function loadMessages(page) {
  const body = await (await page.request.get('/adminPage/i18n')).json();
  const lang = body.obj.lang;
  expect(Object.keys(MESSAGE_FILES)).toContain(lang);
  const all = parseProperties(path.join(PROJECT_ROOT, 'src/main/resources', MESSAGE_FILES[lang]));
  const msg = (key, ...args) => {
    const template = all[key];
    expect(template, `${MESSAGE_FILES[lang]} 缺少 ${key}`).toBeTruthy();
    return template.replace(/\{(\d+)\}/g, (whole, index) => (args[Number(index)] === undefined ? whole : String(args[Number(index)])));
  };
  return { lang, msg };
}

async function setLang(page, lang) {
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await res.json()).success).toBe(true);
}

/** 整段文字相符的正則；每個字之間允許空白，因為 antd 會在兩個 CJK 字之間插空白 */
const wholeText = (text) => new RegExp(`^\\s*${[...text.replace(/\s+/g, '')].map(escapeRegExp).join('\\s*')}\\s*$`);

// ---- 固定資料 ----

/** 桶寬（毫秒），與後端 DashboardService.trendBucketMs 相同 */
function bucketMs(seconds) {
  if (seconds <= HOUR) return 60_000;
  if (seconds <= DAY) return 3_600_000;
  return seconds <= WEEK ? 21_600_000 : 86_400_000;
}

/** 區間內每個桶的次數；at 對齊桶寬 */
function bucketsOf(now, seconds, countAt) {
  const width = bucketMs(seconds);
  const length = (seconds * 1000) / width;
  const last = Math.floor(now / width) * width;
  return Array.from({ length }, (_, i) => ({ at: last - (length - 1 - i) * width, count: countAt(i) }));
}

// 每個預設區間的數字都不同，才看得出整個儀表板有沒有跟著換
const PRESET_NUMBERS = {
  [HOUR]: { requests: 678, blocks: 7 },
  [DAY]: { requests: 12345, blocks: 42 },
  [WEEK]: { requests: 98765, blocks: 321 },
};

function snapshotOf({ serverId, seconds }) {
  const now = Date.now();
  const { requests, blocks } = PRESET_NUMBERS[seconds];
  const observed = { observedFrom: now - seconds * 1000, observedTo: now };
  return {
    generatedAt: now,
    from: now - seconds * 1000,
    to: now,
    serverId,
    traffic: {
      status: 'complete',
      reason: '',
      ...observed,
      data: {
        requests,
        uniqueIps: 321,
        status4xx: 0,
        status5xx: 0,
        statuses: [{ code: 200, count: requests }],
        buckets: bucketsOf(now, seconds, (i) => 10 + (i % 5)),
        countries: [{ code: 'US', count: requests }],
      },
    },
    waf: {
      status: 'complete',
      reason: '',
      ...observed,
      data: {
        blocks,
        attackIps: 5,
        buckets: bucketsOf(now, seconds, (i) => i % 4),
        categories: [{ key: 'vpatch', count: blocks }],
        recent: [{ time: now - 60_000, ip: '203.0.113.7', country: 'US' }],
        lastSyncAt: now - 30_000,
        syncedUntil: now,
        retentionDays: 30,
      },
    },
  };
}

const wafUnavailable = (params) => ({ ...snapshotOf(params), waf: { status: 'unavailable', reason: 'sync_error' } });

/** 自訂區間的 WAF 區段；數字與 snapshot 都不同，誤用到數字卡或分類時看得出來 */
function trendOf({ seconds }, countAt = (i) => 100 + (i % 4)) {
  const now = Date.now();
  return {
    status: 'complete',
    reason: '',
    observedFrom: now - seconds * 1000,
    observedTo: now,
    data: {
      blocks: 999,
      attackIps: 88,
      buckets: bucketsOf(now, seconds, countAt),
      categories: [{ key: 'crs-scanner', count: 999 }],
      recent: [{ time: now - 60_000, ip: '198.51.100.99' }],
      lastSyncAt: now - 30_000,
      syncedUntil: now,
      retentionDays: 30,
    },
  };
}

const json = (obj) => ({ contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj }) });

/**
 * state.snapshot(params) 回 snapshot；state.trend(params) 回 WAF 區段，回 null 表示 HTTP 500。兩者都可回 Promise，測試中可改。
 * state.snapshotCalls、state.trendCalls 依序記下每次請求的 serverId 與 seconds；30 秒輪詢也會記進來，所以不驗總次數。
 */
async function mockDashboard(page, overrides = {}) {
  const state = { snapshot: snapshotOf, trend: trendOf, snapshotCalls: [], trendCalls: [], ...overrides };
  const intercept = (pathname, calls, reply) => page.route((url) => url.pathname === pathname, async (route) => {
    const url = new URL(route.request().url());
    const params = { serverId: url.searchParams.get('serverId') ?? '', seconds: Number(url.searchParams.get('seconds')) };
    calls.push(params);
    const response = await reply(params);
    try {
      await route.fulfill(response);
    } catch {
      // 前端已中止的過期請求，回應沒有對象
    }
  });
  await page.route((url) => url.pathname === QPS, (route) => route.fulfill(json({ status: 'unavailable', reason: 'applyFailed' })));
  await page.route((url) => url.pathname === SERVERS, (route) => route.fulfill(json([SITE])));
  await intercept(SNAPSHOT, state.snapshotCalls, async (params) => json(await state.snapshot(params)));
  await intercept(WAF_TREND, state.trendCalls, async (params) => {
    const waf = await state.trend(params);
    if (waf === null) return { status: 500, contentType: 'text/plain', body: 'boom' };
    const to = Date.now();
    return json({ generatedAt: to, from: to - params.seconds * 1000, to, serverId: params.serverId, waf });
  });
  return state;
}

// ---- 畫面 ----

const card = (page, name) => page.getByTestId(`stat-${name}`).locator('.stat-value');
const wafSection = (page) => page.getByTestId('section-waf');
const rangeGroup = (page) => page.getByTestId('waf-trend-range');
const headerGroup = (page) => page.locator('#dashboardApp .dash-span');
const chart = (page) => page.getByTestId('trend-waf');
const activeRange = (page) => page.getByTestId('waf-trend-active');
const amount = (page) => page.getByTestId('waf-trend-amount');
const unit = (page) => page.getByTestId('waf-trend-unit');
const apply = (page) => page.getByTestId('waf-trend-apply');
const alert = (page) => wafSection(page).getByRole('alert');
const note = (page, text) => wafSection(page).getByText(text, { exact: true });

/** 依畫面文字找選項的 label；antd 的 input 是隱藏的，點 label、看 input 的狀態 */
const option = (group, text) => group.locator('.ant-radio-button-wrapper').filter({ hasText: wholeText(text) });
const radio = (group, text) => option(group, text).locator('input');

/** 等儀表板掛載；區間控制項要在比對文案之前確認，沒有本功能時才會因為找不到它而失敗 */
async function waitDashboard(page) {
  // 測試 server 沒有 nginx，monitor 頁會先彈出安裝方式視窗，遮罩會擋住點擊
  await closeNginxGuide(page);
  await expect(page.locator('.layui-layer-shade:visible, .ant-modal-mask:visible')).toHaveCount(0);
  await expect(page.locator('#dashboardApp .dashboard')).toBeVisible();
  await expect(rangeGroup(page), 'WAF 趨勢旁應有區間控制項').toBeVisible();
}

async function openDashboard(page) {
  await page.goto('/adminPage/monitor');
  await waitDashboard(page);
}

async function chooseCustom(page, msg) {
  const custom = msg('dashboardStr.wafTrendCustom');
  // 還沒讀到保留天數時是停用的，點了沒有作用
  await expect(radio(rangeGroup(page), custom)).toBeEnabled();
  await option(rangeGroup(page), custom).click();
  await expect(radio(rangeGroup(page), custom)).toBeChecked();
  await expect(amount(page)).toBeVisible();
}

async function chooseUnit(page, msg, unitKey) {
  await unit(page).click();
  const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option');
  await expect(options).toHaveText([msg('dashboardStr.wafTrendHours'), msg('dashboardStr.wafTrendDays')]);
  await options.filter({ hasText: wholeText(msg(unitKey)) }).click();
  await expect(unit(page).locator('.ant-select-selection-item')).toHaveText(msg(unitKey));
}

async function applyAmount(page, value) {
  await amount(page).fill(value);
  await expect(apply(page)).toBeEnabled();
  await apply(page).click();
}

/** 畫面上是自訂區間的圖 */
async function expectCustomChart(page, msg, rangeText) {
  await expect(activeRange(page)).toHaveText(rangeText);
  await expect(chart(page)).toHaveAttribute('aria-label', msg('dashboardStr.wafTrendChartLabel', rangeText));
  await expect(chart(page).locator('canvas').first()).toBeVisible();
}

/** 沒有自訂：兩組控制項都在同一個預設、表單收起、圖是 snapshot 的 */
async function expectPreset(page, msg, seconds) {
  const text = msg(`dashboardStr.span_${seconds}`);
  await expect(radio(rangeGroup(page), text)).toBeChecked();
  await expect(radio(headerGroup(page), text)).toBeChecked();
  await expect(amount(page)).toHaveCount(0);
  await expect(activeRange(page)).toHaveCount(0);
  await expect(chart(page)).toHaveAttribute('aria-label', msg('dashboardStr.wafTrend'));
  await expect(chart(page).locator('canvas').first()).toBeVisible();
}

/** 頁首區間、數字、分類、最近被擋 IP 與流量區塊都是這個預設區間的 snapshot */
async function expectNumbers(page, msg, seconds) {
  const { requests, blocks } = PRESET_NUMBERS[seconds];
  await expect(radio(headerGroup(page), msg(`dashboardStr.span_${seconds}`))).toBeChecked();
  await expect(card(page, 'requests')).toHaveText(requests.toLocaleString('en-US'));
  await expect(card(page, 'wafBlocks')).toHaveText(String(blocks));
  await expect(wafSection(page)).toContainText(msg('dashboardStr.attackIps', '5'));
  await expect(wafSection(page).getByTestId('category-list').locator('.bar-name')).toHaveText([msg('crowdsecGuardStr.wafCat_vpatch')]);
  await expect(wafSection(page).getByTestId('category-list').locator('.bar-count')).toHaveText([String(blocks)]);
  await expect(wafSection(page).getByTestId('recent').locator('.recent-ip')).toHaveText(['203.0.113.7']);
  const traffic = page.getByTestId('section-traffic');
  await expect(traffic.getByTestId('status-list').locator('.bar-count')).toHaveText([requests.toLocaleString('en-US')]);
  await expect(traffic.getByTestId('trend-traffic').locator('canvas').first()).toBeVisible();
}

/** 按重新整理後，snapshot 有重查而 wafTrend 沒有：自訂已經離開 */
async function expectNoTrendQuery(page, state, trendCount) {
  const before = state.snapshotCalls.length;
  await page.getByTestId('refresh').click();
  await expect.poll(() => state.snapshotCalls.length).toBeGreaterThan(before);
  expect(state.trendCalls.slice(trendCount)).toEqual([]);
}

test.describe('dashboard custom WAF trend (E-937)', () => {
  // 被扣住的回應與改過的語系在 afterEach 收尾，測試逾時或中途失敗也會執行；語系是整個 server 共用的設定
  const held = [];
  let initialLang = null;

  /** 扣住回應，直到 release() */
  function hold() {
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    held.push(release);
    return { released, release };
  }

  test.beforeEach(async ({ page }) => {
    await login(page);
    // 登入後落地的 monitor 頁還會打真實的 snapshot／qps；離開它，之後的攔截只會碰到測試自己載入的頁面
    await page.goto('about:blank');
  });

  test.afterEach(async ({ page }) => {
    for (const release of held.splice(0)) release();
    if (initialLang === null) return;
    const lang = initialLang;
    initialLang = null;
    await setLang(page, lang);
  });

  test('hours and days refresh only the WAF trend', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const state = await mockDashboard(page);
    await openDashboard(page);
    await expectPreset(page, msg, DAY);
    await expectNumbers(page, msg, DAY);

    await chooseCustom(page, msg);
    await applyAmount(page, '12');
    await expectCustomChart(page, msg, msg('dashboardStr.wafTrendHourSpan', 12));
    expect(state.trendCalls.at(-1)).toEqual({ serverId: '', seconds: 12 * HOUR });
    await expectNumbers(page, msg, DAY);

    await chooseUnit(page, msg, 'dashboardStr.wafTrendDays');
    await applyAmount(page, '3');
    await expectCustomChart(page, msg, msg('dashboardStr.wafTrendDaySpan', 3));
    // 點距（每 6 小時一點）在 canvas 裡讀不到，由 DashboardPage.wafTrend.test.ts 與後端 DashboardWafTrendTest 驗
    expect(state.trendCalls.at(-1)).toEqual({ serverId: '', seconds: 3 * DAY });
    await expectNumbers(page, msg, DAY);

    // 自訂不影響 snapshot 的區間
    expect(state.snapshotCalls.length).toBeGreaterThan(0);
    for (const call of state.snapshotCalls) expect(call).toEqual({ serverId: '', seconds: DAY });
  });

  test('input errors keep apply disabled', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const state = await mockDashboard(page);
    await openDashboard(page);
    await chooseCustom(page, msg);

    const expectRejected = async (value, error) => {
      await amount(page).fill(value);
      await expect(alert(page)).toHaveText(error);
      await expect(amount(page)).toHaveAttribute('aria-invalid', 'true');
      await expect(apply(page)).toBeDisabled();
    };
    const expectAccepted = async (value) => {
      await amount(page).fill(value);
      await expect(apply(page)).toBeEnabled();
      await expect(alert(page)).toHaveCount(0);
      await expect(note(page, msg('dashboardStr.wafTrendLimit', 30))).toBeVisible();
    };
    /** 空白只停用，不算輸入錯誤 */
    const expectBlank = async () => {
      await expect(amount(page)).toHaveValue('');
      await expect(apply(page)).toBeDisabled();
      await expect(alert(page)).toHaveCount(0);
      await expect(note(page, msg('dashboardStr.wafTrendLimit', 30))).toBeVisible();
    };

    // 小時：上限 30 天 = 720 小時
    await expectBlank();
    await expectRejected('0', msg('dashboardStr.wafTrendInvalid'));
    await expectRejected('721', msg('dashboardStr.wafTrendTooLong', 720, msg('dashboardStr.wafTrendHours')));
    await expectAccepted('720');
    await amount(page).fill('');
    await expectBlank();

    // 天
    await chooseUnit(page, msg, 'dashboardStr.wafTrendDays');
    await expectRejected('0', msg('dashboardStr.wafTrendInvalid'));
    await expectRejected('31', msg('dashboardStr.wafTrendTooLong', 30, msg('dashboardStr.wafTrendDays')));
    await expectAccepted('30');

    // 只輸入還沒套用時不查詢；上限本身可以套用
    expect(state.trendCalls).toEqual([]);
    await apply(page).click();
    await expectCustomChart(page, msg, msg('dashboardStr.wafTrendDaySpan', 30));
    expect(state.trendCalls.at(-1)).toEqual({ serverId: '', seconds: 30 * DAY });
  });

  test('failure, empty and unavailable', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const state = await mockDashboard(page);
    await openDashboard(page);
    const hours = msg('dashboardStr.wafTrendHourSpan', 12);
    const days = msg('dashboardStr.wafTrendDaySpan', 3);
    const failed = msg('dashboardStr.wafTrendFailed');
    const empty = msg('dashboardStr.wafTrendEmpty');
    const unavailable = msg('dashboardStr.wafTrendUnavailable');
    const loading = msg('dashboardStr.wafTrendLoading');
    await chooseCustom(page, msg);
    await applyAmount(page, '12');
    await expectCustomChart(page, msg, hours);

    // 失敗：留著同站的舊圖，標籤仍是舊圖的 12 小時
    state.trend = () => null;
    await chooseUnit(page, msg, 'dashboardStr.wafTrendDays');
    await applyAmount(page, '3');
    await expect(alert(page)).toContainText(failed);
    const retry = alert(page).getByRole('button', { name: wholeText(msg('commonStr.wafRetry')) });
    await expect(retry).toBeVisible();
    expect(state.trendCalls.at(-1)).toEqual({ serverId: '', seconds: 3 * DAY });
    await expectCustomChart(page, msg, hours);

    // 重試：先扣住回應，輪詢插進來也不會搶先成功而讓重試鈕消失
    const gate = hold();
    state.trend = async (params) => {
      await gate.released;
      return trendOf(params);
    };
    await retry.click();
    await expect(note(page, loading)).toBeVisible();
    await expect(alert(page)).toHaveCount(0);
    await expectCustomChart(page, msg, hours);
    gate.release();
    await expectCustomChart(page, msg, days);
    await expect(note(page, loading)).toHaveCount(0);
    await expect(alert(page)).toHaveCount(0);
    expect(state.trendCalls.at(-1)).toEqual({ serverId: '', seconds: 3 * DAY });

    // 桶全為 0：空態，不留舊圖
    state.trend = (params) => trendOf(params, () => 0);
    await apply(page).click();
    await expect(note(page, empty)).toBeVisible();
    await expect(chart(page)).toBeHidden();
    await expect(activeRange(page)).toHaveCount(0);

    // 只有這次查詢的 WAF 不可用：snapshot 正常，選項不停用
    state.trend = () => ({ status: 'unavailable', reason: 'sync_error' });
    await apply(page).click();
    await expect(note(page, unavailable)).toBeVisible();
    await expect(note(page, empty)).toHaveCount(0);
    await expect(chart(page)).toBeHidden();
    await expect(activeRange(page)).toHaveCount(0);
    await expect(radio(rangeGroup(page), msg('dashboardStr.wafTrendCustom'))).toBeEnabled();
    await expectNumbers(page, msg, DAY);
  });

  test('disabled without retention or WAF', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const gate = hold();
    const state = await mockDashboard(page, {
      snapshot: async (params) => {
        await gate.released;
        return snapshotOf(params);
      },
    });
    await openDashboard(page);
    const custom = radio(rangeGroup(page), msg('dashboardStr.wafTrendCustom'));
    const presets = [HOUR, DAY, WEEK].map((seconds) => radio(rangeGroup(page), msg(`dashboardStr.span_${seconds}`)));
    const notice = page.getByTestId('waf-trend-notice');

    // 還沒有 snapshot：只有自訂停用
    await expect(custom).toBeDisabled();
    for (const preset of presets) await expect(preset).toBeEnabled();
    await expect(notice).toHaveText(msg('dashboardStr.wafTrendRetentionUnknown'));

    gate.release();
    await expect(custom).toBeEnabled();
    await expect(notice).toHaveCount(0);

    // WAF 區段不可用：四個選項都停用
    state.snapshot = wafUnavailable;
    await page.getByTestId('refresh').click();
    await expect(notice).toHaveText(msg('dashboardStr.wafTrendUnavailable'));
    await expect(custom).toBeDisabled();
    for (const preset of presets) await expect(preset).toBeDisabled();
    await expect(chart(page)).toBeHidden();
    expect(state.trendCalls).toEqual([]);
  });

  test('follows site and leaves on a preset', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const state = await mockDashboard(page);
    await openDashboard(page);
    const hours = msg('dashboardStr.wafTrendHourSpan', 12);
    await chooseCustom(page, msg);
    await applyAmount(page, '12');
    await expectCustomChart(page, msg, hours);

    // 換站台：新站台的回應扣住時，舊圖與標籤已經清掉
    const gate = hold();
    state.trend = async (params) => {
      await gate.released;
      return trendOf(params);
    };
    await page.locator('.dash-site').click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: SITE.name }).click();
    await expect(page.locator('.dash-site .ant-select-selection-item')).toHaveText(SITE.name);
    await expect(note(page, msg('dashboardStr.wafTrendLoading'))).toBeVisible();
    await expect(chart(page)).toBeHidden();
    await expect(activeRange(page)).toHaveCount(0);
    await expect.poll(() => state.trendCalls.at(-1)).toEqual({ serverId: SITE.id, seconds: 12 * HOUR });
    // 新站台的 snapshot 回來後也不拿它的圖頂替
    await expectNumbers(page, msg, DAY);
    await expect(chart(page)).toBeHidden();
    expect(state.snapshotCalls.at(-1)).toEqual({ serverId: SITE.id, seconds: DAY });
    gate.release();
    await expectCustomChart(page, msg, hours);

    // 在 WAF 趨勢選 7 天：整個儀表板換成 7 天，不再查自訂
    await option(rangeGroup(page), msg(`dashboardStr.span_${WEEK}`)).click();
    await expectNumbers(page, msg, WEEK);
    await expectPreset(page, msg, WEEK);
    expect(state.snapshotCalls.at(-1)).toEqual({ serverId: SITE.id, seconds: WEEK });
    await expectNoTrendQuery(page, state, state.trendCalls.length);

    // 再套用一次自訂後重新整理頁面：不記住，回到全部站台的 24 小時
    await chooseCustom(page, msg);
    await applyAmount(page, '12');
    await expectCustomChart(page, msg, hours);
    // init script 只在之後載入的頁面執行：有標頭的才是新頁面的請求，舊頁面晚到的輪詢不會混進來
    await page.addInitScript(() => {
      const { fetch } = window;
      window.fetch = (input, init) => {
        const request = new Request(input, init);
        request.headers.set('X-E2E-Reloaded', '1');
        return fetch(request);
      };
    });
    const reloadedPaths = [];
    page.on('request', (request) => {
      if (request.headers()['x-e2e-reloaded']) reloadedPaths.push(new URL(request.url()).pathname);
    });
    await page.reload();
    await waitDashboard(page);
    await expectNumbers(page, msg, DAY);
    await expectPreset(page, msg, DAY);
    expect(state.snapshotCalls.at(-1)).toEqual({ serverId: '', seconds: DAY });
    await expectNoTrendQuery(page, state, state.trendCalls.length);
    // 從載入到按過重新整理都沒查自訂；有 SNAPSHOT 才證明標頭有作用
    expect(reloadedPaths).toContain(SNAPSHOT);
    expect(reloadedPaths).not.toContain(WAF_TREND);
  });

  test('three languages', async ({ page }) => {
    test.slow();
    initialLang = (await loadMessages(page)).lang;
    const state = await mockDashboard(page);
    const customTexts = new Set();
    for (const lang of ['en_US', 'zh_TW', 'zh']) {
      await test.step(lang, async () => {
        await setLang(page, lang);
        const { lang: actual, msg } = await loadMessages(page);
        expect(actual).toBe(lang);
        const snapshotGate = hold();
        state.snapshot = async (params) => {
          await snapshotGate.released;
          return snapshotOf(params);
        };
        await openDashboard(page);

        // 還沒有保留天數
        await expect(page.getByTestId('waf-trend-notice')).toHaveText(msg('dashboardStr.wafTrendRetentionUnknown'));
        snapshotGate.release();

        // 控制項與表單
        await expect(rangeGroup(page)).toHaveAttribute('aria-label', msg('dashboardStr.wafTrendRange'));
        await expect(rangeGroup(page).locator('.ant-radio-button-wrapper')).toHaveText(
          [...[HOUR, DAY, WEEK].map((seconds) => `dashboardStr.span_${seconds}`), 'dashboardStr.wafTrendCustom'].map((key) => wholeText(msg(key))),
        );
        await chooseCustom(page, msg);
        customTexts.add(await option(rangeGroup(page), msg('dashboardStr.wafTrendCustom')).innerText());
        await expect(page.locator('label[for="dashboard-waf-amount"]')).toHaveText(msg('dashboardStr.wafTrendAmount'));
        await expect(page.locator('label[for="dashboard-waf-unit"]')).toHaveText(msg('dashboardStr.wafTrendUnit'));
        await expect(apply(page)).toHaveText(wholeText(msg('dashboardStr.wafTrendApply')));
        await expect(note(page, msg('dashboardStr.wafTrendLimit', 30))).toBeVisible();

        // 輸入錯誤；chooseUnit 也比對兩個單位的文字
        await amount(page).fill('0');
        await expect(alert(page)).toHaveText(msg('dashboardStr.wafTrendInvalid'));
        await amount(page).fill('721');
        await expect(alert(page)).toHaveText(msg('dashboardStr.wafTrendTooLong', 720, msg('dashboardStr.wafTrendHours')));
        await chooseUnit(page, msg, 'dashboardStr.wafTrendDays');
        await expect(alert(page)).toHaveText(msg('dashboardStr.wafTrendTooLong', 30, msg('dashboardStr.wafTrendDays')));
        await chooseUnit(page, msg, 'dashboardStr.wafTrendHours');

        // 載入中，以及成功後的區間、圖表名稱與讀屏訊息
        const trendGate = hold();
        state.trend = async (params) => {
          await trendGate.released;
          return trendOf(params);
        };
        await applyAmount(page, '12');
        await expect(note(page, msg('dashboardStr.wafTrendLoading'))).toBeVisible();
        trendGate.release();
        const hours = msg('dashboardStr.wafTrendHourSpan', 12);
        await expectCustomChart(page, msg, hours);
        await expect(note(page, msg('dashboardStr.wafTrendLoaded', hours))).toHaveCount(1);
        state.trend = trendOf;
        await chooseUnit(page, msg, 'dashboardStr.wafTrendDays');
        await applyAmount(page, '3');
        await expectCustomChart(page, msg, msg('dashboardStr.wafTrendDaySpan', 3));

        // 失敗、沒有資料、不可用
        state.trend = () => null;
        await apply(page).click();
        await expect(alert(page)).toContainText(msg('dashboardStr.wafTrendFailed'));
        await expect(alert(page).getByRole('button')).toHaveText(wholeText(msg('commonStr.wafRetry')));
        state.trend = (params) => trendOf(params, () => 0);
        await apply(page).click();
        await expect(note(page, msg('dashboardStr.wafTrendEmpty'))).toBeVisible();
        state.trend = () => ({ status: 'unavailable', reason: 'sync_error' });
        await apply(page).click();
        await expect(note(page, msg('dashboardStr.wafTrendUnavailable'))).toBeVisible();
        state.trend = trendOf;

        // 沒有未翻譯的鍵或沒填的參數
        expect(await page.locator('#dashboardApp').innerText()).not.toMatch(/dashboardStr\.|commonStr\.|\{\d\}|NaN|undefined/);
      });
    }
    expect(customTexts.size, `三種語言的「自訂」應各不相同：${[...customTexts]}`).toBe(3);
  });
});
