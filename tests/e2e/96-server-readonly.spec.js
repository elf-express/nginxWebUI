const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_PORT, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR,
  apiPost, loginAs, createLimitedAdmin,
} = require('./helpers');
const { PEM_CERT, PEM_KEY } = require('./fixtures/e553-pem');
const { untraced } = require('./fixtures/untraced');

// E-746：受限帳號不能寫入反向代理與使用檔案樹、superAdmin 旗標、刪除連同參數、不存在的 id。
// 全部直接呼叫端點；畫面的案例由 E-631 加在同一個檔。
const SERVER = '/adminPage/server';
const CERT_DIR = path.join(TEST_DATA_DIR, 'cert');
const MISSING = 'e746-missing-id';
// 每個 worker 各用一組名稱：前一次沒清完也不會撞名
const SUFFIX = randomBytes(4).toString('hex');
const LIMITED = `e746-limited-${SUFFIX}`;
const SUPER = `e746-super-${SUFFIX}`;

let root, limited, limitedToken, superToken, messages;
const adminIds = [];
const contexts = [];
let stem, serverNames, files, existingIds, ownIds, certsBefore, cleanups;

// ───────────── 共用準備 ─────────────

async function ok(response) {
  const result = await response.json();
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.obj;
}

/** 401 那組回應：HTTP 200，內容是 success:false、status "401"、loginStr.notPermission */
async function expectNotPermission(response) {
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({
    success: false, status: '401', msg: messages['loginStr.notPermission'],
  });
}

const post = (api, url, form = {}) => apiPost(api, url, { form });

/** 建立帳號並開啟 API 權限；type 為 '0' 超管、'1' 受限 */
async function createAccount(name, type, parentId) {
  const pass = randomBytes(16).toString('hex');
  const id = await createLimitedAdmin(root, { name, pass });
  adminIds.push(id);
  await ok(await post(root, '/adminPage/admin/addOver', {
    id, name, api: 'true', type, ...(parentId ? { parentId } : {}),
  }));
  return { id, name, pass };
}

async function sessionOf({ name, pass }) {
  const api = await loginAs(name, pass);
  expect(api, `login as ${name}`).not.toBeNull();
  contexts.push(api);
  return api;
}

async function tokenOf({ name, pass }) {
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    const { token } = await ok(await anonymous.post('/token/getToken', { form: { name, pass } }));
    const api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token } });
    contexts.push(api);
    return api;
  } finally {
    await anonymous.dispose();
  }
}

/** 做完每一步清理，某一步失敗不影響後面的；最後才報第一個錯誤。測試本身的錯誤由 Playwright 先報，不會被蓋掉 */
async function runAll(steps) {
  const errors = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw errors[0];
}

/** 本案例會用到的 server 名稱；afterEach 只刪本案例新增的 id */
function serverName(label) {
  const name = `${stem}-${label}.test`;
  serverNames.push(name);
  return name;
}

const pageData = async (api, keywords) => ok(await api.get(`${SERVER}/pageData`, { params: { curr: 1, limit: 100, keywords } }));
// 搜尋是模糊比對，一律再比完整名稱
const rowsOf = async name => (await pageData(root, name)).records.filter(row => row.serverName === name);
const detail = async id => ok(await root.get(`${SERVER}/detail`, { params: { id } }));

function serverForm(name, { listen = '18961', params = [], locations = [], ...fields } = {}) {
  return {
    serverJson: JSON.stringify({ proxyType: 0, serverName: name, listen, enable: true, def: 0, ...fields }),
    serverParamJson: JSON.stringify(params),
    locationJson: JSON.stringify(locations.map(location => ({ enable: 1, type: 0, value: 'http://127.0.0.1:1', ...location }))),
  };
}

/** 以超管建立 server，回傳 id 與各 path 的 location id（存檔會重建 location，所以存完再讀） */
async function createServer(label, options) {
  const name = serverName(label);
  await ok(await post(root, `${SERVER}/addOver`, serverForm(name, options)));
  const rows = await rowsOf(name);
  rows.filter(({ id }) => !existingIds.has(id)).forEach(({ id }) => ownIds.add(id));
  expect(rows).toHaveLength(1);
  const { locationList } = await detail(rows[0].id);
  return { id: rows[0].id, name, locations: Object.fromEntries(locationList.map(({ path: p, id }) => [p, id])) };
}

const paramsOf = async query => ok(await superToken.post('/api/param/getList', { form: query }));
const certFiles = () => (fs.existsSync(CERT_DIR) ? fs.readdirSync(CERT_DIR).sort() : []);

function writeConf(name) {
  const file = path.join(TEST_DATA_DIR, `${stem}.conf`);
  files.push(file);
  fs.writeFileSync(file, `server {\n  listen 18962;\n  server_name ${name};\n  location / {\n    proxy_pass http://127.0.0.1:1;\n  }\n}\n`);
  return file;
}

function makeDir() {
  const dir = fs.mkdtempSync(path.join(TEST_DATA_DIR, `${stem}-`));
  files.push(dir);
  return dir;
}

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  messages = (await ok(await root.get('/adminPage/i18n'))).messages;
  const limitedAccount = await createAccount(LIMITED, '1');
  const superAccount = await createAccount(SUPER, '0');
  limited = await sessionOf(limitedAccount);
  limitedToken = await tokenOf(limitedAccount);
  superToken = await tokenOf(superAccount);
});

test.afterAll(async () => {
  await runAll([
    ...adminIds.map(id => async () => ok(await post(root, '/adminPage/admin/del', { id }))),
    ...contexts.map(api => () => api.dispose()),
    () => root?.dispose(),
  ]);
});

test.beforeEach(async () => {
  stem = `e746-${randomBytes(4).toString('hex')}`;
  serverNames = [];
  files = [];
  cleanups = [];
  ownIds = new Set();
  existingIds = new Set((await pageData(root, stem)).records.map(({ id }) => id));
  certsBefore = certFiles();
});

test.afterEach(async () => {
  await runAll([
    ...cleanups,
    // 匯入或中途失敗時還沒記到 id：依完整名稱補查，扣掉本案例開始前就有的
    ...serverNames.map(name => async () => {
      for (const { id } of await rowsOf(name)) if (!existingIds.has(id)) ownIds.add(id);
    }),
    async () => runAll([...ownIds].map(id => async () => ok(await post(root, `${SERVER}/del`, { id })))),
    ...files.map(file => () => fs.rmSync(file, { recursive: true, force: true })),
    ...certFiles().filter(name => name.startsWith(stem) && !certsBefore.includes(name))
      .map(name => () => fs.rmSync(path.join(CERT_DIR, name), { force: true })),
  ]);
});

// ───────────── 寫入與檔案樹限超管 ─────────────

test('restricted session cannot write reverse proxy endpoints', async () => {
  // 另一個 server 讓 setOrder 有交換對象：沒擋住的話順序會變
  const target = await createServer('target', { locations: [{ path: '/' }] });
  await createServer('other');
  const before = await detail(target.id);
  const newName = serverName('new');
  const importedName = serverName('imported');

  await expectNotPermission(await post(limited, `${SERVER}/addOver`, serverForm(newName)));
  await expectNotPermission(await post(limited, `${SERVER}/setEnable`, { id: target.id, enable: 'false' }));
  await expectNotPermission(await post(limited, `${SERVER}/importServer`, { nginxPath: writeConf(importedName) }));
  await expectNotPermission(await post(limited, `${SERVER}/editDescr`, { id: target.id, descr: 'changed' }));
  await expectNotPermission(await post(limited, `${SERVER}/setOrder`, { id: target.id, count: '1' }));
  await expectNotPermission(await post(limited, `${SERVER}/setLocationDescr`, { id: target.locations['/'], descr: 'changed' }));
  await expectNotPermission(await post(limited, `${SERVER}/del`, { id: target.id }));

  expect(await detail(target.id)).toEqual(before);
  expect(await rowsOf(newName)).toEqual([]);
  expect(await rowsOf(importedName)).toEqual([]);
});

test('restricted token cannot write server api', async () => {
  const target = await createServer('target', { locations: [{ path: '/' }] });
  const before = await detail(target.id);
  const newName = serverName('new');

  await expectNotPermission(await limitedToken.post('/api/server/insertOrUpdate', { form: { serverName: newName, listen: '18963' } }));
  await expectNotPermission(await limitedToken.post('/api/server/insertOrUpdateLocation', {
    form: { serverId: target.id, path: '/new', type: '0', value: 'http://127.0.0.1:1' },
  }));
  await expectNotPermission(await limitedToken.post('/api/server/deleteLocation', { form: { id: target.locations['/'] } }));
  await expectNotPermission(await limitedToken.post('/api/server/delete', { form: { id: target.id } }));

  expect(await detail(target.id)).toEqual(before);
  expect(await rowsOf(newName)).toEqual([]);
  // 查詢端點照常
  const page = await ok(await limitedToken.post('/api/server/getPage', { form: { keywords: target.name } }));
  expect(page.records.map(row => row.id)).toEqual([target.id]);
  const locations = await ok(await limitedToken.post('/api/server/getLocationByServerId', { form: { serverId: target.id } }));
  expect(locations.map(location => location.id)).toEqual([target.locations['/']]);
});

test('restricted upload token cannot be installed', async () => {
  const name = serverName('cert');
  const before = certFiles();
  const uploaded = [];
  for (const [ext, content] of [['pem', PEM_CERT], ['key', PEM_KEY]]) {
    // 傳的是私鑰，不讓內容進 trace
    const response = await untraced(limited, '/adminPage/main/upload', {
      method: 'POST', file: { name: `${stem}.${ext}`, mimeType: 'application/octet-stream', buffer: Buffer.from(content) },
    });
    const ticket = await ok(response);
    expect(ticket.endsWith(`/${stem}.${ext}`)).toBe(true);
    files.push(ticket);
    uploaded.push(ticket);
  }
  const [pem, key] = uploaded;

  await expectNotPermission(await post(limited, `${SERVER}/addOver`, serverForm(name, { ssl: 1, pem, key })));

  expect(certFiles()).toEqual(before);
  expect(await rowsOf(name)).toEqual([]);
});

test('restricted account cannot use the host file tree', async () => {
  const dir = makeDir();

  await expectNotPermission(await post(limited, '/adminPage/root/getList', { id: '/' }));
  await expectNotPermission(await post(limited, '/adminPage/root/mkdir', { dir: `${dir}/`, name: 'e746' }));

  expect(fs.readdirSync(dir)).toEqual([]);
});

test('promoted account can write after re-login', async () => {
  const name = serverName('promoted');
  const account = await createAccount(`e746-promoted-${stem.slice(5)}`, '1');
  await expectNotPermission(await post(await sessionOf(account), `${SERVER}/addOver`, serverForm(name)));
  expect(await rowsOf(name)).toEqual([]);

  await ok(await post(root, '/adminPage/admin/addOver', { id: account.id, name: account.name, api: 'true', type: '0' }));
  await ok(await post(await sessionOf(account), `${SERVER}/addOver`, serverForm(name)));

  expect(await rowsOf(name)).toHaveLength(1);
});

test('super admin still writes and lists', async () => {
  const first = await createServer('first', { locations: [{ path: '/' }] });
  const second = await createServer('second');
  const seq = async ({ id }) => (await detail(id)).server.seq;
  const [firstSeq, secondSeq] = [await seq(first), await seq(second)];

  await ok(await post(root, `${SERVER}/setEnable`, { id: first.id, enable: 'false' }));
  await ok(await post(root, `${SERVER}/editDescr`, { id: first.id, descr: 'server text' }));
  await ok(await post(root, `${SERVER}/setLocationDescr`, { id: first.locations['/'], descr: 'location text' }));
  await ok(await post(root, `${SERVER}/setOrder`, { id: first.id, count: '1' }));
  const saved = await detail(first.id);
  expect(saved.server).toMatchObject({ enable: false, descr: 'server text' });
  expect(saved.locationList[0].descr).toBe('location text');
  expect([await seq(first), await seq(second)]).toEqual([secondSeq, firstSeq]);

  const importedName = serverName('imported');
  await ok(await post(root, `${SERVER}/importServer`, { nginxPath: writeConf(importedName) }));
  expect(await rowsOf(importedName)).toHaveLength(1);
  await ok(await post(root, `${SERVER}/del`, { id: second.id }));
  expect(await rowsOf(second.name)).toEqual([]);

  const apiName = serverName('api');
  const created = await ok(await superToken.post('/api/server/insertOrUpdate', { form: { serverName: apiName, listen: '18963' } }));
  const location = await ok(await superToken.post('/api/server/insertOrUpdateLocation', {
    form: { serverId: created.id, path: '/', type: '0', value: 'http://127.0.0.1:1' },
  }));
  expect((await detail(created.id)).locationList.map(({ id }) => id)).toEqual([location.id]);
  await ok(await superToken.post('/api/server/deleteLocation', { form: { id: location.id } }));
  expect((await detail(created.id)).locationList).toEqual([]);
  await ok(await superToken.post('/api/server/delete', { form: { id: created.id } }));
  expect(await rowsOf(apiName)).toEqual([]);

  const dir = makeDir();
  await ok(await post(root, '/adminPage/root/mkdir', { dir: `${dir}/`, name: 'e746' }));
  const nodes = await (await post(root, '/adminPage/root/getList', { id: dir })).json();
  expect(nodes.map(node => node.name)).toEqual(['e746']);
});

// ───────────── superAdmin 旗標與檔案樹 ─────────────

function listenOn(port = 0) {
  return new Promise((resolve, reject) => {
    const server = net.createServer(socket => socket.destroy());
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
const closeServer = server => new Promise(resolve => server.close(resolve));

test('restricted account can still view', async () => {
  const listener = await listenOn();
  try {
    const used = String(listener.address().port);
    const target = await createServer('view', { listen: used, locations: [{ path: '/view' }] });
    await ok(await post(root, `${SERVER}/editDescr`, { id: target.id, descr: 'server text' }));
    await ok(await post(root, `${SERVER}/setLocationDescr`, { id: target.locations['/view'], descr: 'location text' }));

    const mine = await pageData(limited, target.name);
    const theirs = await pageData(root, target.name);
    expect(mine.superAdmin).toBe(false);
    expect(theirs.superAdmin).toBe(true);
    expect(mine.records.map(row => row.id)).toEqual([target.id]);
    expect(mine.records).toEqual(theirs.records);

    expect(await ok(await limited.get(`${SERVER}/detail`, { params: { id: target.id } }))).toEqual(await detail(target.id));
    expect(await ok(await post(limited, `${SERVER}/getDescr`, { id: target.id }))).toBe('server text');
    expect(await ok(await post(limited, `${SERVER}/getLocationDescr`, { id: target.locations['/view'] }))).toBe('location text');
    const conf = await ok(await post(limited, '/adminPage/main/preview', { id: target.id, type: 'server' }));
    expect(conf).toContain(`server_name ${target.name}`);
    expect(conf).toContain('location /view');

    // 占用：回報這個埠；沒占用：不再列出。testPort 檢查全部啟用的 server，所以與超管的結果相比
    const testPort = async api => (await post(api, `${SERVER}/testPort`)).json();
    const busy = await testPort(limited);
    expect(busy.success).toBe(false);
    expect(busy.msg).toContain(messages['serverStr.portUserdList']);
    expect(busy.msg).toContain(used);
    expect(busy).toEqual(await testPort(root));
    await closeServer(listener);
    const free = await testPort(limited);
    expect(free.msg ?? '').not.toContain(used);
    expect(free.msg ?? '').not.toContain(messages['loginStr.notPermission']);
    expect(free).toEqual(await testPort(root));
  } finally {
    if (listener.listening) await closeServer(listener);
  }
});

test('root getList returns an empty array for non directories', async () => {
  const dir = makeDir();
  fs.mkdirSync(path.join(dir, 'z-dir'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  const getList = async id => {
    const response = await post(root, '/adminPage/root/getList', { id });
    expect(response.status()).toBe(200);
    return response.json();
  };

  expect(await getList(path.join(dir, 'a.txt'))).toEqual([]);
  expect(await getList(path.join(dir, 'missing'))).toEqual([]);
  expect((await getList(dir)).map(({ id, name, isParent }) => ({ id, name, isParent }))).toEqual([
    { id: `${path.join(dir, 'z-dir')}/`, name: 'z-dir', isParent: 'true' },
    { id: path.join(dir, 'a.txt'), name: 'a.txt', isParent: 'false' },
  ]);
});

test('remote page data flag is the role of the node account', async () => {
  const remoteRows = async () => (await (await root.get('/adminPage/remote/allTable')).json()).data;
  const isSelf = row => row.ip === '127.0.0.1' && Number(row.port) === TEST_PORT;
  // 同一個 IP、port 只能登記一次；已經有就不是這裡建的，不去動它
  expect((await remoteRows()).some(isSelf), '127.0.0.1 已被登記成節點').toBe(false);
  const name = serverName('remote');
  // 以本服務自己當節點，用超管帳號登記（同 45-remote-group-isolation 的 addNode）
  await ok(await post(root, '/adminPage/remote/addGroupOver', { name: `${stem}-group`, parentId: '' }));
  const groupId = (await remoteRows()).find(row => row.type === 1 && row.descr === `${stem}-group`).id;
  cleanups.unshift(async () => ok(await post(root, '/adminPage/remote/delGroup', { id: groupId })));
  await root.get('/adminPage/login/getRemoteCode');
  await ok(await post(root, '/adminPage/remote/addOver', {
    protocol: 'http', ip: '127.0.0.1', port: String(TEST_PORT), descr: `${stem}-node`, parentId: groupId,
    name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA, auth: '', monitor: '0',
  }));
  const nodeId = (await remoteRows()).find(row => row.descr === `${stem}-node`).id;
  cleanups.unshift(async () => ok(await post(root, '/adminPage/remote/del', { id: nodeId })));
  const viewer = await sessionOf(await createAccount(`e746-remote-${stem.slice(5)}`, '1', groupId));

  await ok(await post(viewer, '/adminPage/remote/change', { id: nodeId }));
  expect(await ok(await post(viewer, '/adminPage/login/getLocalType'))).toBe(`${stem}-node`);

  const node = (await pageData(viewer, name)).superAdmin;
  const local = (await ok(await viewer.get('/adminPage/export/pageData'))).superAdmin;
  // 交給 E-631：畫面要兩個旗標都是 true 才可寫
  await test.info().attach('e746-remote-flags.json', {
    body: JSON.stringify({ 'server/pageData.superAdmin': node, 'export/pageData.superAdmin': local }),
    contentType: 'application/json',
  });
  expect(node).toBe(true);
  expect(local).toBe(false);

  await expectNotPermission(await post(viewer, `${SERVER}/addOver`, serverForm(name)));
  expect(await rowsOf(name)).toEqual([]);
});

// ───────────── 刪除連同參數 ─────────────

test('deleting a server removes its params', async () => {
  const param = value => ({ name: 'proxy_read_timeout', value });
  const options = {
    params: [param('60s')],
    locations: ['/a', '/b'].map(p => ({ path: p, locationParamJson: JSON.stringify([param('61s')]) })),
  };
  const target = await createServer('target', options);
  const other = await createServer('other', options);
  const counts = async ({ id, locations }) => [
    (await paramsOf({ serverId: id })).length,
    (await paramsOf({ locationId: locations['/a'] })).length,
    (await paramsOf({ locationId: locations['/b'] })).length,
  ];
  expect(await counts(target)).toEqual([1, 1, 1]);
  expect(await counts(other)).toEqual([1, 1, 1]);

  await ok(await superToken.post('/api/server/deleteLocation', { form: { id: target.locations['/a'] } }));
  expect(await counts(target)).toEqual([1, 0, 1]);

  // 空片段不影響別人的參數
  await ok(await post(root, `${SERVER}/del`, { id: `,${target.id}` }));
  expect(await counts(target)).toEqual([0, 0, 0]);
  expect(await counts(other)).toEqual([1, 1, 1]);

  await ok(await superToken.post('/api/server/delete', { form: { id: other.id } }));
  expect(await counts(other)).toEqual([0, 0, 0]);
});

// ───────────── 不存在的 id ─────────────

test('missing ids return not exist', async () => {
  // 表裡要有資料，setOrder 才會走到比較順序那段
  const target = await createServer('target', { locations: [{ path: '/' }] });
  const snapshot = async () => {
    const { count, records } = await pageData(root, '');
    return { count, records };
  };
  const before = await snapshot();
  const expectFailure = async (response, msg) => {
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ success: false, msg });
  };
  const notExist = messages['serverStr.notExist'];

  await expectFailure(await root.get(`${SERVER}/detail`, { params: { id: MISSING } }), notExist);
  for (const [endpoint, form] of [
    ['getDescr', {}], ['getLocationDescr', {}], ['setEnable', { enable: 'true' }],
    ['editDescr', { descr: 'x' }], ['setLocationDescr', { descr: 'x' }], ['setOrder', { count: '1' }],
  ]) {
    await expectFailure(await post(root, `${SERVER}/${endpoint}`, { id: MISSING, ...form }), notExist);
  }
  await expectFailure(await post(root, `${SERVER}/setOrder`, { id: target.id }), `count${messages['apiStr.notFill']}`);
  await ok(await post(root, `${SERVER}/del`, { id: MISSING }));

  expect(await snapshot()).toEqual(before);
});
