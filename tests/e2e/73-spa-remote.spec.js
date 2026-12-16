const { test, expect } = require('@playwright/test');
const { login, loginAs, adminIdByName, apiPost, TEST_CAPTCHA } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const endpoint = '/adminPage/remote';
const baseForm = { protocol: 'http', name: 'stub-user', pass: 'stub-password', descr: 'e547', code: TEST_CAPTCHA };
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
      expect((await adminPost('changePassOver', { id: adminId, pass: 'Limited1234', auth: 'false' })).success).toBe(true);
      api = await loginAs(name, 'Limited1234');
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
