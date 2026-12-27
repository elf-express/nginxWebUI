const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { login, loginAs, adminIdByName, apiPost, TEST_CAPTCHA, TEST_ADMIN, TEST_PASS, BASE_URL,
  TEST_DATA_DIR, newSessionAs, csrfPost } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const endpoint = '/adminPage/remote';
const baseForm = { protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr: 'e547', code: TEST_CAPTCHA };
const rows = async page => (await (await page.request.get(endpoint + '/allTable')).json()).data;

async function post(page, path, form) {
  const res = await apiPost(page.request, endpoint + '/' + path, { form });
  expect(res.status()).toBe(200);
  return res.json();
}

async function fillLegacy(page, ip, port, descr) {
  await page.goto(endpoint + '?legacy=1');
  await page.locator('#parentId xm-select').waitFor({ state: 'attached' });
  await page.locator('[onclick="add()"]').click();
  await page.locator('#ip').fill(ip);
  await page.locator('#port').fill(String(port));
  await page.locator('#descr').fill(descr);
  await page.locator('#name').fill(baseForm.name);
  await page.locator('#pass').fill(baseForm.pass);
}
async function submitCode(page) {
  await page.locator('#codeInput').fill(TEST_CAPTCHA);
  await page.locator('[onclick="addOverSubmit()"]').click();
}

test.describe('remote address validation', () => {
  let messages;
  test.beforeEach(async ({ page }) => {
    await login(page);
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  });

  test('legacy add with bare ipv6 stores brackets', async ({ page }) => {
    let stub;
    try {
      stub = await startRemoteStub({ host: '::1' });
    } catch (error) {
      test.skip(['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code), 'no IPv6 loopback in this environment');
      throw error;
    }
    const descr = 'e547-ipv6-' + stub.port;
    try {
      await fillLegacy(page, '::1', stub.port, descr);
      const response = page.waitForResponse(r => r.url().includes(endpoint + '/src?'));
      await page.locator('[onclick="addOver()"]').click();
      expect((await response).status()).toBe(200);
      const src = new URL(await page.locator('#codeImg').getAttribute('src'), page.url());
      expect(src.searchParams.get('url')).toContain('://::1:' + stub.port + '/');
      expect(stub.calls.some(c => c.path === '/adminPage/login/getRemoteCode')).toBe(true);
      await Promise.all([page.waitForEvent('load'), submitCode(page)]);
      expect((await rows(page)).find(row => row.descr === descr)?.ip).toBe('[::1]');
    } finally {
      try {
        const saved = (await rows(page)).find(row => row.descr === descr);
        if (saved) await post(page, 'del', { id: saved.id });
      } finally { await stub.close(); }
    }
  });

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

  for (const [label, ip, port, key] of [
    ['ip', 'a b', 8080, 'remoteStr.ipInvalid'],
    ['port', '127.0.0.1', 70000, 'remoteStr.portInvalid'],
  ]) {
    test('legacy invalid ' + label + ' shows ' + key.split('.')[1], async ({ page }) => {
      const before = await rows(page);
      await fillLegacy(page, ip, port, 'e547-invalid');
      await page.locator('[onclick="addOver()"]').click();
      await submitCode(page);
      expect(messages[key]).toBeTruthy();
      await expect(page.getByText(messages[key], { exact: true })).toBeVisible();
      expect(await rows(page)).toHaveLength(before.length);
    });
  }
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

test.describe('remote page and legacy management', () => {
  let messages;
  test.beforeEach(async ({ page }) => {
    await login(page);
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  });

  async function addGroup(page, name, parentId = '') {
    expect((await post(page, 'addGroupOver', { name, parentId })).success).toBe(true);
    return (await rows(page)).find(row => row.type === 1 && row.descr === name).id;
  }

  async function withNode(page, action) {
    const stub = await startRemoteStub();
    let id;
    try {
      const descr = 'e548-node-' + stub.port;
      expect((await post(page, 'addOver', { ...baseForm, ip: stub.host, port: String(stub.port), descr })).success).toBe(true);
      id = (await rows(page)).find(row => row.descr === descr).id;
      await action(stub, id);
    } finally {
      try {
        await post(page, 'change', { id: 'local' });
        if (id) await post(page, 'del', { id });
      } finally { await stub.close(); }
    }
  }

  test('api pageData shape', async ({ page }) => {
    const getPage = async api => (await api.get(endpoint + '/pageData')).json();
    const result = await getPage(page.request);
    expect(result.success).toBe(true);
    expect(Object.keys(result.obj).sort()).toEqual(['projectVersion', 'startCmds', 'stopCmds', 'superAdmin']);
    expect(result.obj.superAdmin).toBe(true);
    expect(result.obj.projectVersion).toBe((await (await page.request.get(endpoint + '/version')).json()).version);
    await page.goto(endpoint + '?legacy=1');
    const commands = page.locator('select[name="cmd"] optgroup');
    expect(result.obj.startCmds).toEqual(await commands.nth(0).locator('option').allTextContents());
    expect(result.obj.stopCmds).toEqual(await commands.nth(1).locator('option').allTextContents());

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
      await post(page, 'delGroup', { id: group });
    }
  });

  test('legacy cannot set descendant parent', async ({ page }) => {
    const name = 'e548-parent-' + Date.now();
    const id = await addGroup(page, name);
    let child;
    try {
      child = await addGroup(page, name + '-child', id);
      const detail = async () => (await (await page.request.get(endpoint + '/groupDetail', { params: { id } })).json()).obj;
      const parentBefore = (await detail()).parentId;
      await page.goto(endpoint + '?legacy=1');
      await page.locator('[onclick="editGroup(\'' + id + '\')"]').click();
      const picker = page.locator('#groupParentId');
      await picker.locator('xm-select').click();
      await picker.getByText(name + '-child', { exact: true }).click();
      await page.locator('[onclick="addGroupOver()"]').click();
      await expect(page.getByText(messages['remoteStr.parentGroupDescendant'], { exact: true })).toBeVisible();
      expect((await detail()).parentId).toBe(parentBefore);
      for (const [parentId, key] of [[child, 'remoteStr.parentGroupDescendant'], [id, 'remoteStr.parentGroupMsg']]) {
        const result = await post(page, 'addGroupOver', { id, name, parentId });
        expect(result.success).toBe(false);
        expect(result.msg).toBe(messages[key]);
      }
    } finally {
      if (child) await post(page, 'delGroup', { id: child });
      await post(page, 'delGroup', { id });
    }
  });

  test('legacy content timeout shows message', async ({ page }) => {
    await withNode(page, async (stub, id) => {
      stub.set('/adminPage/remote/readContent', 'hang');
      await page.goto(endpoint + '?legacy=1');
      await page.locator('[onclick="content(\'' + id + '\')"]').click();
      const message = messages['remoteStr.contentTimeout'].replace('{0}', stub.host + ':' + stub.port);
      await expect(page.getByText(message, { exact: true })).toBeVisible({ timeout: 10000 });
    });
  });

  test('legacy delete current node returns to local', async ({ page }) => {
    await withNode(page, async (stub, id) => {
      expect((await post(page, 'change', { id })).success).toBe(true);
      await page.goto(endpoint + '?legacy=1');
      page.once('dialog', dialog => dialog.accept());
      await Promise.all([page.waitForEvent('load'), page.locator('[onclick="del(\'' + id + '\')"]').click()]);
      const result = await (await apiPost(page.request, '/adminPage/login/getLocalType')).json();
      expect(result.obj).toBe(messages['remoteStr.local']);
    });
  });
});

test.describe('Vue remote management', () => {
  let messages, version, originalLang, stubs, accounts, created, originalIds;
  const dictionary = async page => (await (await page.request.get('/adminPage/i18n')).json()).obj;
  const row = (page, id) => page.locator('tr[data-row-key="' + id + '"]');
  const action = (page, id, name) => row(page, id).locator('[data-action="' + name + '"]');
  const modal = (page, name) => page.locator('.ant-modal-content:has([data-dialog="' + name + '"])');
  const submit = (page, name) => modal(page, name).locator('.ant-modal-footer .ant-btn-primary');
  const confirm = page => page.locator('.ant-modal-confirm:visible');
  const picker = (page, id) => page.locator('.ant-select:has(#' + id + ')');
  const options = page => page.locator('.ant-select-dropdown:visible .ant-select-tree-title');
  const image = page => modal(page, 'remote-captcha').locator('img');
  const localType = async page => (await (await apiPost(page.request, '/adminPage/login/getLocalType')).json()).obj;
  const respond = json => (_, res) => res.end(JSON.stringify(json));

  test.beforeEach(async ({ page }) => {
    stubs = new Set();
    accounts = [];
    created = new Set();
    originalLang = undefined;
    await login(page);
    messages = (await dictionary(page)).messages;
    const initial = await rows(page);
    originalIds = new Set(initial.map(r => r.id));
    version = initial.find(r => r.id === 'local').version;
  });

  test.afterEach(async ({ page }) => {
    try {
      await post(page, 'change', { id: 'local' });
      if (originalLang !== undefined) await changeLang(page, originalLang);
      for (const { context, id } of accounts) {
        await context?.close();
        await apiPost(page.request, '/adminPage/admin/del', { form: { id } });
      }
      for (const item of await rows(page)) {
        if (!originalIds.has(item.id) && created.has(item.descr)) {
          await post(page, item.type === 1 ? 'delGroup' : 'del', { id: item.id });
        }
      }
    } finally {
      await Promise.all([...stubs].map(s => s.close()));
    }
  });

  async function changeLang(page, lang) {
    originalLang ??= (await dictionary(page)).lang;
    const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
    expect((await res.json()).success).toBe(true);
    const dict = await dictionary(page);
    expect(dict.lang).toBe(lang);
    messages = dict.messages;
  }

  async function stub(opts = {}) {
    const server = await startRemoteStub({ version, ...opts });
    stubs.add(server);
    return server;
  }

  async function stop(server) {
    await server.close();
    stubs.delete(server);
  }

  async function group(page, name = 'G', parentId = '') {
    created.add(name);
    expect((await post(page, 'addGroupOver', { name, parentId })).success).toBe(true);
    return (await rows(page)).find(r => !originalIds.has(r.id) && r.type === 1 && r.descr === name).id;
  }

  async function node(page, descr = 'A', parentId = '', opts) {
    const server = await stub(opts);
    created.add(descr);
    const form = { ...baseForm, descr, parentId, ip: server.host, port: String(server.port) };
    expect((await post(page, 'addOver', form)).success).toBe(true);
    const saved = (await rows(page)).find(r => r.port === server.port && r.ip === server.host);
    return { ...server, id: saved.id, descr, server };
  }

  async function saveLimited(page, { id = '', name }, groups) {
    const data = new URLSearchParams({ id, name, api: 'false', type: '1' });
    for (const id of groups) data.append('parentId', id);
    const api = page.request;
    const result = await apiPost(api, '/adminPage/admin/addOver', {
      data: data.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    expect((await result.json()).success).toBe(true);
  }

  async function limited(page, ...groups) {
    const name = 'e548-' + Date.now();
    const pass = fixturePass('limited1234');
    const api = page.request;
    await saveLimited(page, { name }, groups);
    const account = { name, id: await adminIdByName(page, name) };
    accounts.push(account);
    const changed = await apiPost(api, '/adminPage/admin/changePassOver', {
      form: { id: account.id, pass, auth: 'false' },
    });
    expect((await changed.json()).success).toBe(true);
    account.context = await newSessionAs(page.context().browser(), name, pass);
    return account.context.newPage();
  }

  async function open(page) {
    await page.goto(endpoint);
    await expect(page.locator('#app h1')).toHaveText(messages['menuStr.remote']);
    await expect(row(page, 'local')).toBeVisible();
  }

  async function legacy(page) {
    await expect(page).toHaveURL(/legacy=1/);
    await expect(page.locator('#tree-table')).toHaveCount(1);
    await expect(page.locator('#windowDiv')).toHaveCount(1);
    await expect(page.locator('#app')).toHaveCount(0);
  }

  test('loads Vue version by default', async ({ page }) => {
    await open(page);
    await expect(page.locator('script[src*="/js/spa/remote.js"]')).toHaveCount(1);
    await expect(page.locator('#app #tree-table, #app .layui-table')).toHaveCount(0);
    await expect(page.locator('.spa-breadcrumb .ant-breadcrumb-link')).toHaveText([
      messages['commonStr.home'], messages['menuStr.remote'],
    ]);
  });

  test('legacy=1 shows old page', async ({ page }) => {
    await page.goto(endpoint + '?legacy=1');
    await legacy(page);
  });

  for (const [title, pattern, status] of [
    ['bundle 404', '**/js/spa/remote.js*', 404], ['i18n 500', '**/adminPage/i18n*', 500],
  ]) {
    test('falls back on ' + title, async ({ page }) => {
      await page.route(pattern, route => route.fulfill({ status, body: '' }));
      await page.goto(endpoint);
      await legacy(page);
    });
  }

  test('allTable 500 shows error and reload recovers', async ({ page }) => {
    const pattern = '**/adminPage/remote/allTable*';
    await page.route(pattern, route => route.fulfill({ status: 500 }));
    await page.goto(endpoint);
    const alert = page.locator('.ant-alert-error');
    await expect(alert).toBeVisible();
    await page.unroute(pattern);
    await expect(alert.locator('button')).toHaveText(messages['spaStr.reload'], { useInnerText: false });
    await alert.locator('button').click();
    await expect(row(page, 'local')).toBeVisible();
    await expect(alert).toBeHidden();
  });

  test('toolbar by role', async ({ page }) => {
    const user = await limited(page, await group(page));
    for (const p of [page, user]) {
      await open(p);
      const bar = p.locator('.spa-toolbar');
      await expect(bar.locator('[data-action=add-remote]')).toBeVisible();
      await expect(bar.locator('[data-action=add-group]')).toHaveCount(p === page ? 1 : 0);
      await expect(bar).toContainText(messages['remoteStr.tips']);
      await expect(bar.locator('[data-action=cmd]')).toHaveText(messages['remoteStr.cmdGroup']);
      await expect(bar.locator('[data-action=asyc]')).toHaveText(messages['remoteStr.asycSelect']);
      const monitor = bar.locator('[data-action=monitor]');
      if (p === page) await expect(monitor).toHaveText(messages['remoteStr.nginxMonitor']);
      else await expect(monitor).toHaveCount(0);
    }
  });

  test('tree list columns colors and literal alias', async ({ page }) => {
    const alias = '<img src=x onerror=alert(1)>';
    const g = await group(page);
    const a = await node(page, alias, g);
    const b = await node(page, 'B');
    await stop(b.server);
    const dialogs = [];
    page.on('dialog', dialog => { dialogs.push(dialog.message()); return dialog.dismiss(); });
    await open(page);
    const keys = ['remoteStr.alias', 'remoteStr.addr', 'remoteStr.version', 'remoteStr.system',
      'remoteStr.nginxCol', 'commonStr.status', 'remoteStr.mailNotice', 'remoteStr.select', 'commonStr.operation'];
    await expect(page.locator('#app thead th')).toHaveText(keys.map(k => messages[k]));
    const order = await page.locator('tr[data-row-key]').evaluateAll(list => list.map(r => r.dataset.rowKey));
    expect(order[0]).toBe('local');
    expect(order.indexOf(g)).toBeGreaterThan(0);
    expect(order.indexOf(a.id)).toBe(order.indexOf(g) + 1);
    await expect(row(page, a.id)).toHaveClass(/ant-table-row-level-1/);
    await expect(row(page, a.id).locator('td').first()).toHaveText(alias);
    await expect(row(page, a.id).locator('td').nth(1)).toHaveText(a.base);
    for (const id of ['local', g]) await expect(row(page, id).locator('td').nth(1)).toBeEmpty();
    await expect(row(page, g).getByRole('switch')).toHaveCount(0);
    for (const [id, key, color] of [[a.id, 'online', '82, 196, 26'], [b.id, 'offline', '255, 77, 79'],
      ['local', 'yes', '82, 196, 26'], [a.id, 'running', '82, 196, 26']]) {
      await expect(row(page, id).getByText(messages['remoteStr.' + key], { exact: true })).toHaveCSS('color', 'rgb(' + color + ')');
    }
    await expect(page.locator('#app img')).toHaveCount(0);
    expect(dialogs).toEqual([]);
    await page.goto(endpoint + '?legacy=1');
    const old = page.locator('button[onclick="contentLocal()"], button[onclick^="edit("], button[onclick^="editGroup("]');
    await expect(old).toHaveCount(order.length);
    expect(await old.evaluateAll(buttons => buttons.map(b => b.getAttribute('onclick').split("'")[1] || 'local'))).toEqual(order);
  });

  test('english column and switch texts', async ({ page }) => {
    for (const lang of ['en_US', 'zh_TW']) {
      await changeLang(page, lang);
      await open(page);
      await expect(page.locator('#app thead th').nth(4)).toHaveText(messages['remoteStr.nginxCol']);
      await expect(action(page, 'local', 'see-conf')).toHaveText(messages['remoteStr.seeConf']);
      const toggle = row(page, 'local').getByRole('switch');
      await expect(toggle.locator('.ant-switch-inner-checked')).toHaveText(messages['commonStr.open']);
      await expect(toggle.locator('.ant-switch-inner-unchecked')).toHaveText(messages['commonStr.close']);
    }
  });

  test('row actions by type and role', async ({ page }) => {
    const g = await group(page);
    const a = await node(page, 'A', g);
    const b = await node(page, 'B', '', { version: 'different' });
    const c = await node(page, 'C');
    await stop(c.server);
    await open(page);
    await expect(action(page, a.id, 'change')).toBeVisible();
    await expect(action(page, b.id, 'change')).toHaveCount(0);
    await expect(action(page, b.id, 'see-conf')).toBeVisible();
    await expect(row(page, c.id)).toBeVisible();
    for (const name of ['change', 'see-conf']) await expect(action(page, c.id, name)).toHaveCount(0);
    const user = await limited(page, g);
    await open(user);
    await expect(row(user, g)).toBeVisible();
    for (const name of ['edit', 'del']) {
      await expect(action(page, c.id, name)).toBeVisible();
      await expect(action(page, g, name)).toBeVisible();
      await expect(action(page, 'local', name)).toHaveCount(0);
      await expect(action(user, g, name)).toHaveCount(0);
      await expect(action(user, a.id, name)).toBeVisible();
    }
  });

  test('mail notice switch saves and reverts on failure', async ({ page }) => {
    const a = await node(page);
    const initial = (await rows(page)).find(r => r.id === 'local').monitor;
    try {
      await post(page, 'setMonitor', { id: 'local', monitor: '0' });
      await open(page);
      for (const id of [a.id, 'local']) {
        const toggle = row(page, id).getByRole('switch');
        const saved = page.waitForResponse('**/adminPage/remote/setMonitor');
        await toggle.click();
        expect((await (await saved).json()).success).toBe(true);
        await page.reload();
        await expect(toggle).toBeChecked();
      }
      expect((await rows(page)).find(r => r.id === 'local').monitor).toBe(1);
      await page.route('**/adminPage/remote/setMonitor', route => route.fulfill({ json: { success: false, msg: 'x' } }));
      const toggle = row(page, a.id).getByRole('switch');
      await toggle.click();
      await expect(page.locator('.ant-message-error')).toHaveText('x');
      await expect(toggle).toBeChecked();
    } finally {
      await post(page, 'setMonitor', { id: 'local', monitor: String(initial) });
    }
  });


  async function addForm(page, server, descr = 'e548-' + server.port) {
    await open(page);
    await page.locator('[data-action=add-remote]').click();
    await fillForm(page, server, descr);
  }

  async function fillForm(page, server, descr, name = baseForm.name, pass = baseForm.pass) {
    created.add(descr);
    for (const [field, value] of Object.entries({ descr, ip: server.host, port: String(server.port), name, pass })) {
      await page.locator('#remote-' + field).fill(value);
    }
  }

  async function verify(page) {
    await page.locator('#remote-code').fill(TEST_CAPTCHA);
    await submit(page, 'remote-captcha').click();
  }

  async function warning(page, key) {
    await submit(page, 'remote-form').click();
    await expect(page.locator('.ant-message-warning').getByText(messages['remoteStr.' + key], { exact: true })).toBeVisible();
    await expect(modal(page, 'remote-captcha')).toHaveCount(0);
  }

  function authRequests(page) {
    const calls = [];
    page.on('request', req => {
      const pathname = new URL(req.url()).pathname;
      if ([endpoint + '/getAuth', endpoint + '/addOver'].includes(pathname)) calls.push(pathname);
    });
    return calls;
  }

  async function expectText(locator, text) {
    // ant-design-vue inserts whitespace between two CJK characters.
    await expect.poll(async () => (await locator.innerText()).replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
  }

  test('add server validates and goes through captcha', async ({ page }) => {
    const calls = authRequests(page);
    await open(page);
    await page.locator('[data-action=add-remote]').click();
    const form = modal(page, 'remote-form');
    await expect(form.locator('.ant-modal-title')).toHaveText(messages['remoteStr.add']);
    for (const field of ['descr', 'ip', 'port', 'name', 'pass']) await expect(page.locator('#remote-' + field)).toHaveValue('');
    await expect(page.locator('#remote-pass')).toHaveAttribute('type', 'password');
    await expect(picker(page, 'remote-protocol')).toHaveText('http');
    await expect(picker(page, 'remote-group')).toHaveText(messages['remoteStr.noGroup']);
    const port = new URL(BASE_URL).port;
    await fillForm(page, { host: '127.0.0.1', port }, 'e548-self', TEST_ADMIN, '');
    await warning(page, 'notFill');
    await page.locator('#remote-pass').fill(TEST_PASS);
    await page.locator('#remote-ip').fill('<img src=x onerror=alert(1)>');
    await warning(page, 'ipInvalid');
    await page.locator('#remote-ip').fill('127.0.0.1');
    await page.locator('#remote-port').fill('70000');
    await warning(page, 'portInvalid');
    expect(calls).toEqual([]);
    await page.locator('#remote-port').fill(port);
    await submit(page, 'remote-form').click();
    const captcha = modal(page, 'remote-captcha');
    await expect(captcha.locator('.ant-modal-title')).toHaveText(messages['remoteStr.verify']);
    await expect(captcha.locator('label')).toHaveText(messages['loginStr.code']);
    await expect(captcha).not.toContainText(messages['loginStr.authCode']);
    await expectText(submit(page, 'remote-captcha'), messages['commonStr.submit']);
    await expectText(captcha.locator('.ant-modal-footer .ant-btn-default'), messages['commonStr.close']);
    await expect(image(page)).toHaveAttribute('src', /^\/adminPage\/remote\/src\?url=/);
    const before = await image(page).getAttribute('src');
    const refreshed = page.waitForResponse('**/adminPage/remote/src?*');
    await captcha.getByRole('button', { name: messages['commonStr.refreshCaptcha'] }).click();
    expect((await refreshed).status()).toBe(200);
    await expect(image(page)).not.toHaveAttribute('src', before);
    await page.locator('#remote-code').fill(TEST_CAPTCHA);
    await submit(page, 'remote-captcha').dblclick();
    await expect(captcha).toBeHidden();
    await expect(form).toBeHidden();
    await expect(page.locator('#app')).toContainText('127.0.0.1:' + port);
    expect(calls).toEqual([endpoint + '/getAuth', endpoint + '/addOver']);
  });

  test('captcha image 404 shows no error', async ({ page }) => {
    await page.route('**/adminPage/remote/src**', route => route.fulfill({ status: 404 }));
    await addForm(page, await stub());
    const failed = page.waitForResponse('**/adminPage/remote/src**');
    await submit(page, 'remote-form').click();
    expect((await failed).status()).toBe(404);
    await expect(page.locator('#remote-code')).toBeVisible();
    await expect(page.locator('.ant-message-error')).toHaveCount(0);
    await expect(submit(page, 'remote-captcha')).toBeEnabled();
    await modal(page, 'remote-captcha').locator('.ant-modal-footer .ant-btn-default').click();
    await expect(modal(page, 'remote-captcha')).toBeHidden();
  });

  test('two step auth flow', async ({ page }) => {
    const server = await stub();
    server.set('/adminPage/login/getAuth', respond({ success: true, obj: { auth: true } }));
    await addForm(page, server);
    await submit(page, 'remote-form').click();
    await verify(page);
    await expect(page.locator('[data-step=auth]')).toBeVisible();
    await expect(page.locator('[data-step=code]')).toBeHidden();
    await page.locator('#remote-auth').fill('123456');
    const saved = page.waitForRequest('**/adminPage/remote/addOver');
    await submit(page, 'remote-captcha').click();
    expect(new URLSearchParams((await saved).postData()).get('auth')).toBe('123456');
    await expect(page.locator('#app')).toContainText(server.base);
  });

  for (const [name, path, msg] of [
    ['getAuth failure shows message and reloads image', 'getAuth', 'x'],
    ['addOver failure returns to code step', 'getCredit', null],
  ]) {
    test(name, async ({ page }) => {
      const server = await stub();
      server.set('/adminPage/login/' + path, respond({ success: false, msg }));
      await addForm(page, server);
      await submit(page, 'remote-form').click();
      const before = await image(page).getAttribute('src');
      await verify(page);
      await expect(page.locator('.ant-message-error')).toHaveText(msg ?? messages['remoteStr.noAuth']);
      await expect(page.locator('[data-step=code]')).toBeVisible();
      await expect(image(page)).not.toHaveAttribute('src', before);
      await expect(page.locator('#remote-code')).toHaveValue('');
    });
  }

  test('vue invalid ip a b blocked', async ({ page }) => {
    const calls = authRequests(page);
    const before = await rows(page);
    await addForm(page, { host: 'a b', port: 8080 });
    await warning(page, 'ipInvalid');
    expect(await rows(page)).toHaveLength(before.length);
    expect(calls).toEqual([]);
  });

  test('vue rejects ideographic spaces as invalid IP and port', async ({ page }) => {
    const calls = authRequests(page);
    await addForm(page, { host: '\u3000', port: 8080 });
    await warning(page, 'ipInvalid');
    await page.locator('#remote-ip').fill('127.0.0.1');
    await page.locator('#remote-port').fill('\u3000');
    await warning(page, 'portInvalid');
    expect(calls).toEqual([]);
  });

  test('vue add bare ipv6', async ({ page }) => {
    let server;
    try {
      server = await stub({ host: '::1' });
    } catch (error) {
      test.skip(['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code), 'no IPv6 loopback in this environment');
      throw error;
    }
    await addForm(page, server);
    const loaded = page.waitForResponse('**/adminPage/remote/src**');
    await submit(page, 'remote-form').click();
    expect((await loaded).status()).toBe(200);
    const src = new URL(await image(page).getAttribute('src'), page.url());
    expect(src.searchParams.get('url')).toContain('://::1:' + server.port + '/');
    expect(server.calls.some(c => c.path === '/adminPage/login/getRemoteCode')).toBe(true);
    await verify(page);
    await expect(page.locator('#app')).toContainText(server.base);
    expect((await rows(page)).find(r => r.port === server.port).ip).toBe('[::1]');
  });

  test('edit shows values and empty password', async ({ page }) => {
    const a = await node(page, 'A', await group(page));
    await open(page);
    const request = page.waitForResponse('**/adminPage/remote/detail?*');
    await action(page, a.id, 'edit').click();
    const detail = (await (await request).json()).obj;
    for (const key of ['pass', 'creditKey']) expect(detail).not.toHaveProperty(key);
    await expect(modal(page, 'remote-form').locator('.ant-modal-title')).toHaveText(messages['remoteStr.edit']);
    await expect(picker(page, 'remote-protocol')).toHaveText('http');
    await expect(picker(page, 'remote-group')).toHaveText('G');
    const data = { descr: a.descr, ip: a.host, port: String(a.port), name: baseForm.name, pass: '' };
    for (const [key, value] of Object.entries(data)) await expect(page.locator('#remote-' + key)).toHaveValue(value);
  });

  test('restricted admin adds into own group only', async ({ page }) => {
    const g = await group(page);
    const user = await limited(page, g);
    const server = await stub();
    await addForm(user, server);
    const select = picker(user, 'remote-group');
    await select.click();
    await expect(options(user)).toHaveText(['G']);
    await select.click();
    await warning(user, 'notFill');
    await select.click();
    await options(user).filter({ hasText: /^G$/ }).click();
    await submit(user, 'remote-form').click();
    await verify(user);
    await expect(user.locator('#app')).toContainText(server.base);
    const added = (await rows(page)).find(r => r.port === server.port);
    expect(added.parentId).toBe(g);
    await expect(row(user, added.id)).toHaveClass(/ant-table-row-level-1/);
    await action(user, added.id, 'edit').click();
    await select.click();
    await expect(options(user)).toHaveText(['G']);

    const h = await group(page, 'H');
    const g9 = await group(page, 'G9', g);
    const multi = await limited(page, g, h, g9);
    const other = await stub();
    await addForm(multi, other);
    await picker(multi, 'remote-group').click();
    await expect(options(multi)).toHaveCount(3);
    expect((await options(multi).allTextContents()).sort()).toEqual(['G', 'G9', 'H']);
    await options(multi).filter({ hasText: /^G9$/ }).click();
    // Revoke G9 while the form still holds its previously authorized selection.
    await saveLimited(page, accounts.find(a => a.context === multi.context()), [g, h]);
    await submit(multi, 'remote-form').click();
    await verify(multi);
    await expect(multi.locator('.ant-message-error')).toHaveText(messages['remoteStr.noPermission']);
    expect((await rows(page)).some(r => r.port === other.port)).toBe(false);
  });


  async function accept(page, reload = false) {
    const button = confirm(page).locator('.ant-btn-primary');
    if (reload) await Promise.all([page.waitForEvent('load'), button.click()]);
    else await button.click();
    await expect(confirm(page)).toBeHidden();
  }

  async function cancel(page) {
    await confirm(page).locator('.ant-btn-default').click();
    await expect(confirm(page)).toBeHidden();
  }

  async function change(page, id) {
    await action(page, id, 'change').click();
    await expect(confirm(page).locator('.ant-modal-confirm-content')).toHaveText(messages['remoteStr.confirmChange']);
    await accept(page, true);
    await expect(row(page, id).locator('td').nth(7)).toHaveText(messages['remoteStr.yes']);
  }

  test('delete server needs confirmation', async ({ page }) => {
    const a = await node(page);
    await open(page);
    await action(page, a.id, 'del').click();
    await expect(confirm(page).locator('.ant-modal-confirm-content')).toHaveText(messages['commonStr.confirmDel']);
    await cancel(page);
    await expect(row(page, a.id)).toBeVisible();
    await action(page, a.id, 'del').click();
    await accept(page);
    await expect(row(page, a.id)).toHaveCount(0);
    expect((await rows(page)).some(r => r.id === a.id)).toBe(false);
  });

  test('delete current node returns to local', async ({ page }) => {
    const a = await node(page);
    const b = await node(page, 'B');
    await open(page);
    await change(page, a.id);
    await action(page, b.id, 'del').click();
    await accept(page);
    await expect(row(page, b.id)).toHaveCount(0);
    expect(await localType(page)).toBe(a.descr);
    await action(page, a.id, 'del').click();
    await accept(page, true);
    await expect(row(page, 'local').locator('td').nth(7)).toHaveText(messages['remoteStr.yes']);
    expect(await localType(page)).toBe(messages['remoteStr.local']);
    await expect(row(page, a.id)).toHaveCount(0);
  });

  async function chooseParent(page, name) {
    await picker(page, 'group-parent').click();
    await page.locator('.ant-select-dropdown:visible').getByText(name, { exact: true }).click();
    await submit(page, 'group-form').click();
    await expect(modal(page, 'group-form')).toBeHidden();
  }

  test('group add and edit', async ({ page }) => {
    const g = await group(page);
    await open(page);
    const requests = [];
    page.on('request', req => {
      if (req.url().includes('/remote/addGroupOver')) requests.push(req.url());
    });
    await page.locator('[data-action=add-group]').click();
    const title = modal(page, 'group-form').locator('.ant-modal-title');
    await expect(title).toHaveText(messages['remoteStr.addGroup']);
    await expect(picker(page, 'group-parent')).toHaveText(messages['remoteStr.noGroup']);
    await submit(page, 'group-form').click();
    await expect(page.locator('.ant-message-warning')).toHaveText(messages['remoteStr.notFill']);
    expect(requests).toEqual([]);
    created.add('G2');
    await page.locator('#group-name').fill('G2');
    await chooseParent(page, 'G');
    const g2 = (await rows(page)).find(r => !originalIds.has(r.id) && r.descr === 'G2');
    expect(g2.parentId).toBe(g);
    await expect(row(page, g2.id)).toHaveClass(/ant-table-row-level-1/);
    await action(page, g2.id, 'edit').click();
    await expect(title).toHaveText(messages['remoteStr.editGroup']);
    await expect(page.locator('#group-name')).toHaveValue('G2');
    await expect(picker(page, 'group-parent')).toHaveText('G');
    await chooseParent(page, messages['remoteStr.noGroup']);
    await expect(row(page, g2.id)).toHaveClass(/ant-table-row-level-0/);
  });

  test('group parent disables self and descendants', async ({ page }) => {
    const g = await group(page);
    await group(page, 'G2', g);
    await open(page);
    await action(page, g, 'edit').click();
    await picker(page, 'group-parent').click();
    await expect(page.locator('.ant-select-tree-treenode-disabled .ant-select-tree-title')).toHaveText(['G', 'G2']);
  });

  async function modifyTable(page, modify) {
    const pattern = '**/adminPage/remote/allTable*';
    await page.route(pattern, async route => {
      const response = await route.fetch();
      const json = await response.json();
      modify(json.data);
      await route.fulfill({ response, json });
    }, { times: 1 });
    await open(page);
    await page.unroute(pattern);
  }

  test('existing cycle shows at top and can be fixed', async ({ page }) => {
    const g3 = await group(page, 'G3');
    const g4 = await group(page, 'G4', g3);
    await modifyTable(page, data => { data.find(r => r.id === g3).parentId = g4; });
    for (const id of [g3, g4]) await expect(row(page, id)).toHaveClass(/ant-table-row-level-0/);
    await action(page, g3, 'edit').click();
    const saved = page.waitForResponse('**/adminPage/remote/addGroupOver');
    await chooseParent(page, messages['remoteStr.noGroup']);
    expect((await (await saved).json()).success).toBe(true);
    await expect(row(page, g4)).toHaveClass(/ant-table-row-level-1/);
    await expect(row(page, g3)).toHaveClass(/ant-table-row-level-0/);
  });

  test('delete group confirm shows direct counts', async ({ page }) => {
    const g = await group(page);
    const g2 = await group(page, 'G2', g);
    const s1 = await node(page, 'S1', g);
    const s2 = await node(page, 'S2', g2);
    await open(page);
    await action(page, g, 'del').click();
    await expect(confirm(page).locator('.ant-modal-confirm-content'))
      .toHaveText(messages['remoteStr.delGroupConfirm'].replace(/\{[01]\}/g, '1'));
    await accept(page);
    await expect(row(page, g)).toHaveCount(0);
    for (const id of [s1.id, g2]) await expect(row(page, id)).toHaveClass(/ant-table-row-level-0/);
    await expect(row(page, s2.id)).toHaveClass(/ant-table-row-level-1/);
    expect((await rows(page)).find(r => r.id === s2.id).parentId).toBe(g2);
  });

  test('change and back to local', async ({ page }) => {
    const a = await node(page);
    await open(page);
    const title = page.locator('#adminShellApp header .shell-node-name');
    const changes = [];
    page.on('request', req => {
      if (req.url().includes('/remote/change')) changes.push(req.url());
    });
    await action(page, a.id, 'change').click();
    await cancel(page);
    expect(changes).toEqual([]);
    await change(page, a.id);
    await expect(title).toHaveText(a.descr);
    await change(page, 'local');
    await expect(title).toHaveText(messages['remoteStr.local']);
  });

  test('see conf local remote and errors', async ({ page }) => {
    const a = await node(page);
    const content = 'worker_processes 1;<b>x</b>';
    a.set(endpoint + '/readContent', (_, res) => res.end(content));
    const conf = await (await page.request.get('/adminPage/conf/pageData')).json();
    expect(conf.success).toBe(true);
    const original = conf.obj.nginxPath;
    // saveCmd only restores an existing file. Fail before changing settings otherwise.
    expect(fs.statSync(original).isFile()).toBe(true);
    const dir = fs.mkdtempSync(path.join(TEST_DATA_DIR, 'e548-'));
    const file = path.join(dir, 'nginx.conf');
    const savePath = async nginxPath => {
      const res = await apiPost(page.request, '/adminPage/conf/saveCmd', { form: { nginxPath } });
      expect((await res.json()).obj.nginxPath).toBe(nginxPath);
    };
    async function preview(id, text) {
      await action(page, id, 'see-conf').click();
      await expect.poll(() => page.locator('.ant-modal .code-text').textContent()).toBe(text);
      await expect(page.locator('.ant-modal b')).toHaveCount(0);
      await page.locator('.ant-modal-footer button').click();
      await expect(page.locator('.ant-modal')).toBeHidden();
    }
    try {
      fs.writeFileSync(file, 'events {}\n');
      await savePath(file);
      await open(page);
      await preview('local', fs.readFileSync(file, 'utf8'));
      fs.unlinkSync(file);
      await preview('local', messages['remoteStr.noFile']);
      await preview(a.id, content);
      await page.route('**/adminPage/remote/readContent*', route => route.fulfill({ status: 500 }));
      await action(page, 'local', 'see-conf').click();
      await expect(page.locator('.ant-message-error')).toHaveText(messages['commonStr.errorInfo']);
      await expect(page.locator('.ant-modal:visible')).toHaveCount(0);
    } finally {
      try {
        await savePath(original);
      } finally {
        fs.rmSync(dir, { recursive: true });
      }
    }
  });

  test('see conf timeout', async ({ page }) => {
    const a = await node(page);
    a.set(endpoint + '/readContent', 'hang');
    await open(page);
    const button = action(page, a.id, 'see-conf');
    await button.click();
    const text = messages['remoteStr.contentTimeout'].replace('{0}', a.host + ':' + a.port);
    await expect(page.locator('.ant-message-error')).toHaveText(text, { timeout: 10000 });
    await expect(page.locator('.ant-modal')).toHaveCount(0);
    a.set(endpoint + '/readContent', (_, res) => res.end('retry'));
    await button.click();
    await expect.poll(() => page.locator('.ant-modal .code-text').textContent()).toBe('retry');
  });

  test('offline remote still opens and returns to local', async ({ page }) => {
    const a = await node(page);
    expect((await post(page, 'change', { id: a.id })).success).toBe(true);
    await stop(a.server);
    // AdminShell starts both requests on mount, before the drawer is opened.
    await page.setViewportSize({ width: 1152, height: 800 });
    const ai = page.waitForResponse('**/adminPage/ai/status*');
    const nginx = page.waitForResponse('**/adminPage/monitor/nginxInfo*');
    await open(page);
    expect((await nginx).headers().location).toContain('/adminPage/login/noServer');
    await expect(page).toHaveURL(BASE_URL + endpoint);
    await expect(row(page, a.id)).toBeVisible();
    await page.locator('#adminShellApp header').getByRole('button', { name: messages['shellStr.toggleRight'], exact: true }).click();
    expect((await ai).headers().location).toContain('/adminPage/login/noServer');
    await expect(page.locator('.shell-ai textarea:visible')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.locator('.shell-ai textarea:visible')).toHaveCount(0);
    await expect(page).toHaveURL(BASE_URL + endpoint);
    await change(page, 'local');
    expect(await localType(page)).toBe(messages['remoteStr.local']);
  });

  test('remote mode uses local dictionary only on remote page', async ({ page }) => {
    const a = await node(page);
    const dict = await dictionary(page);
    dict.messages['menuStr.remote'] = 'E547-REMOTE';
    a.set('/adminPage/i18n', respond({ success: true, obj: dict }));
    a.set('/adminPage/basic', (_, res) => res.end('E547 remote basic'));
    expect((await post(page, 'change', { id: a.id })).success).toBe(true);
    await open(page);
    await expect(page.locator('body')).not.toContainText('E547-REMOTE');
    expect(a.calls.some(c => c.path === '/adminPage/i18n')).toBe(false);
    await page.goto('/adminPage/basic');
    await expect(page.locator('body')).toContainText('E547 remote basic');
    expect(a.calls.some(c => c.path === '/adminPage/basic')).toBe(true);
  });

  test('english texts have no CJK', async ({ page }) => {
    await changeLang(page, 'en_US');
    const g = await group(page);
    const a = await node(page);
    const check = async locator => {
      await expect(locator).toBeVisible();
      for (const part of [page.locator('#app'), locator]) expect(await part.innerText()).not.toMatch(/[㐀-鿿]/);
    };
    await addForm(page, a);
    await expect(row(page, 'local').locator('td').first()).toHaveText(messages['remoteStr.local']);
    await check(modal(page, 'remote-form'));
    await submit(page, 'remote-form').click();
    await check(modal(page, 'remote-captcha'));
    for (const name of ['remote-captcha', 'remote-form']) {
      await modal(page, name).locator('.ant-modal-close').click();
      await expect(modal(page, name)).toBeHidden();
    }
    await page.locator('[data-action=add-group]').click();
    await check(modal(page, 'group-form'));
    await modal(page, 'group-form').locator('.ant-modal-close').click();
    await action(page, g, 'del').click();
    await check(confirm(page));
    await cancel(page);
    await action(page, a.id, 'change').click();
    await check(confirm(page));
    await cancel(page);
    await action(page, a.id, 'see-conf').click();
    await check(page.locator('.ant-modal:visible'));
  });

  test('dirty rows render literally', async ({ page }) => {
    const id = 'e547-dirty';
    await modifyTable(page, data => {
      data.push({ type: 0, id, ip: '<b>x</b>', port: 0, protocol: 'http', status: 0, descr: 'd' });
    });
    await expect(row(page, id).locator('td').nth(1)).toHaveText('http://<b>x</b>:0');
    await expect(page.locator('#app b')).toHaveCount(0);
    for (const name of ['edit', 'del']) await expect(action(page, id, name)).toBeVisible();
  });
});
