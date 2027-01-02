const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { login, loginAs, adminIdByName, apiPost, createLimitedAdmin, TEST_CAPTCHA, TEST_DATA_DIR } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub, withRemoteNode } = require('./e547-remote-stub');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const endpoint = '/adminPage/remote';
const baseForm = { protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr: 'e547', code: TEST_CAPTCHA };
const rows = async page => (await (await page.request.get(endpoint + '/allTable')).json()).data;
const dictionary = async page => (await (await page.request.get('/adminPage/i18n')).json()).obj;

async function postAs(api, path, form) {
  const res = await apiPost(api, endpoint + '/' + path, { form });
  expect(res.status()).toBe(200);
  return res.json();
}
const post = (page, path, form) => postAs(page.request, path, form);

let messages;
test.beforeEach(async ({ page }) => {
  await login(page);
  ({ messages } = await dictionary(page));
});

test.describe('remote address validation', () => {
  test('captcha accepts spaces around the host and port', async ({ page }) => {
    const stub = await startRemoteStub();
    try {
      const url = 'http:// ' + stub.host + ' : ' + stub.port + ' /adminPage/login/getRemoteCode?t=spaced';
      const response = await page.request.get(endpoint + '/src', { params: { url } });
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toMatch(/^image\/png/);
      expect(stub.calls.some(call => call.path === '/adminPage/login/getRemoteCode')).toBe(true);
    } finally { await stub.close(); }
  });

  test('api addOver without ip is notFill', async ({ page }) => {
    for (const extra of [{}, { ip: '' }, { ip: '  ' }]) {
      const response = await post(page, 'addOver', { ...baseForm, port: '8080', ...extra });
      expect(response).toMatchObject({ success: false, msg: messages['remoteStr.notFill'] });
    }
  });
  test('api addOver port abc is portInvalid', async ({ page }) => {
    const response = await post(page, 'addOver', { ...baseForm, ip: 'localhost', port: 'abc' });
    expect(messages['remoteStr.portInvalid']).toBeTruthy();
    expect(response).toMatchObject({ success: false, msg: messages['remoteStr.portInvalid'] });
    expect(await post(page, 'getAuth', { ...baseForm, ip: 'localhost', port: 'abc' }))
      .toMatchObject({ success: false, msg: messages['remoteStr.portInvalid'] });
  });
  test('same ip and port is sameIp', async ({ page }) => {
    const stub = await startRemoteStub();
    const descr = 'e547-duplicate-' + stub.port;
    try {
      const form = { ...baseForm, ip: stub.host, port: String(stub.port), descr };
      expect((await post(page, 'addOver', form)).success).toBe(true);
      expect(await post(page, 'addOver', form)).toMatchObject({ success: false, msg: messages['remoteStr.sameIp'] });
    } finally {
      try {
        const saved = (await rows(page)).find(row => row.descr === descr);
        if (saved) await post(page, 'del', { id: saved.id });
      } finally { await stub.close(); }
    }
  });
  test('getCredit failure is noAuth', async ({ page }) => {
    const stub = await startRemoteStub();
    stub.set('/adminPage/login/getCredit', (_req, res) => res.end(JSON.stringify({ success: false })));
    try {
      expect(await post(page, 'addOver', { ...baseForm, ip: stub.host, port: String(stub.port) }))
        .toMatchObject({ success: false, msg: messages['remoteStr.noAuth'] });
    } finally { await stub.close(); }
  });
});

test.describe('node and group endpoints', () => {
  let undo;
  test.beforeEach(() => { undo = []; });
  // 後進先出；每一步都做，失敗的最後一起報
  test.afterEach(async () => {
    const errors = [];
    for (const step of undo.reverse()) await step().catch(error => errors.push(error));
    if (errors.length) throw new AggregateError(errors, 'cleanup failed: ' + errors.map(error => error.message).join(' | '));
  });

  async function addGroup(page, name, parentId = '') {
    expect((await post(page, 'addGroupOver', { name, parentId })).success).toBe(true);
    const { id } = (await rows(page)).find(row => row.type === 1 && row.descr === name);
    undo.push(() => post(page, 'delGroup', { id }));
    return id;
  }

  async function addNode(page, descr, { parentId = '', host } = {}) {
    const stub = await startRemoteStub({ host });
    undo.push(() => stub.close());
    expect((await post(page, 'addOver', { ...baseForm, descr, parentId, ip: stub.host, port: String(stub.port) })).success).toBe(true);
    const saved = (await rows(page)).find(row => row.port === stub.port && row.descr === descr);
    undo.push(() => post(page, 'del', { id: saved.id }));
    return { stub, id: saved.id, ip: saved.ip };
  }

  test('api pageData shape', async ({ page }) => {
    const getPage = async api => (await api.get(endpoint + '/pageData')).json();
    const result = await getPage(page.request);
    expect(result.success).toBe(true);
    expect(Object.keys(result.obj).sort()).toEqual(['projectVersion', 'startCmds', 'stopCmds', 'superAdmin']);
    expect(result.obj.superAdmin).toBe(true);
    expect(result.obj.projectVersion).toBe((await (await page.request.get(endpoint + '/version')).json()).version);
    // 第一個指令帶 nginx 路徑，隨環境不同
    expect(result.obj.startCmds.slice(1)).toEqual(['systemctl start nginx', 'service nginx start']);
    expect(result.obj.stopCmds.slice(1)).toEqual(['pkill nginx', 'taskkill /f /im nginx.exe', 'systemctl stop nginx', 'service nginx stop']);

    const name = 'e548limited' + Date.now();
    const group = await addGroup(page, name + '-group');
    let adminId, api;
    try {
      const adminPost = async (path, form) => (await apiPost(page.request, '/adminPage/admin/' + path, { form })).json();
      expect((await adminPost('addOver', { name, api: 'false', type: '1', parentId: group })).success).toBe(true);
      adminId = await adminIdByName(page, name);
      expect((await adminPost('changePassOver', { id: adminId, pass: fixturePass('limited1234'), auth: 'false' })).success).toBe(true);
      api = await loginAs(name, fixturePass('limited1234'));
      const limited = await getPage(api);
      expect(limited.success).toBe(true);
      expect(limited.obj.superAdmin).toBe(false);
    } finally {
      if (api) await api.dispose();
      if (adminId) await apiPost(page.request, '/adminPage/admin/del', { form: { id: adminId } });
    }
  });

  test('api rejects descendant or self as parent', async ({ page }) => {
    const name = 'e548-parent-' + Date.now();
    const id = await addGroup(page, name);
    const child = await addGroup(page, name + '-child', id);
    const detail = async () => (await (await page.request.get(endpoint + '/groupDetail', { params: { id } })).json()).obj;
    const parentBefore = (await detail()).parentId;
    for (const [parentId, key] of [[child, 'remoteStr.parentGroupDescendant'], [id, 'remoteStr.parentGroupMsg']]) {
      const result = await post(page, 'addGroupOver', { id, name, parentId });
      expect(result.success).toBe(false);
      expect(result.msg).toBe(messages[key]);
    }
    expect((await detail()).parentId).toBe(parentBefore);
  });

  test('api saves a bare ipv6 address in brackets', async ({ page }) => {
    let added;
    try {
      added = await addNode(page, 'e548-ipv6', { host: '::1' });
    } catch (error) {
      test.skip(['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code), 'no IPv6 loopback in this environment');
      throw error;
    }
    expect(added.ip).toBe('[::1]');
  });

  test('api detail has no credentials', async ({ page }) => {
    const { id } = await addNode(page, 'e548-detail');
    const { obj } = await (await page.request.get(endpoint + '/detail', { params: { id } })).json();
    expect(obj).toMatchObject({ id, descr: 'e548-detail', name: baseForm.name });
    for (const key of ['pass', 'creditKey']) expect(obj).not.toHaveProperty(key);
  });

  test('api addOver outside own groups is noPermission', async ({ page }) => {
    const group = await addGroup(page, 'e548-other-' + Date.now());
    const account = { name: 'e548-limited-' + Date.now(), pass: fixturePass('limited1234') };
    const id = await createLimitedAdmin(page.request, account);
    undo.push(() => apiPost(page.request, '/adminPage/admin/del', { form: { id } }));
    const api = await loginAs(account.name, account.pass);
    undo.push(() => api.dispose());
    const stub = await startRemoteStub();
    undo.push(() => stub.close());
    expect(await postAs(api, 'addOver', { ...baseForm, parentId: group, ip: stub.host, port: String(stub.port) }))
      .toMatchObject({ success: false, msg: messages['remoteStr.noPermission'] });
    expect((await rows(page)).some(row => row.port === stub.port)).toBe(false);
  });

  test('api delete group keeps its direct children', async ({ page }) => {
    const name = 'e548-del-' + Date.now();
    expect((await post(page, 'addGroupOver', { name, parentId: '' })).success).toBe(true);
    const { id: group } = (await rows(page)).find(row => row.type === 1 && row.descr === name);
    const inner = await addGroup(page, name + '-inner', group);
    const direct = await addNode(page, name + '-direct', { parentId: group });
    const nested = await addNode(page, name + '-nested', { parentId: inner });
    expect((await post(page, 'delGroup', { id: group })).success).toBe(true);
    const after = await rows(page);
    const parentOf = id => after.find(row => row.id === id).parentId || '';
    expect(after.some(row => row.id === group)).toBe(false);
    expect([parentOf(inner), parentOf(direct.id), parentOf(nested.id)]).toEqual(['', '', inner]);
  });

  test('api content reads a node, a missing local file and a timeout', async ({ page }) => {
    const { stub, id } = await addNode(page, 'e548-content');
    const content = async () => (await page.request.get(endpoint + '/content', { params: { id } })).json();
    const readPath = endpoint + '/readContent';
    stub.set(readPath, (_, res) => res.end('worker_processes 1;<b>x</b>'));
    expect(await content()).toMatchObject({ success: true, obj: 'worker_processes 1;<b>x</b>' });
    stub.set(readPath, 'hang');
    expect(await content()).toMatchObject({
      success: false, msg: messages['remoteStr.contentTimeout'].replace('{0}', stub.host + ':' + stub.port),
    });

    const conf = await (await page.request.get('/adminPage/conf/pageData')).json();
    expect(conf.success).toBe(true);
    const original = conf.obj.nginxPath;
    // saveCmd only restores an existing file. Fail before changing settings otherwise.
    expect(fs.statSync(original).isFile()).toBe(true);
    const savePath = async nginxPath => {
      const res = await apiPost(page.request, '/adminPage/conf/saveCmd', { form: { nginxPath } });
      expect((await res.json()).obj.nginxPath).toBe(nginxPath);
    };
    const dir = fs.mkdtempSync(path.join(TEST_DATA_DIR, 'e548-'));
    undo.push(async () => fs.rmSync(dir, { recursive: true }), () => savePath(original));
    const file = path.join(dir, 'nginx.conf');
    const local = async () => (await page.request.get(readPath)).text();
    fs.writeFileSync(file, 'events {}\n');
    await savePath(file);
    expect(await local()).toBe('events {}\n');
    fs.unlinkSync(file);
    expect(await local()).toBe(messages['remoteStr.noFile']);
  });
});

test.describe('failover page', () => {
  async function open(page) {
    await page.goto(endpoint);
    await expect(page.locator('#app h1')).toHaveText(messages['menuStr.remote']);
  }

  test('loads Vue version by default', async ({ page }) => {
    await open(page);
    await expect(page.locator('script[src*="/js/spa/remote.js"]')).toHaveCount(1);
    await expect(page.locator('#app #tree-table, #app .layui-table')).toHaveCount(0);
    await expect(page.locator('.spa-breadcrumb .ant-breadcrumb-link')).toHaveText([
      messages['commonStr.home'], messages['menuStr.remote'],
    ]);
  });

  for (const [title, pattern, status, textOf] of [
    ['bundle 404', '**/js/spa/remote.js*', 404, dictionaryText], ['i18n 500', '**/adminPage/i18n*', 500, builtInText],
  ]) {
    test('shows load failure on ' + title, async ({ page }) => {
      const text = await textOf(page);
      await page.route(pattern, route => route.fulfill({ status, body: '' }));
      await expectStaysOnLoadFailure(page, endpoint, text, '#tree-table, #windowDiv');
    });
  }

  test('offline node returns to local', async ({ page }) => {
    await withRemoteNode(page, async ({ stub, current }) => {
      await stub.close();
      await page.goto(endpoint, { waitUntil: 'commit' });
      await expect(page).toHaveURL(/\/adminPage\/monitor$/, { timeout: 15000 });
      expect((await current()).kind).toBe('local');
    });
  });

  test('remote mode uses local dictionary only on remote page', async ({ page }) => {
    const dict = await dictionary(page);
    dict.messages['menuStr.remote'] = 'E547-REMOTE';
    await withRemoteNode(page, async ({ stub }) => {
      stub.set('/adminPage/i18n', (_, res) => res.end(JSON.stringify({ success: true, obj: dict })));
      stub.set('/adminPage/basic', (_, res) => res.end('E547 remote basic'));
      const asked = path => stub.calls.some(call => call.path === path);
      await open(page);
      await expect(page.locator('body')).not.toContainText('E547-REMOTE');
      expect(asked('/adminPage/i18n')).toBe(false);
      await page.goto('/adminPage/basic');
      await expect(page.locator('body')).toContainText('E547 remote basic');
      expect(asked('/adminPage/basic')).toBe(true);
    });
  });
});
