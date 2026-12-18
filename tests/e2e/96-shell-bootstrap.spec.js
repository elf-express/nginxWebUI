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
  createLimitedAdmin, projectVersion,
} = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const LIMITED = { name: 'e555-shell-limited', pass: 'E555-shell-limited-2026' };
const NODE_DESCR = 'e555-node';
const TOP_KEYS = ['projectName', 'currentVersion', 'brand', 'lang', 'messages', 'admin', 'node', 'update', 'menu'];
const GROUP_KEYS = { node: ['key', 'dynamic', 'icon', 'items'], system: ['key', 'labelKey', 'icon', 'items'] };
const ITEM_KEYS = ['key', 'labelKey', 'path', 'icon', 'target', 'separatorAfter', 'activePaths'];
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

const itemsOf = (obj) => obj.menu.groups.flatMap((g) => g.items);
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

test('bootstrap api shape for super admin', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const obj = await bootstrap(root);
  expect(Object.keys(obj)).toEqual(TOP_KEYS);
  expect(Object.keys(obj.admin)).toEqual(['name', 'type']);
  expect(obj.admin).toEqual({ name: TEST_ADMIN, type: 0 });
  expect(obj.update).toBeNull();
  expect(Object.keys(obj.brand)).toEqual(['hasLogo', 'logoUrl']);
  expect(obj.lang).toBe('zh');
  expect(obj.messages['menuStr.basic']).toBe(messages['menuStr.basic']);

  expect(obj.menu.groups.map((g) => g.key)).toEqual(['node', 'system']);
  for (const group of obj.menu.groups) {
    expect(Object.keys(group)).toEqual(GROUP_KEYS[group.key]);
    for (const item of group.items) {
      expect(Object.keys(item)).toEqual(ITEM_KEYS);
      expect(item.path).toMatch(/^\/(?!\/)/);
    }
  }

  await login(page);
  await page.goto('/adminPage/basic?legacy=1');
  const hrefs = await page.locator('.layui-side nav a').evaluateAll((anchors) => anchors
    .map((a) => a.getAttribute('href')).filter((href) => href && !/^javascript:/i.test(href)));
  const legacy = hrefs.map((href) => new URL(href, 'http://localhost').pathname);
  expect(pathsOf(obj)).toEqual(legacy);
  expect(errors).toEqual([]);
});

test('bootstrap api for restricted account', async () => {
  const limited = await loginAs(LIMITED.name, LIMITED.pass);
  try {
    const obj = await bootstrap(limited);
    const rootPaths = pathsOf(await bootstrap(root));
    expect(obj.admin).toEqual({ name: LIMITED.name, type: 1 });
    expect(pathsOf(obj)).not.toContain('/adminPage/admin');
    expect(pathsOf(obj)).not.toContain('/adminPage/sso');
    expect(pathsOf(obj)).toEqual(rootPaths.filter((p) => p !== '/adminPage/admin' && p !== '/adminPage/sso'));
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
      protocol: 'http', name: 'stub-user', pass: 'stub-password', descr,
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

test('legacy menu ignores showAdmin for restricted', async ({ browser }) => {
  const context = await newSessionAs(browser, LIMITED.name, LIMITED.pass);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.route('**/js/spa/adminShell.js*', (route) => route.fulfill({ status: 404, body: '' }));
    await page.goto('/adminPage/basic?showAdmin=true&legacy=1');
    await expect(page.locator('.layui-side')).toBeVisible();
    await expect(page.locator('.layui-side a[href$="/adminPage/basic"]')).toHaveCount(1);
    await expect(page.locator('.layui-side a[href$="/adminPage/admin"]')).toHaveCount(0);
    await expect(page.locator('.layui-side a[href$="/adminPage/sso"]')).toHaveCount(0);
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

const b64 = (value) => Buffer.from(value).toString('base64');
const LOCAL_CTX = BASE_URL.replace(/^http:/, '');

/** 頁面 script.html 輸出的 ctx（JS 字串字面值還原成原值） */
function pageCtx(html) {
  const literal = html.match(/var ctx = '((?:[^'\\]|\\.)*)';/);
  expect(literal, 'var ctx').not.toBeNull();
  return literal[1].replace(/\\(.)/g, '$1');
}

test('ctx param ignored without credit key', async () => {
  const anon = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await anon.get('/adminPage/login?legacy=1&ctx=Ly9ldmlsLmV4YW1wbGU=');
    expect(res.status()).toBe(200);
    expect(await res.text()).not.toContain('evil.example');
  } finally {
    await anon.dispose();
  }

  const res = await root.get(`/adminPage/basic?legacy=1&ctx=${encodeURIComponent(b64('//a"><script>'))}`);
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
    const res = await page.request.get('/adminPage/basic?legacy=1', { headers });
    expect(res.status(), JSON.stringify(headers)).toBe(200);
    expect(pageCtx(await res.text()), JSON.stringify(headers)).toBe(expected);
  }
  expect(errors).toEqual([]);
});

test('forward uses request path and master ctx', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  const html = await (await page.request.get('/adminPage/basic?legacy=1')).text();
  const { stub, id } = await addStubNode('e555-forward');
  stub.set('/adminPage/basic', (req, res) => {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end(html);
  });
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
      // 沒有被轉回主控端登入頁；舊版基本設定頁自己有一個隱藏的 #name 欄位
      expect(new URL(page.url()).pathname).toBe('/adminPage/basic');
      await expect(page.locator('.layui-side')).toHaveCount(1);
      await expect(page.locator('#codeImg')).toHaveCount(0);
      await expect(page.locator('#name')).toBeHidden();
    }
    const query = new URL(received()[0].url, 'http://localhost').searchParams;
    expect(Buffer.from(query.get('ctx'), 'base64').toString()).toBe(LOCAL_CTX);
    expect(query.get('showAdmin')).toBe('true');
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

test('legacy shell shows data literally', async ({ browser }) => {
  const account = { name: 'e555-xss', pass: 'E555-xss-2026' };
  const xssName = '<img src=x onerror=window.__x=1>';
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
    stub.set('/adminPage/monitor/nginxInfo', (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, obj: { version: '1.25.0', modules: ['<b>m</b>'] } }));
    });
    accountId = await createLimitedAdmin(root, account);
    expect((await (await apiPost(root, '/adminPage/admin/addOver', {
      form: { id: accountId, name: account.name, api: 'false', type: '1', parentId: groupId },
    })).json()).success).toBe(true);
    renameAdmin(accountId, xssName);

    context = await newSessionAs(browser, xssName, account.pass);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    expect((await (await apiPost(context.request, '/adminPage/remote/change', { form: { id: nodeId } })).json()).success).toBe(true);
    await page.route('**/js/spa/adminShell.js*', (route) => route.fulfill({ status: 404, body: '' }));
    // 節點管理頁在遠端模式也由主控端渲染，header 用的是 session 帳號；nginxInfo 轉給 stub
    await page.goto('/adminPage/remote?legacy=1');
    await expect(page.locator('.layui-header')).toContainText(xssName);
    await expect(page.locator('#localType')).toContainText('<i>n</i>');
    await page.locator('#nginxVersionLink').click();
    await expect(page.locator('.layui-layer-page td').filter({ hasText: '<b>m</b>' })).toHaveCount(1);
    await expect(page.locator('.layui-header img[src=x]')).toHaveCount(0);
    await expect(page.locator('.layui-layer-page b')).toHaveCount(0);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    // 關閉後不留下搬進對話框的表格
    await page.locator('.layui-layer-page .layui-layer-close').click();
    await expect(page.locator('td').filter({ hasText: '<b>m</b>' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    if (accountId) {
      renameAdmin(accountId, account.name);
      await apiPost(root, '/adminPage/admin/del', { form: { id: accountId } });
    }
    if (groupId) await apiPost(root, '/adminPage/remote/delGroup', { form: { id: groupId } });
  }
});

test('legacy header shows traditional chinese name', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  try {
    expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh_TW' } })).json()).success).toBe(true);
    await page.route('**/js/spa/adminShell.js*', (route) => route.fulfill({ status: 404, body: '' }));
    await page.goto('/adminPage/basic?legacy=1');
    await expect(page.locator('.layui-header button[onclick="changeLang()"]')).toHaveText('繁體中文');
    expect(errors).toEqual([]);
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});
