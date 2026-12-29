const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_PORT, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR,
  apiPost, loginAs, newSessionAs, createLimitedAdmin,
} = require('./helpers');
const { PEM_CERT, PEM_KEY } = require('./fixtures/e553-pem');
const { untraced } = require('./fixtures/untraced');

// E-746：受限帳號不能寫入反向代理與使用檔案樹、superAdmin 旗標、刪除連同參數、不存在的 id。
// 全部直接呼叫端點；畫面的案例由 E-631 加在同一個檔。
const SERVER = '/adminPage/server';
const CERT_DIR = path.join(TEST_DATA_DIR, 'cert');
const MISSING = 'e746-missing-id';
const SHARED = 'e746-a.test';
// 對照資料：名稱不同，但描述與 location 路徑都含 SHARED，用來證明清理不會誤刪
const OTHER = 'e746-other.test';
const SUFFIX = randomBytes(4).toString('hex');

let root, limited, limitedToken, superToken, messages;
let initialIds, shared, other;
const sharedAccounts = [];
const contexts = [];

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

/** 錯誤訊息只留第一行：API 錯誤後面的紀錄會帶 cookie 與 token */
const firstLine = error => String(error?.message ?? error).split('\n')[0];

/**
 * 先執行 body，不論成敗都依序做完 steps（[名稱, 函式]，body 執行中可以再加）；
 * 全部做完才丟出最先發生的錯誤，清理的錯誤不會蓋掉測試本身的錯誤。
 */
async function runWithCleanup(body, steps) {
  const errors = [];
  const results = [];
  try {
    await body();
  } catch (error) {
    errors.push(error);
  }
  for (const [name, step] of steps) {
    try {
      await step();
      results.push({ name, ok: true });
    } catch (error) {
      errors.push(error);
      results.push({ name, ok: false, error: firstLine(error) });
    }
  }
  await test.info().attach('e746-cleanup.json', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  if (errors.length) throw errors[0];
}

const pageData = async (api, keywords, curr = 1) => ok(await api.get(`${SERVER}/pageData`, { params: { curr, limit: 100, keywords } }));

/** root 逐頁讀到 count 筆為止 */
async function listServers(keywords) {
  const rows = [];
  for (let curr = 1; ; curr++) {
    const { records, count } = await pageData(root, keywords, curr);
    rows.push(...records);
    if (rows.length >= count) return rows;
    expect(records.length, `第 ${curr} 頁沒有資料，但總數是 ${count}`).toBeGreaterThan(0);
  }
}

/** 寫入之前先呼叫；之後只認名稱完全相同、又不是原本就有的 server，清理也只刪記下的 id */
async function ownServers(name) {
  const sameName = async () => (await listServers(name)).filter(row => row.serverName === name);
  const existing = new Set((await sameName()).map(row => row.id));
  const created = async () => (await sameName()).filter(row => !existing.has(row.id));
  const ids = new Set();
  const refresh = async () => {
    for (const { id } of await created()) ids.add(id);
  };
  const cleanup = async () => {
    const errors = [];
    const attempt = async step => {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    };
    await attempt(refresh);
    for (const id of ids) await attempt(async () => ok(await post(root, `${SERVER}/del`, { id })));
    const left = (await created()).map(row => row.id);
    expect(left, `${name} 殘留的 id：${left.join(', ')}；清理時的錯誤：${errors.map(firstLine).join('；')}`).toEqual([]);
    if (errors.length) throw errors[0];
  };
  return { ids, created, refresh, cleanup };
}

const detail = async id => ok(await root.get(`${SERVER}/detail`, { params: { id } }));

function serverForm(name, { listen = '18961', params = [], location, ...fields } = {}) {
  return {
    serverJson: JSON.stringify({ proxyType: 0, serverName: name, listen, enable: true, def: 0, ...fields }),
    serverParamJson: JSON.stringify(params),
    locationJson: JSON.stringify([{ path: '/', enable: 1, type: 0, value: 'http://127.0.0.1:1', ...location }]),
  };
}

/** root 建一筆啟用的 server 與一個啟用的 location，兩層都有描述，再依 id 讀回核對 */
async function createServer(own, name, { locationDescr = `${name} location`, ...fields } = {}) {
  const descr = fields.descr ?? `${name} server`;
  const before = new Set(own.ids);
  await ok(await post(root, `${SERVER}/addOver`, serverForm(name, { ...fields, descr })));
  await own.refresh();
  const added = [...own.ids].filter(id => !before.has(id));
  expect(added, `${name} 應該恰好多一筆`).toHaveLength(1);
  const [id] = added;
  // 存檔會重建 location，描述要在存完之後另外設
  const { locationList } = await detail(id);
  expect(locationList).toHaveLength(1);
  const locationId = locationList[0].id;
  await ok(await post(root, `${SERVER}/setLocationDescr`, { id: locationId, descr: locationDescr }));

  const row = await rowById(id, name);
  expect(row).toMatchObject({ serverName: name, descr, enable: true });
  expect(row.locations.map(location => ({ id: location.id, descr: location.descr }))).toEqual([{ id: locationId, descr: locationDescr }]);
  return { id, name, locationId, row };
}

const rowById = async (id, keywords) => (await listServers(keywords)).find(row => row.id === id);

/** 一個案例的準備與清理：後建的先清 */
function workspace() {
  const stem = `e746-${randomBytes(4).toString('hex')}`;
  const steps = [];
  const cleanup = (name, step) => steps.unshift([name, step]);
  const own = async label => {
    const name = `${stem}-${label}.test`;
    const servers = await ownServers(name);
    cleanup(`server ${name}`, servers.cleanup);
    return { name, ...servers };
  };
  return {
    stem,
    steps,
    cleanup,
    own,
    async server(label, fields) {
      const servers = await own(label);
      return createServer(servers, servers.name, fields);
    },
    file(file) {
      cleanup(`file ${path.basename(file)}`, () => fs.rmSync(file, { recursive: true, force: true }));
      return file;
    },
    conf(name) {
      const file = this.file(path.join(TEST_DATA_DIR, `${stem}.conf`));
      fs.writeFileSync(file, `server {\n  listen 18962;\n  server_name ${name};\n  location / {\n    proxy_pass http://127.0.0.1:1;\n  }\n}\n`);
      return file;
    },
    dir() {
      return this.file(fs.mkdtempSync(path.join(TEST_DATA_DIR, `${stem}-`)));
    },
    account(label, type, parentId) {
      return createAccount(`${stem}-${label}`, type, { parentId, created: id => cleanup(`account ${label}`, () => deleteAccount(id)) });
    },
  };
}

/** 案例主體與它的清理 */
async function inWorkspace(body) {
  const work = workspace();
  await runWithCleanup(() => body(work), work.steps);
}

const deleteAccount = async id => ok(await post(root, '/adminPage/admin/del', { id }));

/** 建立帳號並開啟 API 權限；type 為 '0' 超管、'1' 受限。一有 id 就交給 created 記下，後面失敗也清得到 */
async function createAccount(name, type, { parentId, created }) {
  const pass = randomBytes(16).toString('hex');
  const id = await createLimitedAdmin(root, { name, pass });
  created(id);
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

const paramsOf = async query => ok(await superToken.post('/api/param/getList', { form: query }));
const certFiles = () => (fs.existsSync(CERT_DIR) ? fs.readdirSync(CERT_DIR).sort() : []);
const idSet = rows => rows.map(row => row.id).sort();

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  contexts.push(root);
  messages = (await ok(await root.get('/adminPage/i18n'))).messages;
  initialIds = idSet(await listServers(''));

  shared = { own: await ownServers(SHARED) };
  Object.assign(shared, await createServer(shared.own, SHARED));
  other = { own: await ownServers(OTHER) };
  Object.assign(other, await createServer(other.own, OTHER, {
    descr: `mentions ${SHARED}`, locationDescr: `mentions ${SHARED} too`, location: { path: `/${SHARED}/` },
  }));

  const created = id => sharedAccounts.push(id);
  const limitedAccount = await createAccount(`e746-limited-${SUFFIX}`, '1', { created });
  const superAccount = await createAccount(`e746-super-${SUFFIX}`, '0', { created });
  limited = await sessionOf(limitedAccount);
  limitedToken = await tokenOf(limitedAccount);
  superToken = await tokenOf(superAccount);
});

test.afterAll(async () => {
  try {
    await runWithCleanup(async () => {}, [
      [`① 清 ${SHARED}`, async () => shared?.own.cleanup()],
      [`② ${OTHER} 沒有被動到`, async () => {
        if (other?.row) expect(await rowById(other.id, OTHER)).toEqual(other.row);
      }],
      [`③ 清 ${OTHER}`, async () => other?.own.cleanup()],
      ['④ 刪共用帳號', () => runWithCleanup(async () => {}, sharedAccounts.map(id => [`account ${id}`, () => deleteAccount(id)]))],
      ['⑤ server 的 id 與開始前相同', async () => {
        if (initialIds) expect(idSet(await listServers(''))).toEqual(initialIds);
      }],
    ]);
  } finally {
    await Promise.all(contexts.map(api => api.dispose()));
  }
});

// ───────────── 寫入與檔案樹限超管 ─────────────

test('restricted session cannot write reverse proxy endpoints', () => inWorkspace(async work => {
  // 後面那一筆讓 setOrder 有交換對象：沒擋住的話順序會變
  const target = await work.server('target');
  await work.server('neighbor');
  const created = await work.own('new');
  const imported = await work.own('imported');
  const before = await listServers('');

  await expectNotPermission(await post(limited, `${SERVER}/addOver`, serverForm(created.name)));
  await expectNotPermission(await post(limited, `${SERVER}/setEnable`, { id: target.id, enable: 'false' }));
  await expectNotPermission(await post(limited, `${SERVER}/importServer`, { nginxPath: work.conf(imported.name) }));
  await expectNotPermission(await post(limited, `${SERVER}/editDescr`, { id: target.id, descr: 'changed' }));
  await expectNotPermission(await post(limited, `${SERVER}/setOrder`, { id: target.id, count: '1' }));
  await expectNotPermission(await post(limited, `${SERVER}/setLocationDescr`, { id: target.locationId, descr: 'changed' }));
  await expectNotPermission(await post(limited, `${SERVER}/del`, { id: target.id }));

  // 筆數、列的順序，以及每一列的 enable、descr、location 的 id 與 descr 都沒變
  expect(await listServers('')).toEqual(before);
  expect(await rowById(target.id, target.name)).toEqual(target.row);
  expect(await created.created()).toEqual([]);
  expect(await imported.created()).toEqual([]);
}));

test('restricted token cannot write server api', () => inWorkspace(async work => {
  const target = await work.server('target');
  const created = await work.own('new');
  const before = await listServers('');

  await expectNotPermission(await limitedToken.post('/api/server/insertOrUpdate', { form: { serverName: created.name, listen: '18963' } }));
  await expectNotPermission(await limitedToken.post('/api/server/insertOrUpdateLocation', {
    form: { serverId: target.id, path: '/new', type: '0', value: 'http://127.0.0.1:1' },
  }));
  await expectNotPermission(await limitedToken.post('/api/server/deleteLocation', { form: { id: target.locationId } }));
  await expectNotPermission(await limitedToken.post('/api/server/delete', { form: { id: target.id } }));

  expect(await listServers('')).toEqual(before);
  expect(await created.created()).toEqual([]);
  // 查詢端點照常
  const page = await ok(await limitedToken.post('/api/server/getPage', { form: { keywords: target.name } }));
  expect(page.records.map(row => row.id)).toEqual([target.id]);
  const locations = await ok(await limitedToken.post('/api/server/getLocationByServerId', { form: { serverId: target.id } }));
  expect(locations.map(location => location.id)).toEqual([target.locationId]);
}));

test('restricted upload token cannot be installed', () => inWorkspace(async work => {
  const created = await work.own('cert');
  const before = certFiles();
  work.cleanup('installed cert files', () => {
    for (const name of certFiles()) {
      if (name.startsWith(work.stem) && !before.includes(name)) fs.rmSync(path.join(CERT_DIR, name), { force: true });
    }
  });
  const uploaded = [];
  for (const [ext, content] of [['pem', PEM_CERT], ['key', PEM_KEY]]) {
    // 傳的是私鑰，不讓內容進 trace
    const response = await untraced(limited, '/adminPage/main/upload', {
      method: 'POST', file: { name: `${work.stem}.${ext}`, mimeType: 'application/octet-stream', buffer: Buffer.from(content) },
    });
    const ticket = await ok(response);
    expect(ticket.endsWith(`/${work.stem}.${ext}`)).toBe(true);
    uploaded.push(work.file(ticket));
  }
  const [pem, key] = uploaded;

  await expectNotPermission(await post(limited, `${SERVER}/addOver`, serverForm(created.name, { ssl: 1, pem, key })));

  expect(certFiles()).toEqual(before);
  expect(await created.created()).toEqual([]);
}));

test('restricted account cannot use the host file tree', () => inWorkspace(async work => {
  const dir = work.dir();

  await expectNotPermission(await post(limited, '/adminPage/root/getList', { id: '/' }));
  await expectNotPermission(await post(limited, '/adminPage/root/mkdir', { dir: `${dir}/`, name: 'e746' }));

  expect(fs.readdirSync(dir)).toEqual([]);
}));

test('promoted account can write after re-login', () => inWorkspace(async work => {
  const servers = await work.own('promoted');
  const account = await work.account('promoted', '1');
  await expectNotPermission(await post(await sessionOf(account), `${SERVER}/addOver`, serverForm(servers.name)));
  expect(await servers.created()).toEqual([]);

  await ok(await post(root, '/adminPage/admin/addOver', { id: account.id, name: account.name, api: 'true', type: '0' }));
  await ok(await post(await sessionOf(account), `${SERVER}/addOver`, serverForm(servers.name)));

  expect(await servers.created()).toHaveLength(1);
}));

test('super admin still writes and lists', () => inWorkspace(async work => {
  const first = await work.server('first');
  const second = await work.server('second');
  const seq = async ({ id }) => (await detail(id)).server.seq;
  const [firstSeq, secondSeq] = [await seq(first), await seq(second)];

  await ok(await post(root, `${SERVER}/setEnable`, { id: first.id, enable: 'false' }));
  await ok(await post(root, `${SERVER}/editDescr`, { id: first.id, descr: 'server text' }));
  await ok(await post(root, `${SERVER}/setLocationDescr`, { id: first.locationId, descr: 'location text' }));
  await ok(await post(root, `${SERVER}/setOrder`, { id: first.id, count: '1' }));
  const saved = await detail(first.id);
  expect(saved.server).toMatchObject({ enable: false, descr: 'server text' });
  expect(saved.locationList[0].descr).toBe('location text');
  expect([await seq(first), await seq(second)]).toEqual([secondSeq, firstSeq]);

  const imported = await work.own('imported');
  await ok(await post(root, `${SERVER}/importServer`, { nginxPath: work.conf(imported.name) }));
  expect(await imported.created()).toHaveLength(1);
  await ok(await post(root, `${SERVER}/del`, { id: second.id }));
  expect(await rowById(second.id, second.name)).toBeUndefined();

  const api = await work.own('api');
  const created = await ok(await superToken.post('/api/server/insertOrUpdate', { form: { serverName: api.name, listen: '18963' } }));
  const location = await ok(await superToken.post('/api/server/insertOrUpdateLocation', {
    form: { serverId: created.id, path: '/', type: '0', value: 'http://127.0.0.1:1' },
  }));
  expect((await detail(created.id)).locationList.map(({ id }) => id)).toEqual([location.id]);
  await ok(await superToken.post('/api/server/deleteLocation', { form: { id: location.id } }));
  expect((await detail(created.id)).locationList).toEqual([]);
  await ok(await superToken.post('/api/server/delete', { form: { id: created.id } }));
  expect(await api.created()).toEqual([]);

  const dir = work.dir();
  await ok(await post(root, '/adminPage/root/mkdir', { dir: `${dir}/`, name: 'e746' }));
  const nodes = await (await post(root, '/adminPage/root/getList', { id: dir })).json();
  expect(nodes.map(node => node.name)).toEqual(['e746']);
}));

// ───────────── superAdmin 旗標與檔案樹 ─────────────

function listenOn(port = 0) {
  return new Promise((resolve, reject) => {
    const server = net.createServer(socket => socket.destroy());
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
const closeServer = server => new Promise(resolve => server.close(resolve));

test('restricted account can still view', () => inWorkspace(async work => {
  const listener = await listenOn();
  work.cleanup('listener', () => (listener.listening ? closeServer(listener) : undefined));
  const used = String(listener.address().port);
  const target = await work.server('view', {
    listen: used, descr: 'server text', locationDescr: 'location text', location: { path: '/view' },
  });

  const mine = await pageData(limited, target.name);
  const theirs = await pageData(root, target.name);
  expect(mine.superAdmin).toBe(false);
  expect(theirs.superAdmin).toBe(true);
  expect(mine.records).toEqual([target.row]);
  expect(mine.records).toEqual(theirs.records);

  expect(await ok(await limited.get(`${SERVER}/detail`, { params: { id: target.id } }))).toEqual(await detail(target.id));
  expect(await ok(await post(limited, `${SERVER}/getDescr`, { id: target.id }))).toBe('server text');
  expect(await ok(await post(limited, `${SERVER}/getLocationDescr`, { id: target.locationId }))).toBe('location text');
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
}));

test('page data flag follows the local account', async () => {
  // limit 存在 session 裡，兩個帳號原本不同；兩邊都明帶 curr、limit、keywords 才能比內容
  const mine = await pageData(limited, 'e746-');
  const theirs = await pageData(root, 'e746-');
  const keys = ['records', 'count', 'curr', 'limit', 'upstreamList', 'upstreamTcpList', 'certList', 'passwordList', 'superAdmin'];
  for (const data of [mine, theirs]) {
    expect(data.curr).toBe(1);
    expect(data.limit).toBe(100);
    expect(Object.keys(data).sort()).toEqual([...keys].sort());
  }
  expect(theirs.records.map(row => row.id)).toEqual(expect.arrayContaining([shared.id, other.id]));

  const { superAdmin: mineFlag, ...mineRest } = mine;
  const { superAdmin: theirFlag, ...theirRest } = theirs;
  expect(mineRest).toEqual(theirRest);
  expect(theirFlag).toBe(true);
  expect(mineFlag).toBe(false);
});

test('root getList returns an empty array for non directories', () => inWorkspace(async work => {
  const dir = work.dir();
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
}));

test('remote page data flag is the role of the node account', () => inWorkspace(async work => {
  const remoteRows = async () => (await (await root.get('/adminPage/remote/allTable')).json()).data;
  const isSelf = row => row.ip === '127.0.0.1' && Number(row.port) === TEST_PORT;
  // 同一個 IP、port 只能登記一次；已經有就不是這裡建的，不去動它
  expect((await remoteRows()).some(isSelf), '127.0.0.1 已被登記成節點').toBe(false);
  const { stem } = work;
  const servers = await work.own('remote');
  // 以本服務自己當節點，用超管帳號登記（同 45-remote-group-isolation 的 addNode）
  await ok(await post(root, '/adminPage/remote/addGroupOver', { name: `${stem}-group`, parentId: '' }));
  const groupId = (await remoteRows()).find(row => row.type === 1 && row.descr === `${stem}-group`).id;
  work.cleanup('remote group', async () => ok(await post(root, '/adminPage/remote/delGroup', { id: groupId })));
  await root.get('/adminPage/login/getRemoteCode');
  await ok(await post(root, '/adminPage/remote/addOver', {
    protocol: 'http', ip: '127.0.0.1', port: String(TEST_PORT), descr: `${stem}-node`, parentId: groupId,
    name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA, auth: '', monitor: '0',
  }));
  const nodeId = (await remoteRows()).find(row => row.descr === `${stem}-node`).id;
  work.cleanup('remote node', async () => ok(await post(root, '/adminPage/remote/del', { id: nodeId })));
  const viewer = await sessionOf(await work.account('remote', '1', groupId));

  await ok(await post(viewer, '/adminPage/remote/change', { id: nodeId }));
  expect((await ok(await viewer.get('/adminPage/shell/bootstrap'))).node.label).toBe(`${stem}-node`);

  const node = (await pageData(viewer, servers.name)).superAdmin;
  const local = (await ok(await viewer.get('/adminPage/export/pageData'))).superAdmin;
  // 交給 E-631：畫面要兩個旗標都是 true 才可寫
  await test.info().attach('e746-remote-flags.json', {
    body: JSON.stringify({ 'server/pageData.superAdmin': node, 'export/pageData.superAdmin': local }),
    contentType: 'application/json',
  });
  expect(node).toBe(true);
  expect(local).toBe(false);

  await expectNotPermission(await post(viewer, `${SERVER}/addOver`, serverForm(servers.name)));
  expect(await servers.created()).toEqual([]);
}));

// ───────────── 刪除連同參數 ─────────────

test('deleting a server removes its params', () => inWorkspace(async work => {
  const param = value => ({ name: 'proxy_read_timeout', value });
  const options = { params: [param('60s')], location: { locationParamJson: JSON.stringify([param('61s')]) } };
  // s1（L1）用 server/del 刪；s3（L3）先刪 location，再用 /api/server/delete 刪；s2（L2）與 upstream 全程不動
  const s1 = await work.server('s1', options);
  const s2 = await work.server('s2', options);
  const s3 = await work.server('s3', options);
  const { id: upstreamId } = await ok(await superToken.post('/api/upstream/insertOrUpdate', {
    form: { name: `${work.stem}-upstream`, proxyType: '0' },
  }));
  work.cleanup('upstream', async () => ok(await superToken.post('/api/upstream/delete', { form: { id: upstreamId } })));
  const upstreamParam = await ok(await superToken.post('/api/param/insertOrUpdate', { form: { upstreamId, ...param('62s') } }));
  work.cleanup('upstream param', async () => ok(await superToken.post('/api/param/del', { form: { id: upstreamParam.id } })));
  const counts = async ({ id, locationId }) => [
    (await paramsOf({ serverId: id })).length,
    (await paramsOf({ locationId })).length,
  ];
  const untouched = async () => {
    expect(await counts(s2)).toEqual([1, 1]);
    expect(await paramsOf({ upstreamId })).toHaveLength(1);
  };
  expect(await counts(s1)).toEqual([1, 1]);
  expect(await counts(s3)).toEqual([1, 1]);
  await untouched();

  // 空片段不影響別人的參數
  await ok(await post(root, `${SERVER}/del`, { id: `,${s1.id}` }));
  expect(await counts(s1)).toEqual([0, 0]);
  expect(await counts(s3)).toEqual([1, 1]);
  await untouched();

  await ok(await superToken.post('/api/server/deleteLocation', { form: { id: s3.locationId } }));
  expect(await counts(s3)).toEqual([1, 0]);
  await untouched();

  await ok(await superToken.post('/api/server/delete', { form: { id: s3.id } }));
  expect(await counts(s3)).toEqual([0, 0]);
  await untouched();
}));

// ───────────── 不存在的 id ─────────────

test('missing ids return not exist', () => inWorkspace(async work => {
  // 表裡要有資料，setOrder 才會走到比較順序那段
  const target = await work.server('target');
  const before = await listServers('');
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

  expect(await listServers('')).toEqual(before);
}));

// ───────────── E-631：畫面唯讀 ─────────────

const LOCAL_ROLE = '/adminPage/export/pageData';
/** 共用列：只讀不改，afterAll 會核對它沒有被動到 */
const sharedId = () => other.id;
const sharedRow = () => rowById(other.id, OTHER);

async function openPage(work, context) {
  work.cleanup('page', () => context.close());
  // 單一操作先逾時，才輪得到清理；整則逾時就不會跑清理
  context.setDefaultTimeout(15_000);
  return context.newPage();
}
const openAs = async (work, browser, api) => openPage(work,
  await browser.newContext({ baseURL: BASE_URL, storageState: await api.storageState() }));
const openSuper = async (work, browser) => openPage(work, await newSessionAs(browser, TEST_ADMIN, TEST_PASS));

/**
 * 受限帳號的頁面，已切到以超管登記的節點；節點就是本服務自己（同上面 remote page data flag 那則）。
 * 這時 server/pageData 的 superAdmin 是 true、export/pageData 的是 false。
 */
async function openRemoteLimited(work, browser) {
  const remoteId = async (type, descr) => {
    const { data } = await (await root.get('/adminPage/remote/allTable')).json();
    const found = data.filter(row => row.type === type && row.descr === descr);
    expect(found, descr).toHaveLength(1);
    return found[0].id;
  };
  const group = `${work.stem}-group`;
  const node = `${work.stem}-node`;
  await ok(await post(root, '/adminPage/remote/addGroupOver', { name: group, parentId: '' }));
  const groupId = await remoteId(1, group);
  work.cleanup('remote group', async () => ok(await post(root, '/adminPage/remote/delGroup', { id: groupId })));
  await root.get('/adminPage/login/getRemoteCode');
  await ok(await post(root, '/adminPage/remote/addOver', {
    protocol: 'http', ip: '127.0.0.1', port: String(TEST_PORT), descr: node, parentId: groupId,
    name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA, auth: '', monitor: '0',
  }));
  const nodeId = await remoteId(0, node);
  work.cleanup('remote node', async () => ok(await post(root, '/adminPage/remote/del', { id: nodeId })));
  const viewer = await sessionOf(await work.account('remote', '1', groupId));
  work.cleanup('back to local', async () => ok(await post(viewer, '/adminPage/remote/change', { id: 'local' })));
  await ok(await post(viewer, '/adminPage/remote/change', { id: nodeId }));
  // 遠端模式記在 session，頁面沿用同一個 session
  return openAs(work, browser, viewer);
}

// ant-design-vue 會在兩個中文字之間補空白
const label = text => new RegExp(`^${[...text].join('\\s*')}$`);
const action = (scope, name) => scope.locator(`[data-action="${name}"]`);
const vueRows = page => page.locator('#app tbody tr.ant-table-row');
const vueRow = (page, id) => page.locator(`#app [data-row-key="${id}"]`);
const vueToolbarWrites = ['add-server', 'import', 'del-all'];
const vueRowWrites = ['edit', 'clone', 'del', 'descr'];

async function openVue(page) {
  // 每頁筆數存在 session，先放大，其他 spec 留下的資料才不會把共用列擠到下一頁
  await ok(await page.request.get(`${SERVER}/pageData`, { params: { curr: 1, limit: 100 } }));
  await page.goto(SERVER);
}

async function expectReadOnlyVue(page) {
  const app = page.locator('#app');
  // 載入中的數量也是 0，先等資料列與唯讀提示
  await expect(vueRow(page, sharedId())).toBeVisible();
  await expect(app.getByText(messages['spaStr.readOnly'], { exact: true })).toBeVisible();
  await expect(app.locator('thead th')).toHaveCount(8);
  for (const name of [...vueToolbarWrites, ...vueRowWrites]) await expect(action(app, name), name).toHaveCount(0);
  await expect(app.locator('.ant-table input[type="checkbox"]')).toHaveCount(0);
  await expect(app.locator('.location-item button')).toHaveCount(0);
  for (const row of await vueRows(page).all()) {
    await expect(row.getByRole('switch')).toBeDisabled();
    const buttons = row.locator('td').last().locator('button');
    await expect(buttons).toHaveCount(1);
    await expect(buttons).toHaveAttribute('data-action', 'preview');
  }
  for (const name of ['test-port', 'search']) await expect(action(app, name), name).toBeVisible();
}

test('restricted account sees a read-only Vue page', ({ browser }) => inWorkspace(async work => {
  const page = await openAs(work, browser, limited);
  await openVue(page);
  await expectReadOnlyVue(page);
  const { descr, locations } = await sharedRow();
  for (const text of [descr, locations[0].descr]) await expect(vueRow(page, sharedId())).toContainText(text);
}));

test('super admin sees all write controls on the Vue page', ({ browser }) => inWorkspace(async work => {
  const page = await openSuper(work, browser);
  await openVue(page);
  const app = page.locator('#app');
  const row = vueRow(page, sharedId());
  await expect(row).toBeVisible();
  for (const name of [...vueToolbarWrites, 'test-port', 'search']) await expect(action(app, name), name).toBeVisible();
  for (const name of [...vueRowWrites, 'preview']) await expect(action(row, name), name).toBeVisible();
  for (const key of ['commonStr.up', 'commonStr.down']) {
    await expect(row.getByRole('button', { name: label(messages[key]) }), key).toBeVisible();
  }
  await expect(app.locator('.ant-table thead input[type="checkbox"]')).toHaveCount(1);
  await expect(row.locator('input[type="checkbox"]')).toHaveCount(1);
  await expect(row.locator('.location-item button')).toHaveCount(1);
  await expect(row.getByRole('switch')).toBeEnabled();
  await expect(app.getByText(messages['spaStr.readOnly'], { exact: true })).toHaveCount(0);
}));

test('restricted account sees notPermission in the path picker', ({ browser }) => inWorkspace(async work => {
  const page = await openAs(work, browser, limited);
  await page.goto('/adminPage/log');
  await page.locator('#app').getByRole('button', { name: label(messages['logStr.add']) }).click();
  await page.locator('#log-path + button').click();
  const notice = key => page.locator('.ant-message-notice').filter({ hasText: messages[key] });
  await expect(notice('loginStr.notPermission')).toBeVisible();
  // 訊息幾秒後會自己消失，只查當下，不重試
  expect(await notice('commonStr.errorInfo').count()).toBe(0);
  // 樹元件自己固定有一個隱藏的量測節點（ant-tree-treenode），所以數節點內容
  await expect(page.locator('.ant-tree-node-content-wrapper')).toHaveCount(0);
}));

test('remote mode stays read only for a restricted hub account', ({ browser }) => inWorkspace(async work => {
  const page = await openRemoteLimited(work, browser);
  const superAdmin = async path => (await ok(await page.request.get(path))).superAdmin;
  expect(await superAdmin(`${SERVER}/pageData`), '節點旗標').toBe(true);
  expect(await superAdmin(LOCAL_ROLE), '本機旗標').toBe(false);

  await test.step('Vue 頁', async () => {
    await openVue(page);
    await expectReadOnlyVue(page);
  });
}));
