const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const remote = '/adminPage/remote';

async function post(page, action, form) {
  const response = await csrfPost(page, remote + '/' + action, { form });
  expect(response.status()).toBe(200);
  const result = await response.json();
  expect(result.success).toBe(true);
  return result.obj;
}

test('api node calls carry credit key in body', async ({ page }) => {
  await login(page);
  const stub = await startRemoteStub();
  let id;
  try {
    await post(page, 'addOver', {
      protocol: 'http', ip: stub.host, port: stub.port, descr: 'e566-post',
      name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA,
    });
    stub.calls.length = 0;
    const { data } = await (await page.request.get(remote + '/allTable')).json();
    const row = data.find(node => node.ip === stub.host && node.port === stub.port);
    id = row.id;
    expect(row.status).toBe(1);
    expect(await post(page, 'content', { id })).toBe('worker_processes 1;');
    await post(page, 'cmdOver', { remoteId: id, cmd: 'check' });
    await post(page, 'asyc', { fromId: 'local', remoteId: id, asycData: 'basic' });

    expect(stub.calls.map(call => call.path)).toEqual([
      remote + '/version', remote + '/readContent', '/adminPage/conf/checkBase',
      remote + '/version', remote + '/setAsycPack',
    ]);
    for (const call of stub.calls) {
      expect(call.method).toBe('POST');
      expect(call.url).toBe(call.path);
      expect(call.form.creditKey).toBe('e547-stub');
    }
  } finally {
    try {
      if (id) await post(page, 'del', { id });
    } finally {
      await stub.close();
    }
  }
});

async function readRemoteCode(request, codeId) {
  const params = codeId ? { codeId } : {};
  const response = await request.get('/adminPage/login/getRemoteCode', { params });
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('image/');
}

async function verifyRemoteCode(request, action, codeId) {
  const b64 = value => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
  const form = { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA) };
  if (codeId) form.codeId = codeId;
  if (action === 'getAuth') form.remote = '1';
  const response = await request.post('/adminPage/login/' + action, { form });
  return response.json();
}

test('api remote code by codeId', async ({ request }) => {
  const a = 'a'.repeat(32);
  const b = 'b'.repeat(32);
  await readRemoteCode(request, a);
  await readRemoteCode(request, b);
  expect((await verifyRemoteCode(request, 'getCredit', a)).obj.creditKey).toBeTruthy();
  expect((await verifyRemoteCode(request, 'getCredit', b)).obj.creditKey).toBeTruthy();

  await readRemoteCode(request, a);
  await readRemoteCode(request);
  expect((await verifyRemoteCode(request, 'getAuth', a)).success).toBe(true);
  expect((await verifyRemoteCode(request, 'getCredit', a)).success).toBe(true);
  const unknown = await verifyRemoteCode(request, 'getCredit', 'c'.repeat(32));
  expect(unknown.success).toBe(false);
  expect(unknown.msg).toMatch(/验证码不正确|驗證碼不正確|The captcha is incorrect/);
  expect((await verifyRemoteCode(request, 'getCredit')).success).toBe(true);
});

test('api remote code legacy flow', async ({ request }) => {
  for (const id of [undefined, 'xyz']) {
    await readRemoteCode(request, id);
    expect((await verifyRemoteCode(request, 'getAuth', id)).success).toBe(true);
    expect((await verifyRemoteCode(request, 'getCredit', id)).obj.creditKey).toBeTruthy();
    expect((await verifyRemoteCode(request, 'getCredit', id)).success).toBe(false);
  }
});
