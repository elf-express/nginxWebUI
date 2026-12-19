/**
 * E-618：防護與憑證預設入口與舊頁。
 */
const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { BASE_URL, TEST_ADMIN, TEST_PASS, login, csrfPost, apiPost, loginAs } = require('./helpers');

const DEFAULT = '/adminPage/protectionCert';
const LEGACY = DEFAULT + '?legacy=1';

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('standalone legacy pages still work', async ({ page }) => {
  for (const url of ['/adminPage/cert', '/adminPage/denyAllow']) {
    const response = await page.goto(url);
    expect(response.status(), url).toBe(200);
    expect(new URL(page.url()).pathname, url).toBe(url);
    await expect(page.locator('.layui-table').first(), url).toBeVisible();
    await expect(page.locator('#app'), url).toHaveCount(0);
  }
});

const tabs = (page) => page.locator('#app [role="tab"]');
const legacyTabs = (page) => page.locator('.layui-tab-title li');

test('default is Vue', async ({ page }) => {
  const texts = await messages(page);
  const bundle = page.waitForResponse((r) => new URL(r.url()).pathname === '/js/spa/protectionCert.js');
  await page.goto(DEFAULT);
  expect((await bundle).ok()).toBe(true);
  await expect(page.locator('#app h1')).toHaveText(texts['menuStr.protectionCert']);
  await expect(page.locator('#app .spa-breadcrumb .ant-breadcrumb-link')).toHaveText(
    [texts['commonStr.home'], texts['menuStr.protectionCert']]);
  await expect(tabs(page)).toHaveCount(6);
  await expect(page.locator('.layui-tab, #daWindowDiv, #certWindowDiv')).toHaveCount(0);
  await expect(page).toHaveURL(/\/adminPage\/protectionCert$/);
});

test('legacy=1 is legacy', async ({ page }) => {
  await page.goto(LEGACY);
  await expect(page.locator('.layui-tab').first()).toBeVisible();
  await expect(legacyTabs(page)).toHaveCount(6);
  await expect(page.locator('#app')).toHaveCount(0);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', 'e618-legacy.png'), fullPage: true });
});

test.describe('legacy search', () => {
  const domains = ['e618-search-a.example.com', 'e618-search-b.example.com'];
  const certIds = [];

  test.afterAll(async () => {
    if (!certIds.length) return;
    const root = await loginAs(TEST_ADMIN, TEST_PASS);
    try {
      const removed = await (await apiPost(root, '/adminPage/cert/del', { form: { id: certIds.join(',') } })).json();
      expect(removed.success).toBe(true);
    } finally {
      await root.dispose();
    }
  });

  test('legacy search form stays legacy', async ({ page }) => {
    for (const domain of domains) {
      const added = await (await csrfPost(page, '/adminPage/cert/addOver', {
        form: { type: '0', domain, dnsType: 'ali', encryption: 'RSA' },
      })).json();
      expect(added.success, JSON.stringify(added)).toBe(true);
      certIds.push(added.obj.id);
    }
    const texts = await messages(page);
    const certPane = page.locator('.layui-tab-item').nth(5);
    const rows = certPane.locator('tbody tr');

    await page.goto(LEGACY);
    await legacyTabs(page).nth(5).click();
    await expect(certPane).toBeVisible();
    for (const domain of domains) await expect(rows.filter({ hasText: domain })).toHaveCount(1);

    await certPane.locator('input[name="certKeywords"]').fill('e618-search-a');
    const sent = page.waitForRequest((r) => r.isNavigationRequest() && r.method() === 'POST');
    await certPane.getByRole('button', { name: texts['commonStr.search'], exact: true }).click();
    const request = await sent;
    expect(new URL(request.url()).pathname).toBe(DEFAULT);
    await expect(page).toHaveURL(/\/adminPage\/protectionCert$/);
    await expect(page.locator('.layui-tab').first()).toBeVisible();
    await expect(page.locator('#app')).toHaveCount(0);
    await legacyTabs(page).nth(5).click();
    await expect(certPane).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(domains[0]);

    // 關鍵字留空：Solon 要把它綁成空字串，綁成 null 就會被分到 Vue 版
    const empty = await csrfPost(page, DEFAULT, { form: { certKeywords: '' } });
    expect(empty.status()).toBe(200);
    const html = await empty.text();
    expect(html).toContain('layui-tab');
    expect(html).not.toContain('id="app"');
  });
});

for (const [name, url, status, hash] of [
  ['bundle 404 falls back once', '**/js/spa/protectionCert.js*', 404, ''],
  ['i18n 500 falls back once', '**/adminPage/i18n*', 500, ''],
  ['pageData 404 falls back to legacy', '**/protectionCert/pageData*', 404, ''],
  ['certPage 404 falls back to legacy', '**/protectionCert/certPage*', 404, '#cert'],
]) {
  test(name, async ({ page }) => {
    const navigations = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    await page.route(url, (route) => route.fulfill({ status }));
    await page.goto(DEFAULT + hash, { waitUntil: 'commit' });
    await expect(page).toHaveURL(/legacy=1/);
    await expect(page.locator('.layui-tab').first()).toBeVisible();
    expect(navigations.filter((href) => new URL(href).searchParams.get('legacy') === '1')).toHaveLength(1);
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const texts = await messages(page);
  const url = '**/protectionCert/pageData*';
  await page.route(url, (route) => route.fulfill({ status: 500 }));
  await page.goto(DEFAULT);
  const alert = page.locator('#app .ant-alert-error');
  await expect(alert).toContainText(texts['spaStr.loadFailed']);
  const reload = alert.getByRole('button');
  expect((await reload.innerText()).replace(/\s/g, '')).toBe(texts['spaStr.reload'].replace(/\s/g, ''));
  await page.unroute(url);
  await reload.click();
  await expect(tabs(page)).toHaveCount(6);
  await expect(alert).toHaveCount(0);
});

test('default and legacy request no external host', async ({ page }) => {
  const appOrigin = new URL(BASE_URL).origin;
  const local = [];
  const external = [];
  await page.context().route('**/*', (route) => {
    const { protocol, origin, pathname } = new URL(route.request().url());
    if (/^https?:$/.test(protocol) && origin !== appOrigin) {
      external.push(origin);
      return route.abort();
    }
    local.push(pathname);
    return route.continue();
  });

  await page.goto(DEFAULT);
  await expect(tabs(page)).toHaveCount(6);
  const panel = page.locator('#app [role="tabpanel"]').filter({ visible: true });
  const contents = ['.geoip-tab', '.deny-allow-tab', '.deny-allow-tab', '.geo-tab', '.asn-catalog', '.cert-tab'];
  for (const [i, content] of contents.entries()) {
    await tabs(page).nth(i).click();
    await expect(tabs(page).nth(i)).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toHaveCount(1);
    await expect(panel.locator(content)).toBeVisible();
  }

  await page.goto(LEGACY);
  await expect(page.locator('.layui-tab').first()).toBeVisible();
  await page.waitForTimeout(600); // 同 26：給動態載入一點時間觸發

  // 對照：攔截器有看到本機請求，外部清單為空才有意義
  expect(local).toEqual(expect.arrayContaining(['/js/spa/protectionCert.js', '/adminPage/protectionCert/certPage']));
  expect(external).toEqual([]);
});
