/**
 * E-939：自訂期間的 WAF 趨勢 API 契約。GET 可用；seconds 只收 3600 的正整數倍，不帶也算錯；
 * serverId 必須是可選站台；成功時只回 WAF 區段，不含流量與 QPS。
 * 保留天數會被 41-crowdsec-waf-events 暫改，所以只用 1 到 365 天都成立的秒數。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const WAF_TREND = '/adminPage/dashboard/wafTrend';

/** GET wafTrend，確認狀態碼是 200 後回傳 JSON */
async function getWafTrend(page, query) {
  const url = WAF_TREND + query;
  const res = await page.request.get(url, { maxRedirects: 0 });
  expect(res.status(), `GET ${url}`).toBe(200);
  return res.json();
}

test.describe('dashboard WAF trend API (E-939)', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('custom span returns only the waf section', async ({ page }) => {
    const body = await getWafTrend(page, '?seconds=43200');
    expect(body.success, JSON.stringify(body)).toBe(true);
    expect(Object.keys(body.obj).sort()).toEqual(['from', 'generatedAt', 'serverId', 'to', 'waf']);
    expect(body.obj.to - body.obj.from).toBe(43_200_000);
  });

  test('rejects bad seconds', async ({ page }) => {
    // 31622400 是 366 天，超過保留天數的上限 365 天
    for (const query of ['', '?seconds=0', '?seconds=1800', '?seconds=5400', '?seconds=31622400']) {
      const body = await getWafTrend(page, query);
      expect(body, `query "${query}"`).toMatchObject({ success: false, msg: 'invalid_seconds' });
    }
    const hour = await getWafTrend(page, '?seconds=3600');
    expect(hour.success, JSON.stringify(hour)).toBe(true);
  });

  test('rejects unknown server', async ({ page }) => {
    const body = await getWafTrend(page, '?serverId=no-such-site&seconds=3600');
    expect(body).toMatchObject({ success: false, msg: 'invalid_server' });
  });
});
