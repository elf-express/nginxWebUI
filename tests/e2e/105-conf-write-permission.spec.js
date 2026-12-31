/**
 * E-743：生成設定、備份、http 參數與 AI 修正的寫入／執行限超管（後台、creditKey、API token、批次指令）。
 * 假 nginx（fixtures/e599-count-nginx）每次執行留一行紀錄，被拒的請求必須是 0 行。
 * 每一案都用 measure() 量：前快照 → 清紀錄 → 送請求 → 讀紀錄 → 後快照。
 */
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { isDeepStrictEqual } = require('node:util');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_CAPTCHA, TEST_DATA_DIR, TEST_PASS,
  adminIdByName, apiCsrfHeaders, apiPost, loginAs, newSessionAs,
} = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');
const { startFakeOpenAi } = require('./fixtures/fake-openai');

test.describe.configure({ mode: 'serial' });

const FAKE_EXE = path.join(__dirname, 'fixtures', 'e599-count-nginx', process.platform === 'win32' ? 'nginx.cmd' : 'nginx').replace(/\\/g, '/');
const CALL_LOG = path.join(TEST_DATA_DIR, 'e599-nginx-calls.log');
const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');
const WORK_DIR = `${TEST_DATA_DIR}/e743`;
const MAIN_CONF = `${WORK_DIR}/nginx.conf`;
const OTHER_CONF = `${WORK_DIR}/other.conf`;
const CONF_D = `${WORK_DIR}/conf.d`;
const MAIN_CONTENT = 'events {}\n# e743-A\n';
const PATHS = { nginxPath: MAIN_CONF, nginxExe: FAKE_EXE, nginxDir: WORK_DIR };
const SETTING_KEYS = ['nginxPath', 'nginxExe', 'nginxDir', 'decompose', 'cmdStart', 'cmdStop',
  'ai.baseUrl', 'ai.model', 'ai.apiKey', 'ai.timeoutSeconds'];
const NODE_DESCR = 'e743-node';
const CHECK_PATH = '/adminPage/conf/checkBase';

// root／limited 是後台 session，limitedToken／rootToken 是帶 token 的對外 API context
let root, limited, limitedCtx, limitedToken, rootToken;
let ai, node, nodeId, groupId, limitedAccount;
let messages, lang, savedSettings, initialBackupIds;
let keepId, mapId, newerBackupId;
const adminIds = [];

const encoded = (text) => Buffer.from(text).toString('base64');
const submission = (content, children = []) => JSON.stringify({
  nginxPath: MAIN_CONF,
  nginxContent: encoded(content),
  subContent: children.map((child) => encoded(child.content)),
  subName: children.map((child) => child.name),
});
const denied = () => submission('# e743-denied\n');

// ---- 送請求與看回應 ----

const post = (api, route, form = {}) => apiPost(api, '/adminPage/' + route, { form });

/** 必須成功，回傳 obj */
async function ok(response) {
  expect(response.status(), response.url()).toBe(200);
  const body = await response.json();
  expect(body.success, `${response.url()}: ${body.msg}`).toBe(true);
  return body.obj;
}

/** 沒被擋下時可能回 404 或 HTML；不是 JSON 就留開頭，讓斷言失敗而不是丟解析例外 */
function parseBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { notJson: text.slice(0, 200) };
  }
}

/** 必須是 AppFilter 的無權限回應；check 傳 expect.soft 時失敗不中斷，能一次列出全部漏擋的端點 */
async function refused(response, label = response.url(), check = expect) {
  check(response.status(), label).toBe(200);
  check(parseBody(await response.text()), label).toMatchObject({ success: false, status: '401', msg: messages['loginStr.notPermission'] });
}

const batch = async (api, remoteId, cmd) => (await post(api, 'remote/cmdOver', { remoteId, cmd })).json();
const nodeChecks = () => node.calls.filter((call) => call.method === 'POST' && call.path === CHECK_PATH).length;

// ---- 執行紀錄與快照 ----

/** 假 nginx 被執行的紀錄，一次一行；沒有檔案就是沒被執行 */
const calls = () => (fs.existsSync(CALL_LOG) ? fs.readFileSync(CALL_LOG, 'utf8').split('\n').slice(0, -1) : []);
const testRuns = (lines) => lines.filter((line) => line.split(' ').includes('-t'));

const notRun = (lines) => expect(lines, '假 nginx 不得被執行').toEqual([]);
const ranTest = (lines) => expect(testRuns(lines).length, `至少一行含 -t：${lines.join(' | ')}`).toBeGreaterThan(0);
/** 讀取本身會跑 -V（Linux 上查動態模組），只要求沒有校驗 */
const ranNoTest = (lines) => expect(testRuns(lines), '讀取不得執行校驗').toEqual([]);

/** 讀取與快照也可能執行 nginx，所以順序固定：紀錄在送請求前才清、請求一結束就讀，後快照最後做。 */
async function measure(checkLines, send) {
  const before = await snapshot();
  fs.rmSync(CALL_LOG, { force: true });
  await send();
  checkLines(calls());
  expect(await snapshot()).toEqual(before);
}

function withDb(fn, options = {}) {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000, ...options });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function backupRecords() {
  const records = [];
  for (let curr = 1; ; curr++) {
    const page = await ok(await post(root, 'bak/pageData', { curr, limit: 100 }));
    records.push(...page.records);
    if (records.length >= page.count || page.records.length === 0) {
      expect(records).toHaveLength(page.count);
      expect(new Set(records.map((record) => record.id)).size).toBe(records.length);
      return records;
    }
  }
}

const backupIds = async () => (await backupRecords()).map((record) => record.id).sort();

/** 每份備份的主檔與子檔。bak/content 只回主檔，子檔直接讀 bak_sub 表。 */
async function backups() {
  const children = withDb((db) => db.prepare('SELECT bak_id, name, content FROM bak_sub ORDER BY bak_id, name, content').all(), { readOnly: true });
  const list = [];
  for (const id of await backupIds()) {
    const { time, content } = await ok(await post(root, 'bak/content', { id }));
    const own = children.filter((child) => child.bak_id === id).map(({ name, content: text }) => ({ name, content: text }));
    list.push({ id, time, content, children: own });
  }
  return list;
}

/** http 頁的參數（攤平分組，保留順序）與 map */
async function httpRows() {
  const { groups, maps } = await ok(await post(root, 'http/pageData'));
  return { params: groups.flatMap((group) => group.items.map((item) => ({ group: group.groupName, ...item }))), maps };
}

const httpParam = async (name) => (await httpRows()).params.find((param) => param.name === name);

/** 受測請求可能改到的全部狀態，順序固定，可以直接比相等 */
async function snapshot() {
  const lastCmd = {};
  for (const type of ['cmdStart', 'cmdStop']) lastCmd[type] = (await ok(await post(root, 'conf/getLastCmd', { type }))) ?? null;
  return {
    conf: await ok(await post(root, 'conf/pageData')),
    lastCmd,
    ai: await ok(await post(root, 'admin/getAiSetting')),
    http: await httpRows(),
    backups: await backups(),
    disk: {
      main: fs.readFileSync(MAIN_CONF, 'utf8'),
      children: fs.existsSync(CONF_D)
        ? fs.readdirSync(CONF_D).sort().map((name) => ({ name, content: fs.readFileSync(`${CONF_D}/${name}`, 'utf8') }))
        : [],
    },
  };
}

// ---- 設定原列的保存與還原（寫法同 101） ----

/** 記下 setting 表裡指定鍵的原列（沒有就記 null），供 restoreSettings 還原。 */
function snapshotSettings(keys) {
  return withDb((db) => keys.map((key) => ({
    key,
    row: db.prepare('SELECT id, key, value FROM setting WHERE key = ?').get(key) || null,
  })), { readOnly: true });
}

function restoreSettings(saved) {
  withDb((db) => {
    for (const { key, row } of saved) {
      if (!row) {
        db.prepare('DELETE FROM setting WHERE key = ?').run(key);
      } else if (db.prepare('UPDATE setting SET value = ? WHERE id = ?').run(row.value, row.id).changes === 0) {
        const now = String(Date.now());
        db.prepare('INSERT INTO setting(id,key,value,create_time,update_time) VALUES(?,?,?,?,?)').run(row.id, row.key, row.value, now, now);
      }
    }
  });
}

// ---- 資料準備 ----

/** 建帳號並設定密碼；form 是 admin/addOver 的欄位 */
async function addAccount(form) {
  const pass = fixturePass(form.name);
  await ok(await post(root, 'admin/addOver', form));
  const id = await adminIdByName(root, form.name);
  expect(id).toBeTruthy();
  adminIds.push(id);
  await ok(await post(root, 'admin/changePassOver', { id, pass, auth: 'false' }));
  return { name: form.name, pass };
}

async function tokenContext(account) {
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    const { token } = await ok(await anonymous.post('/token/getToken', { form: account }));
    return await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token } });
  } finally {
    await anonymous.dispose();
  }
}

/** 未登入 context 打 login/getCredit，拿到該帳號自己的 creditKey（同 84） */
async function creditKeyFor({ name, pass }) {
  const twice = (value) => encoded(encoded(value));
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    await anonymous.get('/adminPage/login/getRemoteCode');
    const credit = await ok(await anonymous.post('/adminPage/login/getCredit', {
      form: { name: twice(name), pass: twice(pass), code: twice(TEST_CAPTCHA), auth: '' },
    }));
    return credit.creditKey;
  } finally {
    await anonymous.dispose();
  }
}

/** 群組 own、節點 A（stub）與屬於 own 的受限帳號 */
async function addNodeAndLimited() {
  const rows = async () => (await (await root.get('/adminPage/remote/allTable')).json()).data;
  await ok(await post(root, 'remote/addGroupOver', { name: 'e743-own', parentId: '' }));
  groupId = (await rows()).find((row) => row.type === 1 && row.descr === 'e743-own').id;
  node = await startRemoteStub();
  await ok(await post(root, 'remote/addOver', {
    protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr: NODE_DESCR,
    code: TEST_CAPTCHA, ip: node.host, port: node.port, parentId: groupId,
  }));
  nodeId = (await rows()).find((row) => row.ip === node.host && row.port === node.port).id;
  limitedAccount = await addAccount({ name: 'e743-limited', type: '1', api: 'false', parentId: groupId });
}

async function addBackups() {
  await ok(await post(root, 'conf/replace', { json: submission(MAIN_CONTENT + '# e743-older\n') }));
  await new Promise((resolve) => setTimeout(resolve, 1100)); // Bak.time 的精度為秒
  await ok(await post(root, 'conf/replace', { json: submission(MAIN_CONTENT, [{ name: 'e743.conf', content: '# e743-sub' }]) }));
  const added = (await backupRecords()).filter((record) => !initialBackupIds.includes(record.id));
  expect(added).toHaveLength(2);
  newerBackupId = added.sort((a, b) => (a.time < b.time ? 1 : -1))[0].id;
}

async function addHttpParams() {
  await ok(await post(root, 'http/addOver', { name: 'e743_keep', value: '1' }));
  keepId = (await httpParam('e743_keep')).id;
  expect((await ok(await post(root, 'conf/loadConf'))).conf).toMatch(/^\s*e743_keep 1;$/m);
  mapId = (await ok(await post(root, 'http/saveBlock', { header: 'map $http_upgrade $e743_map', rawContent: '\n    default 0;\n' }))).id;
}

test.beforeAll(async ({ browser }) => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  ({ messages, lang } = await ok(await root.get('/adminPage/i18n')));
  for (const key of ['loginStr.notPermission', 'remoteStr.noPermission', 'remoteStr.cmdInvalid', 'confStr.running', 'confStr.stopped']) {
    expect(messages[key], key).toBeTruthy();
  }
  initialBackupIds = await backupIds();
  savedSettings = snapshotSettings(SETTING_KEYS);

  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.writeFileSync(MAIN_CONF, MAIN_CONTENT);
  fs.writeFileSync(OTHER_CONF, '# e743-other\n');
  expect(await ok(await post(root, 'conf/saveCmd', PATHS))).toEqual(PATHS);
  await addBackups();
  await addHttpParams();

  ai = await startFakeOpenAi();
  await ok(await post(root, 'admin/updateAiSetting', { baseUrl: ai.url, model: 'e2e-model', timeoutSeconds: '30' }));
  expect((await ok(await post(root, 'ai/status'))).configured).toBe(true);

  await addNodeAndLimited();
  limited = await loginAs(limitedAccount.name, limitedAccount.pass);
  expect(limited).not.toBeNull();
  await apiCsrfHeaders(limited); // 先拿到 token：之後的 apiPost 才不會在量測中多開一次首頁
  limitedCtx = await newSessionAs(browser, limitedAccount.name, limitedAccount.pass);
  limitedToken = await tokenContext(await addAccount({ name: 'e743-token', type: '1', api: 'true' }));
  rootToken = await tokenContext(await addAccount({ name: 'e743-root-api', type: '0', api: 'true' }));

  // 非空對照：備份與磁碟的子檔都真的讀得到，前後快照相等才不是兩邊都空
  const { backups: saved, disk } = await snapshot();
  const children = [{ name: 'e743.conf', content: '# e743-sub' }];
  expect(saved.find((backup) => backup.id === newerBackupId).children).toEqual(children);
  expect(disk.children).toEqual(children);
});

test.afterAll(async () => {
  const errors = [];
  /** 每一步各自執行，前一步失敗也不略過後面的 */
  const step = async (run) => {
    try {
      await run();
    } catch (error) {
      errors.push(error);
    }
  };

  await step(async () => {
    const { params, maps } = await httpRows();
    const own = [...params.filter((param) => param.name?.startsWith('e743_')), ...maps.filter((map) => map.header?.includes('$e743_'))];
    const ids = own.map((row) => row.id);
    if (ids.length) await ok(await post(root, 'http/del', { id: ids.join(',') }));
  });
  if (initialBackupIds) {
    await step(async () => {
      for (const id of await backupIds()) {
        if (!initialBackupIds.includes(id)) await step(async () => ok(await post(root, 'bak/del', { id })));
      }
    });
  }
  for (const id of adminIds) await step(async () => ok(await post(root, 'admin/del', { id })));
  if (nodeId) await step(async () => ok(await post(root, 'remote/del', { id: nodeId })));
  if (groupId) await step(async () => ok(await post(root, 'remote/delGroup', { id: groupId })));
  if (savedSettings) {
    await step(() => restoreSettings(savedSettings));
    await step(() => {
      const current = snapshotSettings(SETTING_KEYS);
      // 只列鍵名，不把 ai.apiKey 的值印進報告
      const changed = SETTING_KEYS.filter((_, index) => !isDeepStrictEqual(current[index], savedSettings[index]));
      expect(changed, '沒有還原的設定').toEqual([]);
    });
  }
  if (lang !== undefined) {
    await step(async () => {
      const currentLang = async () => (await ok(await root.get('/adminPage/i18n'))).lang;
      if (await currentLang() !== lang) await ok(await post(root, 'login/changeLang', { lang }));
      expect(await currentLang()).toBe(lang);
    });
  }
  if (initialBackupIds) await step(async () => expect(await backupIds()).toEqual(initialBackupIds));
  await step(() => ai?.close());
  await step(() => node?.close());
  await step(() => fs.rmSync(CALL_LOG, { force: true }));
  await step(() => fs.rmSync(WORK_DIR, { recursive: true, force: true }));
  await step(() => limitedCtx?.close());
  for (const api of [limited, limitedToken, rootToken, root]) await step(() => api?.dispose());

  if (errors.length) throw new AggregateError(errors, 'cleanup failed: ' + errors.map((error) => error.message).join(' | '));
});

// ---- 案例 ----

test('count nginx records a run', async () => {
  await measure(ranTest, async () => ok(await post(root, 'conf/checkBase')));
});

test('limited is refused on all 20 admin endpoints', async () => {
  const { decompose } = await ok(await post(root, 'conf/pageData'));
  const fixConf = { json: denied(), editMode: 'false' };
  const applyFix = { id: keepId, type: 'http', original: 'e743_keep 1', replacement: 'e743_keep 2' };
  const guide = {
    json: JSON.stringify([{ name: 'e743_guide', value: '1', unit: '' }]),
    logStatus: 'false', webSocket: 'false', mimeTypes: 'false',
  };
  // 都是超管送出時會被接受的有效值
  const endpoints = {
    'conf/saveCmd': { nginxPath: OTHER_CONF },
    'conf/replace': { json: denied() },
    'conf/runCmd': { type: 'cmdStart', cmd: 'startNormal' },
    'conf/reload': PATHS,
    'conf/check': { ...PATHS, json: denied() },
    'conf/checkDetail': { ...PATHS, json: denied() },
    'conf/checkBase': {},
    'conf/decompose': { decompose: String(!decompose) },
    'bak/replace': { id: newerBackupId },
    'bak/del': { id: newerBackupId },
    'bak/delAll': {},
    'http/addOver': { name: 'e743_denied', value: '1' },
    'http/del': { id: keepId },
    'http/setOrder': { id: keepId, count: '-1' },
    'http/setEnable': { id: keepId, enable: 'false' },
    'http/addGiudeOver': guide,
    'http/saveEnable': { checkedIds: '' },
    'http/saveBlock': { id: mapId, header: 'map $http_connection $e743_map', rawContent: '\n    default 1;\n' },
    'ai/fixConf': fixConf,
    'ai/applyFix': applyFix,
  };
  expect(Object.keys(endpoints)).toHaveLength(20);

  const aiRequests = ai.state.requests.length;
  await measure(notRun, async () => {
    for (const [route, form] of Object.entries(endpoints)) {
      for (const variant of [route, route.toUpperCase(), route + '/']) await refused(await post(limited, variant, form), variant, expect.soft);
    }
  });
  expect(ai.state.requests).toHaveLength(aiRequests);

  // 對照：最容易送錯的三個端點由 root 用同樣的參數送會成功，前面被拒是因為權限
  expect((await ok(await post(root, 'ai/fixConf', fixConf))).status).toBe('passed');
  await ok(await post(root, 'ai/applyFix', applyFix));
  expect((await httpParam('e743_keep')).value).toBe('2');
  await ok(await post(root, 'http/addOver', { id: keepId, name: 'e743_keep', value: '1' }));
  expect((await httpParam('e743_keep')).value).toBe('1');
  await ok(await post(root, 'http/addGiudeOver', guide));
  const added = await httpParam('e743_guide');
  expect(added.value).toBe('1');
  await ok(await post(root, 'http/del', { id: added.id }));
});

test('limited still reads', async () => {
  const kind = (value) => (value == null ? 'empty' : Array.isArray(value) ? 'array' : typeof value);
  const sameKeys = (mine, theirs, label) => {
    expect([kind(mine), kind(theirs)], label).toEqual(['object', 'object']);
    expect(Object.keys(mine).sort(), label).toEqual(Object.keys(theirs).sort());
  };
  const sameText = (mine, theirs, label) => {
    expect(kind(mine), label).toBe('string');
    expect(mine, label).toBe(theirs);
  };
  const sameKind = (mine, theirs, label) => {
    expect(['array', 'object'], label).toContain(kind(mine));
    expect(kind(mine), label).toBe(kind(theirs));
  };
  // 沒存過時兩者都是空值，也算成功
  const sameValue = (mine, theirs, label) => expect(mine ?? null, label).toEqual(theirs ?? null);

  const get = (route) => (api) => api.get('/adminPage/' + route);
  const send = (route, form) => (api) => post(api, route, form);
  const reads = [
    ['conf/pageData', get('conf/pageData'), sameKeys],
    ['http/pageData', get('http/pageData'), sameKeys],
    ['bak/pageData', get('bak/pageData?curr=1&limit=10'), sameKeys],
    ['conf/loadConf', send('conf/loadConf'), sameKeys],
    ['conf/loadOrg', send('conf/loadOrg', { nginxPath: MAIN_CONF }), sameKeys],
    ['bak/content', send('bak/content', { id: newerBackupId }), sameKeys],
    ['bak/getCompare', send('bak/getCompare', { id: newerBackupId }), sameKeys],
    ['http/detail', send('http/detail', { id: keepId }), sameKeys],
    ['http/mapDetail', send('http/mapDetail', { id: mapId }), sameKeys],
    ['http/parseBlock', send('http/parseBlock', { text: 'map $http_upgrade $e743_parsed {\n    default 0;\n}' }), sameKeys],
    ['ai/status', send('ai/status'), sameKeys],
    ['conf/nginxStatus', send('conf/nginxStatus'), sameText],
    ['conf/testConnectivity', send('conf/testConnectivity'), sameKind],
    ['conf/getLastCmd', send('conf/getLastCmd', { type: 'cmdStart' }), sameValue],
  ];

  await measure(ranNoTest, async () => {
    for (const url of ['/adminPage/http', '/adminPage/conf']) {
      const response = await limited.get(url);
      expect(response.status(), url).toBe(200);
      expect(response.url(), '沒有被轉到登入頁').toBe(BASE_URL + url);
      expect(response.headers()['content-type'], url).toContain('text/html');
      expect(await response.text(), url).toMatch(/<html/i);
    }
    for (const [label, read, compare] of reads) compare(await ok(await read(limited)), await ok(await read(root)), label);

    // readContent 回的是文字，不是 JsonResult
    const [mine, theirs] = [await get('remote/readContent')(limited), await get('remote/readContent')(root)];
    expect([mine.status(), theirs.status()]).toEqual([200, 200]);
    expect(await mine.text()).toBe(MAIN_CONTENT);
    expect(await theirs.text()).toBe(MAIN_CONTENT);
  });
});

test('limited api token cannot write', async () => {
  const call = (api, route, form = {}) => api.post('/api/' + route, { form });
  const writes = {
    'nginx/replace': {},
    'nginx/check': {},
    'nginx/reload': {},
    'nginx/runNginxCmd': { cmd: 'startNormal' },
    'basic/insertOrUpdateHttp': { name: 'e743_denied', value: '1' },
    'basic/delHttp': { id: keepId },
  };
  await measure(notRun, async () => {
    for (const [route, form] of Object.entries(writes)) await refused(await call(limitedToken, route, form), route);
  });

  const names = (list) => list.map((http) => http.name);
  expect(names(await ok(await call(limitedToken, 'basic/getHttp')))).toContain('e743_keep');

  const runs = calls().length;
  const commands = {};
  for (const route of ['nginx/getNginxStartCmd', 'nginx/getNginxStopCmd']) {
    commands[route] = await ok(await call(limitedToken, route));
    expect(commands[route].length, route).toBeGreaterThan(0);
    for (const command of commands[route]) expect(typeof command, route).toBe('string');
    expect(await ok(await call(rootToken, route)), route).toEqual(commands[route]);
  }
  expect(commands['nginx/getNginxStartCmd'][0]).toBe(`${FAKE_EXE} -c ${MAIN_CONF} -p ${WORK_DIR}`);
  expect(commands['nginx/getNginxStopCmd'][0]).toContain('-s stop');
  expect(commands['nginx/getNginxStopCmd'][0]).toContain(`-p ${WORK_DIR}`);
  expect(calls()).toHaveLength(runs);

  const added = await ok(await call(rootToken, 'basic/insertOrUpdateHttp', { name: 'e743_api', value: '1' }));
  expect(names(await ok(await call(rootToken, 'basic/getHttp')))).toContain('e743_api');
  await ok(await call(rootToken, 'basic/delHttp', { id: added.id }));
  expect(names(await ok(await call(rootToken, 'basic/getHttp')))).not.toContain('e743_api');
});

test('limited api token reads nginx status', async () => {
  const MASTER = 'nginx: master process';
  const processes = () => execFileSync('ps', ['-ef'], { encoding: 'utf8' });
  const status = async (api) => {
    const response = await api.post('/api/nginx/nginxStatus');
    expect(response.status()).toBe(200);
    return response.json();
  };

  await measure(notRun, async () => {
    // NginxUtils.isRun 看 ps -ef 的程序名稱，用改名的 node 程序代替運行中的 nginx
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { argv0: `${MASTER} e743`, stdio: 'ignore' });
    await once(child, 'spawn');
    const exited = once(child, 'exit');
    try {
      await expect.poll(processes, 'ps -ef 要看得到假的 nginx 程序').toContain(`${MASTER} e743`);
      for (const api of [limitedToken, rootToken]) {
        expect(await status(api)).toMatchObject({ success: true, obj: messages['confStr.running'] });
      }
    } finally {
      child.kill();
      await exited;
    }

    const left = processes();
    expect(left).not.toContain(MASTER);
    expect(left).not.toContain('nginx: worker process');
    const [mine, theirs] = [await status(limitedToken), await status(rootToken)];
    expect([mine.success, mine.status, mine.msg]).toEqual([theirs.success, theirs.status, theirs.msg]);
    expect(mine.success).toBe(false);
    expect(mine.msg).toBe(messages['confStr.stopped']);
    expect(mine.msg).not.toBe(messages['loginStr.notPermission']);
  });
});

test('limited in remote mode is refused before forwarding', async () => {
  await ok(await post(limited, 'remote/change', { id: nodeId }));
  try {
    await measure(notRun, async () => refused(await post(limited, 'conf/replace', { json: denied() })));
    expect(node.calls.map((call) => call.path)).not.toContain('/adminPage/conf/replace');
  } finally {
    await ok(await post(limited, 'remote/change', { id: 'local' }));
  }
});

test('limited credit key is refused on the node', async () => {
  const limitedKey = await creditKeyFor(limitedAccount);
  const rootKey = await creditKeyFor({ name: TEST_ADMIN, pass: TEST_PASS });
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  const check = (creditKey) => anonymous.post(CHECK_PATH, { form: { creditKey } });
  try {
    await measure(notRun, async () => refused(await check(limitedKey)));
    await measure(ranTest, async () => ok(await check(rootKey)));
  } finally {
    await anonymous.dispose();
  }
});

test('limited batch command with local is refused', async () => {
  const checks = nodeChecks();
  await measure(notRun, async () => {
    expect(await batch(limited, `${nodeId},local`, 'check')).toMatchObject({ success: false, msg: messages['remoteStr.noPermission'] });
  });
  expect(nodeChecks()).toBe(checks);
});

test('limited batch command on own node still runs', async () => {
  const checks = nodeChecks();
  await measure(notRun, async () => {
    expect(await batch(limited, nodeId, 'check')).toMatchObject({ success: true });
  });
  expect(nodeChecks()).toBe(checks + 1);
});

test('limited local update is still invalid', async () => {
  await measure(notRun, async () => {
    expect(await batch(limited, 'local', 'update')).toMatchObject({ success: false, msg: messages['remoteStr.cmdInvalid'] });
  });
});

test('root batch command with local unchanged', async () => {
  const checks = nodeChecks();
  await measure(ranTest, async () => {
    expect(await batch(root, `${nodeId},local`, 'check')).toMatchObject({ success: true });
  });
  expect(nodeChecks()).toBe(checks + 1);
});

test('limited batch dialog shows the refusal', async () => {
  const page = await limitedCtx.newPage();
  // 外框載入時會查 nginx 版本與模組（執行 -v、-V），等它回來才開始量
  const shellReady = page.waitForResponse('**/adminPage/monitor/nginxInfo');
  await page.goto('/adminPage/remote');
  await shellReady;

  await page.locator('.spa-toolbar [data-action="cmd"]').click();
  const modal = page.locator('.ant-modal-content:visible').filter({ has: page.locator('#cmd-servers') });
  // 點選擇框的左上角：點中央可能按到已選標籤的移除鈕（同 74）
  await modal.locator('.ant-select:has(#cmd-servers) .ant-select-selector').click({ position: { x: 4, y: 4 } });
  const dropdown = page.locator('.ant-select-dropdown:visible');
  for (const label of [NODE_DESCR, messages['remoteStr.local']]) {
    await dropdown.locator('.ant-select-tree-treenode').filter({ hasText: label }).locator('.ant-select-tree-checkbox').click();
  }
  await modal.locator('.ant-modal-title').click();
  await expect(dropdown).toHaveCount(0);
  await modal.locator('.ant-select:has(#cmd-select)').click();
  await dropdown.getByText(messages['remoteStr.check'], { exact: true }).click();
  await expect(dropdown).toHaveCount(0);

  const checks = nodeChecks();
  let cmdOvers = 0;
  page.on('request', (req) => { if (new URL(req.url()).pathname === '/adminPage/remote/cmdOver') cmdOvers++; });
  await measure(notRun, async () => {
    const sent = page.waitForRequest('**/adminPage/remote/cmdOver');
    await modal.locator('.ant-modal-footer .ant-btn-primary').click();
    const form = new URLSearchParams((await sent).postData());
    expect(form.getAll('remoteId').sort()).toEqual([nodeId, 'local'].sort());
    expect(form.get('cmd')).toBe('check');
    const result = page.locator('.ant-modal-content:visible .cmd-result');
    await expect(result).toHaveText(messages['remoteStr.resultRejected'].replace('{0}', messages['remoteStr.noPermission']));
    await expect(result).toHaveAttribute('role', 'alert');
    expect(cmdOvers).toBe(1);
    await expect(page.locator('.command-output')).toHaveCount(0);
  });
  expect(nodeChecks()).toBe(checks);
});
