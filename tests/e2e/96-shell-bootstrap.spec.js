/**
 * E-556：外框資料端點 /adminPage/shell/bootstrap、受限帳號的品牌 logo、選單權限與用語。
 * 遠端節點用本機 loopback stub；fixture 前綴 e555-，改過的設定都在 afterEach／afterAll 還原。
 */
const fs = require('fs');
const path = require('path');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, csrfPost, loginAs, newSessionAs, apiPost,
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

async function addStubNode(descr) {
  const stub = await startRemoteStub({ version: projectVersion() });
  stubs.push(stub);
  const added = await (await apiPost(root, '/adminPage/remote/addOver', {
    form: {
      protocol: 'http', name: 'stub-user', pass: 'stub-password', descr,
      code: TEST_CAPTCHA, ip: stub.host, port: String(stub.port), parentId: '',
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
