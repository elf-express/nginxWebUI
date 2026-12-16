const { test, expect } = require('@playwright/test');
const { login, apiPost, TEST_CAPTCHA } = require('./helpers');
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
