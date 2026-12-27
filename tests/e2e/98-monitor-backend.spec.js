// E-739：監控首頁後端（網速、預設回殼、讀取端點、寫入限超管）。
// 資料前綴 e739-；遠端節點用 e547-remote-stub.js；資料在 finally 還原。
const { test, expect, request } = require('@playwright/test');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, BASE_URL, apiPost, loginAs, newSessionAs, createLimitedAdmin,
  adminIdByName } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');
const { dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

test.describe.configure({ mode: 'serial' });

const LIMITED = { name: 'e739-limited', pass: fixturePass('e739-fixture-2026') };
let root, limited, limitedId, messages;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterAll(async () => {
  try {
    await limited?.dispose();
    if (limitedId) expect((await post(root, 'admin/del', { id: limitedId })).success).toBe(true);
  } finally {
    await root?.dispose();
  }
});

async function post(api, route, form = {}) {
  return (await apiPost(api, '/adminPage/' + route, { form })).json();
}

async function pageData(api) {
  const response = await api.get('/adminPage/monitor/pageData');
  expect(response.status()).toBe(200);
  return response.json();
}

// 受限帳號：第一次用到才建，afterAll 刪除
async function limitedApi() {
  if (!limited) {
    limitedId = await createLimitedAdmin(root, LIMITED);
    limited = await loginAs(LIMITED.name, LIMITED.pass);
    expect(limited).not.toBeNull();
  }
  return limited;
}

function notPermission() {
  return { success: false, status: '401', msg: messages['loginStr.notPermission'] };
}

function trackPageErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  return errors;
}

test.describe('e739 network', () => {
  test('network endpoint shape and speed', async () => {
    // 第一次可能要取樣 1 秒，不計時
    const warm = await (await apiPost(root, '/adminPage/monitor/network')).json();
    expect(warm.success).toBe(true);
    for (let i = 0; i < 10; i++) {
      const started = Date.now();
      const json = await (await apiPost(root, '/adminPage/monitor/network')).json();
      const elapsed = Date.now() - started;
      expect(elapsed, `call ${i + 1} took ${elapsed}ms`).toBeLessThan(500);
      expect(json.success).toBe(true);
      expect(Object.keys(json.obj).sort()).toEqual(['receive', 'send', 'time']);
      expect(typeof json.obj.send).toBe('number');
      expect(typeof json.obj.receive).toBe('number');
      expect(json.obj.send).toBeGreaterThanOrEqual(0);
      expect(json.obj.receive).toBeGreaterThanOrEqual(0);
      expect(json.obj.time).toMatch(/^\d\d:\d\d:\d\d$/);
    }
  });
});

test.describe('e739 shell and guards', () => {
  test('page data keys for root and limited', async () => {
    for (const api of [root, await limitedApi()]) {
      const json = await pageData(api);
      expect(json.success).toBe(true);
      expect(Object.keys(json.obj)).toEqual(['disks', 'diskSummary', 'isInit', 'nginxExe', 'nginxDir']);
      // 算不出整體用量時是 null，鍵仍在
      if (json.obj.diskSummary !== null) {
        expect(Object.keys(json.obj.diskSummary)).toEqual(['used', 'total', 'percent']);
        expect(typeof json.obj.diskSummary.percent).toBe('number');
        expect(json.obj.diskSummary.percent).toBeGreaterThanOrEqual(0);
        expect(json.obj.diskSummary.percent).toBeLessThanOrEqual(100);
      }
      expect(typeof json.obj.isInit).toBe('boolean');
      expect(typeof json.obj.nginxExe).toBe('string');
      expect(typeof json.obj.nginxDir).toBe('string');
      expect(Array.isArray(json.obj.disks)).toBe(true);
      for (const disk of json.obj.disks) {
        expect(Object.keys(disk)).toEqual(['path', 'used', 'total', 'percent']);
        expect(typeof disk.percent).toBe('number');
        expect(disk.percent).toBeGreaterThanOrEqual(0);
        expect(disk.percent).toBeLessThanOrEqual(100);
      }
    }
  });

  test('limited cannot set nginx paths or qps actions', async () => {
    const api = await limitedApi();
    const before = (await pageData(root)).obj;
    expect(await post(api, 'monitor/addNginxGiudeOver', { nginxExe: 'e739-nginx', nginxDir: '' })).toMatchObject(notPermission());
    expect(await post(api, 'dashboard/qpsRetry')).toMatchObject(notPermission());
    expect(await post(api, 'dashboard/qpsDisable')).toMatchObject(notPermission());
    const after = (await pageData(root)).obj;
    expect({ nginxExe: after.nginxExe, nginxDir: after.nginxDir, isInit: after.isInit })
      .toEqual({ nginxExe: before.nginxExe, nginxDir: before.nginxDir, isInit: before.isInit });
  });

  test('root passes the filter', async () => {
    // qpsDisable 由 JUnit 驗，這裡不實打
    const before = (await pageData(root)).obj;
    expect((await post(root, 'monitor/addNginxGiudeOver', { nginxExe: before.nginxExe, nginxDir: before.nginxDir })).success).toBe(true);
    const retried = await post(root, 'dashboard/qpsRetry');
    expect(retried.msg).not.toBe(messages['loginStr.notPermission']);
    expect(retried.status).not.toBe('401');
    const after = (await pageData(root)).obj;
    expect([after.nginxExe, after.nginxDir]).toEqual([before.nginxExe, before.nginxDir]);
  });

  test('remote limited nginx guide is not forwarded', async () => {
    const stub = await startRemoteStub();
    const name = 'e739-remote-' + Date.now();
    const pass = fixturePass('e739-remote-2026');
    let groupId, nodeId, adminId, api;
    try {
      expect((await post(root, 'remote/addGroupOver', { name, parentId: '' })).success).toBe(true);
      const rows = async () => (await (await root.get('/adminPage/remote/allTable')).json()).data;
      groupId = (await rows()).find((row) => row.type === 1 && row.descr === name).id;
      expect((await post(root, 'remote/addOver', { protocol: 'http', name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA,
        descr: name, ip: stub.host, port: stub.port, parentId: groupId })).success).toBe(true);
      nodeId = (await rows()).find((row) => row.ip === stub.host && row.port === stub.port).id;
      expect((await post(root, 'admin/addOver', { name, type: '1', api: 'false', parentId: groupId })).success).toBe(true);
      adminId = await adminIdByName(root, name);
      expect(adminId).toBeTruthy();
      expect((await post(root, 'admin/changePassOver', { id: adminId, pass, auth: 'false' })).success).toBe(true);
      api = await loginAs(name, pass);
      expect(api).not.toBeNull();
      expect((await post(api, 'remote/change', { id: nodeId })).success).toBe(true);
      const callsBefore = stub.calls.length;
      expect(await post(api, 'monitor/addNginxGiudeOver', { nginxExe: 'nginx', nginxDir: '' })).toMatchObject(notPermission());
      expect(stub.calls.slice(callsBefore).filter((call) => call.path.includes('addNginxGiudeOver'))).toHaveLength(0);
    } finally {
      try {
        if (api) {
          await post(api, 'remote/change', { id: 'local' });
          await api.dispose();
        }
        if (adminId) expect((await post(root, 'admin/del', { id: adminId })).success).toBe(true);
        if (nodeId) expect((await post(root, 'remote/del', { id: nodeId })).success).toBe(true);
        if (groupId) expect((await post(root, 'remote/delGroup', { id: groupId })).success).toBe(true);
      } finally {
        await stub.close();
      }
    }
  });

  test('default shell shows load failure once and keeps query', async ({ browser }) => {
    const ctx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
    try {
      const page = await ctx.newPage();
      const text = await dictionaryText(page);
      // 入口還沒建出來時本來就 404；已建出來時也強制 404
      await page.route('**/js/spa/monitor.js*', (route) => route.fulfill({ status: 404 }));
      await expectStaysOnLoadFailure(page, '/adminPage/monitor?x=1', text, '#netDiv');
    } finally {
      await ctx.close();
    }
  });

  test('api context gets csrf token from default monitor', async () => {
    const session = await loginAs(TEST_ADMIN, TEST_PASS);
    let state;
    try {
      state = await session.storageState();
    } finally {
      await session.dispose();
    }
    // 登入就會換發 NWUI_CSRF（E-769），先拿掉才驗得到「沒有 token 時由監控首頁補發」
    const cookies = state.cookies.filter((c) => c.name !== 'NWUI_CSRF');
    const api = await request.newContext({ baseURL: BASE_URL, storageState: { ...state, cookies } });
    try {
      const cookie = async () => (await api.storageState()).cookies.find((c) => c.name === 'NWUI_CSRF');
      expect(await cookie()).toBeUndefined();
      const response = await api.get('/adminPage/monitor');
      expect(response.status()).toBe(200);
      expect(await response.text()).toContain('/js/spa/monitor.js');
      expect(await cookie()).toBeTruthy();
      expect((await post(api, 'monitor/network')).success).toBe(true);
    } finally {
      await api.dispose();
    }
  });
});

// 先把 nginx 路徑清成未設定，fn 結束後還原
async function withPathsCleared(fn) {
  const orig = (await pageData(root)).obj;
  expect((await post(root, 'monitor/addNginxGiudeOver', { nginxExe: '', nginxDir: '' })).success).toBe(true);
  try {
    await fn();
  } finally {
    expect((await post(root, 'monitor/addNginxGiudeOver', { nginxExe: orig.nginxExe, nginxDir: orig.nginxDir })).success).toBe(true);
    const after = (await pageData(root)).obj;
    expect([after.nginxExe, after.nginxDir]).toEqual([orig.nginxExe, orig.nginxDir]);
  }
}

test.describe('e810 vue monitor', () => {
  test('guide shows the stored nginx dir literally', async ({ browser }) => {
    const payload = '"><img src=x onerror=window.__x=1>';
    await withPathsCleared(async () => {
      // addNginxGiudeOver 會驗路徑，直接寫 DB 才能放進這個值
      const db = new DatabaseSync(path.join(TEST_DATA_DIR, 'sqlite.db'));
      try {
        expect(Number(db.prepare('UPDATE setting SET value = ? WHERE key = ?').run(payload, 'nginxDir').changes)).toBe(1);
      } finally {
        db.close();
      }
      const ctx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
      try {
        const page = await ctx.newPage();
        const errors = trackPageErrors(page);
        await page.goto('/adminPage/monitor');
        const guide = page.getByRole('dialog').filter({ has: page.locator('[data-testid^="guide-step"]') });
        await guide.getByRole('radio', { name: messages['monitorStr.install1'], exact: true }).check();
        await guide.getByTestId('guide-next').click();
        await expect(guide.getByTestId('guide-step2')).toBeVisible();
        await expect(guide.locator('#guide-dir')).toHaveValue(payload);
        await expect(page.locator('img[src="x"]')).toHaveCount(0);
        expect(await page.evaluate(() => window.__x)).toBeUndefined();
        expect(errors).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
  });

  test('vue pages do not request echarts.min.js', async ({ browser }) => {
    const ctx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
    try {
      for (const [url, ready] of [['/adminPage/basic', '#app h1'], ['/adminPage/monitor', '[data-testid="net-chart"] canvas']]) {
        const page = await ctx.newPage();
        const errors = trackPageErrors(page);
        const echarts = [];
        page.on('request', (req) => {
          if (req.url().includes('echarts.min.js')) echarts.push(req.url());
        });
        const expectNoEcharts = async () => {
          expect(echarts, url).toEqual([]);
          expect(await page.evaluate(() => typeof window.echarts), url).toBe('undefined');
        };
        await page.goto(url);
        await expectNoEcharts();
        // 頁面自己的 JS 跑完後再看一次：那時才載入也算
        await expect(page.locator(ready).first(), url).toBeAttached();
        await expectNoEcharts();
        expect(errors, url).toEqual([]);
        await page.close();
      }
    } finally {
      await ctx.close();
    }
  });
});
