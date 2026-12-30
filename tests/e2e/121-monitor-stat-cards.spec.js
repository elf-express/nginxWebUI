/**
 * E-838：監控首頁 /adminPage/monitor 的 CPU、記憶體、硬碟併入上排統計卡。
 *
 * 保護的行為：統計卡共 8 張、順序固定，後三張的值來自 monitor/load 與 pageData 的 diskSummary；
 * 只看內容區寬度（不是視窗寬度）排成 8、4、2 欄，而且不出現橫向捲軸；
 * diskSummary 是 null 或整個欄位不存在（舊節點）時顯示「—」，不當成錯誤；真實後端的回應也能顯示。
 * 為什麼單元測試抓不到：jsdom 沒有版面，量不到 clientWidth、卡片落在第幾列與橫向溢出，
 * 也不會跑 ResizeObserver；內容區寬度還要扣掉外框的左選單、AI 面板與頁面內距，只有整頁在真瀏覽器裡才有。
 *
 * 外部條件（load、pageData、儀表板三個端點）以 page.route 造，只作用在該測試的 page。
 * 不寫入伺服器資料，沒有要還原的東西；真的要寫入時前綴用 e838-。每案結尾斷言沒有 pageerror。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, loginAs, newSessionAs, closeNginxGuide } = require('./helpers');

const VUE_URL = '/adminPage/monitor';
const PAGE_DATA = '/adminPage/monitor/pageData';
const LOAD = '/adminPage/monitor/load';
const DASHBOARD = '/adminPage/dashboard';
const DASH = '—';
const CARDS = ['requests', 'uniqueIps', 'status4xx', 'status5xx', 'wafBlocks', 'cpu', 'mem', 'disk'];
const LOAD_DATA = { cpuRatio: '0.75%', memRatio: '44.81%', cpuCount: 4, threadCount: 8, usedMemory: '3.5 GiB', totalMemorySize: '7.8 GiB' };
const DISK_SUMMARY = { used: '6.6 GiB', total: '26.7 GiB', percent: 24.8 };
const DISKS = [
  { path: '/etc/hosts', used: '6.6 GiB', total: '26.7 GiB', percent: 24.8 },
  { path: '/home/nginxWebUI', used: '6.6 GiB', total: '26.7 GiB', percent: 24.8 },
];
const HOUR = 3_600_000;

let root, messages;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterAll(async () => {
  await root?.dispose();
});

function msg(key) {
  const value = messages[key];
  expect(value, `missing ${key}`).toBeTruthy();
  return value;
}

const okJson = (obj) => ({ json: { success: true, status: '200', obj } });
const usageText = (used, total) => `( ${msg('monitorStr.used')}:${used} / ${msg('monitorStr.total')}:${total} )`;

/** 開一個登入的瀏覽器 context，跑完斷言沒有 pageerror 並關閉；AI 面板的狀態在開頁前寫好 */
async function withSession(browser, { aiPanel }, fn) {
  const ctx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  try {
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((collapsed) => {
      localStorage.setItem('nwu.shell.leftCollapsed', 'false');
      localStorage.setItem('nwu.shell.rightCollapsed', String(collapsed));
    }, aiPanel === 'collapsed');
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await fn(page);
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
}

/** 儀表板自己的端點也給固定回應：有曲線與排行，量橫向溢出時才包含圖表 */
async function routeDashboard(page) {
  const now = Date.now();
  const start = Math.floor(now / HOUR) * HOUR - 3 * HOUR;
  const buckets = [10, 20, 15, 30].map((count, i) => ({ at: start + i * HOUR, count }));
  const section = (data) => ({ status: 'complete', reason: '', observedFrom: now - 24 * HOUR, observedTo: now, data });
  const replies = {
    servers: [],
    qps: { status: 'unavailable', reason: 'applyFailed' },
    snapshot: {
      generatedAt: now,
      from: now - 24 * HOUR,
      to: now,
      serverId: '',
      traffic: section({
        requests: 12345,
        uniqueIps: 321,
        status4xx: 77,
        status5xx: 9,
        statuses: [{ code: 200, count: 12259 }, { code: 404, count: 77 }, { code: 500, count: 9 }],
        buckets,
        countries: [{ code: 'US', count: 9000 }, { code: 'JP', count: 3345 }],
      }),
      waf: section({
        blocks: 42,
        attackIps: 5,
        buckets,
        categories: [{ key: 'crs-scanner', count: 42 }],
        recent: [{ time: now - 60_000, ip: '203.0.113.7', country: 'US' }],
        lastSyncAt: now - 30_000,
        syncedUntil: now,
        retentionDays: 30,
      }),
    },
  };
  for (const [name, obj] of Object.entries(replies)) {
    await page.route((url) => url.pathname === `${DASHBOARD}/${name}`, (route) => route.fulfill(okJson(obj)));
  }
}

/** pageData 外層照真回應，patch 合併進 obj；值是 undefined 的欄位轉成 JSON 後就不存在 */
async function routePageData(page, patch) {
  await page.route((url) => url.pathname === PAGE_DATA, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.obj, { isInit: true, disks: DISKS, diskSummary: DISK_SUMMARY }, patch);
    await route.fulfill({ response, json: body });
  });
}

/** 頁面自己收到的 pageData 回應 */
const pageDataResponse = (page) => page.waitForResponse((res) => new URL(res.url()).pathname === PAGE_DATA);

const stat = (page, name) => page.locator('#dashboardApp').getByTestId(`stat-${name}`);
const statValue = (page, name) => stat(page, name).locator('.stat-value');

/** 以固定回應開頁，等外框啟用、儀表板與系統用量都有值 */
async function openMocked(page, patch = {}) {
  await routeDashboard(page);
  await page.route((url) => url.pathname === LOAD, (route) => route.fulfill(okJson(LOAD_DATA)));
  await routePageData(page, patch);
  await page.goto(VUE_URL);
  await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
  await expect(page.locator('body')).toHaveAttribute('data-admin-shell', 'active');
  await expect(statValue(page, 'requests')).toHaveText('12,345');
  await expect(statValue(page, 'cpu')).toHaveText(LOAD_DATA.cpuRatio);
}

/** 確認 AI 面板真的是這個狀態：展開時內容區右邊留 300 */
async function expectAiPanel(page, state) {
  await expect.poll(() => page.locator('.page-shell-body').evaluate((el) => window.innerWidth - el.getBoundingClientRect().right))
    .toBe(state === 'expanded' ? 300 : 0);
}

const contentWidth = (page) => page.locator('#dashboardApp .dashboard').evaluate((el) => el.clientWidth);

/** 每一列實際有幾張卡：同一列的卡片 y 座標相同。一次量完，避免量到一半版面改變 */
const rowSizes = (page) => page.locator('#dashboardApp [data-testid^="stat-"]').evaluateAll((cards) => {
  const rows = new Map();
  for (const card of cards) {
    const y = Math.round(card.getBoundingClientRect().y);
    rows.set(y, (rows.get(y) ?? 0) + 1);
  }
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, count]) => count);
});

/** 捲動容器（.page-shell-body 的直接子元素 #app，見 shell.css）與儀表板的橫向溢出 */
const overflow = (page) => page.evaluate(() => {
  const extra = (selector) => {
    const el = document.querySelector(selector);
    return el.scrollWidth - el.clientWidth;
  };
  return { container: extra('.page-shell-body > #app'), dashboard: extra('#dashboardApp .dashboard') };
});

/** 兩個 requestAnimationFrame：讓 ResizeObserver 與它引起的 Vue 更新跑完 */
const settleFrames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** 調整視窗到內容區剛好是 target 寬；差多少用量的，左選單、內距或捲軸改變時不必改測試 */
async function setContentWidth(page, target) {
  await expect.poll(async () => {
    const gap = target - (await contentWidth(page));
    if (gap !== 0) {
      const { width, height } = page.viewportSize();
      await page.setViewportSize({ width: width + gap, height });
    }
    return contentWidth(page);
  }, { message: `.dashboard clientWidth ${target}` }).toBe(target);
  // 有些寬度的欄數和前一個寬度相同，不等更新跑完會量到舊的排法
  await settleFrames(page);
}

/** 測試報告要列出每種寬度的欄數與溢出值 */
function record(info, result) {
  const description = JSON.stringify(result);
  console.log(info.title, description);
  info.annotations.push({ type: 'layout', description });
}

test.describe('e838 monitor stat cards', () => {
  test('eight cards in spec order with system values', async ({ browser }) => {
    await withSession(browser, { aiPanel: 'collapsed' }, async (page) => {
      await openMocked(page);
      await expectAiPanel(page, 'collapsed');
      const cards = page.locator('#dashboardApp [data-testid^="stat-"]');
      await expect(cards).toHaveCount(8);
      expect(await cards.evaluateAll((els) => els.map((el) => el.dataset.testid))).toEqual(CARDS.map((name) => `stat-${name}`));
      await expect.poll(() => rowSizes(page)).toEqual([8]);

      await expect(stat(page, 'cpu').locator('.stat-label')).toHaveText(msg('monitorStr.cpuRatio'));
      await expect(statValue(page, 'cpu')).toHaveText('0.75%');
      await expect(stat(page, 'cpu').locator('.stat-sub'))
        .toHaveText(`( ${msg('monitorStr.coreCount')}:4 / ${msg('monitorStr.threadCount')}:8 )`);
      await expect(stat(page, 'mem').locator('.stat-label')).toHaveText(msg('monitorStr.memUse'));
      await expect(statValue(page, 'mem')).toHaveText('44.81%');
      await expect(stat(page, 'mem').locator('.stat-sub')).toHaveText(usageText('3.5 GiB', '7.8 GiB'));
      await expect(stat(page, 'disk').locator('.stat-label')).toHaveText(msg('monitorStr.diskUse'));
      await expect(statValue(page, 'disk')).toHaveText('24.80%');
      await expect(stat(page, 'disk').locator('.stat-sub')).toHaveText(usageText('6.6 GiB', '26.7 GiB'));

      await expect(page.locator('[role="progressbar"]')).toHaveCount(0);
      await expect(page.getByTestId('monitor-grid')).toHaveCount(0);
      const text = await page.locator('body').innerText();
      for (const { path } of DISKS) expect(text).not.toContain(path);
    });
  });

  test('columns follow the content width', async ({ browser }, testInfo) => {
    await withSession(browser, { aiPanel: 'collapsed' }, async (page) => {
      await openMocked(page);
      await expectAiPanel(page, 'collapsed');
      for (const [width, rows] of [[1010, [8]], [1009, [4, 4]], [600, [4, 4]], [599, [2, 2, 2, 2]]]) {
        await setContentWidth(page, width);
        await expect.poll(() => rowSizes(page), { message: `rows at ${width}` }).toEqual(rows);
        // 圖表的畫布要等 ResizeObserver 才縮小，所以用輪詢
        await expect.poll(() => overflow(page), { message: `overflow at ${width}` }).toEqual({ container: 0, dashboard: 0 });
        // 斷言期間寬度沒有變，上面兩項才算是在這個寬度量的
        expect(await contentWidth(page)).toBe(width);
        record(testInfo, { content: width, viewport: page.viewportSize().width, columns: (await rowSizes(page))[0], overflow: await overflow(page) });
      }
    });
  });

  test('1440 with the AI panel open shows four columns in two rows', async ({ browser }, testInfo) => {
    await withSession(browser, { aiPanel: 'expanded' }, async (page) => {
      await openMocked(page);
      await expectAiPanel(page, 'expanded');
      // 欄數的初始值就是 4：先確認內容區寬度真的在 4 欄的範圍，[4, 4] 才是這個寬度該有的結果
      const width = await contentWidth(page);
      expect(width).toBeGreaterThanOrEqual(600);
      expect(width).toBeLessThanOrEqual(1009);
      await expect.poll(() => rowSizes(page)).toEqual([4, 4]);
      await expect.poll(() => overflow(page)).toEqual({ container: 0, dashboard: 0 });
      record(testInfo, { content: width, viewport: page.viewportSize().width, columns: (await rowSizes(page))[0], overflow: await overflow(page) });
    });
  });

  for (const [name, diskSummary] of [['missing', undefined], ['null', null]]) {
    test(`missing or null diskSummary shows a dash (${name})`, async ({ browser }) => {
      await withSession(browser, { aiPanel: 'collapsed' }, async (page) => {
        // 先確認攔截後的回應真的是這一種，兩例才不會變成同一例
        const [response] = await Promise.all([pageDataResponse(page), openMocked(page, { diskSummary })]);
        const { obj } = await response.json();
        expect(Object.hasOwn(obj, 'diskSummary')).toBe(name === 'null');

        await expect(statValue(page, 'disk')).toHaveText(DASH);
        await expect(stat(page, 'disk').locator('.stat-sub')).toHaveText(msg('commonStr.noData'));
        // 限定頁面內容：外框頁首有自己的 role="alert"，和硬碟資料無關
        await expect(page.locator('#app [role="alert"]')).toHaveCount(0);
      });
    });
  }

  test('disk card works with the real response', async ({ browser }) => {
    await withSession(browser, { aiPanel: 'collapsed' }, async (page) => {
      const [response] = await Promise.all([pageDataResponse(page), page.goto(VUE_URL)]);
      const { obj } = await response.json();
      await closeNginxGuide(page);
      await expect(statValue(page, 'disk')).toHaveText(/^(—|\d+\.\d{2}%)$/);
      // 和這一頁收到的回應比，免得有資料卻顯示「—」也算過
      await expect(statValue(page, 'disk')).toHaveText(obj.diskSummary ? `${obj.diskSummary.percent.toFixed(2)}%` : DASH);
    });
  });
});
