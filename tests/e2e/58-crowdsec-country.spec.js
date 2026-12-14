const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

// E-525：CrowdSec 防護頁四處顯示國家（最近被擋下的 IP、封鎖名單、WAF 事件、IP 查詢）。
// 後端回應一律用 page.route 固定，確認畫面對 country 欄位的呈現與語言。

const json = (obj) => ({ contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj }) });
const squash = (text) => (text ?? '').replace(/\s+/g, '');

async function setLang(page, lang) {
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await res.json()).success).toBe(true);
}

const blockedBody = (tw, other) => ({
  rows: [
    { ip: '198.51.100.1', host: 'a.example.com', count: 2, lastTime: Date.now(), statuses: { 403: 2 }, ambiguous: false, country: tw },
    { ip: '198.51.100.2', host: 'b.example.com', count: 1, lastTime: Date.now(), statuses: { 403: 1 }, ambiguous: false, country: other },
  ],
  hostSupported: true, truncated: false, readable: true, rowsTruncated: false, maxRows: 200,
});

const decision = (id, scope, value, country) => ({ id, type: 'ban', scope, value, origin: 'cscli', scenario: 'manual', duration: '4h', country });
const bansBody = (country) => ({
  records: [
    decision(1, 'Ip', '198.51.100.1', country),
    decision(2, 'Range', '198.51.100.0/24', null),
    decision(3, 'Country', 'CN', 'CN'),
    decision(4, 'AS', '64500', null),
  ],
  count: 4, createdAvailable: false,
});

const wafEvent = (id, ip, country) => ({
  id, eventTime: Date.now(), ip, country, host: 'a.example.com', method: 'GET', uri: '/.env', userAgent: 'ua',
  ruleSource: 'vpatch', action: 'block', message: null, rules: [],
});
const wafBody = (...events) => ({ records: events, count: events.length });

const lookupBody = (ip, country) => ({
  result: { ip, country, asn: null, layers: [], blockedBy: 'none' },
  serverNames: {},
});

async function mockAll(page, { country = 'TW', other = null } = {}) {
  await page.route('**/adminPage/crowdsecGuard/servers**', (r) => r.fulfill(json([])));
  await page.route('**/adminPage/crowdsecGuard/blocked**', (r) => r.fulfill(json(blockedBody(country, other))));
  await page.route('**/adminPage/crowdsecGuard/bans**', (r) => r.fulfill(json(bansBody(country))));
  await page.route('**/crowdsecGuard/waf/status*', (r) => r.fulfill(json({ configured: true, retentionDays: 7, categories: [] })));
  await page.route('**/crowdsecGuard/waf/events*', (r) =>
    r.fulfill(json(wafBody(wafEvent('w1', '198.51.100.1', country), wafEvent('w2', '198.51.100.2', other)))));
  await page.route('**/adminPage/crowdsecGuard/ipLookup**', (r) => {
    const ip = new URL(r.request().url()).searchParams.get('ip');
    return r.fulfill(json(lookupBody(ip, country === 'TW' ? 'SG' : country)));
  });
}

/** 表頭文字（去空白）與第 i 列各儲存格文字 */
async function headers(table) {
  return (await table.locator('thead th').allInnerTexts()).map(squash);
}
async function cells(table, rowIndex) {
  return (await table.locator('tbody tr.ant-table-row').nth(rowIndex).locator('td').allInnerTexts()).map((s) => s.trim());
}

/** 等 Vue 外框掛載完成（字典已載入）；字典請求還在飛就離開頁面會中斷 fetch，console 留下 TypeError */
async function waitForShell(page) {
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
}

async function gotoShell(page, url) {
  await page.goto(url);
  await waitForShell(page);
}

test.describe('CrowdSec 防護頁：國家顯示', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await setLang(page, 'zh_TW');
    await waitForShell(page);
  });
  test.afterEach(async ({ page }) => {
    await setLang(page, 'zh_TW');
  });

  test('blocked IPs show a country column', async ({ page }) => {
    await mockAll(page);
    await gotoShell(page, '/adminPage/crowdsecGuard');
    const table = page.locator('.blocked .ant-table');
    await expect(table.locator('tbody tr.ant-table-row')).toHaveCount(2);
    const heads = await headers(table);
    expect(heads[0]).toBe('IP');
    expect(heads[1]).toBe('國家');
    expect((await cells(table, 0))[1]).toBe('TW 台灣');
    expect((await cells(table, 1))[1]).toBe('—');

    // 查詢後下方仍是同一張表，欄位與值不變
    await page.locator('.ip-input input').fill('198.51.100.1');
    await page.locator('.ip-input button').click();
    await expect(page.locator('.ip-verdict')).toBeVisible();
    expect((await headers(table))[1]).toBe('國家');
    expect((await cells(table, 0))[1]).toBe('TW 台灣');
  });

  test('local and community bans show country by scope', async ({ page }) => {
    await mockAll(page);
    await gotoShell(page, '/adminPage/crowdsecGuard#bans');
    const table = page.locator('.bans .ant-table');
    await expect(table.locator('tbody tr.ant-table-row')).toHaveCount(4);
    for (const scope of ['local', 'community']) {
      if (scope === 'community') {
        await page.locator('.bans-scope label').nth(1).click();
        await expect(page.locator('.bans-note')).toBeVisible();
        await expect(table.locator('tbody tr.ant-table-row')).toHaveCount(4);
      }
      const heads = await headers(table);
      expect(heads[1]).toBe('國家');
      const values = [];
      for (let i = 0; i < 4; i++) values.push((await cells(table, i))[1]);
      expect(values, scope).toEqual(['TW 台灣', '—', 'CN 中國', '—']);
    }
  });

  test('waf rows show country under the IP and in the expanded row', async ({ page }) => {
    await mockAll(page);
    await gotoShell(page, '/adminPage/crowdsecGuard#waf');
    const table = page.locator('.waf-table');
    await expect(table.locator('tbody tr.ant-table-row')).toHaveCount(2);
    const first = table.locator('tbody tr.ant-table-row').nth(0);
    await expect(first.locator('td').nth(2)).toContainText('198.51.100.1');
    await expect(first.locator('td').nth(2).locator('.waf-ip-country')).toHaveText('TW 台灣');
    await expect(table.locator('tbody tr.ant-table-row').nth(1).locator('td').nth(2).locator('.waf-ip-country')).toHaveText('—');
    await first.locator('.ant-table-row-expand-icon').click();
    await expect(table.locator('.waf-detail-country')).toHaveText('TW 台灣');
  });

  test('ip lookup result shows country name', async ({ page }) => {
    await mockAll(page);
    await gotoShell(page, '/adminPage/crowdsecGuard#ip=203.0.113.5');
    const row = page.locator('.ip-meta tr').first();
    await expect(row).toContainText('SG 新加坡');
  });

  test('country labels follow the UI language', async ({ page }) => {
    await mockAll(page);
    const cases = [
      { lang: 'zh', title: '国家', tw: 'TW 台湾', sg: 'SG 新加坡' },
      { lang: 'en_US', title: 'Country', tw: 'TW Taiwan', sg: 'SG Singapore' },
    ];
    for (const c of cases) {
      await setLang(page, c.lang);
      await gotoShell(page, '/adminPage/crowdsecGuard');
      const blocked = page.locator('.blocked .ant-table');
      await expect(blocked.locator('tbody tr.ant-table-row')).toHaveCount(2);
      expect((await headers(blocked))[1], c.lang).toBe(c.title);
      expect((await cells(blocked, 0))[1], c.lang).toBe(c.tw);

      await gotoShell(page, '/adminPage/crowdsecGuard#bans');
      const bans = page.locator('.bans .ant-table');
      await expect(bans.locator('tbody tr.ant-table-row')).toHaveCount(4);
      expect((await headers(bans))[1], c.lang).toBe(c.title);
      expect((await cells(bans, 0))[1], c.lang).toBe(c.tw);

      await gotoShell(page, '/adminPage/crowdsecGuard#waf');
      const waf = page.locator('.waf-table');
      await expect(waf.locator('tbody tr.ant-table-row')).toHaveCount(2);
      await expect(waf.locator('.waf-ip-country').first()).toHaveText(c.tw);
      await waf.locator('tbody tr.ant-table-row').first().locator('.ant-table-row-expand-icon').click();
      await expect(waf.locator('.waf-detail-country')).toHaveText(c.tw);

      await gotoShell(page, '/adminPage/crowdsecGuard#ip=203.0.113.5');
      await expect(page.locator('.ip-meta tr').first()).toContainText(c.title);
      await expect(page.locator('.ip-meta tr').first()).toContainText(c.sg);
    }
  });

  test('missing country shows a dash without console errors', async ({ page }) => {
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await mockAll(page, { country: null, other: null });

    await gotoShell(page, '/adminPage/crowdsecGuard');
    const blocked = page.locator('.blocked .ant-table');
    await expect(blocked.locator('tbody tr.ant-table-row')).toHaveCount(2);
    expect((await cells(blocked, 0))[1]).toBe('—');

    await gotoShell(page, '/adminPage/crowdsecGuard#bans');
    const bans = page.locator('.bans .ant-table');
    await expect(bans.locator('tbody tr.ant-table-row')).toHaveCount(4);
    expect((await cells(bans, 0))[1]).toBe('—');
    expect((await cells(bans, 1))[1]).toBe('—');

    await gotoShell(page, '/adminPage/crowdsecGuard#waf');
    const waf = page.locator('.waf-table');
    await expect(waf.locator('tbody tr.ant-table-row')).toHaveCount(2);
    await expect(waf.locator('.waf-ip-country').first()).toHaveText('—');
    await waf.locator('tbody tr.ant-table-row').first().locator('.ant-table-row-expand-icon').click();
    await expect(waf.locator('.waf-detail-country')).toHaveText('—');

    await gotoShell(page, '/adminPage/crowdsecGuard#ip=203.0.113.5');
    await expect(page.locator('.ip-meta tr').first()).toContainText('—');
    expect(errors).toEqual([]);
  });
});
