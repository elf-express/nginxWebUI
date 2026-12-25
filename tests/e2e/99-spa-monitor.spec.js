// E-624：監控首頁前端（Vue 版、儀表板依角色、標題層級）。
// 資料前綴 e624-；受限帳號以 createLimitedAdmin 建立、afterAll 刪除；改過的狀態在 finally 還原；
// 需要外部條件的 QPS 狀態以 page.route 攔截造出，攔截只作用在該測試的 page；舊頁一律明寫 ?legacy=1。
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, apiPost, loginAs, newSessionAs, createLimitedAdmin } = require('./helpers');

test.describe.configure({ mode: 'serial' });

const LIMITED = { name: 'e624-limited', pass: 'E624-fixture-2026' };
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
  await page.evaluate(() => window.layer?.closeAll());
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
