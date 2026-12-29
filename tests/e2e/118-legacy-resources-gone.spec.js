/**
 * E-827：舊版後台的靜態檔、舊登入頁與舊端點不再提供，留下的函式庫與頁面照常。
 * 檔案在不在由 tests/unit/legacy-files-removed.test.js 查；這裡驗打包後的伺服器實際回什麼。
 */
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL } = require('./helpers');

/** 每個網址的狀態碼；一次比對整個物件，失敗時看得出是哪幾個 */
async function statusesOf(api, urls) {
  const statuses = {};
  for (const url of urls) statuses[url] = (await api.get(url, { maxRedirects: 0 })).status();
  return statuses;
}

const allOf = (urls, status) => Object.fromEntries(urls.map((url) => [url, status]));

test('legacy static files answer 404', async ({ page }) => {
  await login(page);
  const urls = [
    '/js/adminPage/base.js',
    '/lib/ztree/js/jquery.ztree.core.js',
    '/lib/auto-line-number/auto-line-number.js',
    '/lib/echarts/echarts.min.js',
    '/lib/vue/vue.esm-browser.prod.js',
    '/lib/base64/base64.js',
    '/lib/layui/layui.js',
    '/js/spa/dashboard.js',
  ];
  expect(await statusesOf(page.request, urls)).toEqual(allOf(urls, 404));
});

test('tailCmd answers 404', async ({ page }) => {
  await login(page);
  const response = await csrfPost(page, '/adminPage/log/tailCmd', {
    maxRedirects: 0, form: { id: 'e827-none', guid: 'e827-viewer' },
  });
  expect(response.status()).toBe(404);
});

test('kept libraries are still served', async ({ page }) => {
  await login(page);
  const urls = [
    '/lib/jsdifflib/difflib.js',
    '/lib/codemirror/codemirror.min.js',
    '/lib/layui/css/layui.css',
    '/lib/layui/font/iconfont.woff2',
    '/doc/AllInOne.css',
  ];
  expect(await statusesOf(page.request, urls)).toEqual(allOf(urls, 200));
});

test('conf page loads codemirror and no layui script', async ({ page }) => {
  await login(page);
  const layuiScripts = [];
  const codemirror = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script' && request.url().includes('layui')) layuiScripts.push(request.url());
  });
  page.on('response', (response) => {
    if (response.url().includes('lib/codemirror')) codemirror.push({ url: response.url(), status: response.status() });
  });

  await page.goto('/adminPage/conf');
  await expect(page.locator('#app h1')).toBeVisible();

  expect(layuiScripts).toEqual([]);
  expect(codemirror.length).toBeGreaterThan(0);
  expect(codemirror.filter(({ status }) => status !== 200)).toEqual([]);
});

test('legacy login is gone', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const script = await context.request.get('/js/adminPage/login/index.js', { maxRedirects: 0 });
    expect.soft(script.status(), 'legacy login script').toBe(404);

    const response = await context.request.get('/adminPage/login?legacy=1', { maxRedirects: 0 });
    const html = await response.text();
    // 比布林值與次數：失敗時不把整頁 HTML 印進 log
    expect({
      status: response.status(),
      mount: html.includes('id="app"'),
      windowDiv: html.split('id="windowDiv"').length - 1,
    }).toEqual({ status: 200, mount: true, windowDiv: 0 });
  } finally {
    await context.close();
  }
});

test('pages render without legacy assets', async ({ page }) => {
  await login(page);
  const pages = [
    '/adminPage/admin', '/adminPage/basic', '/adminPage/conf', '/adminPage/export', '/adminPage/http',
    '/adminPage/log', '/adminPage/log/tail', '/adminPage/monitor', '/adminPage/operateLog',
    '/adminPage/protectionCert', '/adminPage/remote', '/adminPage/server', '/adminPage/siteResource',
    '/adminPage/sso', '/adminPage/stream', '/adminPage/template', '/adminPage/upstream',
    '/adminPage/crowdsecGuard',
  ];
  for (const url of pages) {
    const response = await page.request.get(url, { maxRedirects: 0 });
    const html = await response.text();
    // 比清單：失敗時只印找到的舊資源，不印整頁 HTML（含 token）
    expect.soft({
      status: response.status(),
      legacy: ['/js/adminPage/', '/lib/ztree/', 'layui.js'].filter((asset) => html.includes(asset)),
    }, url).toEqual({ status: 200, legacy: [] });
  }
});

test('dashboard works without its entry', async ({ page }) => {
  const entryRequests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/js/spa/dashboard.js') entryRequests.push(request.url());
  });
  const stylesheets = [];
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith('/js/spa/') && pathname.endsWith('.css')) {
      stylesheets.push({ path: pathname, status: response.status() });
    }
  });
  await login(page);

  await page.goto('/adminPage/monitor');

  const title = page.locator('#dashboardApp #dashboard-title');
  await expect(title).toBeVisible();
  await expect(title).toHaveJSProperty('tagName', 'H2');
  await expect.poll(() => stylesheets).toContainEqual({ path: '/js/spa/DashboardPage.css', status: 200 });
  expect(stylesheets.map(({ path }) => path)).not.toContain('/js/spa/dashboard.css');
  expect(await statusesOf(page.request, ['/js/spa/dashboard.css'])).toEqual({ '/js/spa/dashboard.css': 404 });
  expect(entryRequests).toEqual([]);
});

test('getLocalType answers 404', async ({ page }) => {
  await login(page);
  const url = '/adminPage/login/getLocalType';
  expect(await statusesOf(page.request, [url])).toEqual({ [url]: 404 });
  expect((await csrfPost(page, url, { maxRedirects: 0 })).status()).toBe(404);
});

test('legacy help image answers 404', async ({ page }) => {
  await login(page);
  const url = encodeURI('/img/向导.png');
  expect(await statusesOf(page.request, [url])).toEqual({ [url]: 404 });
});
