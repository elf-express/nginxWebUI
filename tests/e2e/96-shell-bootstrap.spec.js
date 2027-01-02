/**
 * E-556：外框資料端點 /adminPage/shell/bootstrap、受限帳號的品牌 logo、選單權限與用語。
 * 遠端節點用本機 loopback stub；fixture 前綴 e555-，改過的設定都在 afterEach／afterAll 還原。
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, login, csrfPost, loginAs, newSessionAs, apiPost,
  createLimitedAdmin, projectVersion, closeNginxGuide,
} = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const LIMITED = { name: 'e555-shell-limited', pass: fixturePass('e555-shell-limited-2026') };
const NODE_DESCR = 'e555-node';
const TOP_KEYS = ['projectName', 'currentVersion', 'brand', 'lang', 'messages', 'admin', 'node', 'update', 'menu'];
const GROUP_KEYS = ['key', 'labelKey', 'icon', 'items'];
const ITEM_KEYS = ['key', 'labelKey', 'path', 'icon', 'target', 'activePaths'];
/** 選單 v4：四組的 key 與超管的項目順序（Plan Task 7「產出」的表） */
const V4_GROUPS = [
  ['config', ['basic', 'http', 'stream', 'upstream', 'server', 'conf', 'template']],
  ['security', ['protectionCert', 'crowdsecGuard', 'siteResource']],
  ['observability', ['log', 'operateLog', 'export']],
  ['system', ['remote', 'admin', 'sso', 'doc']],
];
const V4_TITLES = {
  zh: ['设置', '安全与资源', '观测与数据'],
  zh_TW: ['設定', '安全與資源', '觀測與資料'],
  en_US: ['Configuration', 'Security & Files', 'Logs & Data'],
};
const pathOf = (key) => (key === 'doc' ? '/doc/api.html' : `/adminPage/${key}`);
const LOGO = path.join(__dirname, 'fixtures', 'e559-logo.png');

let root, limitedId, messages;
const nodeIds = [];
const stubs = [];

async function bootstrap(api, query = '') {
  const res = await api.get('/adminPage/shell/bootstrap' + query);
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.success).toBe(true);
  return body.obj;
}

const itemsOf = (obj) => [obj.menu.home, ...obj.menu.groups.flatMap((g) => g.items)];
const pathsOf = (obj) => itemsOf(obj).map((i) => i.path);

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
  limitedId = await createLimitedAdmin(root, LIMITED);
});

test.afterAll(async () => {
  try {
    await apiPost(root, '/adminPage/remote/change', { form: { id: 'local' } });
    for (const id of nodeIds) await apiPost(root, '/adminPage/remote/del', { form: { id } });
    await apiPost(root, '/adminPage/admin/resetLogo');
    if (limitedId) await apiPost(root, '/adminPage/admin/del', { form: { id: limitedId } });
  } finally {
    for (const stub of stubs) await stub.close();
    await root?.dispose();
  }
});

test('bootstrap api shape for super admin', async () => {
  const obj = await bootstrap(root);
  expect(Object.keys(obj)).toEqual(TOP_KEYS);
  expect(Object.keys(obj.admin)).toEqual(['name', 'type']);
  expect(obj.admin).toEqual({ name: TEST_ADMIN, type: 0 });
  expect(obj.update).toBeNull();
  expect(Object.keys(obj.brand)).toEqual(['hasLogo', 'logoUrl']);
  expect(obj.lang).toBe('zh');
  expect(obj.messages['menuStr.basic']).toBe(messages['menuStr.basic']);

  expect(Object.keys(obj.menu)).toEqual(['home', 'groups']);
  expect(obj.menu.groups.map((g) => g.key)).toEqual(V4_GROUPS.map(([key]) => key));
  for (const group of obj.menu.groups) expect(Object.keys(group)).toEqual(GROUP_KEYS);
  for (const item of itemsOf(obj)) {
    expect(Object.keys(item)).toEqual(ITEM_KEYS);
    expect(item.path).toMatch(/^\/(?!\/)/);
  }
  expect(pathsOf(obj)).toEqual(['/adminPage/monitor', ...V4_GROUPS.flatMap(([, keys]) => keys.map(pathOf))]);
});

test('bootstrap api for restricted account', async () => {
  const limited = await loginAs(LIMITED.name, LIMITED.pass);
  try {
    const obj = await bootstrap(limited);
    const rootPaths = pathsOf(await bootstrap(root));
    expect(obj.admin).toEqual({ name: LIMITED.name, type: 1 });
    expect(pathsOf(obj)).not.toContain('/adminPage/admin');
    expect(pathsOf(obj)).not.toContain('/adminPage/sso');
    expect([...pathsOf(obj)].sort()).toEqual(rootPaths.filter((p) => p !== '/adminPage/admin' && p !== '/adminPage/sso').sort());
    expect((await bootstrap(limited, '?showAdmin=true')).menu).toEqual(obj.menu);
  } finally {
    await limited.dispose();
  }
});

test('bootstrap requires login', async () => {
  const anon = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await anon.get('/adminPage/shell/bootstrap', { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    expect(res.headers().location).toContain('/adminPage/login');
    expect(await res.text()).not.toContain('groups');
  } finally {
    await anon.dispose();
  }
});

async function addStubNode(descr, parentId = '') {
  const stub = await startRemoteStub({ version: projectVersion() });
  stubs.push(stub);
  const added = await (await apiPost(root, '/adminPage/remote/addOver', {
    form: {
      protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr,
      code: TEST_CAPTCHA, ip: stub.host, port: String(stub.port), parentId,
    },
  })).json();
  expect(added.success, JSON.stringify(added)).toBe(true);
  const rows = (await (await root.get('/adminPage/remote/allTable')).json()).data;
  const id = rows.find((r) => r.port === stub.port && r.ip === stub.host)?.id;
  expect(id).toBeTruthy();
  nodeIds.push(id);
  return { stub, id };
}

test('bootstrap stays on master in remote mode', async () => {
  const described = await addStubNode(NODE_DESCR);
  const blank = await addStubNode('');
  try {
    expect((await (await apiPost(root, '/adminPage/remote/change', { form: { id: described.id } })).json()).success).toBe(true);
    const obj = await bootstrap(root);
    expect(obj.admin.name).toBe(TEST_ADMIN);
    expect(obj.node).toEqual({ kind: 'remote', label: NODE_DESCR });
    expect(described.stub.calls.map((c) => c.path)).not.toContain('/adminPage/shell/bootstrap');

    expect((await (await apiPost(root, '/adminPage/remote/change', { form: { id: blank.id } })).json()).success).toBe(true);
    const obj2 = await bootstrap(root);
    expect(obj2.node).toEqual({ kind: 'remote', label: `127.0.0.1:${blank.stub.port}` });
    expect(blank.stub.calls.map((c) => c.path)).not.toContain('/adminPage/shell/bootstrap');
  } finally {
    await apiPost(root, '/adminPage/remote/change', { form: { id: 'local' } });
  }
});

test('restricted account sees brand logo', async ({ browser }) => {
  const upload = await apiPost(root, '/adminPage/admin/uploadLogo', {
    multipart: { file: { name: 'e559-logo.png', mimeType: 'image/png', buffer: fs.readFileSync(LOGO) } },
  });
  expect((await upload.json()).success).toBe(true);

  const context = await newSessionAs(browser, LIMITED.name, LIMITED.pass);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto('/adminPage/basic');
    const img = page.locator('.shell-brand img');
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('src', /\/adminPage\/admin\/logo\?v=\d+/);
    await expect.poll(() => img.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0);

    const denied = await apiPost(context.request, '/adminPage/admin/uploadLogo', {
      multipart: { file: { name: 'e559-logo.png', mimeType: 'image/png', buffer: fs.readFileSync(LOGO) } },
    });
    expect((await denied.json()).msg).toBe(messages['loginStr.notPermission']);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    await apiPost(root, '/adminPage/admin/resetLogo');
  }
});

test('showAdmin param leaves the vue menu unchanged', async ({ browser }) => {
  const context = await newSessionAs(browser, LIMITED.name, LIMITED.pass);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openShell(page, '/adminPage/basic?showAdmin=true');
    await expect(page.locator('#app h1')).toBeVisible();
    const link = (name) => page.locator(`#adminShellApp nav a[href="/adminPage/${name}"]`);
    await expect(link('basic')).toHaveCount(1);
    await expect(link('admin')).toHaveCount(0);
    await expect(link('sso')).toHaveCount(0);
    await expect(page.locator('.layui-side')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('zh_TW menu uses Taiwan terms', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  try {
    expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh_TW' } })).json()).success).toBe(true);
    await page.goto('/adminPage/basic');
    const nav = page.locator('#adminShellApp nav');
    await expect(nav).toContainText('系統執行狀態');
    await expect(nav).toContainText('SSO 登入設定');
    await expect(nav).not.toContainText('運行');
    await expect(nav).not.toContainText('登錄');
    expect(errors).toEqual([]);
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});

const sendHtml = (html) => (req, res) => {
  res.setHeader('Content-Type', 'text/html;charset=utf-8');
  res.end(html);
};
const sendJson = (obj) => (req, res) => {
  res.setHeader('Content-Type', 'application/json;charset=utf-8');
  res.end(JSON.stringify({ success: true, obj }));
};

async function changeNode(api, id) {
  expect((await (await apiPost(api, '/adminPage/remote/change', { form: { id } })).json()).success).toBe(true);
}

const b64 = (value) => Buffer.from(value).toString('base64');
const LOCAL_CTX = BASE_URL.replace(/^http:/, '');

/** 頁面 common.html 的圖示網址去掉固定路徑，就是伺服器輸出的 ctx */
function pageCtx(html) {
  const icon = html.match(/<link rel="shortcut icon" href="([^"]*)\/img\/favicon\.ico"/);
  expect(icon, 'favicon link').not.toBeNull();
  return icon[1];
}

/** 讓節點的 /adminPage/basic 能完整載入：回主控端目前的頁面、資料與字典。要在切到節點前呼叫 */
async function nodeBasicPage(api) {
  const html = await (await api.get('/adminPage/basic')).text();
  const pageData = (await (await api.get('/adminPage/basic/pageData')).json()).obj;
  const dictionary = (await (await api.get('/adminPage/i18n')).json()).obj;
  return (stub) => {
    stub.set('/adminPage/basic', sendHtml(html));
    stub.set('/adminPage/basic/pageData', sendJson(pageData));
    stub.set('/adminPage/i18n', sendJson(dictionary));
  };
}

test('ctx param ignored without credit key', async () => {
  const anon = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await anon.get('/adminPage/login?ctx=Ly9ldmlsLmV4YW1wbGU=');
    expect(res.status()).toBe(200);
    expect(await res.text()).not.toContain('evil.example');
  } finally {
    await anon.dispose();
  }

  const res = await root.get(`/adminPage/basic?ctx=${encodeURIComponent(b64('//a"><script>'))}`);
  expect(res.status()).toBe(200);
  const html = await res.text();
  expect(html).not.toContain('a"><script>');
  expect(pageCtx(html)).toBe(LOCAL_CTX);
});

test('host header layers', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  for (const [headers, expected] of [
    [{ 'X-Forwarded-Host': 'a"><script>' }, LOCAL_CTX],
    [{ 'X-Forwarded-Host': 'proxy.test, other' }, '//proxy.test'],
    [{ Host: 'x', 'X-Forwarded-Port': '8443' }, '//x:8443'],
    [{ Host: 'x', 'X-Forwarded-Port': '99999' }, '//x'],
    [{ 'X-Forwarded-Host': 'my_node.test' }, '//my_node.test'],
  ]) {
    const res = await page.request.get('/adminPage/basic', { headers });
    expect(res.status(), JSON.stringify(headers)).toBe(200);
    expect(pageCtx(await res.text()), JSON.stringify(headers)).toBe(expected);
  }
  expect(errors).toEqual([]);
});

test('forward uses request path and master ctx', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  const serveBasic = await nodeBasicPage(page.request);
  const { stub, id } = await addStubNode('e555-forward');
  serveBasic(stub);
  const received = () => stub.calls.filter((c) => c.path === '/adminPage/basic');
  try {
    expect((await (await csrfPost(page, '/adminPage/remote/change', { form: { id } })).json()).success).toBe(true);
    let count = 0;
    for (const host of [null, 'proxy.test', 'my_node.test']) {
      await page.setExtraHTTPHeaders(host ? { 'X-Forwarded-Host': host } : {});
      await page.goto('/adminPage/basic');
      count += 1;
      expect(received().length, String(host)).toBe(count);
      expect(received()[count - 1].method).toBe('POST');
      // 節點的頁面有載入，沒有被轉回主控端登入頁
      expect(new URL(page.url()).pathname).toBe('/adminPage/basic');
      await expect(page.locator('#app h1')).toBeVisible();
      await expect(page.locator('#codeImg')).toHaveCount(0);
    }
    const query = new URL(received()[0].url, 'http://localhost').searchParams;
    expect(Buffer.from(query.get('ctx'), 'base64').toString()).toBe(LOCAL_CTX);
    expect(query.has('showAdmin')).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await page.setExtraHTTPHeaders({});
    await csrfPost(page, '/adminPage/remote/change', { form: { id: 'local' } });
  }
});

function renameAdmin(id, name) {
  const db = new DatabaseSync(path.join(TEST_DATA_DIR, 'sqlite.db'));
  try {
    expect(Number(db.prepare('UPDATE admin SET name = ? WHERE id = ?').run(name, id).changes)).toBe(1);
  } finally {
    db.close();
  }
}

const XSS_NAME = '<img src=x onerror=window.__x=1>';

/** 以名稱含 HTML 的受限帳號登入並切到描述 <i>n</i> 的節點；節點的 /adminPage/basic 回該帳號切換前的頁面 */
async function withXssSession(browser, run) {
  const account = { name: 'e555-xss', pass: fixturePass('e555-xss-2026') };
  const groupName = 'e555-xss-group';
  let groupId, accountId, context;
  try {
    expect((await (await apiPost(root, '/adminPage/remote/addGroupOver', {
      form: { name: groupName, parentId: '' },
    })).json()).success).toBe(true);
    const rows = (await (await root.get('/adminPage/remote/allTable')).json()).data;
    groupId = rows.find((r) => r.type === 1 && r.descr === groupName)?.id;
    expect(groupId).toBeTruthy();
    const { stub, id: nodeId } = await addStubNode('<i>n</i>', groupId);
    stub.set('/adminPage/monitor/nginxInfo', sendJson({ version: '1.25.0', modules: ['<b>m</b>'] }));
    accountId = await createLimitedAdmin(root, account);
    expect((await (await apiPost(root, '/adminPage/admin/addOver', {
      form: { id: accountId, name: account.name, api: 'false', type: '1', parentId: groupId },
    })).json()).success).toBe(true);
    renameAdmin(accountId, XSS_NAME);

    context = await newSessionAs(browser, XSS_NAME, account.pass);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    (await nodeBasicPage(context.request))(stub);
    await changeNode(context.request, nodeId);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    if (accountId) {
      renameAdmin(accountId, account.name);
      await apiPost(root, '/adminPage/admin/del', { form: { id: accountId } });
    }
    if (groupId) await apiPost(root, '/adminPage/remote/delGroup', { form: { id: groupId } });
  }
}

/** 登入、桌面寬度，並收集頁面錯誤；最後離開登入後的首頁，免得它還在載入的請求被算進後面的次數 */
async function loginWide(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await page.goto('about:blank');
  return errors;
}

async function openShell(page, url) {
  await page.goto(url);
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
  await expect(page.locator('#adminShellApp header')).toBeVisible();
}

/** 攔截外框端點，改寫原回應的 obj */
async function rewriteBootstrap(page, change) {
  await page.route('**/adminPage/shell/bootstrap', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    change(body.obj);
    await route.fulfill({ response, json: body });
  });
}

async function setLang(page, lang) {
  expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
}

const navLinks = (page) => page.locator('#adminShellApp nav a');
const groupTitles = (page) => page.locator('#adminShellApp nav .ant-menu-submenu-title');
const nodeName = (page) => page.locator('#adminShellApp header .shell-node-name');
const openTitles = (page) => page.locator('#adminShellApp nav .ant-menu-submenu-title[aria-expanded="true"]');
/** 每組裡連結的 href，依畫面順序 */
const groupHrefs = (page) => page.locator('#adminShellApp nav li.ant-menu-submenu').evaluateAll((groups) => groups
  .map((group) => [...group.querySelectorAll('a')].map((a) => a.getAttribute('href'))));
const geoipArea = (page) => page.locator('[data-testid=shell-geoip]');
const routeJson = (obj) => (route) => route.fulfill({ json: { success: true, obj } });
const hrefsOf = (page) => navLinks(page).evaluateAll((anchors) => anchors.map((a) => a.getAttribute('href')));

test('menu comes from bootstrap', async ({ page }) => {
  const errors = await loginWide(page);
  await rewriteBootstrap(page, (obj) => {
    Object.assign(obj.menu.home, { labelKey: 'menuStr.basic', path: '/adminPage/basic?x=1' });
    obj.menu.groups[0].labelKey = 'menuStr.remoteTitle';
    obj.node.label = 'n1';
  });
  await openShell(page, '/adminPage/basic');
  await expect(navLinks(page).first()).toHaveText(messages['menuStr.basic']);
  await expect(navLinks(page).first()).toHaveAttribute('href', '/adminPage/basic?x=1');
  await expect(groupTitles(page).first()).toHaveText(messages['menuStr.remoteTitle']);
  const hrefs = await hrefsOf(page);
  expect(hrefs.length).toBeGreaterThan(0);
  for (const href of hrefs) expect(href).toMatch(/^\/(?!\/)/);
  await expect(nodeName(page)).toHaveText('n1');
  expect(errors).toEqual([]);
});

test('menu equals bootstrap items', async ({ page }) => {
  const errors = await loginWide(page);
  expect(await (await page.request.get('/adminPage/basic')).text()).not.toContain('adminShellSeed');
  await openShell(page, '/adminPage/basic');
  await expect(navLinks(page)).toHaveCount(itemsOf(await bootstrap(root)).length);
  await expect(page.locator('.layui-side')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('unknown icon falls back to appstore', async ({ page }) => {
  const errors = await loginWide(page);
  await rewriteBootstrap(page, (obj) => {
    itemsOf(obj).find((item) => item.key === 'basic').icon = 'unknown';
  });
  await openShell(page, '/adminPage/basic');
  const rows = page.locator('#adminShellApp nav li.ant-menu-item');
  await expect(rows.filter({ has: page.locator('a[href$="/adminPage/basic"]') }).locator('.anticon-appstore')).toHaveCount(1);
  const icons = await rows.evaluateAll((items) => items.map((li) => li.querySelectorAll('svg').length));
  expect(icons.length).toBeGreaterThan(0);
  expect(icons.every((count) => count === 1), String(icons)).toBe(true);
  expect(errors).toEqual([]);
});

test('sub pages highlight their menu item', async ({ page }) => {
  const errors = await loginWide(page);
  for (const [url, key] of [['/adminPage/cert', 'menuStr.protectionCert'], ['/adminPage/basic?x=1', 'menuStr.basic']]) {
    await openShell(page, url);
    const current = page.locator('#adminShellApp nav [aria-current="page"]');
    await expect(current, url).toHaveCount(1);
    await expect(current, url).toHaveText(messages[key]);
  }
  expect(errors).toEqual([]);
});

test('header node data comes from current node', async ({ page }) => {
  const errors = await loginWide(page);
  const header = page.locator('#adminShellApp header');
  const badges = geoipArea(page).locator('.shell-geoip-badge');
  const nginx = header.locator('button').filter({ hasText: 'Nginx 1.25.0' });
  const versions = (await (await page.request.get('/adminPage/geoip/versions')).json()).obj;
  const expected = versions.map((v) => `${v.cloudflare ? 'Cloudflare' : v.displayName} ${v.version
    || messages[v.exists ? 'geoipStr.statusOk' : 'geoipStr.notDownloaded']}`);
  expect(expected.length).toBeGreaterThan(0);

  await page.route('**/adminPage/monitor/nginxInfo', routeJson({ version: '1.25.0', modules: ['m'] }));
  let geoipRequests = 0;
  page.on('request', (req) => { if (new URL(req.url()).pathname === '/adminPage/geoip/versions') geoipRequests += 1; });
  await openShell(page, '/adminPage/basic');
  await expect(badges).toHaveText(expected);
  expect(geoipRequests).toBe(1);
  await expect(nginx).toBeVisible();

  const fail = (route) => route.fulfill({ status: 500, body: '' });
  await page.route('**/adminPage/geoip/versions', fail);
  await openShell(page, '/adminPage/basic');
  await expect(geoipArea(page)).toContainText(messages['shellStr.loadError']);
  const retry = geoipArea(page).getByRole('button', { name: messages['shellStr.retry'], exact: true });
  await expect(retry).toBeVisible();
  await expect(header).toContainText(`${messages['commonStr.currentUser']}: ${TEST_ADMIN}`);
  await expect(nginx).toBeVisible();
  await page.unroute('**/adminPage/geoip/versions', fail);
  await retry.click();
  await expect(badges).toHaveText(expected);
  await expect(geoipArea(page)).not.toContainText(messages['shellStr.loadError']);

  await page.unrouteAll({ behavior: 'wait' });
  const { stub, id } = await addStubNode('e555-header');
  stub.set('/adminPage/geoip/versions', sendJson([{ displayName: 'E555-DB', version: '2026-01-01', exists: true }]));
  stub.set('/adminPage/monitor/nginxInfo', sendJson({ version: '9.9.9', modules: [] }));
  try {
    await changeNode(page.request, id);
    await openShell(page, '/adminPage/remote');
    await expect(badges).toHaveText(['E555-DB 2026-01-01']);
    await expect(header).toContainText('Nginx 9.9.9');
    for (const path of ['/adminPage/geoip/versions', '/adminPage/monitor/nginxInfo']) {
      expect(stub.calls.filter((c) => c.path === path), path).toHaveLength(1);
    }
    expect(errors).toEqual([]);
  } finally {
    await changeNode(page.request, 'local');
  }
});

test('geoip badge without version shows statusOk', async ({ page }) => {
  const errors = await loginWide(page);
  await page.route('**/adminPage/geoip/versions', routeJson([{ displayName: 'E555-DB', exists: true }]));
  try {
    for (const [lang, text] of [['zh_TW', '正常'], ['en_US', 'OK']]) {
      await setLang(page, lang);
      await openShell(page, '/adminPage/basic');
      await expect(geoipArea(page).locator('.shell-geoip-badge')).toHaveText([`E555-DB ${text}`]);
    }
    expect(errors).toEqual([]);
  } finally {
    await setLang(page, 'zh');
  }
});

test('shell data built on master in remote mode', async ({ page }) => {
  const errors = await loginWide(page);
  const serveBasic = await nodeBasicPage(page.request);
  const labels = itemsOf(await bootstrap(root)).map((item) => messages[item.labelKey]);
  const { stub, id } = await addStubNode(NODE_DESCR);
  try {
    await setLang(page, 'en_US');
    const english = (await (await page.request.get('/adminPage/i18n')).json()).obj;
    await setLang(page, 'zh');
    expect(english.messages['menuStr.basic']).not.toBe(messages['menuStr.basic']);
    serveBasic(stub);
    stub.set('/adminPage/i18n', sendJson(english));
    await changeNode(page.request, id);
    for (const url of ['/adminPage/remote', '/adminPage/basic']) {
      await openShell(page, url);
      await expect(page.locator('#app h1'), url).toBeVisible();
      await expect(page.locator('#adminShellApp header'), url).toContainText(`${messages['commonStr.currentUser']}: ${TEST_ADMIN}`);
      await expect(navLinks(page), url).toHaveText(labels);
      await expect(nodeName(page), url).toHaveText(NODE_DESCR);
    }
    expect(stub.calls.filter((c) => c.path === '/adminPage/basic')).toHaveLength(1);

    const edited = await (await apiPost(root, '/adminPage/remote/addOver', {
      form: {
        id, protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr: '',
        code: TEST_CAPTCHA, ip: stub.host, port: String(stub.port), parentId: '',
      },
    })).json();
    expect(edited.success, JSON.stringify(edited)).toBe(true);
    await changeNode(page.request, id);
    await openShell(page, '/adminPage/remote');
    await expect(nodeName(page)).toHaveText(`127.0.0.1:${stub.port}`);
    expect(stub.calls.map((c) => c.path)).not.toContain('/adminPage/shell/bootstrap');
    expect(errors).toEqual([]);
  } finally {
    await changeNode(page.request, 'local');
    await setLang(page, 'zh');
  }
});

test('shell dictionary independent of page dictionary', async ({ page }) => {
  const errors = await loginWide(page);
  const html = await (await page.request.get('/adminPage/basic')).text();
  const pageData = (await (await page.request.get('/adminPage/basic/pageData')).json()).obj;
  const dictionary = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  const stripped = Object.fromEntries(Object.entries(dictionary.messages).filter(([key]) => !/^(shellStr|menuStr)\./.test(key)));
  const { stub, id } = await addStubNode('e555-dictionary');
  stub.set('/adminPage/basic', sendHtml(html));
  stub.set('/adminPage/basic/pageData', sendJson(pageData));
  stub.set('/adminPage/i18n', sendJson({ ...dictionary, messages: stripped }));
  try {
    await changeNode(page.request, id);
    await openShell(page, '/adminPage/basic');
    await expect(page.locator('#app h1')).toBeVisible();
    expect(stub.calls.filter((c) => c.path === '/adminPage/i18n').length).toBeGreaterThanOrEqual(1);
    await expect(navLinks(page).filter({ hasText: messages['menuStr.basic'] })).toHaveCount(1);
    const text = await page.locator('#adminShellApp').textContent();
    expect(text).not.toContain('shellStr.');
    expect(text).not.toContain('menuStr.');
    expect(errors).toEqual([]);
  } finally {
    await changeNode(page.request, 'local');
  }
});

test('vue shell shows data literally', async ({ browser }) => {
  await withXssSession(browser, async (page) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openShell(page, '/adminPage/basic');
    const header = page.locator('#adminShellApp header');
    await expect(header).toContainText(XSS_NAME);
    await expect(nodeName(page)).toHaveText('<i>n</i>');
    await header.locator('button').filter({ hasText: 'Nginx 1.25.0' }).click();
    await expect(page.locator('.ant-modal td').filter({ hasText: '<b>m</b>' })).toHaveText('<b>m</b>');
    await expect(page.locator('#adminShellApp b, .ant-modal b')).toHaveCount(0);
    // antd 子選單的箭頭本身就是空的 <i>，排除後另外確認它沒有內容
    await expect(page.locator('#adminShellApp i:not(.ant-menu-submenu-arrow)')).toHaveCount(0);
    const arrows = await page.locator('#adminShellApp .ant-menu-submenu-arrow').evaluateAll((els) => els.map((el) => el.innerHTML));
    expect(arrows.length).toBeGreaterThan(0);
    expect(arrows.every((inner) => inner === ''), String(arrows)).toBe(true);
    await expect(page.locator('img[src=x]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();

    // 外框載不到時也不會退回舊頁首
    await page.route('**/js/spa/adminShell.js*', (route) => route.fulfill({ status: 404, body: '' }));
    await page.goto('/adminPage/basic');
    await expect(shellFailure(page)).toBeVisible();
    await expect(page.locator('#app h1')).toBeVisible();
    await expect(page.locator('.layui-header')).toHaveCount(0);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
  });
});

test('shell shows dictionary values literally', async ({ page }) => {
  const errors = await loginWide(page);
  const text = `'</script><b>x</b>`;
  await rewriteBootstrap(page, (obj) => { obj.messages['nginxStr.moduleCount'] = text; });
  await page.route('**/adminPage/monitor/nginxInfo*', routeJson({ version: '1.25.0', modules: ['m'] }));
  await openShell(page, '/adminPage/basic');
  await expect(shellHeader(page).locator('button').filter({ hasText: 'Nginx 1.25.0' })).toContainText(text);
  await expect(page.locator('#adminShellApp b')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('no extra getLocalType', async ({ page }) => {
  const errors = await loginWide(page);
  const requests = [];
  page.on('request', (req) => { if (req.url().includes('/getLocalType')) requests.push(req.url()); });
  const label = (await bootstrap(root)).node.label;
  requests.length = 0;
  await openShell(page, '/adminPage/basic');
  await page.waitForTimeout(1000);
  expect(requests.length).toBe(0);
  expect(label).not.toBe('');
  await expect(nodeName(page)).toHaveText(label);
  expect(errors).toEqual([]);
});

const nodeNote = (page) => page.locator('#adminShellApp header .shell-node');
const nodeAria = (key, name) => messages[key].replace('{0}', name);

test('header shows the current node', async ({ page }) => {
  const errors = await loginWide(page);
  const serveBasic = await nodeBasicPage(page.request);
  await openShell(page, '/adminPage/basic');
  await expect(nodeName(page)).toHaveText(messages['remoteStr.local']);
  await expect(page.getByRole('note', { name: messages['shellStr.nodeAriaLocal'], exact: true })).toHaveCount(1);
  await expect(nodeNote(page).locator('.anticon-desktop')).toHaveCount(1);
  await expect(nodeNote(page).locator('.shell-node-prefix')).toHaveCount(0);

  const described = await addStubNode('e555-top-node');
  const empty = await addStubNode('');
  const blank = await addStubNode('   ');
  try {
    for (const [{ stub, id }, name] of [
      [described, 'e555-top-node'],
      [empty, `127.0.0.1:${empty.stub.port}`],
      [blank, `127.0.0.1:${blank.stub.port}`],
    ]) {
      serveBasic(stub);
      await changeNode(page.request, id);
      await openShell(page, '/adminPage/basic');
      await expect(page.locator('#app h1'), name).toBeVisible();
      await expect(nodeName(page), name).toHaveText(name);
      await expect(nodeNote(page).locator('.shell-node-prefix'), name).toHaveText(messages['shellStr.nodeRemote']);
      await expect(nodeNote(page).locator('.shell-node-prefix'), name).toBeVisible();
      await expect(nodeNote(page).locator('.anticon-cloud-server'), name).toHaveCount(1);
      await expect(nodeNote(page).locator('.anticon-desktop'), name).toHaveCount(0);
      await expect(page.getByRole('note', { name: nodeAria('shellStr.nodeAriaRemote', name), exact: true }), name).toHaveCount(1);
    }
    await shellHeader(page).getByRole('button', { name: messages['shellStr.toggleLeft'], exact: true }).click();
    await expect(page.locator('#adminShellApp nav')).toBeHidden();
    await expect(nodeName(page)).toBeVisible();
    await expect(nodeName(page)).toHaveText(`127.0.0.1:${blank.stub.port}`);
    expect(errors).toEqual([]);
  } finally {
    await changeNode(page.request, 'local');
  }
});

const LONG_NODE = 'e555-' + 'long-node-description-'.repeat(3).slice(0, 55);

test('header node label fits narrow and wide', async ({ page }) => {
  expect(LONG_NODE).toHaveLength(60);
  const errors = await loginWide(page);
  await rewriteBootstrap(page, (obj) => { obj.node = { kind: 'remote', label: LONG_NODE }; });
  try {
    for (const lang of ['zh', 'zh_TW', 'en_US']) {
      await setLang(page, lang);
      await page.setViewportSize({ width: 1280, height: 900 });
      await openShell(page, '/adminPage/basic');
      await expect(nodeName(page), lang).toBeVisible();
      expect(await page.evaluate(() => {
        const header = document.querySelector('#adminShellApp header');
        const items = [...header.children].flatMap((el) => (el.classList.contains('shell-header-details') ? [...el.children] : [el]));
        const boxes = items.filter((el) => el.getClientRects().length > 0).map((el) => ({
          name: el.className || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 24) || el.tagName,
          r: el.getBoundingClientRect(),
        }));
        const hits = [];
        for (let i = 0; i < boxes.length; i++) {
          const a = boxes[i];
          if (a.r.right > window.innerWidth + 1) hits.push(`${a.name} overflows`);
          for (let j = i + 1; j < boxes.length; j++) {
            const b = boxes[j];
            if (a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && a.r.top < b.r.bottom - 1 && b.r.top < a.r.bottom - 1) hits.push(`${a.name} x ${b.name}`);
          }
        }
        return hits;
      }), lang).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), lang).toBeLessThanOrEqual(0);
    }
    await setLang(page, 'zh');
    await page.setViewportSize({ width: 360, height: 800 });
    await openShell(page, '/adminPage/basic');
    await expect(nodeName(page)).toBeVisible();
    expect(await nodeName(page).evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    for (const key of ['shellStr.toggleLeft', 'shellStr.more']) {
      const box = await shellHeader(page).getByRole('button', { name: messages[key], exact: true }).boundingBox();
      expect(box, key).not.toBeNull();
      expect(box.x, key).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, key).toBeLessThanOrEqual(360);
    }
    await nodeNote(page).focus();
    await expect(page.locator('.ant-tooltip-inner')).toBeVisible();
    await expect(page.locator('.ant-tooltip-inner')).toContainText(LONG_NODE);
    expect(errors).toEqual([]);
  } finally {
    await setLang(page, 'zh');
  }
});

test('blank node label falls back', async ({ page }) => {
  const errors = await loginWide(page);
  let node = null;
  await rewriteBootstrap(page, (obj) => { obj.node = node; });
  for (const [kind, label, name] of [
    ['local', ' n1 ', 'n1'],
    ['remote', ' n1 ', 'n1'],
    ['local', '', messages['shellStr.nodeLocal']],
    ['local', '  ', messages['shellStr.nodeLocal']],
    ['remote', '', messages['shellStr.nodeUnnamed']],
    ['remote', '  ', messages['shellStr.nodeUnnamed']],
  ]) {
    node = { kind, label };
    const what = `${kind} ${JSON.stringify(label)}`;
    await openShell(page, '/adminPage/basic');
    await expect(nodeName(page), what).toHaveText(name);
    expect(await nodeName(page).textContent(), what).toBe(name);
    const aria = kind === 'local' ? messages['shellStr.nodeAriaLocal'] : nodeAria('shellStr.nodeAriaRemote', name);
    await expect(nodeNote(page), what).toHaveAttribute('aria-label', aria);
  }
  expect(errors).toEqual([]);
});

/** 選單選中列：底色、連結字色、圖示色、左側線與盒子尺寸 */
const selectedStyle = (row) => row.evaluate((li) => {
  const style = getComputedStyle(li);
  const { width, height } = li.getBoundingClientRect();
  return {
    background: style.backgroundColor,
    color: getComputedStyle(li.querySelector('a')).color,
    icon: getComputedStyle(li.querySelector('.ant-menu-item-icon')).color,
    shadow: style.boxShadow,
    width,
    height,
    paddingLeft: style.paddingLeft,
  };
});
const SELECTED_STYLE = {
  background: 'rgb(240, 238, 230)', color: 'rgb(20, 20, 19)', icon: 'rgb(198, 97, 63)',
  shadow: 'rgb(198, 97, 63) 3px 0px 0px 0px inset',
};
/** 改色前（起點 4852da46）在 1440px 量到的盒子：左側線不能改它 */
const SELECTED_BOX = { width: 191, height: 40, paddingLeft: '24px' };

test('menu groups follow v4 order', async ({ page, browser }) => {
  const errors = await loginWide(page);
  try {
    await openShell(page, '/adminPage/monitor');
    const first = navLinks(page).first();
    await expect(first).toHaveAttribute('href', '/adminPage/monitor');
    await expect(first).toHaveAttribute('aria-current', 'page');
    expect(await first.evaluate((a) => a.closest('.ant-menu-sub, .ant-menu-submenu') === null)).toBe(true);
    const homeRow = page.locator('#adminShellApp nav ul.ant-menu-root > li.ant-menu-item').first();
    await expect(homeRow).toHaveCSS('background-color', 'rgb(240, 238, 230)');
    await expect.poll(() => selectedStyle(homeRow)).toEqual({ ...SELECTED_STYLE, ...SELECTED_BOX });
    await expect(groupTitles(page).filter({ hasText: messages['remoteStr.local'] })).toHaveCount(0);
    expect(await groupHrefs(page)).toEqual(V4_GROUPS.map(([, keys]) => keys.map(pathOf)));

    for (const lang of ['zh', 'zh_TW', 'en_US']) {
      await setLang(page, lang);
      const m = await dictionary(page);
      await openShell(page, '/adminPage/monitor');
      const labels = groupTitles(page).locator('.shell-group-label');
      await expect(labels, lang).toHaveText([...V4_TITLES[lang], m['menuStr.remoteTitle']]);
      const overflow = await labels.evaluateAll((spans) => spans.filter((span) => span.scrollWidth > span.clientWidth).map((span) => span.textContent));
      expect(overflow, lang).toEqual([]);
    }
  } finally {
    await setLang(page, 'zh');
  }

  const context = await newSessionAs(browser, LIMITED.name, LIMITED.pass);
  try {
    const limited = await context.newPage();
    await limited.setViewportSize({ width: 1440, height: 900 });
    await openShell(limited, '/adminPage/monitor');
    const expected = V4_GROUPS.map(([key, keys]) => (key === 'system' ? ['remote', 'doc'] : keys).map(pathOf));
    expect(await groupHrefs(limited)).toEqual(expected);
  } finally {
    await context.close();
  }
  expect(errors).toEqual([]);
});

test('selected item keeps the indicator in the drawer and when collapsed', async ({ page }) => {
  const errors = await loginWide(page);
  const selected = (scope) => page.locator(`${scope} nav li.ant-menu-item-selected`);
  const expectIndicator = (scope, what) => expect.poll(async () => {
    const { width, height, paddingLeft, ...style } = await selectedStyle(selected(scope));
    return style;
  }, what).toEqual(SELECTED_STYLE);
  const toggle = shellHeader(page).getByRole('button', { name: messages['shellStr.toggleLeft'], exact: true });

  await openShell(page, '/adminPage/monitor');
  await closeNginxGuide(page);
  await expectIndicator('#adminShellApp', 'desktop');
  for (const title of await groupTitles(page).all()) await expect(title).toHaveCSS('box-shadow', 'none');
  await toggle.click();
  await expect(page.locator('#adminShellApp nav')).toBeHidden();
  await toggle.click();
  await expectIndicator('#adminShellApp', 'expanded again');

  await page.setViewportSize({ width: 360, height: 800 });
  await openShell(page, '/adminPage/monitor');
  await closeNginxGuide(page);
  await toggle.click();
  await expect(page.locator('.ant-drawer-open #shell-nav')).toBeVisible();
  await expectIndicator('.ant-drawer-open', 'drawer');
  expect(errors).toEqual([]);
});

test('header link hover keeps no underline', async ({ page }) => {
  const errors = await loginWide(page);
  await rewriteBootstrap(page, (obj) => { obj.update = { version: '9.9.9', url: 'https://github.com/elf-express/nginxWebUI/releases/tag/v9.9.9' }; });
  await openShell(page, '/adminPage/basic');
  const link = shellHeader(page).locator('a[data-shell-update-link]');
  await link.hover();
  await expect(link).toHaveCSS('color', 'rgb(156, 74, 44)');
  await expect(link).toHaveCSS('text-decoration-line', 'none');
  // 窄畫面的更新連結只在「更多」下拉裡
  await page.setViewportSize({ width: 1024, height: 768 });
  const narrowLink = (await openMore(page)).locator('a[data-shell-update-link]');
  await expect(narrowLink).toBeVisible();
  await narrowLink.hover();
  await expect(narrowLink).toHaveCSS('color', 'rgb(156, 74, 44)');
  await expect(narrowLink).toHaveCSS('text-decoration-line', 'none');
  expect(errors).toEqual([]);
});

test('one group open at a time', async ({ page }) => {
  const errors = await loginWide(page);
  for (const [url, index] of [['/adminPage/operateLog', 2], ['/adminPage/cert', 1], ['/adminPage/monitor', 0]]) {
    await openShell(page, url);
    await expect(openTitles(page), url).toHaveCount(1);
    await expect(groupTitles(page).nth(index), url).toHaveAttribute('aria-expanded', 'true');
  }
  await openShell(page, '/adminPage/operateLog');
  const operateLog = navLinks(page).filter({ has: page.locator('[href="/adminPage/operateLog"]') }).or(page.locator('#adminShellApp nav a[href="/adminPage/operateLog"]'));
  await expect(operateLog).toBeVisible();
  await expect(operateLog).toHaveAttribute('aria-current', 'page');

  await openShell(page, '/adminPage/basic');
  const url = page.url();
  const system = groupTitles(page).nth(3);
  await system.click();
  await expect(system).toHaveAttribute('aria-expanded', 'true');
  await expect(groupTitles(page).nth(0)).toHaveAttribute('aria-expanded', 'false');
  expect(page.url()).toBe(url);
  await system.click();
  await expect(system).toHaveAttribute('aria-expanded', 'true');
  for (const key of ['Enter', 'Space']) {
    await system.focus();
    await page.keyboard.press(key);
    await expect(system, key).toHaveAttribute('aria-expanded', 'true');
  }
  await expect(openTitles(page)).toHaveCount(1);

  const toggle = shellHeader(page).getByRole('button', { name: messages['shellStr.toggleLeft'], exact: true });
  await toggle.click();
  await expect(page.locator('#adminShellApp nav')).toBeHidden();
  await toggle.click();
  await expect(openTitles(page)).toHaveCount(1);
  await expect(groupTitles(page).nth(0)).toHaveAttribute('aria-expanded', 'true');

  await page.setViewportSize({ width: 360, height: 800 });
  await openShell(page, '/adminPage/basic');
  await shellHeader(page).getByRole('button', { name: messages['shellStr.toggleLeft'], exact: true }).click();
  await expect(page.locator('.ant-drawer-open #shell-nav')).toBeVisible();
  await expect(openTitles(page)).toHaveCount(1);
  await expect(groupTitles(page).nth(0)).toHaveAttribute('aria-expanded', 'true');
  expect(errors).toEqual([]);
});

test('upstream menu name', async ({ page }) => {
  const errors = await loginWide(page);
  try {
    await setLang(page, 'zh_TW');
    await openShell(page, '/adminPage/upstream');
    const link = page.locator('#adminShellApp nav a[href="/adminPage/upstream"]');
    await expect(link).toHaveText('upstream配置');
    await expect(page.locator('#app h1')).toHaveText('upstream配置');
    const title = page.locator('#adminShellApp nav li.ant-menu-item', { has: page.locator('a[href="/adminPage/upstream"]') }).locator('.ant-menu-title-content');
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await setLang(page, 'zh');
  }
});

test('reverse proxy host still loads shell', async ({ page }) => {
  await loginWide(page);
  // 頁面自己的資源用 ctx 的主機，在這裡全部載不到；外框走同源，只看外框的錯誤
  const shellErrors = [];
  page.on('pageerror', (error) => { if (/\/js\/spa\/adminShell/.test(error.stack || '')) shellErrors.push(error.message); });
  const stylesheets = [];
  page.on('request', (req) => { if (req.url().includes('/adminShell.css')) stylesheets.push(new URL(req.url()).origin); });
  await page.route('http://proxy.test:8443/**', (route) => route.abort());
  await page.setExtraHTTPHeaders({ 'X-Forwarded-Host': 'proxy.test:8443' });
  try {
    await openShell(page, '/adminPage/basic');
    expect(stylesheets).toEqual([new URL(page.url()).origin]);
    await expect(page.locator('#adminShellApp header img[src$=".svg"]')).toHaveAttribute('src', /^\/img\//);
    const hrefs = await hrefsOf(page);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) expect(href).toMatch(/^\/(?!\/)/);
    await navLinks(page).first().click();
    await page.waitForURL((url) => url.pathname === '/adminPage/monitor', { waitUntil: 'commit' });
    expect(new URL(page.url()).origin).toBe(BASE_URL);
    expect(shellErrors).toEqual([]);
  } finally {
    await page.setExtraHTTPHeaders({});
  }
});

const shellFailure = (page) => page.locator('#adminShellApp [data-load-failed]');

test('shell failure shows a message', async ({ page }) => {
  const errors = await loginWide(page);
  const builtIn = { message: 'Failed to load the menu and header.', reload: 'Reload' };
  const translated = { message: messages['shellStr.shellLoadFailed'], reload: messages['spaStr.reload'] };
  expect(translated).toEqual({ message: expect.stringMatching(/\S/), reload: expect.stringMatching(/\S/) });
  await page.addInitScript(() => {
    window.__resizes = 0;
    window.addEventListener('resize', () => { window.__resizes += 1; });
  });
  const documents = [];
  page.on('request', (req) => { if (req.isNavigationRequest() && req.frame() === page.mainFrame()) documents.push(req.url()); });
  const bootstrap500 = () => page.route('**/adminPage/shell/bootstrap', (route) => route.fulfill({ status: 500, body: '' }));
  const entry404 = () => page.route('**/js/spa/adminShell.js*', (route) => route.fulfill({ status: 404, body: '' }));
  for (const [name, text, breakShell] of [
    ['bootstrap 500', builtIn, bootstrap500],
    ['entry 404', translated, entry404],
    ['entry 404 and bootstrap 500', builtIn, async () => { await entry404(); await bootstrap500(); }],
    ['empty menu', translated, () => rewriteBootstrap(page, (obj) => { obj.menu.groups = []; })],
  ]) {
    await breakShell();
    documents.length = 0;
    await page.goto('/adminPage/basic');
    await expect(shellFailure(page), name).toBeVisible();
    await expect(shellFailure(page).locator('p'), name).toHaveText(text.message);
    await expect(shellFailure(page).locator('button'), name).toHaveCount(1);
    await expect(shellFailure(page).locator('button'), name).toBeVisible();
    await expect(shellFailure(page).locator('button'), name).toHaveText(text.reload);
    await expect(page.locator('#app h1'), name).toBeVisible();
    // 給自動重新載入、轉址或補發 resize 發生的時間：這裡驗的是「沒有發生」
    await page.waitForTimeout(500);
    for (const selector of ['.layui-header', '.layui-side', 'body[data-admin-shell]']) {
      await expect(page.locator(selector), `${name} ${selector}`).toHaveCount(0);
    }
    await expect(page, name).toHaveURL('/adminPage/basic');
    expect(await page.evaluate(() => window.__resizes), name).toBe(0);
    expect(documents.length, name).toBe(1);

    await page.unrouteAll({ behavior: 'wait' });
    await shellFailure(page).locator('button').click();
    await expect(page.locator('body[data-admin-shell="active"]'), name).toHaveCount(1);
    await expect(shellHeader(page), name).toBeVisible();
    await expect(shellFailure(page), name).toHaveCount(0);
    await expect(page, name).toHaveURL('/adminPage/basic');
    expect(documents.length, name).toBe(2);
  }
  expect(errors).toEqual([]);
});

test('shell failure text in three languages', async ({ page }) => {
  await login(page);
  try {
    for (const [lang, text] of [
      ['zh', '菜单与页首载入失败'],
      ['zh_TW', '選單與頁首載入失敗'],
      ['en_US', 'Failed to load the menu and header.'],
    ]) {
      await setLang(page, lang);
      expect((await bootstrap(page.request)).messages['shellStr.shellLoadFailed'], lang).toBe(text);
    }
  } finally {
    await setLang(page, 'zh');
  }
});

for (const [kind, asset] of [['js', '**/js/spa/adminShell.js*'], ['css', '**/js/spa/adminShell.css*']]) {
  test(`remote node without shell key keeps master failure text (${kind})`, async ({ page }) => {
    await loginWide(page);
    try {
      await setLang(page, 'zh_TW');
      const serveBasic = await nodeBasicPage(page.request);
      const html = await (await page.request.get('/adminPage/basic')).text();
      const dictionary = (await (await page.request.get('/adminPage/i18n')).json()).obj;
      const stripped = html.replace(/^[ \t]*shellStr\.shellLoadFailed = .*\n/m, '');
      expect(stripped, 'inline dictionary key removed').not.toBe(html);
      expect(stripped).not.toContain('shellStr.shellLoadFailed =');
      expect(dictionary.messages['shellStr.shellLoadFailed']).toBeTruthy();
      delete dictionary.messages['shellStr.shellLoadFailed'];
      const { stub, id } = await addStubNode(`e897-shell-${kind}`);
      serveBasic(stub);
      stub.set('/adminPage/basic', sendHtml(stripped));
      stub.set('/adminPage/i18n', sendJson(dictionary));
      await changeNode(page.request, id);
      await page.route(asset, (route) => route.fulfill({ status: 404, body: '' }));
      await page.goto('/adminPage/basic');
      await expect(shellFailure(page)).toContainText('選單與頁首載入失敗');
      expect(stub.calls.map((call) => call.path)).toContain('/adminPage/basic');
      expect(stub.calls.map((call) => call.path)).not.toContain('/adminPage/shell/bootstrap');
    } finally {
      try {
        await changeNode(page.request, 'local');
      } finally {
        await setLang(page, 'zh');
      }
    }
  });
}

test('unsafe update url shows no link', async ({ page }) => {
  const errors = await loginWide(page);
  await rewriteBootstrap(page, (obj) => { obj.update = { version: '9.9.9', url: 'javascript:alert(1)' }; });
  await openShell(page, '/adminPage/basic');
  await expect(page.locator('a[data-shell-update-link]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('offline node fails geoip alone on local pages', async ({ page }) => {
  const errors = await loginWide(page);
  // noServer 是過渡頁，一開就切回本機再到監控頁（E-1010）：看主框架有沒有經過它
  const visited = [];
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname); });
  const expectBackToLocal = async () => {
    await expect.poll(() => visited.slice(-2)).toEqual(['/adminPage/login/noServer', '/adminPage/monitor']);
    await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
    expect((await bootstrap(page.request)).node.kind).toBe('local');
  };
  const serveBasic = await nodeBasicPage(page.request);
  const { stub, id } = await addStubNode('e555-offline');
  serveBasic(stub);
  try {
    await changeNode(page.request, id);
    await openShell(page, '/adminPage/basic');
    await expect(page.locator('#app h1')).toBeVisible();
    const retry = geoipArea(page).getByRole('button', { name: messages['shellStr.retry'], exact: true });
    await expect(retry).toBeVisible();
    // 節點真的斷線：302 由 AppFilter 自己回，不攔截請求
    await stub.close();
    await retry.click();
    await expectBackToLocal();

    // 下一段要在遠端模式下驗：另起一個同版替身切過去，確認請求真的送到它，再斷線。
    // 先離開監控頁：它每秒輪詢，斷線後會再經過渡頁切回本機
    await page.goto('about:blank');
    const next = await addStubNode('e555-offline-next');
    await changeNode(page.request, next.id);
    expect((await bootstrap(page.request)).node).toEqual({ kind: 'remote', label: 'e555-offline-next' });
    await page.request.get('/adminPage/geoip/versions', { maxRedirects: 0 });
    expect(next.stub.calls.map((call) => call.path)).toContain('/adminPage/geoip/versions');
    await next.stub.close();

    const res = await page.request.get('/adminPage/geoip/versions', { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    expect(res.headers().location).toContain('/adminPage/login/noServer');

    for (const name of ['sso', 'admin', 'remote']) {
      const url = new RegExp(`/adminPage/${name}$`);
      await page.goto(`/adminPage/${name}`);
      await expect(page.locator('#adminShellApp header').getByRole('alert'), name)
        .toHaveText(Array(2).fill(new RegExp(messages['shellStr.loadError'])));
      await expect(geoipArea(page).getByRole('alert'), name).toHaveCount(1);
      await page.waitForTimeout(1000);
      await expect(page, name).toHaveURL(url);
    }

    // 過渡頁會自己離開，不等它載完
    await page.goto('/adminPage/monitor', { waitUntil: 'commit' });
    await expectBackToLocal();
    expect(errors).toEqual([]);
  } finally {
    await changeNode(page.request, 'local');
  }
});

test('ai status retry enables conf fix', async ({ page }) => {
  const errors = await loginWide(page);
  let failing = true;
  await page.route('**/adminPage/ai/status', (route) => (failing
    ? route.fulfill({ status: 500, body: '' }) : routeJson({ configured: true })(route)));
  // 檢查設定檔要先有三個路徑，路徑與目標檔內容都是假的；檢查結果固定為失敗，不執行 nginx
  await page.route('**/adminPage/conf/pageData', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.obj, { nginxPath: '/e555/nginx.conf', nginxExe: '/e555/nginx', nginxDir: '/e555' });
    await route.fulfill({ response, json: body });
  });
  await page.route('**/adminPage/conf/loadOrg', routeJson({ conf: '', fileList: [] }));
  await page.route('**/adminPage/conf/checkDetail', routeJson({ passed: false, timedOut: false, html: 'e555 check failed' }));

  await openShell(page, '/adminPage/conf');
  await page.waitForSelector('.generated-main .CodeMirror');
  const panel = page.locator('#adminShellApp .shell-ai');
  const retry = panel.getByRole('button', { name: messages['shellStr.retry'], exact: true });
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => { window.__e555Same = true; return '__nwuAiFixReady' in window; })).toBe(false);

  failing = false;
  await retry.click();
  await expect(page.getByTestId('ai-panel')).toContainText(messages['aiStr.idle']);
  await page.locator('[data-action="verify"]').click();
  const dialog = page.locator('.conf-result-dialog .ant-modal').last();
  await expect(dialog).toContainText('e555 check failed');
  await expect(dialog.getByRole('button', { name: messages['aiStr.fixButton'] })).toBeVisible();
  expect(await page.evaluate(() => window.__e555Same)).toBe(true);
  expect(errors).toEqual([]);
});

const CJK = /[\u3400-\u9fff\uff00-\uffef]/;
const SHOTS = path.join(__dirname, 'screenshots');
const shellHeader = (page) => page.locator('#adminShellApp header');
/** antd 會在兩個中文字的按鈕文字間插入空白 */
const label = (text) => new RegExp(`^${[...text].join('\\s*')}$`);
const button = (scope, key) => scope.getByRole('button', { name: label(messages[key]) });
const language = (page) => page.locator('[data-shell-language]');
const dictionary = async (page) => (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;

/** 頁面載入後沒有舊頁的三個全域動作 */
async function expectNoLegacyActions(page) {
  await expect(page.locator('#app h1')).toBeVisible();
  expect(await page.evaluate(() => [typeof window.showHelp, typeof window.changeLang, typeof window.loginOut]))
    .toEqual(['undefined', 'undefined', 'undefined']);
}

/** antd 等進場動畫結束才把焦點移進對話框，之前按 Esc 收不到 */
async function escapeDialog(page) {
  await expect(page.getByRole('dialog').locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
}

async function openMore(page) {
  await shellHeader(page).getByRole('button', { name: (await dictionary(page))['shellStr.more'], exact: true }).click();
  const menu = page.locator('.shell-more-dropdown').getByRole('menu');
  await expect(menu).toBeVisible();
  return menu;
}

test('help opens inside vue shell', async ({ page }) => {
  const errors = await loginWide(page);
  await openShell(page, '/adminPage/basic');
  await expectNoLegacyActions(page);
  const trigger = shellHeader(page).getByRole('button', { name: messages['commonStr.userTutorial'], exact: true });
  await trigger.click();
  const image = page.getByRole('dialog').locator('img');
  await expect(image).toHaveCount(1);
  await expect(image).toHaveAttribute('src', '/img/help/zh.svg');
  await expect(image).toHaveAttribute('alt', messages['commonStr.userTutorial']);
  await expect.poll(() => image.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: path.join(SHOTS, 'e556-help.png'), animations: 'disabled' });
  await escapeDialog(page);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(errors).toEqual([]);
});

test('help image follows language', async ({ page }) => {
  const errors = await loginWide(page);
  try {
    for (const lang of ['zh_TW', 'en_US']) {
      await setLang(page, lang);
      const m = await dictionary(page);
      await openShell(page, '/adminPage/basic');
      await shellHeader(page).getByRole('button', { name: m['commonStr.userTutorial'], exact: true }).click();
      const image = page.getByRole('dialog').locator('img');
      await expect(image).toHaveAttribute('src', `/img/help/${lang}.svg`);
      await expect.poll(() => image.evaluate((el) => el.naturalWidth), lang).toBeGreaterThan(0);
      await expect(page.locator('img[src*="向导.png"]'), lang).toHaveCount(0);
    }
    const res = await page.request.get('/img/help/en_US.svg');
    expect(res.status()).toBe(200);
    const svg = await res.text();
    expect(svg).toContain('nginxWebUI');
    expect(svg).not.toMatch(CJK);
    for (const banned of ['<image', '@import', 'url(']) expect(svg).not.toContain(banned);
    expect(errors).toEqual([]);
  } finally {
    await setLang(page, 'zh');
  }
});

test('language dialog in vue shell', async ({ page }) => {
  const errors = await loginWide(page);
  const posts = [];
  page.on('request', (req) => { if (new URL(req.url()).pathname === '/adminPage/login/changeLang') posts.push([req.method(), req.postData()]); });
  try {
    await openShell(page, '/adminPage/basic');
    await expectNoLegacyActions(page);
    await language(page).click();
    const dialog = page.getByRole('dialog', { name: messages['commonStr.changeLang'], exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.ant-modal-title')).toHaveText(messages['commonStr.changeLang']);
    const names = ['简体中文', '繁體中文', 'English'];
    await expect(dialog.getByRole('radio')).toHaveCount(3);
    for (const [index, name] of names.entries()) await expect(dialog.getByRole('radio').nth(index)).toHaveAccessibleName(name);
    await expect(dialog.getByRole('radio', { name: names[0], exact: true })).toBeChecked();
    await page.screenshot({ path: path.join(SHOTS, 'e556-language.png'), animations: 'disabled' });

    await dialog.getByRole('radio', { name: 'English', exact: true }).check();
    await button(dialog.locator('.ant-modal-footer'), 'commonStr.close').click();
    await expect(dialog).toBeHidden();
    expect(posts).toEqual([]);

    const pattern = '**/adminPage/login/changeLang';
    await page.route(pattern, (route) => route.fulfill({ json: { success: false, msg: 'x' } }));
    await language(page).click();
    await expect(dialog.getByRole('radio', { name: names[0], exact: true })).toBeChecked();
    await dialog.getByRole('radio', { name: 'English', exact: true }).check();
    await button(dialog, 'commonStr.submit').click();
    await expect(dialog.getByRole('alert')).toHaveText('x');
    await expect(dialog).toBeVisible();
    expect(posts).toEqual([['POST', 'lang=en_US']]);

    await page.unroute(pattern);
    await page.evaluate(() => { window.__e555Same = true; });
    await button(dialog, 'commonStr.submit').click();
    await page.waitForFunction(() => window.__e555Same === undefined);
    expect(posts).toEqual([['POST', 'lang=en_US'], ['POST', 'lang=en_US']]);
    await expect(shellHeader(page)).toContainText((await dictionary(page))['commonStr.exit']);
    await expect(shellHeader(page)).toContainText('Exit');
    expect(errors).toEqual([]);
  } finally {
    await setLang(page, 'zh');
  }
});

test('logout in vue shell', async ({ browser }) => {
  const context = await newSessionAs(browser, LIMITED.name, LIMITED.pass);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const requests = [];
  page.on('request', (req) => { if (new URL(req.url()).pathname === '/adminPage/login/loginOut') requests.push(req); });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openShell(page, '/adminPage/basic');
    await expectNoLegacyActions(page);
    await page.evaluate(() => { localStorage.setItem('autoKey', 'e555'); localStorage.setItem('time', '1'); });
    const exit = shellHeader(page).getByRole('button', { name: messages['commonStr.exit'], exact: true });
    await exit.click();
    const confirm = page.getByRole('dialog');
    await expect(confirm.locator('.ant-modal-confirm-content')).toHaveText(messages['baseStr.exit']);
    await button(confirm, 'commonStr.close').click();
    await expect(confirm).toBeHidden();
    expect(requests.length).toBe(0);
    expect(new URL(page.url()).pathname).toBe('/adminPage/basic');
    expect((await bootstrap(context.request)).admin.name).toBe(LIMITED.name);

    await exit.click();
    await button(confirm, 'commonStr.submit').click();
    await expect(page).toHaveURL((url) => url.pathname === '/adminPage/login');
    expect(await page.evaluate(() => [localStorage.getItem('autoKey'), localStorage.getItem('time')])).toEqual([null, null]);
    expect(requests.length).toBe(1);
    expect(requests[0].method()).toBe('POST');
    expect((await requests[0].allHeaders())['x-csrf-token']).toMatch(/\S/);

    await page.goto('/adminPage/basic');
    await expect(page).toHaveURL((url) => url.pathname === '/adminPage/login');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('restricted account has no language button', async ({ browser }) => {
  for (const [account, pass, count] of [[LIMITED.name, LIMITED.pass, 0], [TEST_ADMIN, TEST_PASS, 1]]) {
    const context = await newSessionAs(browser, account, pass);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const named = page.getByRole('button', { name: new RegExp(`^${messages['commonStr.changeLang']}`) });
    try {
      for (const width of [1440, 360]) {
        await page.setViewportSize({ width, height: 900 });
        await openShell(page, '/adminPage/basic');
        await expect(shellHeader(page).getByRole('button', { name: messages['shellStr.toggleRight'], exact: true })).toBeVisible();
        if (width === 360) await openMore(page);
        await expect(language(page), `${account} ${width}`).toHaveCount(count);
        await expect(named, `${account} ${width}`).toHaveCount(count);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

test('compact menu rows stay focusable when node data arrives late', async ({ page }) => {
  const errors = await loginWide(page);
  await page.setViewportSize({ width: 360, height: 700 });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/adminPage/monitor/nginxInfo*', async (route) => {
    await gate;
    await routeJson({ version: '1.25.0', modules: ['m'] })(route);
  });
  await openShell(page, '/adminPage/basic');
  const menu = await openMore(page);
  release();
  await expect(menu).toContainText('Nginx 1.25.0');
  const tabIndexes = await menu.getByRole('menuitem').evaluateAll((rows) => rows.map((row) => row.tabIndex));
  expect(tabIndexes).toEqual([0, 0, 0]);
  expect(errors).toEqual([]);
});

test('compact menu rows run once from the keyboard', async ({ page }) => {
  const errors = await loginWide(page);
  await page.setViewportSize({ width: 360, height: 700 });
  await openShell(page, '/adminPage/basic');
  const more = shellHeader(page).getByRole('button', { name: messages['shellStr.more'], exact: true });
  let menu = await openMore(page);
  const dialog = page.getByRole('dialog');
  for (const key of ['Enter', 'Space']) {
    await menu.getByRole('menuitem', { name: messages['commonStr.userTutorial'], exact: true }).press(key);
    await expect(dialog.locator('img'), key).toHaveCount(1);
    await expect(menu, key).toBeHidden();
    await escapeDialog(page);
    await expect(dialog, key).toBeHidden();
    await expect(more, key).toBeFocused();
    await expect(menu, key).toBeHidden();
    menu = await openMore(page);
  }

  await menu.getByRole('menuitem', { name: messages['commonStr.exit'], exact: true }).press('Enter');
  const confirm = dialog.filter({ has: page.locator('.ant-modal-confirm-content') });
  await expect(confirm).toHaveCount(1);
  await expect(confirm).toContainText(messages['baseStr.exit']);
  await expect(menu).toBeHidden();
  await button(confirm, 'commonStr.close').click();
  await expect(confirm).toBeHidden();
  await expect(menu).toBeHidden();
  expect(new URL(page.url()).pathname).toBe('/adminPage/basic');
  expect(errors).toEqual([]);
});

test('shell accessible names and interactive elements', async ({ page }) => {
  const errors = await loginWide(page);
  await page.route('**/adminPage/monitor/nginxInfo*', routeJson({ version: '1.25.0', modules: ['m'] }));
  const nested = page.locator('[role=menuitem] button');
  try {
    await setLang(page, 'zh_TW');
    const m = await dictionary(page);
    await openShell(page, '/adminPage/basic');
    const header = shellHeader(page);
    const left = header.getByRole('button', { name: m['shellStr.toggleLeft'], exact: true });
    const right = header.getByRole('button', { name: m['shellStr.toggleRight'], exact: true });
    await expect(language(page)).toHaveAccessibleName('切換語言: 繁體中文');
    await expect(language(page)).toHaveText('繁體中文');
    await expect(page.locator('.layui-header')).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Nginx 1.25.0' })).toBeVisible();
    await expect(nested).toHaveCount(0);
    await expect(right).toHaveAttribute('aria-expanded', /^(true|false)$/);
    await expect(left).toHaveAttribute('aria-controls', 'shell-nav');
    await expect(page.locator('#shell-nav')).toHaveCount(1);

    // 群組標題不再有按鈕，標題自己要能用鍵盤展開；一次只展開一組
    for (const [index, key] of [[3, 'Enter'], [0, 'Space']]) {
      await groupTitles(page).nth(index).focus();
      await page.keyboard.press(key);
      await expect(groupTitles(page).nth(index), key).toHaveAttribute('aria-expanded', 'true');
      await expect(openTitles(page), key).toHaveCount(1);
    }

    await page.setViewportSize({ width: 360, height: 700 });
    const menu = await openMore(page);
    await expect(menu).toContainText('Nginx 1.25.0');
    await expect(nested).toHaveCount(0);
    const actions = ['Nginx', m['commonStr.userTutorial'], m['commonStr.exit'], m['commonStr.newVersion'], m['shellStr.retry']];
    const rows = await menu.getByRole('menuitem').allInnerTexts();
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) expect(actions.some((action) => row.includes(action)), row).toBe(true);
    await page.screenshot({ path: path.join(SHOTS, 'e556-a11y-360.png'), animations: 'disabled' });

    // 鍵盤可走到選單列並執行；對話框關閉後焦點回到看得到的「更多」鈕
    await menu.getByRole('menuitem', { name: m['commonStr.userTutorial'], exact: true }).press('Space');
    await expect(page.getByRole('dialog').locator('img')).toHaveAttribute('src', '/img/help/zh_TW.svg');
    await expect(menu).toBeHidden();
    await escapeDialog(page);
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(header.getByRole('button', { name: m['shellStr.more'], exact: true })).toBeFocused();

    await left.click();
    const drawer = page.locator('#adminShellApp .ant-drawer-open');
    await expect(drawer).toBeVisible();
    await expect(page.getByRole('navigation', { name: m['commonStr.mainNav'], exact: true })).toHaveCount(1);
    await expect(drawer.getByText(m['commonStr.mainNav'], { exact: true })).toHaveCount(1);
    await expect(page.locator('#shell-nav')).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    await setLang(page, 'zh');
  }
});

/** 儀表板的三個端點換成固定資料（形狀同 48-dashboard）；兩張趨勢圖都有 buckets，QPS 不可用 */
async function mockDashboard(page) {
  const hour = 3_600_000;
  const now = Date.now();
  const buckets = (counts) => counts.map((count, i) => ({ at: Math.floor(now / hour) * hour - (counts.length - 1 - i) * hour, count }));
  const range = { status: 'complete', reason: '', observedFrom: now - 24 * hour, observedTo: now };
  const traffic = {
    ...range,
    data: {
      requests: 255, uniqueIps: 3, status4xx: 0, status5xx: 0, statuses: [{ code: 200, count: 255 }],
      buckets: buckets([10, 20, 30, 25, 40, 35, 50, 45]), countries: [{ code: 'US', count: 255 }],
    },
  };
  const waf = {
    ...range,
    data: {
      blocks: 42, attackIps: 1, buckets: buckets([1, 0, 3, 7, 2, 9, 12, 8]), categories: [{ key: 'crs-scanner', count: 42 }],
      recent: [{ time: now - 60_000, ip: '203.0.113.7', country: 'US' }], lastSyncAt: now - 30_000, syncedUntil: now, retentionDays: 30,
    },
  };
  await page.route('**/adminPage/dashboard/snapshot*', routeJson({ generatedAt: now, from: now - 24 * hour, to: now, serverId: '', traffic, waf }));
  await page.route('**/adminPage/dashboard/servers*', routeJson([]));
  await page.route('**/adminPage/dashboard/qps*', routeJson({ status: 'unavailable', reason: 'applyFailed' }));
}

test('dashboard charts fit after the shell activates late', async ({ page }) => {
  const errors = await loginWide(page);
  await mockDashboard(page);
  // 只攔外框入口：圖表先以沒有外框時的寬度畫好，外框才啟用
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/js/spa/adminShell.js*', async (route) => { await gate; await route.continue(); });
  const bodyWidth = () => page.locator('.page-shell-body').evaluate((el) => el.clientWidth);
  try {
    await page.goto('/adminPage/monitor', { waitUntil: 'domcontentloaded' });
    await closeNginxGuide(page);
    for (const id of ['trend-traffic', 'trend-waf']) await expect(page.getByTestId(id).locator('canvas').first()).toBeVisible();
    await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(0);
    const before = await bodyWidth();

    release();
    await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
    expect(await bodyWidth()).toBeLessThan(before);
    // 輪詢每 30 秒才重算一次圖表，5 秒內變成 0 只能是外框啟用引起的
    await expect.poll(() => page.evaluate(() => Object.fromEntries(
      [['dashboard', '#dashboardApp'], ['traffic', '[data-testid=trend-traffic]'], ['waf', '[data-testid=trend-waf]']].map(([name, selector]) => {
        const el = document.querySelector(selector);
        return [name, el.scrollWidth - el.clientWidth];
      }),
    )), { timeout: 5000 }).toEqual({ dashboard: 0, traffic: 0, waf: 0 });
    expect(errors).toEqual([]);
  } finally {
    release();
  }
});
