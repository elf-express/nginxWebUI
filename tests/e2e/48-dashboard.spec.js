/**
 * E-381：首頁防護儀表板（Vue）的瀏覽器驗收。E2E 的獨立 server 沒有 nginx 日誌與 CrowdSec，
 * 有數值、部分可用、不可用、延遲回應等畫面一律以 page.route 攔截 /adminPage/dashboard/snapshot（與 servers、qps）模擬，
 * 攔截只作用在該測試的 page。文案從目前語系的 messages*.properties 讀出比對。
 * QPS 卡的數值由 E-485 的 48-dashboard-qps-api／49-dashboard-qps-ui 負責，這裡只把 QPS 端點固定成不可用以免輪詢干擾。
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { PROJECT_ROOT, login, closeNginxGuide, csrfPost } = require('./helpers');

const SNAPSHOT = '/adminPage/dashboard/snapshot';
const SERVERS = '/adminPage/dashboard/servers';
const QPS = '/adminPage/dashboard/qps';
const DASH = '—';
const RANK_LABELS = {
  zh: { US: 'US 美国', BR: 'BR 巴西', HU: 'HU 匈牙利' },
  zh_TW: { US: 'US 美國', BR: 'BR 巴西', HU: 'HU 匈牙利' },
  en_US: { US: 'US United States', BR: 'BR Brazil', HU: 'HU Hungary' },
};
const GEO_ASSET = /\/countries-110m\.geo-[^/]*\.json$/;
const MESSAGE_FILES = { zh: 'messages.properties', zh_TW: 'messages_zh_TW.properties', en_US: 'messages_en_US.properties' };
// 本機看截圖用的複本目錄（環境變數指定）；沒設就只留在 Playwright 的 outputPath
const LOCAL_SHOT_DIR = process.env.E381_SHOT_DIR || '';

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

function unescapeProperty(text) {
  return text.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (whole, esc) => {
    if (esc[0] === 'u' && esc.length === 5) return String.fromCharCode(parseInt(esc.slice(1), 16));
    return { t: '\t', n: '\n', r: '\r', f: '\f' }[esc] ?? esc;
  });
}

/** 目前語系（以後端字典端點為準）與對應 properties 檔的字串 */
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

/** antd 會在兩個 CJK 字之間插空白，比對按鈕文字前先去掉空白 */
const squash = (text) => (text ?? '').replace(/\s+/g, '');

/** 去掉空白後逐字比對的正則來源：每個字之間允許空白（antd 在兩個 CJK 字之間插空白） */
const cjkSpaced = (text) => [...squash(text)].map(escapeRegExp).join('\\s*');

const json = (obj) => ({ contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj }) });
const isPath = (url, pathname) => new URL(url).pathname === pathname;

// ---- snapshot 固定資料 ----

const HOUR = 3_600_000;

function hourlyBuckets(now, counts) {
  const start = Math.floor(now / HOUR) * HOUR - (counts.length - 1) * HOUR;
  return counts.map((count, i) => ({ at: start + i * HOUR, count }));
}

/** 流量區段：requests 12345 = 狀態碼加總；4xx 77、5xx 9 */
function trafficSection(now, { countries, status = 'partial', reason = 'bounded', data } = {}) {
  return {
    status,
    reason,
    observedFrom: now - 24 * HOUR,
    observedTo: now,
    data: data ?? {
      requests: 12345,
      uniqueIps: 321,
      status4xx: 77,
      status5xx: 9,
      statuses: [
        { code: 200, count: 12259 },
        { code: 403, count: 7 },
        { code: 404, count: 70 },
        { code: 500, count: 9 },
      ],
      buckets: hourlyBuckets(now, [10, 20, 30, 25, 40, 35, 50, 45]),
      countries: countries ?? [
        { code: 'US', count: 9000 },
        { code: 'JP', count: 2000 },
        { code: 'DE', count: 1000 },
        { code: 'unknown', count: 345 },
      ],
    },
  };
}

function wafSection(now, { status = 'complete', reason = '' } = {}) {
  return {
    status,
    reason,
    observedFrom: now - 24 * HOUR,
    observedTo: now,
    data: {
      blocks: 42,
      attackIps: 5,
      buckets: hourlyBuckets(now, [1, 0, 3, 7, 2, 9, 12, 8]),
      categories: [
        { key: 'crs-scanner', count: 30 },
        { key: 'vpatch', count: 12 },
      ],
      recent: [
        { time: now - 60_000, ip: '203.0.113.7', country: 'US' },
        { time: now - 120_000, ip: '198.51.100.23', country: 'JP' },
        { time: now - 180_000, ip: '192.0.2.99' },
      ],
      lastSyncAt: now - 30_000,
      syncedUntil: now,
      retentionDays: 30,
    },
  };
}

function snapshotOf({ traffic, waf, serverId = '', now = Date.now() } = {}) {
  const body = { generatedAt: now, from: now - 24 * HOUR, to: now, serverId };
  body.traffic = traffic === undefined ? trafficSection(now) : traffic;
  body.waf = waf === undefined ? wafSection(now) : waf;
  return body;
}

/**
 * 攔截 snapshot、servers、qps。state.snapshot 可以是物件，或 (params) => 物件／Promise；測試中改 state.snapshot，下一次請求就回新值。
 * state.calls 依序記下每次 snapshot 請求的 serverId 與 seconds。
 */
async function mockDashboard(page, state) {
  state.calls ??= [];
  await page.route((url) => url.pathname === QPS, (route) => route.fulfill(json({ status: 'unavailable', reason: 'applyFailed' })));
  await page.route((url) => url.pathname === SERVERS, (route) => route.fulfill(json(state.servers ?? [])));
  await page.route((url) => url.pathname === SNAPSHOT, async (route) => {
    const url = new URL(route.request().url());
    const params = { serverId: url.searchParams.get('serverId') ?? '', seconds: Number(url.searchParams.get('seconds')) };
    state.calls.push(params);
    const body = typeof state.snapshot === 'function' ? await state.snapshot(params, state.calls.length) : state.snapshot;
    try {
      await route.fulfill(json(body));
    } catch {
      // 前端已中止的過期請求，回應沒有對象
    }
    state.onFulfilled?.(state.calls.indexOf(params) + 1);
  });
  return state;
}

async function openDashboard(page, path = '/adminPage/monitor') {
  await page.goto(path);
  // 測試 server 沒有 nginx，monitor 頁會先彈出安裝方式視窗，遮罩會擋住點擊
  await closeNginxGuide(page);
  await expect(page.locator('.layui-layer-shade:visible, .ant-modal-mask:visible')).toHaveCount(0);
  await expect(page.locator('#dashboardApp .dashboard')).toBeVisible();
}

const card = (page, name) => page.getByTestId(`stat-${name}`).locator('.stat-value');
const section = (page, name) => page.getByTestId(`section-${name}`);

/** 兩個 requestAnimationFrame：讓已排入的 Vue 更新與繪製完成 */
const settleFrames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** 地圖 canvas 內符合各目標色（容差內）的像素數；canvas 還沒畫出時回 null */
async function mapPixels(page, targets, tolerance = 8) {
  return page.getByTestId('globe-chart').evaluate((el, args) => {
    const canvas = [...el.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (!canvas || !canvas.width || !canvas.height) return null;
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const counts = args.targets.map(() => 0);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 255) continue;
      args.targets.forEach((t, k) => {
        if (Math.abs(data[i] - t[0]) <= args.tolerance && Math.abs(data[i + 1] - t[1]) <= args.tolerance && Math.abs(data[i + 2] - t[2]) <= args.tolerance) counts[k]++;
      });
    }
    return { width: canvas.width, height: canvas.height, counts };
  }, { targets, tolerance });
}

/** 請求量 count 在最大值 max 下的預期填色：依 log1p 比例在色階 #a8dedb → #075456 上線性內插 */
function colorOfCount(count, max) {
  const ratio = Math.log1p(count) / Math.log1p(max);
  const light = [0xa8, 0xde, 0xdb];
  const dark = [0x07, 0x54, 0x56];
  return light.map((c, i) => c + (dark[i] - c) * ratio);
}

test.describe('首頁防護儀表板（E-381）', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    // 登入後落地的 monitor 頁還會打真實的 snapshot／qps；離開它，之後的攔截只會碰到測試自己載入的頁面
    await page.goto('about:blank');
  });

  test('monitor keeps legacy panels', async ({ page }) => {
    const { msg } = await loadMessages(page);
    await mockDashboard(page, { snapshot: snapshotOf() });
    await openDashboard(page, '/adminPage/monitor?legacy=1');

    await expect(page.locator('#cpuCount').locator('xpath=ancestor::div[contains(@class,"layui-card-header")]')).toContainText(msg('monitorStr.cpuRatio'));
    await expect(page.locator('#memContent').locator('xpath=ancestor::div[contains(@class,"layui-card-header")]')).toContainText(msg('monitorStr.memUse'));
    await expect(page.locator('#diskContent').locator('xpath=ancestor::div[contains(@class,"layui-card-header")]')).toContainText(msg('monitorStr.diskUse'));
    // CPU、記憶體各一條進度條，磁碟至少一條
    expect(await page.locator('.layui-progress[lay-filter="cpu"]').count()).toBe(1);
    expect(await page.locator('.layui-progress[lay-filter="mem"]').count()).toBe(1);
    expect(await page.locator('.layui-progress').count()).toBeGreaterThanOrEqual(3);
    // 網路區塊
    const net = page.locator('#netDiv');
    await expect(net).toBeVisible();
    expect((await net.boundingBox()).height).toBeGreaterThanOrEqual(400);
    // 儀表板在舊監控內容之前
    const order = await page.evaluate(() => {
      const dash = document.getElementById('dashboardApp');
      const cpu = document.getElementById('cpuCount');
      return Boolean(dash.compareDocumentPosition(cpu) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
  });

  test('shows cards from snapshot', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const state = await mockDashboard(page, { snapshot: snapshotOf() });
    await openDashboard(page);

    await expect(card(page, 'requests')).toHaveText('12,345');
    await expect(card(page, 'uniqueIps')).toHaveText('321');
    await expect(card(page, 'status4xx')).toHaveText('77');
    await expect(card(page, 'status5xx')).toHaveText('9');
    await expect(card(page, 'wafBlocks')).toHaveText('42');
    await expect(page.getByTestId('stat-requests').locator('.stat-label')).toHaveText(msg('dashboardStr.requests'));
    await expect(page.getByTestId('stat-wafBlocks').locator('.stat-label')).toHaveText(msg('dashboardStr.wafBlocks'));

    // 預設全部站台、24 小時
    expect(state.calls[0]).toEqual({ serverId: '', seconds: 86400 });
    await expect(page.locator('.dash-site .ant-select-selection-item')).toHaveText(msg('dashboardStr.allSites'));

    // 流量區段：partial 標示、狀態碼分布與趨勢圖
    const traffic = section(page, 'traffic');
    await expect(traffic.getByTestId('badge')).toHaveText(msg('dashboardStr.status_partial'));
    await expect(traffic.getByTestId('reason')).toHaveText(msg('dashboardStr.reason_bounded'));
    await expect(traffic.getByTestId('status-list').locator('li')).toHaveText([/200\s*12,259/, /403\s*7/, /404\s*70/, /500\s*9/]);
    await expect(traffic.getByTestId('trend-traffic').locator('canvas').first()).toBeVisible();

    // WAF 區段：complete 標示、分類、近期事件與「去重事件」說明
    const waf = section(page, 'waf');
    await expect(waf.getByTestId('badge')).toHaveText(msg('dashboardStr.status_complete'));
    await expect(waf.getByTestId('reason')).toHaveCount(0);
    await expect(waf).toContainText(msg('dashboardStr.wafNote'));
    await expect(waf).toContainText(msg('dashboardStr.attackIps', '5'));
    await expect(waf.getByTestId('category-list').locator('li')).toHaveText([
      new RegExp(`${escapeRegExp(msg('crowdsecGuardStr.wafCat_crs_scanner'))}\\s*30`),
      new RegExp(`${escapeRegExp(msg('crowdsecGuardStr.wafCat_vpatch'))}\\s*12`),
    ]);
    const rows = waf.getByTestId('recent').locator('tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('203.0.113.7');
    await expect(rows.nth(0).locator('td').nth(2)).toHaveText('US');
    await expect(rows.nth(2).locator('td').nth(2)).toHaveText(DASH);
    await expect(waf.getByTestId('trend-waf').locator('canvas').first()).toBeVisible();

    // 頁面上沒有未翻譯的鍵或 NaN／undefined
    expect(await page.locator('#dashboardApp').innerText()).not.toMatch(/NaN|undefined|dashboardStr\./);
  });

  test('partial and unavailable are labelled', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const now = Date.now();
    const state = await mockDashboard(page, {
      snapshot: snapshotOf({
        now,
        traffic: { status: 'partial', reason: 'truncated,missing_unknown_code' },
        waf: { status: 'unavailable', reason: 'sync_error' },
      }),
    });
    await openDashboard(page);

    // 缺 traffic.data：數字卡是「—」，不是 0
    for (const name of ['requests', 'uniqueIps', 'status4xx', 'status5xx', 'wafBlocks']) {
      await expect(card(page, name)).toHaveText(DASH);
    }
    const traffic = section(page, 'traffic');
    await expect(traffic.getByTestId('badge')).toHaveText(msg('dashboardStr.status_partial'));
    // 已知代碼用對應文案；沒有字典的代碼用通用文案，不露出內部代碼
    await expect(traffic.getByTestId('reason')).toHaveText(`${msg('dashboardStr.reason_truncated')}；${msg('dashboardStr.reason_other')}`);
    await expect(traffic.getByTestId('status-list')).toHaveCount(0);
    await expect(section(page, 'waf').getByTestId('badge')).toHaveText(msg('dashboardStr.status_unavailable'));
    await expect(section(page, 'waf').getByTestId('reason')).toHaveText(msg('dashboardStr.reason_sync_error'));
    await expect(page.getByTestId('globe-unavailable').or(page.getByTestId('globe-empty'))).toBeVisible();

    // 有資料且值為 0：顯示 0，與「—」區分，partial 標示仍在
    state.snapshot = snapshotOf({
      now,
      traffic: trafficSection(now, {
        data: { requests: 0, uniqueIps: 0, status4xx: 0, status5xx: 0, statuses: [], buckets: [], countries: [] },
      }),
      waf: wafSection(now, { status: 'partial', reason: 'sync_gap' }),
    });
    await page.getByTestId('refresh').click();
    for (const name of ['requests', 'uniqueIps', 'status4xx', 'status5xx']) {
      await expect(card(page, name)).toHaveText('0');
    }
    await expect(card(page, 'wafBlocks')).toHaveText('42');
    await expect(traffic.getByTestId('badge')).toHaveText(msg('dashboardStr.status_partial'));
    await expect(section(page, 'waf').getByTestId('badge')).toHaveText(msg('dashboardStr.status_partial'));
    await expect(section(page, 'waf').getByTestId('reason')).toHaveText(msg('dashboardStr.reason_sync_gap'));
  });

  test('waf unavailable without crowdsec', async ({ page }) => {
    const { msg } = await loadMessages(page);
    const now = Date.now();
    await mockDashboard(page, {
      snapshot: snapshotOf({ now, waf: { status: 'unavailable', reason: 'not_configured' } }),
    });
    await openDashboard(page);

    // 流量不受影響
    await expect(card(page, 'requests')).toHaveText('12,345');
    await expect(section(page, 'traffic').getByTestId('badge')).toHaveText(msg('dashboardStr.status_partial'));
    // WAF 是不可用，不顯示成 0、也沒有分類、近期事件與趨勢圖
    const waf = section(page, 'waf');
    await expect(card(page, 'wafBlocks')).toHaveText(DASH);
    await expect(waf.getByTestId('badge')).toHaveText(msg('dashboardStr.status_unavailable'));
    await expect(waf.getByTestId('reason')).toHaveText(msg('dashboardStr.reason_not_configured'));
    await expect(waf.getByTestId('category-list')).toHaveCount(0);
    await expect(waf.getByTestId('recent')).toHaveCount(0);
    await expect(waf.getByTestId('trend-waf')).toBeHidden();
    await expect(waf).not.toContainText(msg('dashboardStr.attackIps', '5'));
  });

  // E-502：所有請求都落在同一個小時桶時，趨勢圖仍要畫出資料點（原本 showSymbol=false，單點折線看不到）
  test('single bucket trend is visible', async ({ page }) => {
    const now = Date.now();
    const base = trafficSection(now);
    await mockDashboard(page, {
      snapshot: snapshotOf({ now, traffic: { ...base, data: { ...base.data, buckets: hourlyBuckets(now, [20]) } } }),
    });
    await openDashboard(page);

    const trend = section(page, 'traffic').getByTestId('trend-traffic');
    await expect(trend.locator('canvas').first()).toBeVisible();
    await settleFrames(page);
    // 趨勢圖主色 #1e9fff 的像素：有畫出資料點才會出現（座標軸與格線是灰色）
    const blue = await trend.evaluate((el) => {
      const canvas = el.querySelector('canvas');
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 200 && Math.abs(data[i] - 0x1e) <= 24 && Math.abs(data[i + 1] - 0x9f) <= 24 && Math.abs(data[i + 2] - 0xff) <= 24) n++;
      }
      return n;
    });
    expect(blue).toBeGreaterThan(0);
  });

  test('filter switch ignores stale response', async ({ page }) => {
    const now = Date.now();
    const requestsOnly = (serverId, requests) => snapshotOf({
      now,
      serverId,
      traffic: trafficSection(now, {
        data: { requests, uniqueIps: 1, status4xx: 0, status5xx: 0, statuses: [{ code: 200, count: requests }], buckets: [], countries: [{ code: 'US', count: requests }] },
      }),
    });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const servers = [{ id: 'srv-1', name: 'site-a.e2e.test' }];
    // 第一個請求的 fulfill（或因被中止而失敗）處理完畢
    let firstDone;
    const firstSettled = new Promise((resolve) => { firstDone = resolve; });
    const state = await mockDashboard(page, {
      servers,
      onFulfilled: (index) => { if (index === 1) firstDone(); },
      snapshot: async (params, index) => {
        if (index === 1) {
          // 第一個請求（全部站台）被扣住，等切換篩選之後才放行
          await gate;
          return requestsOnly('', 111);
        }
        return requestsOnly(params.serverId, 222);
      },
    });
    await openDashboard(page);
    await expect(card(page, 'requests')).toHaveText(DASH);

    await page.locator('.dash-site').click();
    await page.locator('.ant-select-item-option').filter({ hasText: servers[0].name }).click();
    await expect(page.locator('.dash-site .ant-select-selection-item')).toHaveText(servers[0].name);
    await expect(card(page, 'requests')).toHaveText('222');
    expect(state.calls.map((c) => c.serverId)).toEqual(['', 'srv-1']);

    // 放行舊回應：畫面維持新篩選的數字
    release();
    await firstSettled;
    await settleFrames(page);
    await settleFrames(page);
    await expect(card(page, 'requests')).toHaveText('222');
    await expect(page.locator('.dash-site .ant-select-selection-item')).toHaveText(servers[0].name);
    await expect(page.getByTestId('country-rank').locator('.rank-count')).toHaveText(['222']);
    expect(state.calls).toHaveLength(2);
  });

  test('renders 2D map without WebGL', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null;
        return original.call(this, type, ...rest);
      };
      delete window.WebGLRenderingContext;
      delete window.WebGL2RenderingContext;
    });
    const { lang, msg } = await loadMessages(page);
    const now = Date.now();
    const withCountries = (countries) => snapshotOf({ now, traffic: trafficSection(now, { countries }) });
    const state = await mockDashboard(page, {
      snapshot: withCountries([{ code: 'US', count: 9000 }, { code: 'BR', count: 1000 }, { code: 'unknown', count: 500 }]),
    });
    await openDashboard(page);

    // 確認環境真的沒有 WebGL
    expect(await page.evaluate(() => ({
      api: typeof WebGLRenderingContext + typeof WebGL2RenderingContext,
      gl: document.createElement('canvas').getContext('webgl'),
      gl2: document.createElement('canvas').getContext('webgl2'),
    }))).toEqual({ api: 'undefinedundefined', gl: null, gl2: null });

    const chart = page.getByTestId('globe-chart');
    await expect(chart).toBeVisible();
    await expect(page.getByTestId('globe-fallback')).toHaveCount(0);
    await expect(page.locator('.globe-note')).toHaveText(msg('dashboardStr.globeLegend'));
    // 文字等價說明列出前幾名
    await expect(chart).toHaveAttribute('aria-label', /US 9,000 \(85\.7%\), BR 1,000 \(9\.5%\)/);
    const canvasSize = await chart.locator('canvas').first().evaluate((c) => ({ w: c.width, h: c.height }));
    expect(canvasSize.w).toBeGreaterThan(0);
    expect(canvasSize.h).toBeGreaterThan(0);

    // 排行：量大者在前，未知排最後，數量與佔比正確
    const rank = page.getByTestId('country-rank');
    await expect(rank.locator('.rank-name')).toHaveText([RANK_LABELS[lang].US, RANK_LABELS[lang].BR, DASH]);
    await expect(rank.locator('.rank-count')).toHaveText(['9,000', '1,000', '500']);
    await expect(rank.locator('.rank-share')).toHaveText(['85.7%', '9.5%', '4.8%']);

    // 配色：US 是最大值的深色，BR 是依 log1p 比例內插的較淺色；兩國顏色不同，較大者較深
    const dark = colorOfCount(9000, 9000);
    const light = colorOfCount(1000, 9000);
    expect(dark[0]).toBeLessThan(light[0]);
    let first;
    await expect.poll(async () => {
      first = await mapPixels(page, [dark, light]);
      return first && first.counts[0] > 300 && first.counts[1] > 300;
    }).toBe(true);
    expect(first.width).toBeGreaterThan(0);

    // 對調請求量後顏色跟著值走：美國的形狀由深色變淺色，巴西由淺色變深色（兩國面積相近，用前後像素數比對）
    state.snapshot = withCountries([{ code: 'US', count: 1000 }, { code: 'BR', count: 9000 }, { code: 'unknown', count: 500 }]);
    await page.getByTestId('refresh').click();
    await expect(rank.locator('.rank-name')).toHaveText([RANK_LABELS[lang].BR, RANK_LABELS[lang].US, DASH]);
    let swapped;
    await expect.poll(async () => {
      swapped = await mapPixels(page, [dark, light]);
      return swapped && swapped.counts[0] > 300 && swapped.counts[1] > 300;
    }).toBe(true);
    const near = (a, b) => Math.abs(a - b) <= 0.1 * Math.max(a, b);
    expect(near(first.counts[0], swapped.counts[1]), `US 深到淺：${first.counts[0]} vs ${swapped.counts[1]}`).toBe(true);
    expect(near(first.counts[1], swapped.counts[0]), `BR 淺到深：${first.counts[1]} vs ${swapped.counts[0]}`).toBe(true);
    await expect(page.getByTestId('globe-fallback')).toHaveCount(0);
  });

  test('falls back to ranking when map assets fail', async ({ page }) => {
    const { lang, msg } = await loadMessages(page);
    const geoRequests = [];
    await page.route((url) => GEO_ASSET.test(url.pathname), (route) => {
      geoRequests.push(route.request().url());
      return route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' });
    });
    // 超過可視高度的清單：鍵盤要能聚焦並捲動
    const codes = ['US', 'JP', 'DE', 'FR', 'GB', 'CA', 'AU', 'BR', 'IN', 'KR', 'IT', 'ES', 'MX', 'NL', 'SE', 'CH', 'PL', 'TR', 'AR', 'ZA', 'NO', 'DK', 'FI', 'BE', 'AT', 'IE', 'PT', 'GR', 'CZ', 'HU'];
    const countries = codes.map((code, i) => ({ code, count: 3000 - i * 50 }));
    const now = Date.now();
    await mockDashboard(page, { snapshot: snapshotOf({ now, traffic: trafficSection(now, { countries }) }) });
    await openDashboard(page);

    const fallback = page.getByTestId('globe-fallback');
    await expect(fallback).toBeVisible();
    await expect(fallback).toHaveText(msg('dashboardStr.globeFallback'));
    expect(geoRequests.length).toBeGreaterThanOrEqual(1);
    // 地圖不佔位：沒有圖表容器與 canvas，說明與排行的間距內沒有空白框
    await expect(page.getByTestId('globe-chart')).toHaveCount(0);
    await expect(page.getByTestId('globe-panel').locator('canvas')).toHaveCount(0);

    // 排行仍在，順序與數值正確
    const rank = page.getByTestId('country-rank');
    await expect(rank.locator('li')).toHaveCount(codes.length);
    await expect(rank.locator('.rank-name').first()).toHaveText(RANK_LABELS[lang].US);
    await expect(rank.locator('.rank-count').first()).toHaveText('3,000');
    await expect(rank.locator('.rank-name').last()).toHaveText(RANK_LABELS[lang].HU);

    // 鍵盤：從重新整理按鈕按一次 Tab 就落在排行清單，方向鍵可捲動
    await page.getByTestId('refresh').focus();
    await page.keyboard.press('Tab');
    await expect(rank).toBeFocused();
    expect(await rank.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(await rank.evaluate((el) => el.scrollTop)).toBe(0);
    await page.keyboard.press('PageDown');
    await expect.poll(() => rank.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(rank).toBeFocused();
    expect(await page.getByTestId('globe-panel').innerText()).not.toMatch(/dashboardStr\./);
  });

  test('three languages', async ({ page }) => {
    test.slow();
    const initial = (await loadMessages(page)).lang;
    const now = Date.now();
    const countries = [
      { code: 'US', count: 9000 },
      { code: 'BR', count: 1000 },
      { code: 'TW', count: 20 },
      { code: 'unknown', count: 500 },
    ];
    const twLabel = { zh: 'TW 台湾', zh_TW: 'TW 台灣', en_US: 'TW Taiwan' };
    await mockDashboard(page, {
      snapshot: snapshotOf({ now, traffic: trafficSection(now, { countries }) }),
    });
    const titles = new Set();
    try {
      for (const lang of ['zh', 'zh_TW', 'en_US']) {
        await setLang(page, lang);
        const { lang: actual, msg } = await loadMessages(page);
        expect(actual).toBe(lang);
        await openDashboard(page);
        const root = page.locator('#dashboardApp');

        const title = root.getByRole('heading', { level: 2, name: msg('dashboardStr.title'), exact: true });
        await expect(title).toHaveText(msg('dashboardStr.title'));
        titles.add(await title.innerText());
        await expect(root.locator('.dash-local')).toHaveText(msg('dashboardStr.localNode'));
        await expect(root.locator('.dash-site .ant-select-selection-item')).toHaveText(msg('dashboardStr.allSites'));
        await expect(root.locator('.dash-span .ant-radio-button-wrapper')).toHaveText(
          [3600, 86400, 604800].map((s) => new RegExp(`^${cjkSpaced(msg(`dashboardStr.span_${s}`))}$`)),
        );
        await expect(root.getByTestId('refresh')).toHaveText(new RegExp(`^${cjkSpaced(msg('dashboardStr.refresh'))}$`));
        await expect(root.getByTestId('stat-requests').locator('.stat-label')).toHaveText(msg('dashboardStr.requests'));
        await expect(root.getByTestId('stat-wafBlocks').locator('.stat-label')).toHaveText(msg('dashboardStr.wafBlocks'));
        await expect(root.getByTestId('globe-panel').locator('h2')).toHaveText(msg('dashboardStr.globeTitle'));
        // 地圖載入完成後的圖例與排行標題（不是退回說明）
        await expect(root.getByTestId('globe-chart')).toBeVisible();
        await expect(root.locator('.globe-note')).toHaveText(msg('dashboardStr.globeLegend'));
        await expect(root.getByTestId('globe-chart')).toHaveAttribute('aria-label', msg('dashboardStr.globeLabel', 'US 9,000 (85.6%), BR 1,000 (9.5%), TW 20 (0.2%), ' + msg('dashboardStr.countryUnknown') + ' 500 (4.8%)'));
        await expect(root.locator('#dash-country-rank')).toHaveText(msg('dashboardStr.countryRank'));
        const labels = root.getByTestId('country-rank').locator('.rank-name');
        await expect(labels.nth(2)).toHaveText(twLabel[lang]);
        await expect(labels.last()).toHaveText('—');
        await expect(section(page, 'traffic').locator('h2')).toHaveText(msg('dashboardStr.trafficTitle'));
        await expect(section(page, 'traffic').getByTestId('badge')).toHaveText(msg('dashboardStr.status_partial'));
        await expect(section(page, 'traffic').getByTestId('reason')).toHaveText(msg('dashboardStr.reason_bounded'));
        await expect(section(page, 'waf').locator('h2')).toHaveText(msg('dashboardStr.wafTitle'));
        await expect(section(page, 'waf')).toContainText(msg('dashboardStr.wafNote'));
        expect(await root.innerText()).not.toMatch(/dashboardStr\.|NaN|undefined/);
      }
      expect(titles.size, `三種語言的標題應各不相同：${[...titles]}`).toBe(3);
    } finally {
      await setLang(page, initial);
    }
  });

  test('wraps long country rank labels at 360px', async ({ page }) => {
    const initial = (await loadMessages(page)).lang;
    const now = Date.now();
    await page.setViewportSize({ width: 360, height: 900 });
    await mockDashboard(page, {
      snapshot: snapshotOf({ now, traffic: trafficSection(now, {
        countries: [{ code: 'GB', count: 20 }, { code: 'TW', count: 10 }],
      }) }),
    });
    try {
      await setLang(page, 'en_US');
      await openDashboard(page);
      const label = page.getByTestId('country-rank').locator('.rank-name').first();
      await expect(label).toHaveText('GB United Kingdom');
      expect(await label.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(element);
        const lines = Array.from(text.getClientRects());
        return {
          whiteSpace: getComputedStyle(element).whiteSpace,
          overflow: element.scrollWidth - element.clientWidth,
          textFitsVertically: lines.every((line) => line.top >= bounds.top - 1 && line.bottom <= bounds.bottom + 1),
        };
      })).toEqual({ whiteSpace: 'normal', overflow: 0, textFitsVertically: true });
    } finally {
      await setLang(page, initial);
    }
  });

  test('layouts at 1440, 900, 360', async ({ page }, testInfo) => {
    test.slow();
    const now = Date.now();
    const codes = ['US', 'JP', 'DE', 'FR', 'GB', 'CA', 'AU', 'BR', 'IN', 'KR', 'IT', 'ES', 'MX', 'NL', 'SE'];
    const countries = [...codes.map((code, i) => ({ code, count: 5000000 - i * 123457 })), { code: 'unknown', count: 4321 }];
    await mockDashboard(page, { snapshot: snapshotOf({ now, traffic: trafficSection(now, { countries }) }) });
    if (LOCAL_SHOT_DIR) fs.mkdirSync(LOCAL_SHOT_DIR, { recursive: true });

    for (const width of [1440, 900, 360]) {
      await test.step(`width ${width}`, async () => {
        await page.setViewportSize({ width, height: 900 });
        await openDashboard(page);
        await expect(page.getByTestId('globe-chart')).toBeVisible();
        await expect(card(page, 'requests')).toHaveText('12,345');
        await expect(page.getByTestId('country-rank').locator('li')).toHaveCount(countries.length);
        await expect.poll(() => mapPixels(page, [[0x07, 0x54, 0x56]]).then((r) => (r ? r.counts[0] : 0))).toBeGreaterThan(100);
        // 沒有 nginx 時安裝方式視窗可能在載入後才彈出，關到遮罩消失為止
        await expect.poll(async () => {
          await closeNginxGuide(page);
          return page.locator('.layui-layer-shade, .ant-modal-mask:visible').count();
        }).toBe(0);

        const overflow = () => page.evaluate(() => ({
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          body: document.body.scrollWidth - document.body.clientWidth,
          layuiBody: (() => { const el = document.querySelector('.layui-body'); return el ? el.scrollWidth - el.clientWidth : 0; })(),
          dashboard: (() => { const el = document.getElementById('dashboardApp'); return el.scrollWidth - el.clientWidth; })(),
        }));
        await expect(page.locator('.layui-body')).toHaveCount(1); // 容器不見時 overflow() 的 layuiBody 會是 0
        expect(await overflow(), `width ${width} 不應橫向溢出`).toEqual({ page: 0, body: 0, layuiBody: 0, dashboard: 0 });

        // 捲到排行：後台外殼的固定／浮動控制項不遮住數值欄與佔比欄
        const rank = page.getByTestId('country-rank');
        await rank.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await settleFrames(page);
        const covered = await page.evaluate(() => {
          const list = document.querySelector('[data-testid="country-rank"]');
          const listBox = list.getBoundingClientRect();
          const problems = [];
          let checked = 0;
          for (const cell of list.querySelectorAll('.rank-count, .rank-share')) {
            const r = cell.getBoundingClientRect();
            const inViewport = r.width > 0 && r.top >= Math.max(0, listBox.top) && r.bottom <= Math.min(window.innerHeight, listBox.bottom)
              && r.left >= 0 && r.right <= window.innerWidth;
            if (!inViewport) continue;
            checked++;
            for (const [x, y] of [[r.left + 1, r.top + r.height / 2], [r.left + r.width / 2, r.top + r.height / 2], [r.right - 1, r.top + r.height / 2]]) {
              // elementFromPoint 會略過 pointer-events:none 的層；那種層點不到也不會擋住操作，不算遮蓋
              const top = document.elementFromPoint(x, y);
              if (!top || !list.contains(top)) {
                problems.push(`${cell.className} "${cell.textContent}" covered by ${top ? `${top.tagName}#${top.id}.${String(top.className).slice(0, 60)}` : 'nothing'}`);
                break;
              }
            }
          }
          // 外殼中固定定位且可見的元素，記下來供失敗訊息參考
          const fixed = [...document.querySelectorAll('body *')]
            .filter((el) => !el.closest('#dashboardApp') && getComputedStyle(el).position === 'fixed' && el.getClientRects().length > 0)
            .map((el) => `${el.tagName}#${el.id}`);
          return { checked, problems, fixed };
        });
        expect(covered.checked, `width ${width} 沒有可檢查的數值欄`).toBeGreaterThan(5);
        expect(covered.problems, `fixed: ${covered.fixed.join(', ')}`).toEqual([]);

        // 截圖：地圖與排行一起入鏡
        // 面板頂端留出固定頂部列的高度，標題與地圖才不被蓋住
        await page.getByTestId('globe-panel').evaluate((el) => {
          el.scrollIntoView({ block: 'start' });
          const header = document.querySelector('#adminShellApp header');
          const offset = header ? header.getBoundingClientRect().bottom + 8 : 0;
          for (let node = el.parentElement; node; node = node.parentElement) {
            if (node.scrollTop > 0) { node.scrollTop -= offset; break; }
          }
        });
        await settleFrames(page);
        const shot = testInfo.outputPath(`dashboard-${width}.png`);
        await page.screenshot({ path: shot });
        await testInfo.attach(`dashboard-${width}`, { path: shot, contentType: 'image/png' });
        if (LOCAL_SHOT_DIR) fs.copyFileSync(shot, path.join(LOCAL_SHOT_DIR, `dashboard-${width}.png`));
      });
    }
  });

  test('no third-party requests', async ({ page }) => {
    const remote = [];
    const local = [];
    page.context().on('request', (req) => {
      const url = new URL(req.url());
      if (!/^(https?|wss?):$/.test(url.protocol)) return;
      if ((url.hostname === '127.0.0.1' || url.hostname === 'localhost') && url.port === '18080') local.push(req.url());
      else remote.push(req.url());
    });
    const now = Date.now();
    await mockDashboard(page, { snapshot: snapshotOf({ now }) });
    await openDashboard(page);
    // 地圖素材也從本機載入並畫出
    await expect(page.getByTestId('globe-chart')).toBeVisible();
    await expect.poll(() => mapPixels(page, [[0x07, 0x54, 0x56]]).then((r) => (r ? r.counts[0] : 0))).toBeGreaterThan(100);
    await expect(section(page, 'traffic').getByTestId('trend-traffic').locator('canvas').first()).toBeVisible();
    expect(local.some((u) => GEO_ASSET.test(new URL(u).pathname))).toBe(true);
    expect(local.some((u) => new URL(u).pathname === SNAPSHOT)).toBe(true);
    expect(remote, `不應請求外部網域：${remote.join(', ')}`).toEqual([]);
  });

  test('action controls are buttons', async ({ page }) => {
    const now = Date.now();
    await mockDashboard(page, { snapshot: snapshotOf({ now }) });
    await openDashboard(page);
    await expect(card(page, 'requests')).toHaveText('12,345');
    const qpsPanel = page.getByTestId('qps-panel');
    await expect(qpsPanel.getByTestId('qps-retry')).toBeVisible();

    const root = page.locator('#dashboardApp');
    await expect(root.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(root.locator('[onclick]')).toHaveCount(0);
    const controls = await root.locator('button').evaluateAll((buttons) => buttons.map((b) => ({
      type: b.getAttribute('type'),
      text: b.innerText.replace(/\s+/g, ''),
      aria: b.getAttribute('aria-label') || '',
      testid: b.dataset.testid || '',
      iconOnly: b.innerText.trim() === '',
    })));
    // 重新整理、QPS 重試與停用至少三個動作
    expect(controls.length).toBeGreaterThanOrEqual(3);
    expect(controls.map((c) => c.testid)).toEqual(expect.arrayContaining(['refresh', 'qps-retry', 'qps-disable']));
    for (const control of controls) {
      expect(control.type, JSON.stringify(control)).toBe('button');
      expect(control.text || control.aria, `按鈕需要可見文字或 aria-label：${JSON.stringify(control)}`).toBeTruthy();
      if (control.iconOnly) expect(control.aria, `只有圖示的按鈕需要 aria-label：${JSON.stringify(control)}`).not.toBe('');
    }
    // 假按鈕：沒有 href 的 a、role=button 的非 button 元素
    expect(await root.locator('a:not([href])').count()).toBe(0);
    expect(await root.locator('[role="button"]:not(button)').count()).toBe(0);
    // 可聚焦的 tabindex 元素：排除 country-rank 清單、原生表單控制項與 antd 元件內部（下拉、選項、單選框）
    const tabbable = await root.locator('[tabindex]').evaluateAll((els) => els
      .filter((el) => !el.matches('[data-testid="country-rank"], button, input, select, textarea'))
      .filter((el) => !el.closest('.ant-select, .ant-radio-group, .ant-btn'))
      .map((el) => `${el.tagName}.${String(el.className).slice(0, 40)}[tabindex=${el.getAttribute('tabindex')}]`));
    expect(tabbable, '儀表板內不應有 country-rank 以外的 tabindex 元素').toEqual([]);
    // 嵌在監控首頁：儀表板標題是 h2，整頁唯一的 h1 是頁面標題
    const { msg } = await loadMessages(page);
    await expect(root.getByRole('heading', { level: 2, name: msg('dashboardStr.title'), exact: true })).toHaveCount(1);
    await expect(root.locator('h1')).toHaveCount(0);
    await expect(page.locator('h1')).toHaveCount(1);
  });
});

// 不需要登入，放在 describe 之外避開 beforeEach 的登入
test('snapshot requires login', async ({ request }) => {
  for (const url of [`${SNAPSHOT}?seconds=86400`, SNAPSHOT, SERVERS]) {
    const res = await request.get(url, { maxRedirects: 0 });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* 導向登入頁的 HTML */ }
    // 沒有 session：不是 200 的資料，不含 snapshot 欄位
    expect(parsed?.success === true, `${url} 未登入不應成功：${res.status()} ${text.slice(0, 200)}`).toBe(false);
    expect(text).not.toMatch(/"traffic"|"waf"|"requests"|"uniqueIps"|"countries"/);
    expect(res.status()).toBe(302);
    expect(new URL(res.headers().location, 'http://localhost:18080').pathname).toBe('/adminPage/login');
  }
});

test.describe('首頁趨勢圖跟隨容器寬度（E-728）', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('about:blank');
  });

  async function initialShell(page, rightCollapsed) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((collapsed) => {
      try {
        localStorage.setItem('nwu.shell.leftCollapsed', 'false');
        localStorage.setItem('nwu.shell.rightCollapsed', String(collapsed));
      } catch { /* about:blank */ }
      window.shellResizes = 0;
      window.addEventListener('resize', () => window.shellResizes++);
    }, rightCollapsed);
  }

  async function shellReady(page, left, right) {
    await page.waitForFunction(([l, r]) => document.body?.dataset.adminShell === 'active'
      && document.body.style.getPropertyValue('--admin-shell-left') === l
      && document.body.style.getPropertyValue('--admin-shell-right') === r, [left, right]);
  }

  function measure(page, id) {
    return page.getByTestId(id).evaluate(el => {
      const rects = Array.from(el.querySelectorAll('canvas'), c => c.getBoundingClientRect());
      const canvas = rects.sort((a, b) => b.width * b.height - a.width * a.height)[0];
      return {
        width: el.clientWidth, canvasWidth: canvas?.width,
        fits: el.clientWidth > 0 && !!canvas && Math.abs(canvas.width - el.clientWidth) <= 1
          && Math.abs(canvas.height - el.clientHeight) <= 1 && canvas.right <= el.getBoundingClientRect().right + 1,
      };
    });
  }

  async function fitted(page, id) {
    await expect.poll(() => measure(page, id), { message: id + ' 畫布貼合容器' }).toMatchObject({ fits: true });
    return (await measure(page, id)).width;
  }

  async function noOverflow(page, info) {
    const overflow = await page.evaluate(() => {
      if (!document.getElementById('dashboardApp')) throw new Error('Cannot measure overflow: #dashboardApp is missing');
      const diff = el => el ? el.scrollWidth - el.clientWidth : 0;
      return {
        page: diff(document.documentElement), body: diff(document.body),
        layuiBody: diff(document.querySelector('.layui-body')), dashboard: diff(document.getElementById('dashboardApp')),
      };
    });
    console.log(info.title, overflow);
    info.annotations.push({ type: 'overflow', description: JSON.stringify(overflow) });
    expect(overflow.dashboard).toBe(0);
  }

  async function toggle(page, key) {
    const { msg } = await loadMessages(page);
    await expect.poll(async () => {
      await closeNginxGuide(page);
      return page.locator('.layui-layer-shade, .ant-modal-mask:visible').count();
    }).toBe(0);
    await page.locator('#adminShellApp header').getByRole('button', { name: msg(key), exact: true }).click();
  }

  async function capture(page, info, name) {
    await info.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
  }

  const ids = ['trend-traffic', 'trend-waf'];
  const fitBoth = page => Promise.all(ids.map(id => fitted(page, id)));

  async function changed(page, before, smaller) {
    for (const [i, id] of ids.entries()) {
      const width = expect.poll(async () => (await measure(page, id)).width);
      if (smaller) await width.toBeLessThan(before[i]);
      else await width.toBeGreaterThan(before[i]);
    }
  }

  for (const [code, title, collapsed, steps] of [
    // R1
    ['R1', 'trend charts follow the container when the AI panel opens', true, [['shellStr.toggleRight', '200px', '300px', true]]],
    // R2
    ['R2', 'trend charts follow the container when the AI panel closes', false, [['shellStr.toggleRight', '200px', '0px', false]]],
    // R3
    ['R3', 'trend charts follow the container when the menu collapses and expands', true, [['shellStr.toggleLeft', '0px', '0px', false], ['shellStr.toggleLeft', '200px', '0px', true]]],
  ]) {
    test(title, async ({ page }, info) => {
      await initialShell(page, collapsed);
      const now = Date.now();
      const state = await mockDashboard(page, {
        async snapshot(_, n) {
          if (n > 1) return new Promise(() => {});
          await shellReady(page, '200px', collapsed ? '0px' : '300px');
          return snapshotOf({ now });
        },
      });
      await openDashboard(page);
      let before = await fitBoth(page);
      expect(state.calls).toHaveLength(1);
      await page.evaluate(() => { window.shellResizes = 0; });
      for (const [index, [key, left, right, smaller]] of steps.entries()) {
        if (index) expect(await page.evaluate(() => window.shellResizes)).toBe(0);
        await toggle(page, key);
        await shellReady(page, left, right);
        await changed(page, before, smaller);
        before = await fitBoth(page);
        await noOverflow(page, info);
        expect(await page.evaluate(() => window.shellResizes)).toBe(0);
        await capture(page, info, code + '-' + (index + 1));
      }
    });
  }

  // R4
  test('trend charts follow the container when the shell activates late', async ({ page }, info) => {
    await initialShell(page, false);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(url => url.pathname.endsWith('/js/spa/adminShell.css'), async route => {
      await gate;
      await route.continue();
    });
    const now = Date.now();
    await mockDashboard(page, { snapshot: (_, n) => n === 1 ? snapshotOf({ now }) : new Promise(() => {}) });
    await page.goto('/adminPage/monitor', { waitUntil: 'domcontentloaded' });
    await closeNginxGuide(page);
    await expect(page.locator('#dashboardApp .dashboard')).toBeVisible();
    expect(await page.evaluate(() => document.body.hasAttribute('data-admin-shell'))).toBe(false);
    const before = await fitBoth(page);
    await capture(page, info, 'R4-1');
    await page.evaluate(() => { window.shellResizes = 0; });
    release();
    await shellReady(page, '200px', '300px');
    await changed(page, before, true);
    const sizes = {
      resizes: await page.evaluate(() => window.shellResizes), before,
      after: await Promise.all(ids.map(id => measure(page, id))),
    };
    console.log('R4', JSON.stringify(sizes));
    info.annotations.push({ type: 'R4', description: JSON.stringify(sizes) });
    await fitBoth(page);
    await noOverflow(page, info);
    await capture(page, info, 'R4-2');
  });

  // K2
  test('a hidden trend chart fits again after it is shown', async ({ page }, info) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error));
    await initialShell(page, false);
    const now = Date.now();
    const state = await mockDashboard(page, {
      async snapshot() {
        await shellReady(page, '200px', '300px');
        return snapshotOf({ now });
      },
    });
    await openDashboard(page);
    for (const id of ids) await expect(page.getByTestId(id)).toBeVisible();
    await fitBoth(page);
    await noOverflow(page, info);
    await capture(page, info, 'K2-1');
    const waf = page.getByTestId('trend-waf');
    state.snapshot = snapshotOf({ now, waf: { status: 'unavailable', reason: 'sync_error' } });
    await page.getByTestId('refresh').click();
    await expect(waf).toBeHidden();
    expect(await waf.evaluate(el => el.clientWidth)).toBe(0);
    await fitted(page, 'trend-traffic');
    await capture(page, info, 'K2-2');
    state.snapshot = snapshotOf({ now });
    await page.getByTestId('refresh').click();
    await expect(waf).toBeVisible();
    await fitBoth(page);
    await noOverflow(page, info);
    await capture(page, info, 'K2-3');
    expect(errors).toEqual([]);
  });
});
