// E-624：監控首頁前端（Vue 版、儀表板依角色、標題層級）。
// 資料前綴 e624-；受限帳號以 createLimitedAdmin 建立、afterAll 刪除；改過的狀態在 finally 還原；
// 需要外部條件的 QPS 狀態以 page.route 攔截造出，攔截只作用在該測試的 page；舊頁一律明寫 ?legacy=1。
// Vue 版的 isInit 一律以 page.route 改寫 pageData 造出；伺服器的 nginx 路徑、語言與節點只在 finally 還原的案例裡改，
// 讀伺服器實值用 API context（不經 page.route）。整份 serial，不並行。
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, apiPost, loginAs, newSessionAs, createLimitedAdmin, closeNginxGuide } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

test.describe.configure({ mode: 'serial' });

const LIMITED = { name: 'e624-limited', pass: fixturePass('e624-limited') };
const QPS = '/adminPage/dashboard/qps';
let root, limitedId, messages;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterAll(async () => {
  try {
    if (limitedId) {
      const deleted = await (await apiPost(root, '/adminPage/admin/del', { form: { id: limitedId } })).json();
      expect(deleted.success).toBe(true);
    }
  } finally {
    await root?.dispose();
  }
});

/** 受限帳號：第一次用到才建，afterAll 刪除 */
async function ensureLimited() {
  if (!limitedId) limitedId = await createLimitedAdmin(root, LIMITED);
  return LIMITED;
}

function msg(key) {
  const value = messages[key];
  expect(value, `missing ${key}`).toBeTruthy();
  return value;
}

function trackPageErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  return errors;
}

/** applyFailed：重試與停用兩個條件同時成立，只剩角色決定顯示與否 */
async function routeQpsApplyFailed(page) {
  await page.route((url) => url.pathname === QPS, (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ success: true, status: '200', obj: { status: 'unavailable', reason: 'applyFailed' } }),
  }));
}

/** 舊監控頁：nginx 路徑未設定時超管會先看到 layui 引導，遮罩會擋住點擊 */
async function openLegacyDashboard(page) {
  await page.goto('/adminPage/monitor?legacy=1');
  await closeNginxGuide(page);
  const root = page.locator('#dashboardApp');
  await expect(root.locator('.dashboard')).toBeVisible();
  return root;
}

test.describe('e624 legacy dashboard', () => {
  test('legacy dashboard qps actions follow role', async ({ browser }) => {
    const limited = await ensureLimited();
    for (const [name, pass, shown] of [[limited.name, limited.pass, false], [TEST_ADMIN, TEST_PASS, true]]) {
      const ctx = await newSessionAs(browser, name, pass);
      try {
        const page = await ctx.newPage();
        const errors = trackPageErrors(page);
        await routeQpsApplyFailed(page);
        const dashboard = await openLegacyDashboard(page);
        const panel = dashboard.getByTestId('qps-panel');
        await expect(panel.getByTestId('qps-loading')).toHaveCount(0);
        // 條件成立的證據：畫面顯示的是攔截回的 applyFailed
        await expect(panel.getByTestId('qps-reason')).toHaveText(msg('dashboardStr.qpsReason_applyFailed'));
        if (shown) {
          await expect(panel.getByTestId('qps-retry'), name).toBeVisible();
          await expect(panel.getByTestId('qps-disable'), name).toBeVisible();
        } else {
          await expect(panel.getByTestId('qps-retry'), name).toHaveCount(0);
          await expect(panel.getByTestId('qps-disable'), name).toHaveCount(0);
        }
        expect(errors, name).toEqual([]);
      } finally {
        await ctx.close();
      }
    }
  });

  test('legacy dashboard title stays h1', async ({ browser }) => {
    const ctx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
    try {
      const page = await ctx.newPage();
      const errors = trackPageErrors(page);
      const dashboard = await openLegacyDashboard(page);
      const title = dashboard.locator('#dashboard-title');
      await expect(title).toHaveText(msg('dashboardStr.title'));
      expect(await title.evaluate((el) => el.tagName)).toBe('H1');
      await expect(dashboard.getByRole('heading', { level: 1, name: msg('dashboardStr.title'), exact: true })).toHaveCount(1);
      await expect(dashboard.locator('h2#dashboard-title')).toHaveCount(0);
      await expect(page.locator('#app')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 2：Vue 監控首頁（預設網址）
// ---------------------------------------------------------------------------

const VUE_URL = '/adminPage/monitor';
const PAGE_DATA = '**/adminPage/monitor/pageData*';
const LOAD = '/adminPage/monitor/load';
const NETWORK = '/adminPage/monitor/network';
const SAVE = '/adminPage/monitor/addNginxGiudeOver';
const LOAD_A = { cpuRatio: '12.34%', memRatio: '45.60%', cpuCount: 4, threadCount: 8, usedMemory: '1.00G', totalMemorySize: '8.00G' };
const LOAD_B = { cpuRatio: '56.78%', memRatio: '67.89%', cpuCount: 4, threadCount: 8, usedMemory: '2.00G', totalMemorySize: '8.00G' };

/** 字典值的 {0}、{1} 位置替換，同 shared/i18n.ts 的 t() */
function fmt(key, ...args) {
  return msg(key).replace(/\{(\d+)\}/g, (whole, index) => (args[index] === undefined ? whole : String(args[index])));
}

const okJson = (obj) => ({ json: { success: true, status: '200', obj } });
const pathOf = (req) => new URL(req.url()).pathname;

/** 改寫 pageData 的部分欄位（其餘照伺服器實值）；作用在這個 page 之後的每次載入 */
async function routePageData(page, patch) {
  await page.route(PAGE_DATA, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.obj, patch);
    await route.fulfill({ response, json: body });
  });
}

/** 開 Vue 版：預設以 isInit:true 造出已初始化，避免超管被引導擋住 */
async function openVue(page, patch = { isInit: true }) {
  await routePageData(page, patch);
  await page.goto(VUE_URL);
  await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
}

/** 以 API 登入後把 session cookie 放進目前的 page（給要用 test.use 的 page fixture） */
async function sessionPage(page, name, pass) {
  const api = await loginAs(name, pass);
  expect(api).not.toBeNull();
  try {
    await page.context().addCookies((await api.storageState()).cookies);
  } finally {
    await api.dispose();
  }
}

/** 開一個登入的瀏覽器 context，跑完斷言沒有 pageerror 並關閉 */
async function withSession(browser, name, pass, fn) {
  const ctx = await newSessionAs(browser, name, pass);
  try {
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = trackPageErrors(page);
    await fn(page, ctx);
    expect(errors, name).toEqual([]);
  } finally {
    await ctx.close();
  }
}

/** load 依序回 LOAD_A、LOAD_B…；第二次起等 release() 才回，讓第一組有時間被斷言 */
async function routeLoadSequence(page) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let n = 0;
  await page.route('**' + LOAD, async (route) => {
    n += 1;
    if (n === 1) return route.fulfill(okJson(LOAD_A));
    await gate;
    return route.fulfill(okJson(LOAD_B));
  });
  return () => release();
}

const guideModal = (page) => page.locator('.ant-modal').filter({ has: page.locator('[data-testid^="guide-step"]') });
/** antd 會在兩個中文字的按鈕文字中間插空白（舊頁的 layui 鈕不會），比對名稱時容許字間空白 */
const buttonName = (key) => new RegExp('^\\s*' + [...msg(key)].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*') + '\\s*$');
const submitIn = (locator) => locator.getByRole('button', { name: buttonName('commonStr.submit') });

/** 舊頁與 Vue 版 POST 的參數（去掉 _csrf） */
function formOf(req) {
  const params = new URLSearchParams(req.postData() ?? '');
  params.delete('_csrf');
  return Object.fromEntries(params);
}

/**
 * 在畫布上找系列顏色的像素：legend 是 grid 上方（y < 72）那一區的外框。
 * 版面見 netChart.ts 的 NET_CHART_LAYOUT：標題 4–32、圖例 40–65、grid top 80；72 落在圖例底與 grid 之間，
 * 與舊版（圖例在第一列、y < 56、grid top 64）同樣留 8px，線條最高在 grid 上緣附近也不會被算進圖例；
 * count 是整張圖不透明像素的數量（填色透明度 0.3 不算）
 */
async function seriesPixels(chart) {
  return chart.locator('canvas').first().evaluate((canvas) => {
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const ratio = width / canvas.getBoundingClientRect().width;
    const targets = { send: [108, 80, 243], receive: [0, 202, 149] };
    const out = {};
    for (const [name, [r, g, b]] of Object.entries(targets)) {
      let count = 0;
      let box = null;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          if (data[i + 3] < 240 || Math.abs(data[i] - r) > 10 || Math.abs(data[i + 1] - g) > 10 || Math.abs(data[i + 2] - b) > 10) continue;
          count += 1;
          const px = x / ratio;
          const py = y / ratio;
          if (py >= 72) continue;
          box = box
            ? { x1: Math.min(box.x1, px), y1: Math.min(box.y1, py), x2: Math.max(box.x2, px), y2: Math.max(box.y2, py) }
            : { x1: px, y1: py, x2: px, y2: py };
        }
      }
      out[name] = { count, legend: box && { x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 } };
    }
    return out;
  });
}

async function setHidden(page, hidden) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test.describe('e624 vue monitor entry', () => {
  test('monitor default is Vue', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const entry = [];
      page.on('request', (req) => {
        if (pathOf(req).endsWith('/js/spa/monitor.js')) entry.push(req.url());
      });
      await openVue(page);
      expect(entry.length).toBeGreaterThan(0);
      expect(new URL(page.url()).searchParams.has('legacy')).toBe(false);
      const breadcrumb = page.locator('#app .spa-breadcrumb');
      await expect(breadcrumb).toContainText(msg('commonStr.home'));
      await expect(breadcrumb).toContainText(msg('menuStr.monitor'));
      await expect(page.locator('#netDiv')).toHaveCount(0);
      await expect(page.locator('#nginxGuideDiv')).toHaveCount(0);
      const card = page.getByTestId('system-card');
      const chart = page.getByTestId('net-chart');
      await expect(card).toBeVisible();
      await expect(chart).toBeVisible();
      const dash = await page.locator('#dashboardApp').boundingBox();
      const cardBox = await card.boundingBox();
      expect(dash.y + dash.height).toBeLessThanOrEqual(cardBox.y + 1);
      // 寬版兩欄：網速圖在系統監控卡右邊；窄版一欄：在下面
      expect((await chart.boundingBox()).x).toBeGreaterThanOrEqual(cardBox.x + cardBox.width - 1);
      await page.setViewportSize({ width: 800, height: 900 });
      await expect.poll(async () => {
        const [c, n] = [await card.boundingBox(), await chart.boundingBox()];
        return n.y >= c.y + c.height - 1;
      }).toBe(true);
    });
  });

  test('legacy=1 is legacy', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await page.goto('/adminPage/monitor?legacy=1');
      await closeNginxGuide(page);
      await expect(page.locator('#netDiv')).toBeAttached();
      await expect(page.locator('.layui-progress').first()).toBeAttached();
      await expect(page.locator('#app')).toHaveCount(0);
      await expect(page.locator('#netDiv canvas').first()).toBeAttached();
    });
  });

  for (const [title, cases] of [
    ['fallback once on bundle, pageData 404 or i18n 500', [
      ['bundle', '**/js/spa/monitor.js*', 404],
      ['pageData', PAGE_DATA, 404],
      ['i18n', '**/adminPage/i18n*', 500],
    ]],
    ['pageData 500 falls back once', [['pageData', PAGE_DATA, 500]]],
  ]) {
    test(title, async ({ browser }) => {
      for (const [name, pattern, status] of cases) {
        await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
          const navigations = [];
          page.on('framenavigated', (frame) => {
            if (frame === page.mainFrame()) navigations.push(frame.url());
          });
          await page.route(pattern, (route) => route.fulfill({ status, body: '' }));
          await page.goto('/adminPage/monitor?x=1', { waitUntil: 'commit' });
          await expect(page, name).toHaveURL(/legacy=1/);
          await expect(page.locator('#netDiv'), name).toBeAttached();
          await page.waitForLoadState('load');
          const url = new URL(page.url());
          expect(url.searchParams.get('x'), name).toBe('1');
          expect(url.searchParams.get('legacy'), name).toBe('1');
          expect(navigations, name).toHaveLength(2); // 初次進入及一次回落
        });
      }
    });
  }
});

test.describe('e624 vue monitor cards', () => {
  test('system cards update', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const release = await routeLoadSequence(page);
      await openVue(page);
      const cpu = page.getByTestId('cpu-progress');
      const mem = page.getByTestId('mem-progress');
      await expect(cpu).toHaveAttribute('aria-valuenow', '12.34', { timeout: 3000 });
      for (const bar of [cpu, mem]) {
        await expect(bar).toHaveAttribute('role', 'progressbar');
        await expect(bar).toHaveAttribute('aria-valuemin', '0');
        await expect(bar).toHaveAttribute('aria-valuemax', '100');
      }
      await expect(page.getByTestId('cpu-section')).toContainText(msg('monitorStr.cpuRatio'));
      await expect(page.getByTestId('cpu-detail'))
        .toHaveText(`( ${msg('monitorStr.coreCount')}:4 / ${msg('monitorStr.threadCount')}:8 )`);
      await expect(page.getByTestId('mem-section')).toContainText(msg('monitorStr.memUse'));
      await expect(mem).toHaveAttribute('aria-valuenow', '45.6');
      await expect(page.getByTestId('mem-detail')).toHaveText(`( ${msg('monitorStr.used')}:1.00G / ${msg('monitorStr.total')}:8.00G )`);
      release();
      await expect(cpu).toHaveAttribute('aria-valuenow', '56.78');
      await expect(mem).toHaveAttribute('aria-valuenow', '67.89');
      await expect(page.getByTestId('mem-detail')).toHaveText(`( ${msg('monitorStr.used')}:2.00G / ${msg('monitorStr.total')}:8.00G )`);
    });
  });

  test('disk rows and empty state', async ({ browser }) => {
    const disks = [
      { path: '<b>e624-a</b>', used: '1.00G', total: '2.00G', percent: 50 },
      { path: '/e624-b', used: '3.00G', total: '8.00G', percent: 37.5 },
    ];
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page, { isInit: true, disks });
      const rows = page.getByTestId('disk-row');
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0).getByTestId('disk-label')).toHaveText('<b>e624-a</b> (1.00G / 2.00G)');
      await expect(rows.nth(1).getByTestId('disk-label')).toHaveText('/e624-b (3.00G / 8.00G)');
      await expect(rows.nth(0).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
      await expect(rows.nth(1).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '37.5');
      await expect(page.getByTestId('disk-header')).toHaveText(msg('monitorStr.diskUse'));
      await expect(page.locator('[data-testid="disk-section"] b')).toHaveCount(0);
      await expect(page.getByTestId('disk-empty')).toHaveCount(0);

      await page.unroute(PAGE_DATA);
      await openVue(page, { isInit: true, disks: [] });
      await expect(page.getByTestId('disk-empty')).toHaveText(msg('commonStr.noData'));
      await expect(rows).toHaveCount(0);
    });
  });
});

test.describe('e624 vue net chart in another time zone', () => {
  test.use({ timezoneId: 'Pacific/Kiritimati' });

  test('net chart title legend axis and last ten points', async ({ page }) => {
    test.setTimeout(90000);
    // 標題、圖例與 y 軸的 kB/s 畫在 canvas 上讀不到，由 NetChart.test.ts 驗 setOption 的內容
    await sessionPage(page, TEST_ADMIN, TEST_PASS);
    const errors = trackPageErrors(page);
    let responses = 0;
    await page.route('**' + NETWORK, async (route) => {
      const value = Math.min(responses + 1, 12);
      await route.fulfill(okJson({ send: value, receive: value + 0.5, time: '00:00:00' }));
      responses += 1;
    });
    await openVue(page);
    const chart = page.getByTestId('net-chart');
    await expect(chart).toHaveAttribute('role', 'img');
    await expect.poll(() => responses, { timeout: 45000 }).toBeGreaterThanOrEqual(12);
    await expect(chart).toHaveAttribute('data-point-count', '10');
    const last = await chart.getAttribute('data-last-time');
    expect(last).toMatch(/^\d\d:\d\d:\d\d$/);
    expect(last).not.toBe('00:00:00');
    const hour = await page.evaluate(() => new Date().getHours());
    expect(Number(last.slice(0, 2))).toBe(hour);
    await expect(chart).toHaveAttribute('aria-label', fmt('monitorStr.netChartLabel', 12, 12.5));
    expect(errors).toEqual([]);
  });
});

test.describe('e624 vue net chart', () => {
  test('net chart tooltip colors and resize', async ({ browser }, info) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      // 版面寬度看視窗與外框面板：明確設成 1440、左選單與 AI 面板都展開
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => {
        try {
          localStorage.setItem('nwu.shell.leftCollapsed', 'false');
          localStorage.setItem('nwu.shell.rightCollapsed', 'false');
        } catch { /* about:blank */ }
      });
      const shellReady = (left, right) => page.waitForFunction(([l, r]) => document.body?.dataset.adminShell === 'active'
        && document.body.style.getPropertyValue('--admin-shell-left') === l
        && document.body.style.getPropertyValue('--admin-shell-right') === r, [left, right]);
      await page.route('**' + NETWORK, (route) => route.fulfill(okJson({ send: 3, receive: 7.25, time: '00:00:00' })));
      await openVue(page);
      await shellReady('200px', '300px');
      const chart = page.getByTestId('net-chart');
      const canvas = chart.locator('canvas').first();
      // canvas 與容器同一刻的寬度，加上版面欄數
      const measure = () => chart.evaluate((el) => ({
        canvas: el.querySelector('canvas').getBoundingClientRect().width,
        container: el.clientWidth,
        columns: getComputedStyle(el.closest('[data-testid="monitor-grid"]')).gridTemplateColumns.split(' ').length,
      }));
      const fits = async () => {
        const { canvas: width, container } = await measure();
        return Math.abs(width - container) <= 2;
      };
      await expect(canvas).toBeVisible();
      await expect.poll(fits).toBe(true);
      await expect.poll(async () => Number(await chart.getAttribute('data-point-count'))).toBeGreaterThanOrEqual(2);
      // 兩條線的顏色有套用（舊頁沒有）
      const before = await seriesPixels(chart);
      expect(before.send.count).toBeGreaterThan(0);
      expect(before.receive.count).toBeGreaterThan(0);
      expect(before.send.legend).not.toBeNull();

      const box = await canvas.boundingBox();
      const center = { x: box.width / 2, y: box.height / 2 };
      await canvas.hover({ position: center });
      const tooltip = chart.locator('div').filter({ hasText: 'kB/s' }).last();
      await expect(tooltip).toContainText(`${msg('monitorStr.send')}: 3 kB/s`);
      await expect(tooltip).toContainText(`${msg('monitorStr.receive')}: 7.25 kB/s`);

      // 關掉發送：圖例點一下，再 hover 只剩接收一列
      await canvas.click({ position: before.send.legend });
      await expect.poll(async () => (await seriesPixels(chart)).send.count).toBe(0);
      await page.mouse.move(0, 0);
      await canvas.hover({ position: { x: center.x + 5, y: center.y } });
      await expect(tooltip).toContainText(`${msg('monitorStr.receive')}: 7.25 kB/s`);
      await expect(tooltip).not.toContainText(msg('monitorStr.send'));

      // 1440 改 1000：都是兩欄，容器變窄，canvas 跟著變窄（ResizeObserver → resize()）
      await expect.poll(fits).toBe(true);
      const widths = { 1440: await measure() };
      expect(widths[1440].columns).toBe(2);
      await page.setViewportSize({ width: 1000, height: 900 });
      await shellReady('200px', '0px');
      await expect.poll(async () => (await fits()) && (await measure()).canvas < widths[1440].canvas).toBe(true);
      widths[1000] = await measure();
      expect(widths[1000].columns).toBe(2);

      // 900 變一欄，容器反而變寬：canvas 仍等於容器寬，而且和 1440 時不同
      await page.setViewportSize({ width: 900, height: 900 });
      await expect.poll(async () => {
        const width = (await canvas.boundingBox()).width;
        const container = await chart.evaluate((el) => el.clientWidth);
        return Math.abs(width - container) <= 2 && Math.abs(width - box.width) > 2;
      }).toBe(true);
      widths[900] = await measure();
      console.log(info.title, JSON.stringify(widths));
      info.annotations.push({ type: 'net-chart-widths', description: JSON.stringify(widths) });
      const wide = (await canvas.boundingBox()).width;
      await chart.evaluate((el) => { el.parentElement.style.width = '300px'; });
      await expect.poll(async () => (await canvas.boundingBox()).width).toBeLessThan(wide);
    });
  });

  test('polling does not overlap and pauses when hidden', async ({ browser }) => {
    test.setTimeout(90000);
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const log = [];
      let inFlight = 0;
      let maxInFlight = 0;
      page.on('request', (req) => {
        const path = pathOf(req);
        if (path !== LOAD && path !== NETWORK) return;
        log.push({ path, at: Date.now() });
        if (path === LOAD) maxInFlight = Math.max(maxInFlight, ++inFlight);
      });
      const done = (req) => {
        if (pathOf(req) === LOAD) inFlight -= 1;
      };
      page.on('requestfinished', done);
      page.on('requestfailed', done);
      // load 每次延遲 3 秒
      await page.route('**' + LOAD, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        await route.fulfill(okJson(LOAD_A));
      });
      await openVue(page);
      await page.waitForTimeout(8000);
      expect(maxInFlight).toBe(1);
      expect(log.filter((e) => e.path === LOAD).length).toBeGreaterThanOrEqual(2);

      await setHidden(page, true);
      // 事件回報有延遲：隱藏前一刻送出的請求可能晚一點才收到
      const hiddenAt = Date.now() + 300;
      await page.waitForTimeout(5000);
      expect(log.filter((e) => e.at > hiddenAt)).toEqual([]);

      // 回前景的請求在 setHidden 的 evaluate 裡同步送出，可能比 evaluate 回傳更早被記錄：先記長度，只算之後新增的
      const before = log.length;
      await setHidden(page, false);
      await expect.poll(() => [LOAD, NETWORK].map((p) => log.slice(before).filter((e) => e.path === p).length), { timeout: 1000 })
        .toEqual([1, 1]);
      await page.waitForTimeout(1000);
      expect(maxInFlight).toBe(1);
    });
  });

  test('load or network failure shows reload', async ({ browser }) => {
    test.setTimeout(90000);
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const network = [];
      page.on('request', (req) => {
        if (pathOf(req) === NETWORK) network.push(Date.now());
      });
      await page.route('**' + NETWORK, (route) => route.fulfill({ status: 500, body: '' }));
      await openVue(page);
      const netError = page.getByTestId('network-error');
      await expect(netError).toContainText(msg('spaStr.loadFailed'));
      await expect(netError).toHaveAttribute('role', 'alert');
      const failedAt = Date.now();
      await page.waitForTimeout(6000);
      expect(network.filter((at) => at > failedAt)).toEqual([]);

      await page.unroute('**' + NETWORK);
      await page.route('**' + NETWORK, (route) => route.fulfill(okJson({ send: 1, receive: 2, time: '00:00:00' })));
      const chart = page.getByTestId('net-chart');
      await expect(page.getByTestId('network-reload')).toHaveText(msg('spaStr.reload'));
      await page.getByTestId('network-reload').click();
      await expect(netError).toHaveCount(0);
      await expect.poll(async () => Number(await chart.getAttribute('data-point-count')), { timeout: 8000 }).toBeGreaterThanOrEqual(2);

      await page.route('**' + LOAD, (route) => route.fulfill({ json: { success: false, status: '500', msg: 'e624' } }));
      const loadError = page.getByTestId('load-error');
      await expect(loadError).toContainText(msg('spaStr.loadFailed'));
      await expect(loadError).toHaveAttribute('role', 'alert');
      await page.unroute('**' + LOAD);
      await page.route('**' + LOAD, (route) => route.fulfill(okJson(LOAD_B)));
      await expect(page.getByTestId('load-reload')).toHaveText(msg('spaStr.reload'));
      await page.getByTestId('load-reload').click();
      await expect(loadError).toHaveCount(0);
      await expect(page.getByTestId('cpu-progress')).toHaveAttribute('aria-valuenow', '56.78');
    });
  });
});

test.describe('e624 vue init guide', () => {
  test('init guide steps and checks', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const saves = [];
      await page.route('**' + SAVE, async (route) => {
        saves.push(formOf(route.request()));
        await route.fulfill({ json: { success: true, status: '200' } });
      });
      await openVue(page, { isInit: false, nginxExe: 'e624-exe', nginxDir: 'e624-dir' });
      const guide = guideModal(page);
      await expect(guide).toBeVisible();
      await expect(guide.locator('.ant-modal-title')).toHaveText(msg('monitorStr.init'));
      await expect(guide.getByRole('radio', { name: msg('monitorStr.install0'), exact: true })).toBeChecked();

      // install0：直接提交 → nginx、空目錄，成功整頁重新載入
      let reloaded = page.waitForEvent('load');
      await submitIn(guide).click();
      await reloaded;
      expect(saves).toEqual([{ nginxExe: 'nginx', nginxDir: '' }]);

      // 重新載入後照舊再自動開；install1 → 第二步，預填 pageData 的值
      await expect(guide).toBeVisible();
      await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
      await submitIn(guide).click();
      await expect(guide.getByTestId('guide-step2')).toBeVisible();
      await expect(guide.locator('#guide-exe')).toHaveValue('e624-exe');
      await expect(guide.locator('#guide-dir')).toHaveValue('e624-dir');

      // 兩個選檔鈕都能用鍵盤開關選檔器
      for (const id of ['guide-pick-exe', 'guide-pick-dir']) {
        const button = guide.getByTestId(id);
        await expect(button).toHaveAccessibleName(msg('commonStr.selectPath'));
        await button.focus();
        await page.keyboard.press('Enter');
        const picker = page.locator('.ant-modal').filter({ has: page.locator('.ant-modal-title', { hasText: msg('commonStr.selectFile') }) });
        await expect(picker).toBeVisible();
        await picker.getByRole('button', { name: buttonName('commonStr.close') }).click();
        await expect(picker).toBeHidden();
      }

      const error = guide.getByTestId('guide-error');
      await guide.locator('#guide-exe').fill('');
      await guide.getByTestId('guide-submit').click();
      await expect(error).toHaveText(msg('monitorStr.exeAlert'));
      await expect(error).toHaveAttribute('role', 'alert');
      await guide.locator('#guide-exe').fill('e624-exe');
      await guide.locator('#guide-dir').fill('');
      await guide.getByTestId('guide-submit').click();
      await expect(error).toHaveText(msg('monitorStr.dirAlert'));
      expect(saves).toHaveLength(1);

      await guide.getByTestId('guide-back').click();
      await expect(guide.getByTestId('guide-step1')).toBeVisible();
      await expect(guide.getByTestId('guide-step2')).toHaveCount(0);
    });
  });

  test('init guide can close and reopen', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page, { isInit: false });
      const guide = guideModal(page);
      await expect(guide).toBeVisible();
      // 真的點遮罩：antd 的 .ant-modal-wrap 蓋在 mask 上，點在對話框外的左上角，接到點擊的是 wrap；點了不關
      const wrap = page.locator('.ant-modal-wrap').filter({ has: guide });
      const dialog = await guide.boundingBox();
      const outside = { x: 5, y: 5 };
      expect(outside.x < dialog.x && outside.y < dialog.y).toBe(true);
      await wrap.click({ position: outside });
      await page.waitForTimeout(500);
      await expect(guide).toBeVisible();
      await expect(guide.getByTestId('guide-step1')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(guide).toBeHidden();
      await expect(page.locator('.ant-modal-mask:visible')).toHaveCount(0);
      const notice = page.getByTestId('init-notice');
      await expect(notice).toContainText(msg('monitorStr.initPending'));
      // 其餘卡片可操作：儀表板的期間切換沒有被遮住
      await page.locator('#dashboardApp .ant-radio-button-wrapper').first().click({ trial: true });

      const reopen = page.getByTestId('init-open');
      await expect(reopen).toHaveText(msg('monitorStr.init'));
      await reopen.click();
      await expect(guide).toBeVisible();
      await expect(guide.getByTestId('guide-step1')).toBeVisible();

      // 第二步用關閉鈕關掉，重開回第一步
      await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
      await submitIn(guide).click();
      await expect(guide.getByTestId('guide-step2')).toBeVisible();
      await guide.locator('.ant-modal-close').click();
      await expect(guide).toBeHidden();
      await reopen.click();
      await expect(guide.getByTestId('guide-step1')).toBeVisible();
      await expect(guide.getByTestId('guide-step2')).toHaveCount(0);
    });
  });

  // 以下三則：換步驟或關掉選檔器後，焦點要留在對話框裡，Esc 才關得掉引導。只用真的點擊與按鍵，不手動 focus 對話框
  test('init guide closes with Esc on step two', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page, { isInit: false });
      const guide = guideModal(page);
      const step1 = guide.getByTestId('guide-step1');
      const step2 = guide.getByTestId('guide-step2');
      const pending = page.getByTestId('init-notice').getByText(msg('monitorStr.initPending'), { exact: true });
      await expect(guide).toBeVisible();

      // 滑鼠按下一步
      await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
      await submitIn(guide).click();
      await expect(step2).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(guide).toBeHidden();
      await expect(pending).toBeVisible();

      // 重開回第一步，改用鍵盤按下一步
      await page.getByTestId('init-open').click();
      await expect(step1).toBeVisible();
      await expect(step2).toHaveCount(0);
      await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
      await page.keyboard.press('Tab');
      await expect(submitIn(guide)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(step2).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(guide).toBeHidden();
      await expect(pending).toBeVisible();
      await page.getByTestId('init-open').click();
      await expect(step1).toBeVisible();
      await expect(step2).toHaveCount(0);
    });
  });

  test('init guide closes with Esc after going back to step one', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page, { isInit: false });
      const guide = guideModal(page);
      await expect(guide).toBeVisible();
      await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
      await submitIn(guide).click();
      await expect(guide.getByTestId('guide-step2')).toBeVisible();
      await guide.getByTestId('guide-back').click();
      await expect(guide.getByTestId('guide-step1')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(guide).toBeHidden();
    });
  });

  test('init guide closes with Esc after the file picker closes', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page, { isInit: false });
      const guide = guideModal(page);
      const picker = page.locator('.ant-modal').filter({ has: page.locator('.ant-modal-title', { hasText: msg('commonStr.selectFile') }) });
      await expect(guide).toBeVisible();
      for (const id of ['guide-pick-exe', 'guide-pick-dir']) {
        await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
        await submitIn(guide).click();
        await guide.getByTestId(id).click();
        await expect(picker).toBeVisible();
        await picker.getByRole('button', { name: buttonName('commonStr.close') }).click();
        await expect(picker).toBeHidden();
        await expect(guide.getByTestId('guide-step2')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(guide).toBeHidden();
        await page.getByTestId('init-open').click();
        await expect(guide.getByTestId('guide-step1')).toBeVisible();
      }
    });
  });

  test('init guide keeps Tab inside on step two', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page, { isInit: false });
      const guide = guideModal(page);
      await expect(guide).toBeVisible();
      await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
      await submitIn(guide).click();
      await expect(guide.getByTestId('guide-step2')).toBeVisible();

      const where = () => guide.evaluate((el) => (el.contains(document.activeElement) ? 'inside' : document.activeElement.outerHTML.slice(0, 80)));
      await expect.poll(where).toBe('inside');
      // 按的次數比對話框內可停留的元素多，正反向都會繞過頭尾
      for (const key of ['Tab', 'Shift+Tab']) {
        const trail = [];
        for (let i = 0; i < 12; i += 1) {
          await page.keyboard.press(key);
          trail.push(await where());
        }
        expect(trail, key).toEqual(Array(12).fill('inside'));
      }
    });
  });

  test('init guide failure shows message', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      let reply = { json: { success: false, status: '500', msg: 'bad path' } };
      await page.route('**' + SAVE, (route) => route.fulfill(reply));
      await openVue(page, { isInit: false });
      const guide = guideModal(page);
      const error = guide.getByTestId('guide-error');
      await submitIn(guide).click();
      await expect(error).toHaveText('bad path');
      await expect(guide).toBeVisible();

      reply = { status: 500, body: '' };
      await submitIn(guide).click();
      await expect(error).toHaveText(msg('commonStr.errorInfo'));
      await expect(guide).toBeVisible();
    });
  });
});

test.describe('e624 vue roles and dashboard', () => {
  test('limited sees read only notice', async ({ browser }) => {
    const limited = await ensureLimited();
    await withSession(browser, limited.name, limited.pass, async (page) => {
      let n = 0;
      await page.route('**' + LOAD, (route) => route.fulfill(okJson(n++ === 0 ? LOAD_A : LOAD_B)));
      await openVue(page, { isInit: false });
      await expect(page.getByTestId('init-notice')).toHaveText(msg('monitorStr.initPendingReadOnly'));
      await expect(page.locator('.ant-modal')).toHaveCount(0);
      await expect(page.getByRole('button', { name: msg('monitorStr.init'), exact: true })).toHaveCount(0);
      await expect(page.getByTestId('init-open')).toHaveCount(0);
      await expect(page.getByTestId('cpu-progress')).toHaveAttribute('aria-valuenow', '56.78');
      const chart = page.getByTestId('net-chart');
      await expect.poll(async () => Number(await chart.getAttribute('data-point-count'))).toBeGreaterThanOrEqual(1);
      const points = Number(await chart.getAttribute('data-point-count'));
      await expect.poll(async () => Number(await chart.getAttribute('data-point-count')), { timeout: 8000 }).toBeGreaterThan(points);
      await page.locator('#adminShellApp nav a[href$="/adminPage/basic"]').click();
      await expect(page).toHaveURL(/\/adminPage\/basic(\?|$)/);
    });
  });

  test('dashboard embedded with h2', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page);
      const dashboard = page.locator('#app section#dashboardApp');
      await expect(dashboard.locator('.dashboard')).toBeVisible();
      await expect(dashboard.getByTestId('qps-panel')).toBeVisible();
      await expect(dashboard.getByRole('heading', { level: 2, name: msg('dashboardStr.title'), exact: true })).toHaveCount(1);
      await expect(dashboard.locator('h2#dashboard-title')).toHaveCount(1);
      await expect(dashboard.locator('h1')).toHaveCount(0);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('h1')).toHaveText(msg('menuStr.monitor'));
    });
  });

  test('limited has no qps actions on Vue page', async ({ browser }) => {
    const limited = await ensureLimited();
    for (const [name, pass, shown] of [[limited.name, limited.pass, false], [TEST_ADMIN, TEST_PASS, true]]) {
      await withSession(browser, name, pass, async (page) => {
        await routeQpsApplyFailed(page);
        await openVue(page);
        expect(new URL(page.url()).searchParams.has('legacy'), name).toBe(false);
        const panel = page.locator('#dashboardApp').getByTestId('qps-panel');
        await expect(panel.getByTestId('qps-loading')).toHaveCount(0);
        await expect(panel.getByTestId('qps-reason')).toHaveText(msg('dashboardStr.qpsReason_applyFailed'));
        if (shown) {
          await expect(panel.getByTestId('qps-retry'), name).toBeVisible();
          await expect(panel.getByTestId('qps-disable'), name).toBeVisible();
        } else {
          await expect(panel.getByTestId('qps-retry'), name).toHaveCount(0);
          await expect(panel.getByTestId('qps-disable'), name).toHaveCount(0);
        }
      });
    }
  });
});

test.describe('e624 vue node and wording', () => {
  test('remote node note and local dictionary', async ({ browser }) => {
    const descr = 'e624-node';
    const html = await (await root.get(VUE_URL)).text();
    // 真的節點收到 legacy=1 會回舊頁；stub 照做，回落時才不會一直重新載入殼
    const legacyHtml = await (await root.get(VUE_URL + '?legacy=1')).text();
    const dictionary = (await (await root.get('/adminPage/i18n')).json()).obj;
    const stripped = {
      ...dictionary,
      messages: Object.fromEntries(Object.entries(dictionary.messages).filter(([key]) => !/^(monitorStr|dashboardStr)\./.test(key))),
    };
    const sendJson = (obj) => (req, res) => {
      res.setHeader('Content-Type', 'application/json;charset=utf-8');
      res.end(JSON.stringify({ success: true, status: '200', obj }));
    };
    const stub = await startRemoteStub();
    let nodeId;
    let ctx;
    try {
      stub.set(VUE_URL, (req, res, body) => {
        res.setHeader('Content-Type', 'text/html;charset=utf-8');
        // 轉發的頁面請求是 POST，原本的 query 可能在網址或 body
        const legacy = [new URL(req.url, 'http://stub').searchParams, new URLSearchParams(body)].some((p) => p.get('legacy') === '1');
        res.end(legacy ? legacyHtml : html);
      });
      stub.set('/adminPage/monitor/pageData', sendJson({ disks: [], isInit: true, nginxExe: 'nginx', nginxDir: '' }));
      stub.set(LOAD, sendJson(LOAD_A));
      stub.set(NETWORK, sendJson({ send: 1, receive: 2, time: '00:00:00' }));
      stub.set('/adminPage/i18n', sendJson(stripped));
      ctx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
      const added = await (await apiPost(root, '/adminPage/remote/addOver', {
        form: { protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr, code: TEST_CAPTCHA, ip: stub.host, port: String(stub.port), parentId: '' },
      })).json();
      expect(added.success, JSON.stringify(added)).toBe(true);
      const rows = (await (await root.get('/adminPage/remote/allTable')).json()).data;
      nodeId = rows.find((row) => row.ip === stub.host && row.port === stub.port)?.id;
      expect(nodeId).toBeTruthy();

      const page = await ctx.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      const errors = trackPageErrors(page);
      const dictionaryHeaders = [];
      page.on('request', (req) => {
        if (pathOf(req) === '/adminPage/i18n') dictionaryHeaders.push(req.headers()['x-local-page'] ?? null);
      });
      expect((await (await apiPost(ctx.request, '/adminPage/remote/change', { form: { id: nodeId } })).json()).success).toBe(true);
      await page.goto(VUE_URL);
      await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
      const note = page.getByTestId('node-note');
      await expect(note).toHaveText(fmt('monitorStr.nodeNote', descr));
      const noteBox = await note.boundingBox();
      expect(noteBox.y).toBeLessThan((await page.getByTestId('system-card').boundingBox()).y);
      await expect(page.getByTestId('cpu-progress')).toHaveAttribute('aria-valuenow', '12.34');
      expect(dictionaryHeaders).toContain('monitor');
      expect(stub.calls.filter((call) => call.path === '/adminPage/i18n')).toHaveLength(0);
      const text = await page.locator('#app').innerText();
      expect(text).not.toContain('monitorStr.');
      expect(text).not.toContain('dashboardStr.');

      expect((await (await apiPost(ctx.request, '/adminPage/remote/change', { form: { id: 'local' } })).json()).success).toBe(true);
      await openVue(page);
      await expect(page.getByTestId('system-card')).toBeVisible();
      await expect(page.getByTestId('node-note')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      // 每一步各自 finally：前一步失敗也照樣切回本機、關 context、刪節點、關 stub
      try {
        if (ctx) await apiPost(ctx.request, '/adminPage/remote/change', { form: { id: 'local' } });
      } finally {
        try {
          await ctx?.close();
        } finally {
          try {
            // addOver 成功但還沒查到 id 就失敗時，用 stub 的位址補查
            if (!nodeId) {
              const rows = (await (await root.get('/adminPage/remote/allTable')).json()).data ?? [];
              nodeId = rows.find((row) => row.ip === stub.host && row.port === stub.port)?.id;
            }
            if (nodeId) expect((await (await apiPost(root, '/adminPage/remote/del', { form: { id: nodeId } })).json()).success).toBe(true);
          } finally {
            await stub.close();
          }
        }
      }
    }
  });

  test('zh_TW wording on Vue page', async ({ browser }) => {
    const original = (await (await root.get('/adminPage/i18n')).json()).obj.lang;
    try {
      expect((await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang: 'zh_TW' } })).json()).success).toBe(true);
      await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
        // 共用的 msg() 是開跑時抓的預設字典；切成 zh_TW 後重抓，用繁中標題比對
        const tw = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
        await routePageData(page, { isInit: true });
        await page.goto(VUE_URL);
        await expect(page.locator('#app h1')).toHaveText(tw['menuStr.monitor']);
        await expect(page.getByTestId('cpu-detail')).toContainText(':');
        const text = await page.locator('#app').innerText();
        expect(text).toContain('CPU 使用率');
        expect(text).toContain('記憶體使用');
        for (const word of ['內存', '線程', '磁盤']) expect(text).not.toContain(word);
      });
    } finally {
      expect((await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang: original } })).json()).success).toBe(true);
    }
  });

  test('net chart legend clickable in en_US 1440, en_US 360 and zh_TW 360', async ({ browser }, info) => {
    test.setTimeout(120000);
    const original = (await (await root.get('/adminPage/i18n')).json()).obj.lang;
    try {
      for (const [lang, width] of [['en_US', 1440], ['en_US', 360], ['zh_TW', 360]]) {
        const label = `${lang} ${width}`;
        expect((await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang } })).json()).success, label).toBe(true);
        const dictionary = (await (await root.get('/adminPage/i18n')).json()).obj;
        expect(dictionary.lang, label).toBe(lang);
        await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
          await page.setViewportSize({ width, height: 900 });
          await routePageData(page, { isInit: true });
          await page.route('**' + NETWORK, (route) => route.fulfill(okJson({ send: 3, receive: 7.25, time: '00:00:00' })));
          await page.goto(VUE_URL);
          await expect(page.locator('#app h1'), label).toHaveText(dictionary.messages['menuStr.monitor']);
          const chart = page.getByTestId('net-chart');
          const canvas = chart.locator('canvas').first();
          await expect.poll(async () => Number(await chart.getAttribute('data-point-count')), { message: label }).toBeGreaterThanOrEqual(2);
          const before = await seriesPixels(chart);
          expect(before.send.count, label).toBeGreaterThan(0);
          expect(before.send.legend, label).not.toBeNull();
          expect(before.receive.legend, label).not.toBeNull();
          await chart.scrollIntoViewIfNeeded();
          await info.attach(`net-chart-${lang}-${width}.png`, { body: await chart.screenshot(), contentType: 'image/png' });

          // 點「發送」圖例：該線像素變 0；再點一次恢復
          await canvas.click({ position: before.send.legend });
          await expect.poll(async () => (await seriesPixels(chart)).send.count, { message: label }).toBe(0);
          await canvas.click({ position: before.send.legend });
          await expect.poll(async () => (await seriesPixels(chart)).send.count, { message: label }).toBeGreaterThan(0);
        });
      }
    } finally {
      expect((await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang: original } })).json()).success).toBe(true);
    }
  });
});

test.describe('e624 vue against legacy', () => {
  test('same request params as legacy', async ({ browser }) => {
    test.setTimeout(120000);
    // 原值在改動前讀好；清空移進 try，中途失敗 finally 也會寫回
    const original = (await (await root.get('/adminPage/monitor/pageData')).json()).obj;
    try {
      // 舊頁的彈窗看的是伺服器實值：先由超管清空
      expect((await (await apiPost(root, SAVE, { form: { nginxExe: '', nginxDir: '' } })).json()).success).toBe(true);
      await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
        // 舊頁與 Vue 版各用自己的 listener 記錄：舊頁那份離開舊頁後才移除，Vue 那份之後才掛上
        const seen = { legacy: [], vue: [] };
        const recorder = (list) => (req) => {
          const path = pathOf(req);
          if ([SAVE, LOAD, NETWORK].includes(path)) list.push({ path, method: req.method(), params: formOf(req) });
        };
        /** 三個路徑都出現過（舊頁 setInterval 滿 1 秒才發第一個 load，不能看機器快慢） */
        const allSeen = (list) => [SAVE, LOAD, NETWORK].every((p) => list.some((e) => e.path === p));
        const legacyRecorder = recorder(seen.legacy);
        page.on('request', legacyRecorder);
        await page.route('**' + SAVE, (route) => route.fulfill({ json: { success: true, status: '200' } }));
        const saves = (list) => list.filter((e) => e.path === SAVE).map((e) => e.params);

        await page.goto('/adminPage/monitor?legacy=1');
        const layer = page.locator('.layui-layer #nginxGuideDiv');
        await expect(layer).toBeVisible();
        let reloaded = page.waitForEvent('load');
        await submitIn(layer.locator('#selectForm')).click();
        await reloaded;
        await expect(layer).toBeVisible();
        await page.evaluate(() => {
          document.getElementById('check1').checked = true;
          document.getElementById('check0').checked = false;
          window.selectNginxGiudeOver();
        });
        await page.locator('#nginxExe').fill('nginx');
        await page.locator('#nginxDir').fill(TEST_DATA_DIR);
        reloaded = page.waitForEvent('load');
        await submitIn(layer.locator('#addForm')).click();
        await reloaded;
        await expect.poll(() => allSeen(seen.legacy)).toBe(true);
        // 先離開舊頁再停止記錄，舊頁的輪詢才不會混進 Vue 那份
        await page.goto('about:blank');
        page.off('request', legacyRecorder);
        page.on('request', recorder(seen.vue));

        await routePageData(page, { isInit: false });
        await page.goto(VUE_URL);
        const guide = guideModal(page);
        await expect(guide).toBeVisible();
        reloaded = page.waitForEvent('load');
        await submitIn(guide).click();
        await reloaded;
        await expect(guide).toBeVisible();
        await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
        await submitIn(guide).click();
        await guide.locator('#guide-exe').fill('nginx');
        await guide.locator('#guide-dir').fill(TEST_DATA_DIR);
        reloaded = page.waitForEvent('load');
        await guide.getByTestId('guide-submit').click();
        await reloaded;
        await expect.poll(() => allSeen(seen.vue)).toBe(true);

        expect(saves(seen.legacy)).toEqual([{ nginxExe: 'nginx', nginxDir: '' }, { nginxExe: 'nginx', nginxDir: TEST_DATA_DIR }]);
        expect(saves(seen.vue)).toEqual(saves(seen.legacy));
        for (const side of ['legacy', 'vue']) {
          for (const path of [SAVE, LOAD, NETWORK]) {
            const calls = seen[side].filter((e) => e.path === path);
            expect(calls.length, `${side} ${path}`).toBeGreaterThan(0);
            expect(new Set(calls.map((e) => e.method)), `${side} ${path}`).toEqual(new Set(['POST']));
          }
          for (const path of [LOAD, NETWORK]) {
            expect(seen[side].filter((e) => e.path === path).every((e) => Object.keys(e.params).length === 0), `${side} ${path}`).toBe(true);
          }
        }
      });
    } finally {
      expect((await (await apiPost(root, SAVE, { form: { nginxExe: original.nginxExe, nginxDir: original.nginxDir } })).json()).success).toBe(true);
      const after = (await (await root.get('/adminPage/monitor/pageData')).json()).obj;
      expect([after.nginxExe, after.nginxDir]).toEqual([original.nginxExe, original.nginxDir]);
    }
  });

  test('dashboard styles load on legacy and Vue pages', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      for (const url of ['/adminPage/monitor?legacy=1', VUE_URL]) {
        if (url === VUE_URL) {
          await openVue(page);
        } else {
          await page.goto(url);
          await closeNginxGuide(page);
        }
        const header = page.locator('#dashboardApp .dash-header');
        await expect(header, url).toBeVisible();
        expect(await header.evaluate((el) => getComputedStyle(el).display), url).toBe('flex');
        expect(await page.locator('#dashboardApp .dash-title').evaluate((el) => getComputedStyle(el).fontSize), url).toBe('20px');
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Task 3：既有 E2E 共用的 closeNginxGuide（用伺服器實值，不以 page.route 改 isInit）
// ---------------------------------------------------------------------------

test.describe.serial('e624 closeNginxGuide', () => {
  let original;

  const savePaths = async (nginxExe, nginxDir) => {
    const saved = await (await apiPost(root, SAVE, { form: { nginxExe, nginxDir } })).json();
    expect(saved.success, JSON.stringify(saved)).toBe(true);
  };

  test.beforeAll(async () => {
    const { nginxExe, nginxDir } = (await (await root.get('/adminPage/monitor/pageData')).json()).obj;
    original = { nginxExe, nginxDir };
  });

  test.afterAll(async () => {
    if (original) await savePaths(original.nginxExe, original.nginxDir);
  });

  test('closeNginxGuide closes a late Vue guide', async ({ browser }) => {
    await savePaths('', '');
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      // 只延後、不改回應：引導比 h1 晚出現
      await page.route(PAGE_DATA, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
      });
      await page.goto(VUE_URL);
      await closeNginxGuide(page);
      const pending = page.getByTestId('init-notice').getByText(msg('monitorStr.initPending'), { exact: true });
      await expect(pending).toBeVisible();
      await expect(page.locator('.ant-modal-mask:visible')).toHaveCount(0);

      // 同一次載入再呼叫：立刻返回，不等第二個引導
      let timer;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), 2000); });
      const winner = await Promise.race([closeNginxGuide(page).then(() => 'closed'), timeout]);
      clearTimeout(timer);
      expect(winner).toBe('closed');
      await expect(pending).toBeVisible();

      await page.locator('#adminShellApp nav a[href$="/adminPage/basic"]').click();
      await expect(page).toHaveURL(/\/adminPage\/basic(\?|$)/);
    });
  });

  test('closeNginxGuide is a no-op when nginx is set', async ({ browser }) => {
    await savePaths('nginx', '');
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await page.goto(VUE_URL);
      await closeNginxGuide(page);
      await expect(page.getByTestId('system-card')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  });
});
