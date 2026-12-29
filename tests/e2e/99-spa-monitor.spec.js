// E-624：監控首頁前端（Vue 版、儀表板依角色、標題層級）。
// 資料前綴 e624-；受限帳號以 createLimitedAdmin 建立、afterAll 刪除；改過的狀態在 finally 還原；
// 需要外部條件的 QPS 狀態以 page.route 攔截造出，攔截只作用在該測試的 page；?legacy=1 不起作用，見 116。
// Vue 版的 isInit 一律以 page.route 改寫 pageData 造出；伺服器的 nginx 路徑、語言與節點只在 finally 還原的案例裡改，
// 讀伺服器實值用 API context（不經 page.route）。整份 serial，不並行。
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, apiPost, loginAs, newSessionAs, createLimitedAdmin, closeNginxGuide } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');
const { builtInText, dictionaryText, expectLoadFailed, expectStaysOnLoadFailure, expectStaysOnReadFailure } = require('./fixtures/load-failure');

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

const STATS = ['requests', 'uniqueIps', 'status4xx', 'status5xx', 'wafBlocks', 'cpu', 'mem', 'disk'];
const DISK_SUMMARY = { used: '3.00G', total: '12.00G', percent: 25 };
const XSS = '<img src=x onerror=window.__x=1>';

/** 字典值的 {0}、{1} 位置替換，同 shared/i18n.ts 的 t() */
function fmt(key, ...args) {
  return msg(key).replace(/\{(\d+)\}/g, (whole, index) => (args[index] === undefined ? whole : String(args[index])));
}

/** 上排統計卡（E-838）；label、value、sub、node 是卡片裡的四段文字 */
const stat = (page, name) => page.locator('#dashboardApp').getByTestId(`stat-${name}`);
const statPart = (page, name, part) => stat(page, name).locator(`.stat-${part}`);
const usageText = (used, total) => `( ${msg('monitorStr.used')}:${used} / ${msg('monitorStr.total')}:${total} )`;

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
      await expect(stat(page, 'cpu')).toBeVisible();
      const cards = page.locator('#dashboardApp [data-testid^="stat-"]');
      await expect(cards).toHaveCount(8);
      expect(await cards.evaluateAll((els) => els.map((el) => el.dataset.testid))).toEqual(STATS.map((name) => `stat-${name}`));
      await expect(page.getByTestId('monitor-grid')).toHaveCount(0);
      await expect(page.locator('[data-testid="net-chart"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="net-card"]')).toHaveCount(0);
    });
  });

  for (const [name, pattern, status, textOf] of [
    ['bundle 404', '**/js/spa/monitor.js*', 404, dictionaryText],
    ['i18n 500', '**/adminPage/i18n*', 500, builtInText],
  ]) {
    test('shows load failure once on ' + name, async ({ browser }) => {
      await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
        const text = await textOf(page);
        await page.route(pattern, (route) => route.fulfill({ status, body: '' }));
        await expectStaysOnLoadFailure(page, '/adminPage/monitor?x=1', text, '#netDiv');
      });
    });
  }

  for (const status of [404, 500]) {
    test(`pageData ${status} shows load error`, async ({ browser }) => {
      await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
        const text = await dictionaryText(page);
        await page.route(PAGE_DATA, (route) => route.fulfill({ status, body: '' }));
        await expectStaysOnReadFailure(page, '/adminPage/monitor?x=1', text, '#netDiv');
      });
    });
  }
});

test.describe('e624 vue monitor cards', () => {
  test('system cards update', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const release = await routeLoadSequence(page);
      await openVue(page);
      await expect(statPart(page, 'cpu', 'value')).toHaveText('12.34%', { timeout: 3000 });
      await expect(statPart(page, 'cpu', 'label')).toHaveText(msg('monitorStr.cpuRatio'));
      await expect(statPart(page, 'cpu', 'sub'))
        .toHaveText(`( ${msg('monitorStr.coreCount')}:4 / ${msg('monitorStr.threadCount')}:8 )`);
      await expect(statPart(page, 'mem', 'label')).toHaveText(msg('monitorStr.memUse'));
      await expect(statPart(page, 'mem', 'value')).toHaveText('45.60%');
      await expect(statPart(page, 'mem', 'sub')).toHaveText(usageText('1.00G', '8.00G'));
      release();
      await expect(statPart(page, 'cpu', 'value')).toHaveText('56.78%');
      await expect(statPart(page, 'mem', 'value')).toHaveText('67.89%');
      await expect(statPart(page, 'mem', 'sub')).toHaveText(usageText('2.00G', '8.00G'));
    });
  });

  test('disk card and empty state', async ({ browser }) => {
    const disks = [
      { path: XSS, used: '1.00G', total: '4.00G', percent: 25 },
      { path: '/e624-b', used: '2.00G', total: '8.00G', percent: 25 },
    ];
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page, { isInit: true, disks, diskSummary: DISK_SUMMARY });
      await expect(statPart(page, 'disk', 'label')).toHaveText(msg('monitorStr.diskUse'));
      await expect(statPart(page, 'disk', 'value')).toHaveText('25.00%');
      await expect(statPart(page, 'disk', 'sub')).toHaveText(usageText('3.00G', '12.00G'));
      // 掛載點路徑不顯示，也不會被當成 HTML
      for (const { path } of disks) await expect(page.locator('#app')).not.toContainText(path);
      await expect(page.locator('img[src="x"]')).toHaveCount(0);
      expect(await page.evaluate(() => window.__x)).toBeUndefined();

      await page.unroute(PAGE_DATA);
      await openVue(page, { isInit: true, disks: [], diskSummary: null });
      await expect(statPart(page, 'disk', 'value')).toHaveText('—');
      await expect(statPart(page, 'disk', 'sub')).toHaveText(msg('commonStr.noData'));
    });
  });
});

test.describe('e624 vue net chart', () => {
  test('polling does not overlap and pauses when hidden', async ({ browser }) => {
    test.setTimeout(90000);
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const log = [];
      let inFlight = 0;
      let maxInFlight = 0;
      page.on('request', (req) => {
        const path = pathOf(req);
        if (path !== LOAD) return;
        log.push({ path, at: Date.now() });
        maxInFlight = Math.max(maxInFlight, ++inFlight);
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
      expect(log.length).toBeGreaterThanOrEqual(2);

      await setHidden(page, true);
      // 事件回報有延遲：隱藏前一刻送出的請求可能晚一點才收到
      const hiddenAt = Date.now() + 300;
      await page.waitForTimeout(5000);
      expect(log.filter((e) => e.at > hiddenAt)).toEqual([]);

      // 回前景的請求在 setHidden 的 evaluate 裡同步送出，可能比 evaluate 回傳更早被記錄：先記長度，只算之後新增的
      const before = log.length;
      await setHidden(page, false);
      await expect.poll(() => log.slice(before).length, { timeout: 1000 }).toBe(1);
      await page.waitForTimeout(1000);
      expect(maxInFlight).toBe(1);
    });
  });

  test('network is never requested and the page has no net chart', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const network = [];
      page.on('request', (req) => {
        if (pathOf(req) === NETWORK) network.push(req.url());
      });
      await openVue(page);
      await expect(page.getByTestId('stat-cpu')).toBeVisible();
      await page.waitForTimeout(10000);
      expect(network).toEqual([]);
      const text = await page.locator('body').innerText();
      // 字典鍵已刪，三種語言的舊標題寫死在這裡
      for (const title of ['网速统计', 'Network statistics', '網速統計']) expect(text).not.toContain(title);
      await expect(page.locator('[data-testid="net-chart"]')).toHaveCount(0);
    });
  });

  test('load failure shows reload', async ({ browser }) => {
    test.setTimeout(90000);
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const failure = { json: { success: false, status: '500', msg: 'e624' } };
      let reply = okJson(LOAD_A);
      let loads = 0;
      await page.route('**' + LOAD, (route) => {
        loads += 1;
        return route.fulfill(reply);
      });
      await openVue(page);
      const cpu = statPart(page, 'cpu', 'value');
      const mem = statPart(page, 'mem', 'value');
      await expect(cpu).toHaveText('12.34%');

      reply = failure;
      const loadError = page.getByTestId('system-load-error');
      await expect(loadError).toContainText(msg('spaStr.loadFailed'));
      await expect(loadError).toHaveAttribute('role', 'alert');
      expect(await loadError.evaluate((el) => {
        const stats = document.querySelector('#dashboardApp .dash-stats');
        return {
          follows: (stats.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          below: el.getBoundingClientRect().top >= stats.getBoundingClientRect().bottom,
        };
      })).toEqual({ follows: true, below: true });
      const stopped = loads;
      // 這裡驗的是「沒有新的請求」，沒有可等的事件；輪詢間隔 1 秒，6 秒足夠看出沒停
      await page.waitForTimeout(6000);
      expect(loads).toBe(stopped);
      await expect(cpu).toHaveText('12.34%');
      await expect(mem).toHaveText('45.60%');

      reply = okJson(LOAD_B);
      const reload = loadError.getByTestId('load-reload');
      await expect(reload).toHaveText(msg('spaStr.reload'));
      await reload.click();
      await expect(loadError).toHaveCount(0);
      await expect(cpu).toHaveText('56.78%');
      await expect(mem).toHaveText('67.89%');

      // 第一次就失敗：沒有上次的值可留。先等錯誤列出現，才不會把載入中的「—」當成結果
      reply = failure;
      await page.goto(VUE_URL);
      await expect(loadError).toBeVisible();
      for (const name of ['cpu', 'mem']) {
        await expect(statPart(page, name, 'value'), name).toHaveText('—');
        await expect(statPart(page, name, 'sub'), name).toHaveCount(0);
        await expect(stat(page, name), name).not.toHaveAttribute('aria-busy', 'true');
      }
      reply = okJson(LOAD_A);
      await reload.click();
      await expect(loadError).toHaveCount(0);
      await expect(cpu).toHaveText('12.34%');
      await expect(mem).toHaveText('45.60%');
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
      // 3 秒內 CPU 卡數字更新過（第二次 load 才回 LOAD_B）
      await expect(statPart(page, 'cpu', 'value')).toHaveText('56.78%', { timeout: 3000 });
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

  test('dashboard chunk failure shows the message in its place', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const chunks = [];
      page.on('request', (req) => {
        if (pathOf(req).includes('/js/spa/chunks/DashboardPage-')) chunks.push(pathOf(req));
      });
      let loads = 0;
      await page.route('**' + LOAD, (route) => {
        loads += 1;
        return route.fulfill(okJson(LOAD_A));
      });
      // 檔名帶 hash，先正常開一次才知道；也確認攔的真的是儀表板分塊
      await openVue(page);
      await expect(page.locator('#dashboardApp .dashboard')).toBeVisible();
      expect(chunks.length, 'dashboard chunk requests').toBeGreaterThan(0);
      const [chunk] = chunks;
      const text = await dictionaryText(page);

      await page.route((url) => url.pathname === chunk, (route) => route.fulfill({ status: 404, body: '' }));
      // 先離開舊頁再歸零，舊頁的 load 才不會算進來
      await page.goto('about:blank');
      chunks.length = 0;
      loads = 0;
      await page.goto(VUE_URL);
      await expectLoadFailed(page, text, '#dashboardApp');
      await expect(page.locator('#dashboardApp [data-load-failed] button')).toBeVisible();
      // 給重試或自動重新載入發生的時間：這裡驗的是「沒有發生」，沒有可等的事件
      await page.waitForTimeout(1000);

      await expect(page).toHaveURL(VUE_URL);
      expect(chunks, 'dashboard chunk requests after the 404').toEqual([chunk]);

      // 卡片都看不到了，不再輪詢 load；輪詢間隔 1 秒，3 秒足夠看出沒停
      const stopped = loads;
      expect(stopped, 'load requests before the failure').toBeGreaterThan(0);
      await page.waitForTimeout(3000);
      expect(loads, 'load requests after the failure').toBe(stopped);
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
      stub.set(VUE_URL, (req, res) => {
        res.setHeader('Content-Type', 'text/html;charset=utf-8');
        res.end(html);
      });
      stub.set('/adminPage/monitor/pageData', sendJson({ disks: [], diskSummary: DISK_SUMMARY, isInit: true, nginxExe: 'nginx', nginxDir: '' }));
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
      expect(noteBox.y + noteBox.height).toBeLessThanOrEqual((await page.locator('#dashboardApp .dash-stats').boundingBox()).y);
      await expect(statPart(page, 'cpu', 'value')).toHaveText('12.34%');
      await expect(statPart(page, 'disk', 'value')).toHaveText('25.00%');
      // 前五張是本機資料，不標節點
      for (const name of STATS.slice(0, 5)) await expect(statPart(page, name, 'node'), name).toHaveCount(0);
      for (const name of STATS.slice(5)) await expect(statPart(page, name, 'node'), name).toHaveText(fmt('monitorStr.nodeTag', descr));
      expect(dictionaryHeaders).toContain('monitor');
      expect(stub.calls.filter((call) => call.path === '/adminPage/i18n')).toHaveLength(0);
      const text = await page.locator('#app').innerText();
      expect(text).not.toContain('monitorStr.');
      expect(text).not.toContain('dashboardStr.');

      expect((await (await apiPost(ctx.request, '/adminPage/remote/change', { form: { id: 'local' } })).json()).success).toBe(true);
      await openVue(page);
      await expect(stat(page, 'cpu')).toBeVisible();
      await expect(page.getByTestId('node-note')).toHaveCount(0);
      await expect(page.locator('#dashboardApp .stat-node')).toHaveCount(0);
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

  test('long node tag stays inside the card', async ({ browser }) => {
    const descr = 'e833-node-Taipei-datacenter-A-rack-12';
    const html = await (await root.get(VUE_URL)).text();
    const sendJson = (obj) => (req, res) => {
      res.setHeader('Content-Type', 'application/json;charset=utf-8');
      res.end(JSON.stringify({ success: true, status: '200', obj }));
    };
    const stub = await startRemoteStub();
    let nodeId;
    let ctx;
    try {
      stub.set(VUE_URL, (req, res) => {
        res.setHeader('Content-Type', 'text/html;charset=utf-8');
        res.end(html);
      });
      stub.set('/adminPage/monitor/pageData', sendJson({ disks: [], diskSummary: DISK_SUMMARY, isInit: true, nginxExe: 'nginx', nginxDir: '' }));
      stub.set(LOAD, sendJson(LOAD_A));
      stub.set(NETWORK, sendJson({ send: 1, receive: 2, time: '00:00:00' }));
      ctx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
      const added = await (await apiPost(root, '/adminPage/remote/addOver', {
        form: { protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr, code: TEST_CAPTCHA, ip: stub.host, port: String(stub.port), parentId: '' },
      })).json();
      expect(added.success, JSON.stringify(added)).toBe(true);
      const rows = (await (await root.get('/adminPage/remote/allTable')).json()).data;
      nodeId = rows.find((row) => row.ip === stub.host && row.port === stub.port)?.id;
      expect(nodeId).toBeTruthy();
      expect((await (await apiPost(ctx.request, '/adminPage/remote/change', { form: { id: nodeId } })).json()).success).toBe(true);

      const page = await ctx.newPage();
      const errors = trackPageErrors(page);
      for (const width of [1440, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(VUE_URL);
        await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
        await expect(statPart(page, 'cpu', 'value')).toHaveText('12.34%');
        await expect(statPart(page, 'disk', 'value')).toHaveText('25.00%');
        for (const name of ['cpu', 'mem', 'disk']) {
          const where = `${width} ${name}`;
          await expect(statPart(page, name, 'node'), where).toHaveAttribute('title', fmt('monitorStr.nodeTag', descr));
          const tag = await stat(page, name).evaluate(async (card) => {
            // 等欄寬連續 5 個畫格不變再量
            for (let last = -1, same = 0; same < 5;) {
              await new Promise(requestAnimationFrame);
              const { width: now } = card.getBoundingClientRect();
              same = now === last ? same + 1 : 0;
              last = now;
            }
            const el = card.querySelector('.stat-node');
            const style = getComputedStyle(card);
            const contentRight = card.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
            return {
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              textOverflow: getComputedStyle(el).textOverflow,
              overshoot: el.getBoundingClientRect().right - contentRight,
            };
          });
          expect(tag.scrollWidth, `${where} clipped`).toBeGreaterThan(tag.clientWidth);
          expect(tag.textOverflow, `${where} text-overflow`).toBe('ellipsis');
          expect(tag.overshoot, `${where} right edge past the card content`).toBeLessThanOrEqual(0.5);
        }
      }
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
        await expect(statPart(page, 'cpu', 'sub')).toContainText(':');
        const text = await page.locator('#app').innerText();
        expect(text).toContain('CPU 使用率');
        expect(text).toContain('記憶體使用');
        expect(text).toContain('磁碟使用');
        for (const word of ['內存', '線程', '磁盤']) expect(text).not.toContain(word);
      });
    } finally {
      expect((await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang: original } })).json()).success).toBe(true);
    }
  });
});

test.describe('e624 vue against legacy', () => {
  test('same request params as stored values', async ({ browser }) => {
    test.setTimeout(120000);
    // 原值在改動前讀好；清空移進 try，中途失敗 finally 也會寫回
    const original = (await (await root.get('/adminPage/monitor/pageData')).json()).obj;
    try {
      // 引導的兩欄帶伺服器實值：先由超管清空
      expect((await (await apiPost(root, SAVE, { form: { nginxExe: '', nginxDir: '' } })).json()).success).toBe(true);
      await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
        const seen = { vue: [] };
        const recorder = (list) => (req) => {
          const path = pathOf(req);
          if ([SAVE, LOAD, NETWORK].includes(path)) list.push({ path, method: req.method(), params: formOf(req) });
        };
        /** SAVE 與 LOAD 都出現過 */
        const allSeen = (list) => [SAVE, LOAD].every((p) => list.some((e) => e.path === p));
        await page.route('**' + SAVE, (route) => route.fulfill({ json: { success: true, status: '200' } }));
        const saves = (list) => list.filter((e) => e.path === SAVE).map((e) => e.params);

        page.on('request', recorder(seen.vue));

        await routePageData(page, { isInit: false });
        await page.goto(VUE_URL);
        const guide = guideModal(page);
        await expect(guide).toBeVisible();
        let reloaded = page.waitForEvent('load');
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

        expect(saves(seen.vue)).toEqual([{ nginxExe: 'nginx', nginxDir: '' }, { nginxExe: 'nginx', nginxDir: TEST_DATA_DIR }]);
        for (const path of [SAVE, LOAD]) {
          const calls = seen.vue.filter((e) => e.path === path);
          expect(calls.length, path).toBeGreaterThan(0);
          expect(new Set(calls.map((e) => e.method)), path).toEqual(new Set(['POST']));
        }
        for (const path of [LOAD]) {
          expect(seen.vue.filter((e) => e.path === path).every((e) => Object.keys(e.params).length === 0), path).toBe(true);
        }
        expect(seen.vue.filter((e) => e.path === NETWORK)).toEqual([]);
      });
    } finally {
      expect((await (await apiPost(root, SAVE, { form: { nginxExe: original.nginxExe, nginxDir: original.nginxDir } })).json()).success).toBe(true);
      const after = (await (await root.get('/adminPage/monitor/pageData')).json()).obj;
      expect([after.nginxExe, after.nginxDir]).toEqual([original.nginxExe, original.nginxDir]);
    }
  });

  test('dashboard styles load', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await openVue(page);
      const header = page.locator('#dashboardApp .dash-header');
      await expect(header).toBeVisible();
      expect(await header.evaluate((el) => getComputedStyle(el).display)).toBe('flex');
      expect(await page.locator('#dashboardApp .dash-title').evaluate((el) => getComputedStyle(el).fontSize)).toBe('20px');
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
      await expect(stat(page, 'cpu')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  });
});
