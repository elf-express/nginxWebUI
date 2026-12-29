const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, apiPost, adminIdByName, login, csrfPost } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');
const { copyPemPair } = require('./fixtures/e553-pem');
const { mask } = require('./fixtures/e558-expected');
const { dictionaryText, expectLoadFailed, expectStaysOnLoadFailure, expectStaysOnReadFailure } = require('./fixtures/load-failure');
const url = '/adminPage/server';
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
  const certDir = mkdtempSync(path.join(TEST_DATA_DIR, 'e549-list-'));
  try {
    const pair = copyPemPair(certDir, 'e549.pem', 'e549.key');
    const cert = await post(page, 'cert/addOver', { domain: 'e549.test', type: 1, ...pair });
    cleanup.push(['cert', cert.id]);
  } finally {
    rmSync(certDir, { recursive: true, force: true });
  }
  const pass = randomBytes(16).toString('hex');
  await post(page, 'password/addOver', { name: 'e549-user', pass });
  const obj = await data(page, 'e549-');
  expect(Object.keys(obj).sort()).toEqual(['certList','count','curr','limit','passwordList','records','superAdmin','upstreamList','upstreamTcpList']);
  const password = obj.passwordList.find(p => p.name === 'e549-user');
  cleanup.push(['password', password.id]);
  for (const item of obj.passwordList) expect(Object.keys(item).sort()).toEqual(['id','name']);
  const row = obj.records.find(r => r.id === http.id);
  expect(row.locations).toHaveLength(2);
  expect(row.locationCount).toBe(3);
  expect(row.descr).toBe('第一行\n  第二行');
  expect(obj.records.find(r => r.proxyType === 1).upstreamName).toBe('e549-stream');
  expect(JSON.stringify(obj)).not.toMatch(/e549\.pem|e549\.key/);
  expect(JSON.stringify(obj).includes(pass)).toBe(false);
});

let tokenApi, apiAdminId, adminSession;
const apiUser = { name: 'e549-api', pass: randomBytes(16).toString('hex') };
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

  test('listen port cap', async ({ page }) => {
    const before = (await saved()).count;
    const insert = fields => tokenPost('/api/server/insertOrUpdate', { serverName: marker, proxyType: 0, ...fields });
    for (const listen of ['1-4097', '4097-1', '1-2000,3000-5096', '127.0.0.1:1-4097']) {
      const tooMany = { success: false, msg: messages['serverStr.listenTooMany'] };
      expect(await save(page, { listen }), listen).toMatchObject(tooMany);
      expect(await insert({ listen }), listen).toMatchObject(tooMany);
    }
    expect((await saved()).count).toBe(before);
    expect((await save(page, { listen: '1-4096' })).success).toBe(true);
    expect((await insert({ listen: '1-4096' })).success).toBe(true);
  });

  test('addOver rewriteListen rules', async ({ page }) => {
    const active = { ssl: 1, rewrite: 1, rewriteListen: 'abc' };
    expect(await save(page, active)).toMatchObject({ success: false, msg: messages['serverStr.listenInvalid'] });
    const before = (await saved()).count;
    expect(await save(page, { ...active, rewriteListen: '80,81' }))
      .toMatchObject({ success: false, msg: messages['serverStr.rewriteListenInvalid'] });
    expect((await saved()).count).toBe(before);
    expect((await save(page, { ...active, rewriteListen: '80-90' })).success).toBe(true);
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
    expect(await tokenPost('/api/server/insertOrUpdate', {
      serverName: marker, listen: '443', ssl: 1, rewrite: 1, rewriteListen: 'abc',
    })).toMatchObject({ success: false, msg: messages['serverStr.listenInvalid'] });
    expect(await insert({ listen: '443', ssl: 1, rewrite: 1, rewriteListen: '80,81' }))
      .toMatchObject({ success: false, msg: messages['serverStr.rewriteListenInvalid'] });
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

// E-906（E-828 條件 42）：轉址埠留空時，產生的設定只有站台自己的監聽行，不會多出 listen 80; 或 listen ;
test('empty rewrite port writes no rewrite listen', async ({ page }) => {
  const name = 'e897-rewrite.test';
  const fields = { listen: '443', ssl: 1, rewrite: 1, ipv6: 0, rewriteListen: '' };
  const listenLines = async id => (await post(page, 'main/preview', { id, type: 'server' }))
    .split('\n').map(line => line.trim()).filter(line => line.startsWith('listen'));
  const siteListen = expect.stringMatching(/^listen 443 ssl/);

  const { id } = await save(page, name, fields);
  expect(await listenLines(id)).toEqual([siteListen]);

  // 對照：同一筆填了轉址埠就會多一行，證明上面看的是對的地方
  expect((await save(page, name, { ...fields, id, rewriteListen: '80-90' })).id).toBe(id);
  expect(await listenLines(id)).toEqual([siteListen, 'listen 80-90;']);
});

const buttonLabel = key => new RegExp('^' + [...messages[key]].join('\\s*') + '$');
const rows = page => page.locator('#app tbody tr.ant-table-row');
const rowById = (page, id) => page.locator('#app [data-row-key="' + id + '"]');
const action = (scope, name) => scope.locator('[data-action="' + name + '"]');
const load = async page => {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.server']);
  await expect(page.locator('#app .ant-table')).toBeVisible();
};

test('spa=1 has no special effect', async ({ page }) => {
  await load(page);
  await expect(page.locator('#searchForm')).toHaveCount(0);
  await page.goto(url + '?spa=1');
  await expect(page.locator('#app h1')).toBeVisible();
  await expect(page.locator('script[src*="/js/spa/server.js"]')).toHaveCount(1);
  await expect(page.locator('#searchForm, .layui-table')).toHaveCount(0);
  await page.goto(url + '?spa=1&legacy=1');
  await expect(page.locator('#app h1')).toBeVisible();
  await expect(page.locator('#searchForm')).toHaveCount(0);
});

test('bundle 404 shows load failure', async ({ page }) => {
  const text = await dictionaryText(page);
  await page.route('**/js/spa/server.js*', route => route.fulfill({ status: 404 }));
  await expectStaysOnLoadFailure(page, url, text, '#searchForm');
  await page.goto(url + '?legacy=1');
  await expectLoadFailed(page, text);
  await expect(page).toHaveURL(url + '?legacy=1');
  await expect(page.locator('#searchForm')).toHaveCount(0);
});

test('chunk 404 shows load failure', async ({ page }) => {
  const text = await dictionaryText(page);
  await page.route('**/js/spa/chunks/**', route => route.fulfill({ status: 404 }));
  await expectStaysOnLoadFailure(page, url, text, '#searchForm');
});

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/server/pageData*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await page.goto(url);
  await expect(page.locator('#app .ant-alert-error')).toBeVisible();
  await page.unroute(pattern);
  await page.locator('#app').getByText(messages['spaStr.reload'], { exact: true }).click();
  await expect(page.locator('#app .ant-table')).toBeVisible();
});

test('pageData 404 shows load error', async ({ page }) => {
  const text = await dictionaryText(page);
  await page.route('**/adminPage/server/pageData*', route => route.fulfill({ status: 404 }));
  await expectStaysOnReadFailure(page, url, text, '#searchForm');
});

// E-726：遠端節點兩則共用的準備與收尾，只換替身對 pageData 的回應。AppFilter 也轉發頁面本身，替身回相同的 Vue 殼。
// 替身的字典拿掉 shellStr.nodeOutdated：舊版節點沒有這個鍵，畫面上的提示只可能來自主控。
async function withRemoteServerNode(page, pageData, run) {
  const shell = await (await page.request.get(url)).text();
  const dictionary = await (await page.request.get('/adminPage/i18n')).json();
  delete dictionary.obj.messages['shellStr.nodeOutdated'];
  const stub = await startRemoteStub({ handlers: {
    '/adminPage/server': (_, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(shell);
    },
    '/adminPage/i18n': (_, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(dictionary)); },
    '/adminPage/server/pageData': pageData,
  } });
  const descr = 'e549-remote-' + stub.port;
  let id;
  try {
    await post(page, 'remote/addOver', { protocol: 'http', name: 'stub-user', pass: randomBytes(16).toString('hex'),
      ip: stub.host, port: String(stub.port), code: TEST_CAPTCHA, descr });
    const nodes = (await (await page.request.get('/adminPage/remote/allTable')).json()).data;
    id = nodes.find(node => node.descr === descr).id;
    await post(page, 'remote/change', { id });
    await run(stub);
  } finally {
    try {
      await post(page, 'remote/change', { id: 'local' });
      if (id) await post(page, 'remote/del', { id });
    } finally { await stub.close(); }
  }
}

function plainText(status) {
  return (_, res) => { res.statusCode = status; res.setHeader('Content-Type', 'text/plain'); res.end('Unavailable'); };
}

// 遠端模式是真的：主控把頁面與 pageData 轉發給替身節點，不攔截 shell/bootstrap
test('remote node without pageData shows node outdated', async ({ page }) => {
  const originalLang = (await json(await page.request.get('/adminPage/i18n'))).lang;
  try {
    await post(page, 'login/changeLang', { lang: 'en_US' });
    const { reload } = await dictionaryText(page);
    await withRemoteServerNode(page, plainText(404), async stub => {
      await expectStaysOnReadFailure(page, url,
        { message: 'This node runs an older version. Upgrade it first.', reload }, '#searchForm');
      expect(stub.calls.filter(call => call.path === url + '/pageData')).toHaveLength(1);
      // 轉發時查詢參數併進 POST 的表單內文，所以網址與內文都看
      const pages = stub.calls.filter(call => call.path === url);
      expect(pages).toHaveLength(1);
      expect(pages.filter(call => /legacy/.test(call.url + call.body))).toEqual([]);
    });
  } finally {
    await post(page, 'login/changeLang', { lang: originalLang });
  }
});

test('remote node pageData 500 shows reload', async ({ page }) => {
  await withRemoteServerNode(page, plainText(500), async stub => {
    await page.goto(url);
    await expect(page.locator('#app .ant-alert-error')).toBeVisible();
    await expect(page.locator('#app')).toContainText(messages['spaStr.reload']);
    expect(page.url()).not.toContain('legacy=1');
    expect(stub.calls.some(call => call.path === url + '/pageData')).toBe(true);
  });
});

async function search(page, keywords, enter = true) {
  const input = page.locator('#server-keywords');
  await input.fill(keywords);
  const response = page.waitForResponse('**/adminPage/server/pageData*');
  if (enter) await input.press('Enter');
  else await action(page, 'search').click();
  const result = await response;
  expect(new URL(result.url()).searchParams.get('curr')).toBe('1');
  await expect(page.locator('#app .ant-spin-spinning')).toHaveCount(0);
}

test('toolbar and columns', async ({ page }) => {
  const server = await save(page, 'e549-bar.test');
  await load(page);
  const app = page.locator('#app');
  await expect(app.locator('thead th')).toHaveCount(9);
  for (const key of ['serverStr.importServer','serverStr.testPort','commonStr.delAll','commonStr.search'])
    await expect(app.getByRole('button', { name: buttonLabel(key) })).toBeVisible();
  const actions = rowById(page, server.id).locator('td').last();
  for (const key of ['preview','del','up','down']) await expect(actions.getByRole('button', { name: buttonLabel('commonStr.' + key) })).toBeVisible();
  await expect(action(app, 'add-server')).toHaveText(buttonLabel('serverStr.add'));
  for (const key of ['edit', 'clone']) await expect(action(actions, key)).toHaveText(buttonLabel('commonStr.' + key));
  await search(page, 'e549-nonexistent', false);
  await expect(app).toContainText(messages['commonStr.noData']);
});

// 監聽類型、監聽、域名、SSL、代理目標，去掉空白；字典字用佔位字，換語系也成立
const EXPECTED_CELLS = [
  ['http/https', '18881default_server', '{serverStr.all}',
    '{serverStr.ssl}：{commonStr.yes}{serverStr.httpToHttps}：{commonStr.yes}{serverStr.http2}：{commonStr.yes}', ''],
  ['TCP', '18001', 'e549-tcp', '{serverStr.ssl}：{commonStr.no}', '{serverStr.server}:e549-pool'],
  ['UDP', '18002', 'e549-udp', '{serverStr.ssl}：{commonStr.no}', '{serverStr.server}:e549-pool'],
];

test('cells match stored values', async ({ page }) => {
  const proxyUpstreamId = await pool(page, 'e549-pool', 1);
  const servers = [
    await save(page, '', { def: 1, ssl: 1, rewrite: 1, http2: 2 }),
    await save(page, 'e549-tcp', { proxyType: 1, listen: '18001', proxyUpstreamId }),
    await save(page, 'e549-udp', { proxyType: 2, listen: '18002', proxyUpstreamId }),
  ];
  const compact = text => text.replace(/\s/g, '');
  const words = Object.fromEntries(['commonStr.yes', 'commonStr.no', 'serverStr.ssl', 'serverStr.httpToHttps', 'serverStr.http2',
    'serverStr.all', 'serverStr.server'].map(key => [key, compact(messages[key])]));
  const texts = async row => (await row.locator('td').allTextContents()).slice(1, 6).map(text => mask(compact(text), words));
  await load(page);
  for (const [i, server] of servers.entries()) {
    const row = rowById(page, server.id);
    await expect(row.locator('td').nth(1)).toHaveText(['http/https','TCP','UDP'][i]);
    expect(await texts(row)).toEqual(EXPECTED_CELLS[i]);
    if (i) await expect(row).toContainText(messages['serverStr.server'] + ': e549-pool');
    else {
      await expect(row).toContainText('default_server');
      await expect(row).toContainText(messages['serverStr.all']);
      expect((await row.locator('td').nth(4).textContent()).split(messages['commonStr.yes'])).toHaveLength(4);
    }
  }
});

test('location summary fold and https', async ({ page }) => {
  const upstreamId = await pool(page, 'e549-fold');
  const server = await save(page, 'e549-fold.test', {}, [
    { path: '/proxy', value: 'http://localhost' }, { type: 1, rootPath: '/web' },
    { type: 2, upstreamType: 'https', upstreamId }, { type: 3 }, { type: 4, returnUrl: '/home' },
    { path: '/six' }, { path: '/disabled', enable: 0 },
  ]);
  await load(page);
  const row = rowById(page, server.id);
  await expect(row.locator('.location-item')).toHaveCount(5);
  await expect(action(row, 'show-all')).toContainText(messages['commonStr.showAll']);
  await action(row, 'show-all').click();
  await expect(row.locator('.location-item')).toHaveCount(6);
  await expect(row).not.toContainText('/disabled');
  await expect(row).toContainText('https://e549-fold');
});

test('listen invalid tag', async ({ page }) => {
  const server = await save(page, 'e549-tag');
  await save(page, 'e549-other');
  await page.route('**/adminPage/server/pageData*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.obj.records.find(r => r.id === server.id).listenValid = false;
    await route.fulfill({ response, json: body });
  });
  await load(page);
  await expect(rowById(page, server.id).locator('.listen-invalid')).toHaveText(messages['serverStr.listenInvalid']);
  await expect(page.locator('.listen-invalid')).toHaveCount(1);
});

test('search and paging', async ({ page }) => {
  test.setTimeout(90000);
  for (let i = 0; i < 12; i++) await save(page, 'e549-p' + i);
  await page.request.get(url + '/pageData?limit=10');
  const count = 3; // e549-p1、e549-p10、e549-p11
  await load(page);
  await search(page, 'e549-p');
  await expect(rows(page)).toHaveCount(10);
  await page.locator('.ant-pagination-item-2').click();
  await expect(rows(page)).toHaveCount(2);
  await action(rows(page).last(), 'del').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.locator('.ant-pagination-item-2')).toHaveClass(/active/);
  for (const enter of [true, false]) {
    await expect(page.locator('.ant-pagination-item-2')).toHaveClass(/active/);
    await search(page, 'e549-p1', enter);
    await expect(rows(page)).toHaveCount(count);
    await expect(page.locator('.ant-pagination-item-1')).toHaveClass(/active/);
    await search(page, 'e549-p');
    await expect(rows(page)).toHaveCount(10);
    await page.locator('.ant-pagination-item-2').click();
    await expect(rows(page)).toHaveCount(1);
  }
  await page.locator('.ant-pagination-options-size-changer .ant-select-selector').click();
  await page.locator('.ant-select-item-option').filter({ hasText: /^20/ }).click();
  await expect(rows(page)).toHaveCount(11);
});

test('search with spaces matches stored counts', async ({ page }) => {
  await save(page, 'e549-k');
  // '%' 的筆數會隨其他測試留在共用資料庫的資料變，不能存成固定數字
  const percent = (await json(await page.request.get(url + '/pageData', { params: { keywords: '%', limit: 10 } }))).records.length;
  for (const [keywords, count] of [[' e549-k ', 1], ['%', percent]]) {
    await load(page);
    await search(page, keywords);
    await expect(rows(page)).toHaveCount(count);
  }
});

// E-890：_ 與 % 照字面比對。舊版把 _ 當萬用字元，第二筆會一起列出；SQLite 搜 % 則一筆都找不到
test('keyword search treats underscore and percent literally', async ({ page }) => {
  const a = await save(page, 'e890a.test', { descr: 'e890_a1' });
  const b = await save(page, 'e890b.test', { descr: 'e890xa1' });
  const descr = server => action(rowById(page, server.id), 'descr');
  const listed = action(rows(page), 'descr');
  await load(page);
  await expect(descr(a)).toHaveText('e890_a1');
  await expect(descr(b)).toHaveText('e890xa1');
  await search(page, 'e890_a1');
  await expect(listed).toHaveText(['e890_a1']);

  await post(page, 'server/editDescr', { id: a.id, descr: 'e890-100%off' });
  await post(page, 'server/editDescr', { id: b.id, descr: 'e890-100off' });
  await load(page);
  await expect(descr(a)).toHaveText('e890-100%off');
  await expect(descr(b)).toHaveText('e890-100off');
  await search(page, '0%o');
  await expect(listed).toHaveText(['e890-100%off']);
});

test('select all toggles page', async ({ page }) => {
  await save(page, 'e549-s1', { listen: '18981' });
  await save(page, 'e549-s2', { listen: '18982' });
  await load(page);
  await search(page, 'e549-s');
  const all = page.getByRole('checkbox', { name: messages['remoteStr.selectAll'] });
  await all.check();
  await expect(rows(page).locator('input:checked')).toHaveCount(2);
  await expect(page.getByRole('checkbox', { name: messages['serverStr.listen'] + ' 18981' })).toBeChecked();
  await all.uncheck();
  await expect(rows(page).locator('input:checked')).toHaveCount(0);
});

test('server name link', async ({ page }) => {
  let alerted = false;
  page.on('dialog', async dialog => { alerted = true; await dialog.dismiss(); });
  const cases = [
    ['a.test','8080',0,'http://a.test:8080'], ['a.test','443',1,'https://a.test:443'],
    ['a.test b.test','0.0.0.0:80',0,'http://a.test:80'], ['range.test','80-90',0],
    ['*.test','80',0], ['"><img src=x onerror=alert(1)>','80',0],
  ];
  const ids = [];
  const markup = cases[cases.length - 1][0];
  for (const [name, listen, ssl] of cases) ids.push((await save(page, name === markup ? 'e549-markup.test' : name, { listen, ssl })).id);
  // 含標記的名稱存不進去，只改 pageData 中的顯示文字，模擬既有資料。
  await page.route('**/adminPage/server/pageData*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.obj.records.find(r => r.id === ids[ids.length - 1]).serverName = markup;
    await route.fulfill({ response, json: body });
  });
  await load(page);
  for (const [i, [name,,, href]] of cases.entries()) {
    const cell = rowById(page, ids[i]).locator('td').nth(3);
    await expect(cell).toHaveText(name);
    const link = cell.locator('a');
    if (href) {
      await expect(link).toHaveAttribute('href', href);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', /noopener/);
      await expect(link).toHaveAttribute('rel', /noreferrer/);
    } else await expect(link).toHaveCount(0);
  }
  expect(alerted).toBe(false);
});

test('location summary literal', async ({ page }) => {
  const literal = '<img src=x onerror=window.__x=1>';
  const upstreamId = await pool(page, 'e549-<b>pool');
  const server = await save(page, 'e549-literal', {}, [
    { path: '/e549-lit', value: 'http://127.0.0.1:18529/' }, { type: 1, rootPath: '/e549-lit' },
    { type: 4, returnUrl: 'https://e549-lit.test/' }, { type: 2, upstreamId },
  ]);
  // 含標記的值存不進去，只改 pageData 中的顯示文字，模擬既有資料。
  await page.route('**/adminPage/server/pageData*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    const locations = body.obj.records.find(r => r.id === server.id).locations;
    const byType = type => locations.find(l => l.type === type);
    byType(0).path = literal;
    byType(0).value = literal;
    byType(1).rootPath = literal;
    byType(4).returnUrl = literal;
    await route.fulfill({ response, json: body });
  });
  await load(page);
  const cell = rowById(page, server.id).locator('td').nth(5);
  await expect(cell).toContainText('e549-<b>pool');
  expect((await cell.textContent()).split(literal)).toHaveLength(5);
  await expect(cell.locator('img, b')).toHaveCount(0);
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
});
test('markup values are rejected on save', async ({ page }) => {
  const markup = '"><img src=x onerror=alert(1)>';
  const literal = '<img src=x onerror=window.__x=1>';
  const attempt = async (server, locations = []) => {
    const result = await (await csrfPost(page, '/adminPage/server/addOver', { form: {
      serverJson: JSON.stringify({ proxyType: 0, listen: '18883', enable: true, ...server }),
      serverParamJson: '[]', locationJson: JSON.stringify(locations),
    } })).json();
    const saved = (await data(page)).records.find(r => r.listen === '18883');
    if (saved) cleanup.push(['server', saved.id]);
    expect(saved).toBeUndefined();
    expect(result.success).toBe(false);
    return result.msg;
  };
  expect(await attempt({ serverName: markup })).toBe(messages['serverStr.invalidField'] + ' serverName');
  for (const field of ['path', 'value', 'returnUrl']) {
    const location = { enable: 1, type: 0, path: '/e549-lit', value: 'http://127.0.0.1:18529/', returnUrl: 'https://e549-lit.test/' };
    location[field] = literal;
    expect(await attempt({ serverName: 'e549-markup.test' }, [location])).toMatch(new RegExp(' location\\[1\\]\\.' + field + '$'));
  }
});

test.describe('反向代理列表操作', () => {
  const confirmation = page => page.locator('.ant-modal-confirm:visible');
  const notice = (page, text) => page.locator('.ant-message-notice').filter({ hasText: text }).last();
  const posted = (page, endpoint) => page.waitForRequest(req =>
    req.method() === 'POST' && new URL(req.url()).pathname === url + '/' + endpoint);

  async function confirmAction(page, key) {
    const modal = confirmation(page);
    await expect(modal.locator('.ant-modal-confirm-content')).toHaveText(messages[key]);
    await modal.locator('.ant-btn-primary').click();
  }

  test('enable switch', async ({ page }) => {
    const { id } = await save(page, 'e549-switch.test');
    await page.goto(url);
    const toggle = rowById(page, id).getByRole('switch');
    await expect(toggle).toBeChecked();
    await expect(toggle.locator('.ant-switch-inner-checked')).toHaveText(messages['commonStr.open']);
    const request = posted(page, 'setEnable');
    await toggle.click();
    const sent = await request;
    expect(sent.postData()).toBe('id=' + id + '&enable=0');
    await json(await sent.response());
    expect((await data(page)).records.find(row => row.id === id).enable).toBe(false);
    await expect(toggle).not.toBeChecked();
    await expect(toggle.locator('.ant-switch-inner-unchecked')).toHaveText(messages['commonStr.close']);
    await page.route('**/server/setEnable*', route => route.fulfill({ json: { success: false, msg: 'x' } }));
    await toggle.click();
    await expect(notice(page, 'x')).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await expect(toggle.locator('.ant-switch-inner-unchecked')).toHaveText(messages['commonStr.close']);
  });

  test('delete and batch delete', async ({ page }) => {
    const first = await save(page, 'e549-del-first.test');
    const second = await save(page, 'e549-del-second.test');
    const single = await save(page, 'e549-del-single.test');
    const retained = await save(page, 'e549-del-retained.test');
    const deletes = [];
    page.on('request', req => {
      if (new URL(req.url()).pathname === url + '/del') deletes.push(new URLSearchParams(req.postData()).get('id'));
    });
    await page.goto(url);
    await action(rowById(page, single.id), 'del').click();
    await confirmAction(page, 'commonStr.confirmDel');
    await expect(rowById(page, single.id)).toHaveCount(0);
    await expect(confirmation(page)).toHaveCount(0);
    await action(page, 'del-all').click();
    await expect(notice(page, messages['commonStr.unselected'])).toBeVisible();
    await expect(confirmation(page)).toHaveCount(0);
    expect(deletes).toEqual([single.id]);
    for (const row of [second, first]) await rowById(page, row.id).getByRole('checkbox').check();
    await action(page, 'del-all').click();
    await confirmAction(page, 'commonStr.confirmDel');
    for (const row of [second, first]) await expect(rowById(page, row.id)).toHaveCount(0);
    expect(deletes).toEqual([single.id, second.id + ',' + first.id]);
    await page.route('**/server/del*', route => route.abort());
    await action(rowById(page, retained.id), 'del').click();
    await confirmAction(page, 'commonStr.confirmDel');
    await expect(notice(page, messages['commonStr.errorInfo'])).toBeVisible();
    await expect(page.locator('body')).not.toContainText('请求失败');
    await expect(rowById(page, retained.id)).toBeVisible();
  });

  test('move up and down', async ({ page }) => {
    const first = await save(page, 'e549-order-first.test');
    const second = await save(page, 'e549-order-second.test');
    await page.goto(url);
    await expect(rows(page).first()).toHaveAttribute('data-row-key', second.id);
    for (const [key, count, top] of [['commonStr.up', '1', first.id], ['commonStr.down', '-1', second.id]]) {
      const request = posted(page, 'setOrder');
      await rowById(page, first.id).getByRole('button', { name: buttonLabel(key) }).click();
      const body = new URLSearchParams((await request).postData());
      expect(body.get('id')).toBe(first.id);
      expect(body.get('count')).toBe(count);
      await expect(rows(page).first()).toHaveAttribute('data-row-key', top);
      await expect(page.locator('#app .ant-pagination-item-active')).toHaveText('1');
    }
  });

  test('descriptions', async ({ page }) => {
    const record = await save(page, 'e549-descr.test', {}, [{ value: 'http://localhost' }]);
    const triggered = [];
    page.on('dialog', dialog => { triggered.push(dialog.message()); return dialog.dismiss(); });
    await page.goto(url);
    const row = rowById(page, record.id);
    const server = action(row, 'descr');
    const location = row.locator('.location-item button');
    await expect(server).toHaveText(buttonLabel('commonStr.edit'));
    await expect(location).toHaveText(buttonLabel('commonStr.descr'));

    async function edit(button, id, read, write, text) {
      const load = page.waitForResponse(res => new URL(res.url()).pathname === url + '/' + read);
      await button.click();
      await json(await load);
      const modal = page.locator('.ant-modal:visible').filter({ has: page.locator('textarea.descr-text') });
      await modal.locator('textarea.descr-text').fill(text);
      const request = posted(page, write);
      await modal.locator('.ant-btn-primary').click();
      const body = new URLSearchParams((await request).postData());
      expect(body.get('id')).toBe(id);
      expect(body.get('descr')).toBe(text);
      await expect(modal).toHaveCount(0);
      await expect(button).toHaveCSS('white-space', 'pre-wrap');
      await expect.poll(() => button.innerText()).toBe(text);
    }

    await edit(server, record.id, 'getDescr', 'editDescr', '第一行\n  第二行');
    await edit(location, record.locations[0].id, 'getLocationDescr', 'setLocationDescr', '位置一\n  位置二');
    await edit(server, record.id, 'getDescr', 'editDescr', '<svg/onload=alert(1)>');
    await expect(page.locator('#app svg:not([data-icon])')).toHaveCount(0);
    expect(triggered).toEqual([]);
  });

  test('preview', async ({ page }) => {
    const { id } = await save(page, 'e549-preview.test', {}, [{ value: 'http://localhost' }]);
    const expected = await post(page, 'main/preview', { id, type: 'server' });
    await page.goto(url);
    await action(rowById(page, id), 'preview').click();
    const modal = page.locator('.ant-modal:visible');
    await expect(modal.locator('.ant-modal-title')).toHaveText(messages['commonStr.preview']);
    await expect.poll(() => modal.locator('.code-text').textContent()).toBe(expected);
    await expect(modal.locator('input, textarea, [contenteditable]')).toHaveCount(0);
  });

  test('import', async ({ page }) => {
    const fixture = name => require('path').join(__dirname, 'fixtures', name);
    // 去重讓匯入不再冪等：前一次中途失敗留下的列會讓結果變成 0、1、1、0、0
    for (const row of (await data(page, 'e549-import.test')).records.filter(r => r.serverName === 'e549-import.test')) {
      await post(page, 'server/del', { id: row.id });
    }
    await page.goto(url);
    const modal = page.locator('.ant-modal:visible').filter({ has: page.locator('[data-dialog=import]') });
    await action(page, 'import').click();
    await expect(modal).toContainText(messages['serverStr.importMsg']);
    await expect(modal.locator('#import-path')).toHaveAttribute('placeholder', messages['commonStr.filePath']);
    const picker = action(modal, 'pick-path');
    await picker.focus();
    await expect(picker).toBeFocused();
    await expect(picker).toHaveAttribute('aria-label', messages['commonStr.selectPath']);
    await modal.locator('.ant-modal-footer').getByRole('button', { name: buttonLabel('commonStr.close') }).click();
    await expect(modal).toHaveCount(0);

    async function send(file, key, text = messages[key]) {
      await modal.locator('#import-path').fill(fixture(file));
      await action(modal, 'do-import').click();
      await expect(notice(page, text)).toBeVisible();
    }
    const result = (...numbers) => numbers.reduce((text, n, i) => text.replace('{' + i + '}', n), messages['serverStr.importResult']);

    await action(page, 'import').click();
    await send('e549-import.conf', 'serverStr.importResult', result(1, 0, 0, 0, 0));
    const imported = (await data(page, 'e549-import.test')).records.find(row => row.serverName === 'e549-import.test');
    cleanup.push(['server', imported.id]);
    await expect(rowById(page, imported.id)).toContainText('e549-import.test');
    await action(page, 'import').click();
    await send('e549-no-such-file.conf', 'serverStr.fileNotExist');
    await send('e549-bad.conf', 'serverStr.importFail');
  });

  test('test port', async ({ page }) => {
    async function testPorts() {
      await action(page, 'test-port').click();
      await confirmAction(page, 'serverStr.testAllPort');
    }

    await save(page, 'e549-unused-port.test', { listen: '18997' });
    await page.goto(url);
    await testPorts();
    await expect(notice(page, messages['serverStr.noPortUsed'])).toBeVisible();
    const port = new URL(BASE_URL).port;
    await save(page, 'e549-used-port.test', { listen: port });
    await testPorts();
    const warning = page.locator('.ant-modal-confirm-warning:visible');
    await expect(warning).toContainText(messages['serverStr.portUserdList']);
    await expect(warning).toContainText(port);
    // 規格要求佔用清單停留，不能像一般通知三秒後消失。
    await page.waitForTimeout(3100);
    await expect(warning).toBeVisible();
    await warning.locator('.ant-btn-primary').click();
    await expect(warning).toHaveCount(0);
    await page.route('**/server/testPort*', route => route.abort());
    await testPorts();
    await expect(notice(page, messages['commonStr.errorInfo'])).toBeVisible();
  });
});
