/**
 * E-626：以預設網址 /adminPage/monitor 整頁再驗監控首頁（Vue 遷移 7/8 收尾）。
 *
 * 保護的行為：預設網址是 Vue 版、?legacy=1 是舊頁且網速圖照舊會畫、載入失敗只回落一次並保留原 query、
 * 與舊頁送出相同的 addNginxGiudeOver 參數、資料與後端訊息照字面顯示、受限帳號只能看、
 * 互動元件都有可存取名稱、從別頁點選單回到 Vue 版。
 * 為什麼單元測試抓不到：這些行為跨過 Freemarker 殼、Vite 入口、外框選單、回落的 location.replace、
 * 真實的 session 角色與瀏覽器的無障礙樹，只有整頁在真瀏覽器裡才看得到。
 *
 * 資料前綴 e626-；受限帳號 afterAll 刪除；改過的 nginx 路徑在 finally 還原；外部條件一律以 page.route 造，
 * 只作用在該測試的 page；closeNginxGuide 讀伺服器實值。每案結尾斷言沒有 pageerror。整份 serial。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, apiPost, loginAs, newSessionAs, createLimitedAdmin, closeNginxGuide } = require('./helpers');
const { fixturePass } = require('./test-env');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

test.describe.configure({ mode: 'serial' });

const VUE_URL = '/adminPage/monitor';
const LEGACY_URL = '/adminPage/monitor?legacy=1';
const PAGE_DATA = '**/adminPage/monitor/pageData*';
const LOAD = '/adminPage/monitor/load';
const SAVE = '/adminPage/monitor/addNginxGiudeOver';
const QPS = '/adminPage/dashboard/qps';
const XSS = '<img src=x onerror=window.__x=1>';
const LOAD_A = { cpuRatio: '12.34%', memRatio: '45.60%', cpuCount: 4, threadCount: 8, usedMemory: '1.00G', totalMemorySize: '8.00G' };
const LOAD_B = { cpuRatio: '56.78%', memRatio: '67.89%', cpuCount: 4, threadCount: 8, usedMemory: '2.00G', totalMemorySize: '8.00G' };

const LIMITED = { name: 'e626-limited', pass: fixturePass('e626-limited') };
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

async function ensureLimited() {
  if (!limitedId) limitedId = await createLimitedAdmin(root, LIMITED);
  return LIMITED;
}

function msg(key) {
  const value = messages[key];
  expect(value, `missing ${key}`).toBeTruthy();
  return value;
}

const pathOf = (req) => new URL(req.url()).pathname;
const okJson = (obj) => ({ json: { success: true, status: '200', obj } });
/** 同 48-dashboard 的 json() */
const json = (obj) => ({ contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj }) });

/** 開一個登入的瀏覽器 context，跑完斷言沒有 pageerror 並關閉 */
async function withSession(browser, name, pass, fn) {
  const ctx = await newSessionAs(browser, name, pass);
  try {
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await fn(page, ctx);
    expect(errors, name).toEqual([]);
  } finally {
    await ctx.close();
  }
}

/** pageData 外層照真回應，只改 obj：patch 合併進實值 */
async function routePageData(page, patch) {
  await page.route(PAGE_DATA, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.obj, patch);
    await route.fulfill({ response, json: body });
  });
}

/** pageData 外層照真回應，obj 整個換成給定內容 */
async function routePageDataObj(page, obj) {
  await page.route(PAGE_DATA, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.obj = obj;
    await route.fulfill({ response, json: body });
  });
}

async function routeQpsApplyFailed(page) {
  await page.route((url) => url.pathname === QPS, (route) => route.fulfill(json({ status: 'unavailable', reason: 'applyFailed' })));
}

const guideDialog = (page) => page.getByRole('dialog').filter({ has: page.locator('[data-testid^="guide-step"]') });
/** antd 會在兩個中文字的按鈕文字中間插空白（舊頁的 layui 鈕不會），比對名稱時容許字間空白 */
const buttonName = (key) => new RegExp('^\\s*' + [...msg(key)].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*') + '\\s*$');
const submitIn = (locator) => locator.getByRole('button', { name: buttonName('commonStr.submit') });

function formOf(req) {
  const params = new URLSearchParams(req.postData() ?? '');
  params.delete('_csrf');
  return Object.fromEntries(params);
}

/** 範圍內每個可見的 button／checkbox／radio 都有非空白的可存取名稱；回傳檢查過的數量 */
async function expectAccessibleNames(page, label) {
  let checked = 0;
  for (const scope of ['#app', '[role="dialog"]']) {
    for (const role of ['button', 'checkbox', 'radio']) {
      const all = page.locator(scope).getByRole(role);
      const count = await all.count();
      for (let i = 0; i < count; i++) {
        const item = all.nth(i);
        if (!(await item.isVisible())) continue;
        await expect(item, `${label} ${scope} ${role} #${i}`).toHaveAccessibleName(/\S/);
        checked += 1;
      }
    }
  }
  return checked;
}

test.describe('e626 monitor at the default url', () => {
  test('default url is Vue page', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const entry = [];
      page.on('request', (req) => {
        if (pathOf(req).endsWith('/js/spa/monitor.js')) entry.push(req.url());
      });
      await page.goto(VUE_URL);
      await closeNginxGuide(page);
      await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
      expect(entry.length).toBeGreaterThan(0);
      expect(new URL(page.url()).searchParams.has('legacy')).toBe(false);
      const breadcrumb = page.locator('#app .spa-breadcrumb');
      await expect(breadcrumb).toContainText(msg('commonStr.home'));
      await expect(breadcrumb).toContainText(msg('menuStr.monitor'));
      await expect(page.locator('#netDiv')).toHaveCount(0);
      await expect(page.locator('#nginxGuideDiv')).toHaveCount(0);
      const card = page.getByTestId('system-card');
      await expect(card).toBeVisible();
      const dash = await page.locator('#app #dashboardApp').boundingBox();
      const cardBox = await card.boundingBox();
      expect(dash.y + dash.height).toBeLessThanOrEqual(cardBox.y + 1);
    });
  });

  test('legacy=1 is legacy with net chart', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await page.goto(LEGACY_URL);
      await closeNginxGuide(page);
      await expect(page.locator('#netDiv')).toBeAttached();
      await expect(page.locator('.layui-progress').first()).toBeAttached();
      await expect(page.locator('#app')).toHaveCount(0);
      await expect(page.locator('#netDiv canvas').first()).toBeAttached();
      // 網速圖照舊會畫：舊頁每 2 秒把 network 結果 setOption 進 echarts，點數會增加
      const points = () => page.evaluate(() => window.netDiv?.getOption?.()?.series?.[0]?.data?.length ?? 0);
      await expect.poll(points, { timeout: 15000 }).toBeGreaterThanOrEqual(2);
    });
  });

  for (const [name, pattern, status, textOf] of [
    ['bundle 404', '**/js/spa/monitor.js*', 404, dictionaryText],
    ['i18n 500', '**/adminPage/i18n*', 500, builtInText],
  ]) {
    test('default url shows load failure on ' + name, async ({ browser }) => {
      await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
        const text = await textOf(page);
        await page.route(pattern, (route) => route.fulfill({ status, body: '' }));
        await expectStaysOnLoadFailure(page, VUE_URL + '?e626=1', text, '#netDiv');
      });
    });
  }

  test('default url falls back once', async ({ browser }) => {
    for (const [name, pattern, status] of [
      ['pageData', PAGE_DATA, 404],
    ]) {
      await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
        const navigations = [];
        page.on('framenavigated', (frame) => {
          if (frame === page.mainFrame()) navigations.push(frame.url());
        });
        await page.route(pattern, (route) => route.fulfill({ status, body: '' }));
        await page.goto(VUE_URL + '?e626=1', { waitUntil: 'commit' });
        await expect(page, name).toHaveURL(/legacy=1/);
        await expect(page.locator('#netDiv'), name).toBeAttached();
        await page.waitForLoadState('load');
        const url = new URL(page.url());
        expect(url.pathname, name).toBe(VUE_URL);
        expect(url.searchParams.get('e626'), name).toBe('1');
        expect(url.searchParams.get('legacy'), name).toBe('1');
        expect(navigations, name).toHaveLength(2); // 初次進入及一次回落
        await expect(page.locator('#app'), name).toHaveCount(0);
      });
    }
  });

  test('same request params at default url', async ({ browser }) => {
    test.setTimeout(120000);
    const original = (await (await root.get('/adminPage/monitor/pageData')).json()).obj;
    try {
      // 引導的兩欄帶伺服器實值：先由超管清空
      expect((await (await apiPost(root, SAVE, { form: { nginxExe: '', nginxDir: '' } })).json()).success).toBe(true);
      await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
        const seen = { vue: [] };
        const recorder = (list) => (req) => {
          if (pathOf(req) === SAVE) list.push({ method: req.method(), params: formOf(req) });
        };
        await page.route('**' + SAVE, (route) => route.fulfill({ json: { success: true, status: '200' } }));

        // install0 直接提交，重新載入後 install1 填兩欄提交
        page.on('request', recorder(seen.vue));
        await routePageData(page, { isInit: false });
        await page.goto(VUE_URL);
        await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
        const guide = guideDialog(page);
        await expect(guide).toBeVisible();
        let reloaded = page.waitForEvent('load');
        await submitIn(guide).click();
        await reloaded;
        await expect(guide).toBeVisible();
        await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
        await submitIn(guide).click();
        await expect(guide.getByTestId('guide-step2')).toBeVisible();
        await guide.locator('#guide-exe').fill('nginx');
        await guide.locator('#guide-dir').fill(TEST_DATA_DIR);
        reloaded = page.waitForEvent('load');
        await guide.getByTestId('guide-submit').click();
        await reloaded;
        expect(new URL(page.url()).searchParams.has('legacy')).toBe(false);

        const expected = [{ nginxExe: 'nginx', nginxDir: '' }, { nginxExe: 'nginx', nginxDir: TEST_DATA_DIR }];
        expect(seen.vue.map((e) => e.params)).toEqual(expected);
        for (const { method } of seen.vue) expect(method).toBe('POST');
      });
    } finally {
      expect((await (await apiPost(root, SAVE, { form: { nginxExe: original.nginxExe, nginxDir: original.nginxDir } })).json()).success).toBe(true);
      const after = (await (await root.get('/adminPage/monitor/pageData')).json()).obj;
      expect([after.nginxExe, after.nginxDir]).toEqual([original.nginxExe, original.nginxDir]);
    }
  });

  test('literal display at default url', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await routePageDataObj(page, {
        disks: [{ path: '<b>d</b>', used: '1G', total: '2G', percent: 50 }],
        isInit: false,
        nginxExe: '<i>e</i>',
        nginxDir: '"><img src=x onerror=window.__x=1>',
      });
      const saves = [];
      await page.route('**' + SAVE, (route) => {
        saves.push(formOf(route.request()));
        return route.fulfill({ json: { success: false, msg: XSS } });
      });
      await page.goto(VUE_URL);
      await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
      await expect(page.getByTestId('disk-row').getByTestId('disk-label')).toContainText('<b>d</b>');

      const guide = guideDialog(page);
      await expect(guide).toBeVisible();
      await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
      await submitIn(guide).click();
      await expect(guide.getByTestId('guide-step2')).toBeVisible();
      await expect(guide.locator('#guide-exe')).toHaveValue('<i>e</i>');
      await expect(guide.locator('#guide-dir')).toHaveValue('"><img src=x onerror=window.__x=1>');

      await guide.getByTestId('guide-submit').click();
      await expect(guide.getByTestId('guide-error')).toHaveText(XSS);
      expect(saves).toEqual([{ nginxExe: '<i>e</i>', nginxDir: '"><img src=x onerror=window.__x=1>' }]);

      expect(await page.evaluate(() => window.__x)).toBeUndefined();
      for (const scope of ['#app', '[role="dialog"]']) {
        for (const tag of ['b', 'i', 'img[src="x"]']) {
          await expect(page.locator(scope).locator(tag), `${scope} ${tag}`).toHaveCount(0);
        }
      }
    });
  });

  test('disk path with markup is literal', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await routePageData(page, { isInit: true, disks: [{ path: XSS, used: '1G', total: '2G', percent: 50 }] });
      await page.goto(VUE_URL);
      await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
      await expect(page.locator('[data-testid="disk-row"] [data-testid="disk-label"]')).toContainText(XSS);
      await expect(page.locator('img[src="x"]')).toHaveCount(0);
      expect(await page.evaluate(() => window.__x)).toBeUndefined();
    });
  });

  test('limited account at default url', async ({ browser }) => {
    const limited = await ensureLimited();
    for (const [name, pass, isAdmin] of [[limited.name, limited.pass, false], [TEST_ADMIN, TEST_PASS, true]]) {
      await withSession(browser, name, pass, async (page) => {
        let loads = 0;
        await page.route('**' + LOAD, (route) => route.fulfill(okJson(loads++ === 0 ? LOAD_A : LOAD_B)));
        await routePageData(page, { isInit: false });
        await routeQpsApplyFailed(page);
        await page.goto(VUE_URL);
        await expect(page.locator('#app h1'), name).toHaveText(msg('menuStr.monitor'));
        expect(new URL(page.url()).searchParams.has('legacy'), name).toBe(false);
        const panel = page.locator('#app #dashboardApp').getByTestId('qps-panel');
        await expect(panel.getByTestId('qps-loading'), name).toHaveCount(0);
        // 條件成立的證據：畫面顯示的是攔截回的 applyFailed
        await expect(panel.getByTestId('qps-reason'), name).toHaveText(msg('dashboardStr.qpsReason_applyFailed'));
        if (isAdmin) {
          await expect(guideDialog(page), name).toBeVisible();
          await expect(panel.getByTestId('qps-retry'), name).toBeVisible();
          await expect(panel.getByTestId('qps-disable'), name).toBeVisible();
        } else {
          await expect(page.getByTestId('init-notice'), name).toHaveText(msg('monitorStr.initPendingReadOnly'));
          await expect(page.getByTestId('init-notice'), name).toBeVisible();
          await expect(page.getByRole('dialog'), name).toHaveCount(0);
          await expect(page.getByRole('button', { name: msg('monitorStr.init'), exact: true }), name).toHaveCount(0);
          await expect(panel.getByTestId('qps-retry'), name).toHaveCount(0);
          await expect(panel.getByTestId('qps-disable'), name).toHaveCount(0);
          // 3 秒內 CPU 卡數字更新過（第二次 load 才回 LOAD_B）
          await expect(page.getByTestId('cpu-progress'), name).toHaveAttribute('aria-valuenow', '56.78', { timeout: 3000 });
        }
      });
    }
  });

  test('controls have accessible names at default url', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      await routePageData(page, { isInit: false });
      await page.goto(VUE_URL);
      await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
      const guide = guideDialog(page);
      await expect(guide.getByTestId('guide-step1')).toBeVisible();
      await expect(guide.getByRole('radio')).toHaveCount(2);
      expect(await expectAccessibleNames(page, 'step1')).toBeGreaterThan(0);

      await guide.getByRole('radio', { name: msg('monitorStr.install1'), exact: true }).check();
      await submitIn(guide).click();
      await expect(guide.getByTestId('guide-step2')).toBeVisible();
      await expect(guide.getByTestId('guide-pick-exe')).toBeVisible();
      await expect(guide.getByTestId('guide-pick-dir')).toBeVisible();
      expect(await expectAccessibleNames(page, 'step2')).toBeGreaterThan(0);

      // 第二步換掉了按鈕，焦點已不在對話框內，Esc 收不到：用對話框的關閉鈕（同 99 的寫法）
      await guide.locator('.ant-modal-close').click();
      await expect(guide).toBeHidden();
      const reopen = page.getByTestId('init-open');
      await expect(reopen).toBeVisible();
      await expect(reopen).toHaveAccessibleName(buttonName('monitorStr.init'));
      expect(await expectAccessibleNames(page, 'closed')).toBeGreaterThan(0);
    });
  });

  test('menu item returns to Vue page', async ({ browser }) => {
    await withSession(browser, TEST_ADMIN, TEST_PASS, async (page) => {
      const entry = [];
      page.on('request', (req) => {
        if (pathOf(req).endsWith('/js/spa/monitor.js')) entry.push(req.url());
      });
      await page.goto('/adminPage/basic');
      await expect(page.locator('body')).toHaveAttribute('data-admin-shell', 'active');
      expect(entry).toEqual([]);
      await page.locator('#adminShellApp nav a[href$="/adminPage/monitor"]').click();
      await expect(page).toHaveURL((url) => url.pathname === VUE_URL && !url.searchParams.has('legacy'));
      await closeNginxGuide(page);
      await expect(page.locator('#app h1')).toHaveText(msg('menuStr.monitor'));
      expect(entry.length).toBeGreaterThan(0);
      await expect(page.locator('#netDiv')).toHaveCount(0);
      await expect(page.getByTestId('system-card')).toBeVisible();
    });
  });
});
