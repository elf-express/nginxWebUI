// E-739：監控首頁後端（網速、預設回殼、讀取端點、寫入限超管、舊監控頁）。
// 資料前綴 e739-；遠端節點用 e547-remote-stub.js；資料在 finally 還原；舊頁一律明寫 ?legacy=1。
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, apiPost, loginAs, newSessionAs } = require('./helpers');

test.describe.configure({ mode: 'serial' });

let root;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
});

test.afterAll(async () => {
  await root?.dispose();
});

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

  test('legacy net chart keeps two second cadence', async ({ browser }) => {
    const ctx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
    try {
      const page = await ctx.newPage();
      const errors = trackPageErrors(page);
      const requests = [];
      let firstResponseAt = 0;
      page.on('request', (req) => {
        if (req.url().includes('/adminPage/monitor/network')) requests.push(Date.now());
      });
      const firstResponse = page.waitForResponse((res) => res.url().includes('/adminPage/monitor/network'))
        .then(() => { firstResponseAt = Date.now(); });
      await page.goto('/adminPage/monitor?legacy=1');
      await page.evaluate(() => window.layer?.closeAll());
      await firstResponse;
      await page.waitForTimeout(6500);
      const windowEnd = firstResponseAt + 6500;
      const inWindow = requests.filter((t) => t > firstResponseAt && t <= windowEnd);
      expect(inWindow.length, `network requests in 6.5s: ${inWindow.length}`).toBeGreaterThanOrEqual(2);
      expect(inWindow.length, `network requests in 6.5s: ${inWindow.length}`).toBeLessThanOrEqual(4);
      await expect(page.locator('#netDiv canvas').first()).toBeAttached();
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});
