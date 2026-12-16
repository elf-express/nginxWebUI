const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, apiPost, adminIdByName, login, csrfPost } = require('./helpers');
let messages;
test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});
let tokenApi, apiAdminId, adminSession;
const apiUser = { name: 'e549-api', pass: 'E549-api-pass' };
const tokenPost = async (path, form) => (await tokenApi.post(path, { form })).json();

test.beforeAll(async () => {
  const encode = value => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
  adminSession = await request.newContext({ baseURL: BASE_URL });
  await adminSession.get('/adminPage/login/getCode');
  const session = await (await adminSession.post('/adminPage/login/login', {
    form: { name: encode(TEST_ADMIN), pass: encode(TEST_PASS), code: encode(TEST_CAPTCHA), authCode: encode('') },
  })).json();
  expect(session.success).toBe(true);
  const added = await (await apiPost(adminSession, '/adminPage/admin/addOver', {
    form: { name: apiUser.name, api: 'true', type: '0' },
  })).json();
  expect(added.success).toBe(true);
  apiAdminId = await adminIdByName(adminSession, apiUser.name);
  expect(apiAdminId).toBeTruthy();
  const changed = await (await apiPost(adminSession, '/adminPage/admin/changePassOver', {
    form: { id: apiAdminId, pass: apiUser.pass, auth: 'false' },
  })).json();
  expect(changed.success).toBe(true);
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    const result = await (await anonymous.post('/token/getToken', { form: apiUser })).json();
    expect(result.success).toBe(true);
    tokenApi = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: result.obj.token } });
  } finally {
    await anonymous.dispose();
  }
});

test.afterAll(async () => {
  if (apiAdminId) await apiPost(adminSession, '/adminPage/admin/del', { form: { id: apiAdminId } });
  await tokenApi?.dispose();
  await adminSession?.dispose();
});

test.describe('監聽埠存檔規則', () => {
  const marker = 'e549-save-listen.test';
  let upstreamId;
  const saved = async () => {
    const result = await tokenPost('/api/server/getPage', { current: 1, limit: 100, keywords: marker });
    expect(result.success).toBe(true);
    return result.obj;
  };
  const save = async (page, fields) => (await csrfPost(page, '/adminPage/server/addOver', {
    form: {
      serverJson: JSON.stringify({ serverName: marker, proxyType: 0, listen: '443', ...fields }),
      serverParamJson: '[]', locationJson: '[]',
    },
  })).json();

  test.afterEach(async () => {
    for (const row of (await saved()).records.filter(s => s.serverName === marker)) {
      expect((await tokenPost('/api/server/delete', { id: row.id })).success).toBe(true);
    }
    if (upstreamId) {
      expect((await tokenPost('/api/upstream/delete', { id: upstreamId })).success).toBe(true);
      upstreamId = undefined;
    }
  });

  test('addOver rejects invalid listen', async ({ page }) => {
    const before = (await saved()).count;
    for (const listen of ['abc', '0', '65536', '80 ', '80,', '+80', '127.0.0.1', '']) {
      expect(await save(page, { listen }), listen).toMatchObject({ success: false, msg: messages['serverStr.listenInvalid'] });
    }
    expect((await saved()).count).toBe(before);
    for (const listen of ['80', '80-90', '90-80', '80,81', '[::1]:8443']) {
      expect((await save(page, { listen })).success, listen).toBe(true);
    }
  });

  test('addOver rewriteListen rules', async ({ page }) => {
    const active = { ssl: 1, rewrite: 1, rewriteListen: 'abc' };
    expect(await save(page, active)).toMatchObject({ success: false, msg: messages['serverStr.listenInvalid'] });
    const upstream = await tokenPost('/api/upstream/insertOrUpdate', { name: 'e549_save_tcp', proxyType: 1 });
    expect(upstream.success).toBe(true);
    upstreamId = upstream.obj.id;
    for (const fields of [{ rewriteListen: '' }, { ssl: 0 }, { rewrite: 0 }, { rewrite: undefined },
      { proxyType: 1, proxyUpstreamId: upstreamId }]) {
      expect((await save(page, { ...active, ...fields })).success, JSON.stringify(fields)).toBe(true);
    }
  });

  test('api insertOrUpdate listen rules', async () => {
    const insert = fields => tokenPost('/api/server/insertOrUpdate', { serverName: marker, proxyType: 0, ...fields });
    expect(await insert({ listen: 'abc' })).toMatchObject({ success: false, msg: messages['serverStr.listenInvalid'] });
    expect(await insert({})).toMatchObject({ success: false, msg: 'listen' + messages['apiStr.notFill'] });
  });
});

test('preview of unknown server shows errorInfo', async ({ page }) => {
  const result = await (await csrfPost(page, '/adminPage/main/preview', {
    form: { id: 'e549-none', type: 'server' },
  })).json();
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['commonStr.errorInfo']);
});

test('conf builds with valid listen', async ({ page }) => {
  const saved = await tokenPost('/api/server/insertOrUpdate', {
    serverName: 'e549-conf.test', proxyType: 0, listen: '8080', enable: true,
  });
  expect(saved.success).toBe(true);
  try {
    const { obj } = await (await csrfPost(page, '/adminPage/conf/loadConf', { form: {} })).json();
    const conf = [obj.conf, ...obj.fileList.map(file => file.conf)].join('\n');
    expect(conf).toContain('server_name e549-conf.test;');
    expect(conf).toContain('listen 8080;');
  } finally {
    await tokenPost('/api/server/delete', { id: saved.obj.id });
  }
});
