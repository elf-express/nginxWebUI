const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

// 「CrowdSec 防護」的同步缺口、上次同步失敗與 IP 查詢讀取失敗提示（E-868）。
// 共用測試 server（18080）沒有 CrowdSec 設定，後端的 gaps／wafEventsFailed 由別張 Plan 實作，
// 所以用 page.route 攔截 waf/status 與 ipLookup 造出回應。

const GAPS = [
  { from: 1700000000000, to: 1700000600000 },
  { from: 1700003600000, to: 1700004200000 },
];
const LOOKUP_IP = '203.0.113.77';

const ok = (obj) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, obj }) });

async function openWafTab(page, status) {
  await page.route('**/adminPage/crowdsecGuard/waf/status*', (route) =>
    route.fulfill(ok({ configured: true, retentionDays: 30, categories: [], ...status })),
  );
  await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}#waf`);
  const app = page.locator('#crowdsecGuardApp');
  await expect(app.locator('h2#waf-title')).toBeVisible();
  return app;
}

/** 頁面實際載入的字典；{0}、{1} 照前端的 t() 只做位置替換 */
async function translator(page) {
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  return (key, ...args) => {
    expect(messages[key], `字典缺 ${key}`).toBeTruthy();
    return messages[key].replace(/\{(\d+)\}/g, (whole, i) => (args[i] === undefined ? whole : String(args[i])));
  };
}

/** 照頁面的 formatTime（瀏覽器的時區）排出時間 */
function browserTime(page, ms) {
  return page.evaluate((value) => {
    const d = new Date(value);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }, ms);
}

test.describe('WAF 同步與讀取失敗的提示', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('兩段缺口顯示兩則提示', async ({ page }) => {
    const app = await openWafTab(page, { gaps: GAPS, gapFrom: GAPS[1].from, gapTo: GAPS[1].to });
    const t = await translator(page);
    const notices = app.locator('.waf-notice-gap');
    await expect(notices).toHaveCount(2);
    for (const [i, gap] of GAPS.entries()) {
      const expected = t('crowdsecGuardStr.wafGap', await browserTime(page, gap.from), await browserTime(page, gap.to));
      await expect(notices.nth(i)).toContainText(expected);
      await expect(notices.nth(i)).toHaveAttribute('role', 'alert');
    }
    await expect(app.locator('a[href^="javascript:"]')).toHaveCount(0);
  });

  for (const [name, lastError, reasonKey] of [
    ['連不上時顯示連不上的原因', 'crowdsec_lapi_unavailable', 'crowdsecStr.statusUnreachable'],
    ['同步失敗時顯示同步失敗', 'crowdsec_error', 'crowdsecGuardStr.wafSyncFailed'],
  ]) {
    test(name, async ({ page }) => {
      const app = await openWafTab(page, { lastError, lastErrorAt: GAPS[0].from });
      const t = await translator(page);
      const notice = app.locator('.waf-notice-error');
      await expect(notice).toContainText(
        t('crowdsecGuardStr.wafLastError', await browserTime(page, GAPS[0].from), t(reasonKey)),
      );
      await expect(notice).toHaveAttribute('role', 'alert');
    });
  }

  test('IP 查詢讀取失敗時顯示失敗、不顯示沒有事件', async ({ page }) => {
    await page.route('**/adminPage/crowdsecGuard/ipLookup*', (route) =>
      route.fulfill(
        ok({
          result: { ip: LOOKUP_IP, country: null, asn: null, layers: [], blockedBy: 'none' },
          serverNames: {},
          wafEvents: [],
          wafEventsFailed: true,
        }),
      ),
    );
    await page.goto(`/adminPage/crowdsecGuard#ip=${LOOKUP_IP}`);
    const app = page.locator('#crowdsecGuardApp');
    await expect(app.locator('.ip-waf')).toBeVisible();
    const failed = app.locator('.ip-waf-failed');
    await expect(failed).toBeVisible();
    const t = await translator(page);
    await expect(failed).toHaveText(t('crowdsecGuardStr.wafRecentFailed'));
    await expect(failed).toHaveAttribute('role', 'alert');
    await expect(app.locator('.ip-waf-none')).toHaveCount(0);
    await expect(app.locator('.ip-waf a[href^="javascript:"]')).toHaveCount(0);
  });
});
