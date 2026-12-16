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
