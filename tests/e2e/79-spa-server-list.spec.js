const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, apiPost, adminIdByName, login, csrfPost } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');
const url = '/adminPage/server';
const spa = url + '?spa=1';
let messages;
let cleanup;

async function json(response) {
  const result = await response.json();
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.obj;
}

async function post(page, path, form) {
  return json(await csrfPost(page, '/adminPage/' + path, { form }));
}

async function data(page, keywords = '') {
  return json(await page.request.get(url + '/pageData', { params: { keywords, limit: 100 } }));
}

test.beforeEach(async ({ page }) => {
  cleanup = [];
  await login(page);
  messages = (await json(await page.request.get('/adminPage/i18n'))).messages;
});

test.afterEach(async ({ page }) => {
  for (const [path, id] of cleanup.reverse()) await csrfPost(page, '/adminPage/' + path + '/del', { form: { id } });
});

async function pool(page, name, proxyType = 0) {
  const { id } = await post(page, 'upstream/saveBlock', {
    id: '', name, proxyType, rawContent: 'server 127.0.0.1:18529;', convertLegacy: false,
  });
  cleanup.push(['upstream', id]);
  return id;
}

async function save(page, serverName, fields = {}, locations = []) {
  const server = { proxyType: 0, listen: '18881', enable: true, serverName, ...fields };
  await post(page, 'server/addOver', {
    serverJson: JSON.stringify(server), serverParamJson: '[]',
    locationJson: JSON.stringify(locations.map(location => ({ enable: 1, path: '/', type: 0, ...location }))),
  });
  const row = (await data(page)).records.find(r => r.listen === server.listen && r.serverName === serverName);
  expect(row).toBeDefined();
  cleanup.push(['server', row.id]);
  return row;
}

test('api pageData shape', async ({ page }) => {
  const deleted = await pool(page, 'e549-old');
  const tcp = await pool(page, 'e549-stream', 1);
  const http = await save(page, 'e549-http.test', {}, [
    { value: 'http://localhost' }, { type: 1, rootPath: '/web' },
    { type: 3, enable: 0 }, { type: 2, upstreamId: deleted },
  ]);
  await post(page, 'server/editDescr', { id: http.id, descr: '第一行\n  第二行' });
  await post(page, 'upstream/del', { id: deleted });
  await save(page, 'e549-tcp.test', { proxyType: 1, proxyUpstreamId: tcp, listen: '18882' });
  const cert = await post(page, 'cert/addOver', { domain: 'e549.test', type: 1, pem: '/e549.pem', key: '/e549.key' });
  cleanup.push(['cert', cert.id]);
  await post(page, 'password/addOver', { name: 'e549-user', pass: 'e549-hidden' });
  const obj = await data(page, 'e549-');
  expect(Object.keys(obj).sort()).toEqual(['certList','count','curr','limit','passwordList','records','upstreamList','upstreamTcpList']);
  const password = obj.passwordList.find(p => p.name === 'e549-user');
  cleanup.push(['password', password.id]);
  for (const item of obj.passwordList) expect(Object.keys(item).sort()).toEqual(['id','name']);
  const row = obj.records.find(r => r.id === http.id);
  expect(row.locations).toHaveLength(2);
  expect(row.locationCount).toBe(3);
  expect(row.descr).toBe('第一行\n  第二行');
  expect(obj.records.find(r => r.proxyType === 1).upstreamName).toBe('e549-stream');
  expect(JSON.stringify(obj)).not.toMatch(/e549\.pem|e549\.key|e549-hidden/);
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
  await save(page, 'e549-conf.test', { listen: '8080' });
  const result = await post(page, 'conf/loadConf', {});
  const conf = [result.conf, ...result.fileList.map(file => file.conf)].join('\n');
  expect(conf).toContain('server_name e549-conf.test;');
  expect(conf).toContain('listen 8080;');
});
