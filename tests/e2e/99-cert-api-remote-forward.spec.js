// E-726：憑證 API 的失敗回應（B3）與遠端轉發原樣帶回節點的回應（B5）。
// 第二個服務（節點）由本檔在同一個容器自己啟動，埠 18089、自己的資料夾；啟停只歸檔案層級的 hook。
// 不用 mode: 'serial'：一則失敗後 Playwright 換新 worker、重跑檔案層級的 beforeAll，後面各則照跑。
// 測試不連外網：節點用 -Djdk.net.hosts.file 把 ACME-DNS 的主機名指到本機（80 埠沒有人聽）。
const { test, expect, request } = require('@playwright/test');
const { spawn } = require('child_process');
const { once } = require('events');
const { randomBytes, createHash } = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const {
  PROJECT_ROOT, JAR_PATH, BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA,
  login, loginAs, csrfPost, apiPost, adminIdByName,
} = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');
const { copyPemPair } = require('./fixtures/e553-pem');
const { untraced } = require('./fixtures/untraced');
const zlib = require('zlib');

const NODE_PORT = 18089;
const NODE_BASE = 'http://127.0.0.1:' + NODE_PORT;
const NODE_DATA_DIR = path.join(__dirname, 'test-data', 'e726-node');
const NODE_DESCR = 'e726-node'; // remote forwarding 用來登記節點
const NODE_ONLY_DOMAIN = 'e726-node-only.example.com'; // 只在節點上才有的手動憑證
const EVIDENCE_DIR = path.join(__dirname, 'test-data', 'e726-evidence');
const ACME_DNS_HOST = 'auth.nginxwebui.cn';

let nodeProc = null;
let nodeLog = '';
let workerIndex = '?';

function nodeEvent(text) {
  console.log(`[e726-node] ${text} worker=${workerIndex}`);
}

/** 連到 127.0.0.1:<port>：有人在聽回 { listening: true }；連不上回 { listening: false, code, message }。 */
function probePort(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.setTimeout(3000);
    socket.once('connect', () => { socket.destroy(); resolve({ listening: true }); });
    socket.once('timeout', () => { socket.destroy(); resolve({ listening: false, code: 'TIMEOUT', message: 'connect timeout' }); });
    socket.once('error', (e) => resolve({ listening: false, code: e.code, message: e.message }));
  });
}

function nodeRunning() {
  return !!(nodeProc && nodeProc.pid && nodeProc.exitCode === null && !nodeProc.signalCode);
}

function waitForNode(timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    let done = false;
    const fail = (e) => { if (!done) { done = true; reject(e); } };
    nodeProc.once('exit', (code, signal) =>
      fail(new Error(`e726 node exited before responding (code=${code} signal=${signal})\n${nodeLog.slice(-2000)}`)));
    const check = () => {
      if (done) return;
      if (Date.now() - start > timeoutMs) return fail(new Error(`e726 node not ready within ${timeoutMs}ms`));
      const req = http.get(NODE_BASE, (res) => {
        res.resume();
        if (!done) { done = true; resolve(); }
      });
      req.on('error', () => setTimeout(check, 1000));
      req.end();
    };
    setTimeout(check, 3000);
  });
}

async function startNode({ fresh }) {
  const probe = await probePort(NODE_PORT);
  if (probe.listening) {
    // 不去停不是自己啟動的行程
    throw new Error(`port ${NODE_PORT} is already in use; refusing to start the e726 node`);
  }
  if (fresh) {
    fs.rmSync(NODE_DATA_DIR, { recursive: true, force: true, maxRetries: 5 });
    fs.mkdirSync(NODE_DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(NODE_DATA_DIR, 'hosts'),
      `127.0.0.1 localhost ${ACME_DNS_HOST} ${os.hostname()}\n`);
  }
  nodeEvent(`start fresh=${fresh}`);
  nodeLog = '';
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  nodeProc = spawn(java, [
    '-Djdk.net.hosts.file=' + path.join(NODE_DATA_DIR, 'hosts'),
    '-jar', '-Dfile.encoding=UTF-8', JAR_PATH,
    '--server.port=' + NODE_PORT, '--project.home=' + NODE_DATA_DIR + '/',
    '--init.admin=' + TEST_ADMIN, '--init.pass=' + TEST_PASS, '--project.testCaptcha=' + TEST_CAPTCHA,
    '--project.skipSeedFetch=true', '--project.skipGeoipFetch=true', '--project.skipAsnMetaSync=true', '--project.skipKillSelf=true',
  ], { cwd: PROJECT_ROOT, env: { ...process.env } });
  for (const stream of [nodeProc.stdout, nodeProc.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { nodeLog = (nodeLog + chunk).slice(-20000); });
  }
  await waitForNode();
}

/** 照 86-geoip-unreadable 的 stopServer：已結束就直接返回，不再等 exit；重複呼叫是安全的。 */
async function stopNode() {
  if (!nodeRunning()) {
    nodeEvent('already stopped');
    return;
  }
  const exited = once(nodeProc, 'exit');
  const timer = setTimeout(() => nodeProc.kill('SIGKILL'), 10000);
  try {
    nodeProc.kill();
    await exited;
  } finally {
    clearTimeout(timer);
  }
  nodeEvent('stop');
}

/** 節點還在跑就什麼都不做；已經結束才沿用原資料夾重啟。 */
async function ensureNode() {
  if (nodeRunning()) return;
  await startNode({ fresh: false });
}

/** 用 node:sqlite 讀節點自己的 sqlite.db，回報 setting 有沒有 fulldomain、值是什麼。 */
function fulldomainRow() {
  const db = new DatabaseSync(path.join(NODE_DATA_DIR, 'sqlite.db'), { timeout: 5000 });
  try {
    const row = db.prepare("SELECT value FROM setting WHERE key = 'fulldomain'").get();
    return row ? { present: true, value: row.value } : { present: false, value: null };
  } finally {
    db.close();
  }
}

function withNodeDb(fn) {
  const db = new DatabaseSync(path.join(NODE_DATA_DIR, 'sqlite.db'), { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 每拿到一個值就先放進 row 再斷言；finally 一定把 row 寫成證據檔，原本的錯誤照常丟出。 */
async function evidence(name, run) {
  const row = { name };
  try {
    await run(row);
    row.result = 'passed';
  } catch (e) {
    row.result = 'failed';
    row.error = String(e && e.message ? e.message : e).slice(0, 4000);
    throw e;
  } finally {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(path.join(EVIDENCE_DIR, name + '.json'), JSON.stringify(row, null, 2) + '\n');
  }
}

/** 對 /api/cert/getTxtValue 送表單，記下送到的完整網址、參數名稱、狀態、content-type 與回應本體。 */
async function postTxtValue(api, form, row) {
  const response = await api.post('/api/cert/getTxtValue', { form });
  row.url = response.url();
  row.method = 'POST';
  row.paramNames = Object.keys(form);
  row.status = response.status();
  row.contentType = response.headers()['content-type'] ?? null;
  const text = await response.text();
  row.body = text;
  return { response, json: JSON.parse(text) };
}

async function messagesOf(ctx) {
  const json = await (await ctx.get('/adminPage/i18n')).json();
  return json.obj.messages;
}

/**
 * 在節點上準備一個這一則專用的超管 API 帳號：節點登入、建帳、取 token、讀 i18n 全用 NODE_BASE。
 * 回傳 { api, page, messages, close }；close() 在該則的 finally 呼叫，收尾錯誤只印出來。
 */
async function prepareNodeApi(browser) {
  const context = await browser.newContext({ baseURL: NODE_BASE });
  let api = null;
  let adminId = null;
  const close = async () => {
    try {
      if (adminId && nodeRunning()) {
        const res = await csrfPost(page, '/adminPage/admin/del', { form: { id: adminId } });
        if (!res.ok()) console.log(`[e726] cleanup admin del status=${res.status()}`);
      }
    } catch (e) {
      console.log(`[e726] cleanup admin del failed: ${e.message}`);
    }
    try {
      if (api) await api.dispose();
    } catch (e) {
      console.log(`[e726] cleanup api dispose failed: ${e.message}`);
    }
    try {
      await context.close();
    } catch (e) {
      console.log(`[e726] cleanup context close failed: ${e.message}`);
    }
  };
  const page = await context.newPage();
  try {
    await login(page);
    const name = 'e726-node-api-' + randomBytes(4).toString('hex');
    const pass = 'E726-' + randomBytes(12).toString('hex');
    const added = await (await csrfPost(page, '/adminPage/admin/addOver', { form: { name, api: 'true', type: '0' } })).json();
    expect(added.success, 'node admin addOver').toBe(true);
    adminId = await adminIdByName(page, name);
    expect(adminId).toBeTruthy();
    const changed = await (await csrfPost(page, '/adminPage/admin/changePassOver', { form: { id: adminId, pass, auth: 'false' } })).json();
    expect(changed.success, 'node admin changePassOver').toBe(true);
    const anonymous = await request.newContext({ baseURL: NODE_BASE });
    let token;
    try {
      const got = await (await anonymous.post('/token/getToken', { form: { name, pass } })).json();
      expect(got.success, 'node getToken').toBe(true);
      token = got.obj.token;
    } finally {
      await anonymous.dispose();
    }
    api = await request.newContext({ baseURL: NODE_BASE, extraHTTPHeaders: { token } });
    const messages = await messagesOf(page.request);
    return { api, page, messages, close };
  } catch (e) {
    await close();
    throw e;
  }
}

/** 用節點的 page 建一筆 type=0（ACME DNS）的憑證，回傳 id。 */
async function addAcmeCert(page, domain) {
  const result = await (await csrfPost(page, '/adminPage/cert/addOver', {
    form: { type: '0', dnsType: 'ali', domain },
  })).json();
  expect(result.success, 'node cert addOver: ' + result.msg).toBe(true);
  return result.obj.id;
}

test.beforeAll(async ({}, testInfo) => {
  test.setTimeout(180000);
  workerIndex = testInfo.workerIndex;
  await startNode({ fresh: true });
});

test.afterAll(async () => {
  try {
    await stopNode();
  } finally {
    fs.rmSync(NODE_DATA_DIR, { recursive: true, force: true, maxRetries: 5 });
    nodeEvent('clean');
  }
});

test.describe('api getTxtValue', () => {
  const ROOT_API_NAME = 'e726-api-root';
  let hubAdminId = null;
  let hubRoot = null;

  test.afterAll(async () => {
    // 只動主控端；換 worker 之後這個 worker 沒有建過帳號，就直接返回
    if (!hubRoot) return;
    try {
      if (hubAdminId) await apiPost(hubRoot, '/adminPage/admin/del', { form: { id: hubAdminId } });
    } finally {
      await hubRoot.dispose();
      hubRoot = null;
      hubAdminId = null;
    }
  });

  test('api getTxtValue reports a missing certificate as failure', async () => {
    await evidence('b3-1', async (row) => {
      hubRoot = await loginAs(TEST_ADMIN, TEST_PASS);
      expect(hubRoot).not.toBeNull();
      const pass = 'E726-' + randomBytes(12).toString('hex');
      const added = await (await apiPost(hubRoot, '/adminPage/admin/addOver', { form: { name: ROOT_API_NAME, api: 'true', type: '0' } })).json();
      expect(added.success, JSON.stringify(added)).toBe(true);
      hubAdminId = await adminIdByName(hubRoot, ROOT_API_NAME);
      expect(hubAdminId).toBeTruthy();
      const changed = await (await apiPost(hubRoot, '/adminPage/admin/changePassOver', { form: { id: hubAdminId, pass, auth: 'false' } })).json();
      expect(changed.success).toBe(true);
      const messages = await messagesOf(hubRoot);
      const anonymous = await request.newContext({ baseURL: BASE_URL });
      let token;
      try {
        const got = await (await anonymous.post('/token/getToken', { form: { name: ROOT_API_NAME, pass } })).json();
        expect(got.success).toBe(true);
        token = got.obj.token;
      } finally {
        await anonymous.dispose();
      }
      const api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token } });
      try {
        row.service = 'hub';
        const { json } = await postTxtValue(api, { certId: 'no-such-cert' }, row);
        expect(row.url.startsWith(BASE_URL + '/')).toBe(true);
        expect(row.status).toBe(200);
        expect(json.success).toBe(false);
        expect(json.msg).toBe(messages['commonStr.errorInfo']);
        expect(json.obj?.success).toBeUndefined();
      } finally {
        await api.dispose();
      }
    });
  });

  test('api getTxtValue reports a failed registration as failure', async ({ browser }) => {
    const node = await prepareNodeApi(browser);
    try {
      await evidence('b3-2', async (row) => {
        row.service = 'node';
        const id = await addAcmeCert(node.page, 'b3-reg.example.com');
        row.fulldomainBefore = fulldomainRow();
        expect(row.fulldomainBefore.present).toBe(false);
        row.port80 = await probePort(80);
        expect(row.port80.listening, 'something listens on 127.0.0.1:80; refusing to send').toBe(false);
        const { json } = await postTxtValue(node.api, { certId: id }, row);
        row.fulldomainAfter = fulldomainRow();
        expect(row.url.startsWith(NODE_BASE + '/')).toBe(true);
        expect(row.status).toBe(200);
        expect(json.success).toBe(false);
        expect(json.msg).toBe(node.messages['certStr.error7']);
        expect(json.obj?.success).toBeUndefined();
        expect(row.fulldomainAfter.present).toBe(false);
      });
    } finally {
      await node.close();
    }
  });

  test('api getTxtValue keeps the success response', async ({ browser }) => {
    const node = await prepareNodeApi(browser);
    const settingId = 'e726fd' + randomBytes(6).toString('hex');
    try {
      await evidence('b3-3', async (row) => {
        row.service = 'node';
        const id = await addAcmeCert(node.page, 'a.example.com');
        withNodeDb((db) => db.prepare('INSERT INTO setting (id, key, value) VALUES (?, ?, ?)').run(settingId, 'fulldomain', 'f.auth'));
        row.fulldomainBefore = fulldomainRow();
        expect(row.fulldomainBefore).toEqual({ present: true, value: 'f.auth' });
        const { json } = await postTxtValue(node.api, { certId: id }, row);
        row.fulldomainAfter = fulldomainRow();
        expect(row.url.startsWith(NODE_BASE + '/')).toBe(true);
        expect(row.status).toBe(200);
        expect(json.success).toBe(true);
        expect(json.obj.success).toBe(true);
        expect(json.obj.obj).toHaveLength(1);
        expect(json.obj.obj[0]).toMatchObject({ type: 'CNAME', domain: '_acme-challenge.a.example.com', value: 'f.auth' });
      });
    } finally {
      try {
        if (fs.existsSync(path.join(NODE_DATA_DIR, 'sqlite.db'))) {
          withNodeDb((db) => db.prepare('DELETE FROM setting WHERE id = ?').run(settingId));
        }
      } catch (e) {
        console.log(`[e726] cleanup fulldomain failed: ${e.message}`);
      }
      await node.close();
    }
  });
});

// ───────────── B5：轉發原樣帶回節點的回應內容與錯誤狀態碼 ─────────────

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const summary = (buf) => ({ length: buf.length, sha256: sha256(buf) });
const hex = (buf) => Buffer.from(buf).toString('hex');

/**
 * 不經主控端、直接向節點送 POST：不帶任何 cookie，redirect: 'manual'。
 * 回傳狀態、content-type、內容位元組，以及這次請求的方法、位址與參數名稱（creditKey 的值不寫進證據）。
 */
async function direct(urlPath, { form = {}, file } = {}) {
  let body;
  if (file) {
    body = new FormData();
    for (const [name, value] of Object.entries(form)) body.set(name, value);
    body.set('file', new Blob([file.buffer], { type: file.mimeType }), file.name);
  } else {
    body = new URLSearchParams(form);
  }
  const response = await fetch(NODE_BASE + urlPath, { method: 'POST', body, redirect: 'manual' });
  const bytes = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    bytes,
    request: { method: 'POST', url: NODE_BASE + urlPath, paramNames: [...Object.keys(form), ...(file ? ['file'] : [])] },
  };
}

/** B5-3 用：以 node:http 送一次請求，回傳狀態、原始的 content-length／transfer-encoding 與實際收到的位元組（分塊已解開）。 */
function rawRequest(url, { method = 'GET', form, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = form ? Buffer.from(new URLSearchParams(form).toString()) : null;
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (payload) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      headers['content-length'] = String(payload.length);
    }
    const req = http.request(target, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        method,
        url: target.origin + target.pathname,
        paramNames: [...(form ? Object.keys(form) : []), ...target.searchParams.keys()],
        status: res.statusCode,
        contentLength: res.headers['content-length'] ?? '沒有這個標頭',
        transferEncoding: res.headers['transfer-encoding'] ?? '沒有這個標頭',
        bytes: Buffer.concat(chunks),
      }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * 讀 zip 的結尾記錄與中央目錄：total 是結尾記錄裡的原始項目數，entries 是照順序的 [{ name, bytes }]
 * （不用物件，同名項目才不會互相蓋掉；內容保留成 Buffer）。
 */
function zipEntries(bytes) {
  const end = bytes.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('not a zip (length ' + bytes.length + ')');
  const total = bytes.readUInt16LE(end + 10);
  const entries = [];
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < total; i++) {
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    const local = bytes.readUInt32LE(at + 42);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + bytes.readUInt32LE(at + 20));
    entries.push({ name, bytes: Buffer.from(bytes.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(data) : data) });
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return { total, entries };
}

/** Content-Type 的媒體類型：取第一個 `;` 之前、去掉前後空白（不改大小寫）；沒有標頭回 null。斷言只比這一段的全等，不用子字串比對 */
function mediaType(contentType) {
  if (contentType == null) return null;
  return contentType.split(';')[0].trim();
}

/** 解 zip 並把結果記到 row：成功記 unzip:'ok'、total、entries；失敗記 unzip:<錯誤訊息> 並回 null，不丟錯，留給呼叫端斷言 */
function tryZip(bytes, row) {
  try {
    const zip = zipEntries(bytes);
    row.unzip = 'ok';
    row.total = zip.total;
    row.entries = zip.entries.map((e) => ({ name: e.name, ...summary(e.bytes) }));
    return zip;
  } catch (e) {
    row.unzip = e.message;
    return null;
  }
}

/** 項目數剛好 2、名稱不重複、名稱是 r.key 與 r.pem、各項位元組等於來源檔；訊息只有名稱、長度與 SHA-256 */
function expectPair(zip, files) {
  const listing = zip.entries.map((e) => ({ name: e.name, ...summary(e.bytes) }));
  expect(zip.total, 'zip total entries ' + JSON.stringify(listing)).toBe(2);
  expect(zip.entries.length).toBe(2);
  expect(new Set(zip.entries.map((e) => e.name)).size, 'duplicate names').toBe(2);
  expect(zip.entries.map((e) => e.name).sort()).toEqual(['r.key', 'r.pem']);
  for (const entry of zip.entries) {
    const want = files[entry.name];
    expect(entry.bytes.equals(want), `${entry.name} ${JSON.stringify(summary(entry.bytes))} != ${JSON.stringify(summary(want))}`).toBe(true);
  }
  return listing;
}

test.describe('remote forwarding', () => {
  const NODE_FILES = path.join(NODE_DATA_DIR, 'e726-files');
  let nodeContext = null;
  let hubContext = null;
  let hub = null; // 主控端的登入（下面各則的「主控端」都是這一個）
  let nodeCertId = null;
  let nodeRemoteId = null;
  let directKey = null;
  let sourceFiles = null; // { 'r.pem': Buffer, 'r.key': Buffer }
  let detailBeforeSwitch = null; // 切換之前主控端 GET cert/detail 的 obj（對照）

  async function hubJson(response) {
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`not json (status ${response.status()}): ${text.slice(0, 300)}`);
    }
  }

  async function allTable() {
    return (await hubJson(await hub.request.get('/adminPage/remote/allTable'))).data || [];
  }

  async function switchTo(id) {
    const result = await hubJson(await csrfPost(hub, '/adminPage/remote/change', { form: { id } }));
    expect(result.success, 'remote/change ' + JSON.stringify(result)).toBe(true);
    return result;
  }

  async function switchLocal() {
    try {
      await csrfPost(hub, '/adminPage/remote/change', { form: { id: 'local' } });
    } catch (e) {
      console.log(`[e726] switch back to local failed: ${e.message}`);
    }
  }

  /** 節點帳號 TEST_ADMIN 另向節點 getCredit 取的一把 creditKey（照 84 的 creditKeyFor，改對節點送） */
  async function creditKeyOnNode() {
    const anon = await request.newContext({ baseURL: NODE_BASE });
    try {
      await anon.get('/adminPage/login/getRemoteCode');
      const body = await (await anon.post('/adminPage/login/getCredit', {
        form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), auth: '' },
      })).json();
      expect(body.success, 'node getCredit ' + JSON.stringify({ success: body.success, msg: body.msg })).toBe(true);
      return body.obj.creditKey;
    } finally {
      await anon.dispose();
    }
  }

  /** 目標節點核實：三項都成立才算；值寫進 row.target */
  async function expectHubPointsAtNode(row) {
    const target = {};
    row.target = target;
    target.localType = (await hubJson(await hub.request.get('/adminPage/shell/bootstrap'))).obj.node.label;
    const listed = (await allTable()).find((n) => n.id === nodeRemoteId);
    target.registered = listed ? { ip: listed.ip, port: String(listed.port), descr: listed.descr } : null;
    const detail = await hubJson(await hub.request.get('/adminPage/cert/detail', { params: { id: nodeCertId } }));
    target.certDetailDomain = detail.obj ? detail.obj.domain ?? null : null;
    target.certDetailBeforeSwitch = detailBeforeSwitch;
    expect(target.localType).toBe(NODE_DESCR);
    expect(target.registered).toMatchObject({ ip: '127.0.0.1', port: String(NODE_PORT) });
    expect(target.certDetailDomain).toBe(NODE_ONLY_DOMAIN);
    expect(detailBeforeSwitch === null || detailBeforeSwitch.domain === undefined || detailBeforeSwitch.domain === null,
      'hub itself must not have the node-only cert').toBe(true);
  }

  function identity(extra = {}) {
    return {
      kind: '獨立對照',
      directCreditKey: '節點帳號 ' + TEST_ADMIN + ' 另向節點 /adminPage/login/getCredit 取的一把（值不記）',
      hubRegisteredAs: TEST_ADMIN,
      ...extra,
    };
  }

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    // 節點已由檔案層級啟動；這裡只準備 B5 的資料，不重建資料夾、不啟動
    nodeContext = await browser.newContext({ baseURL: NODE_BASE });
    const nodePage = await nodeContext.newPage();
    await login(nodePage);
    const files = copyPemPair(NODE_FILES, 'r.pem', 'r.key');
    sourceFiles = { 'r.pem': fs.readFileSync(files.pem), 'r.key': fs.readFileSync(files.key) };
    const added = await (await csrfPost(nodePage, '/adminPage/cert/addOver', {
      form: { type: '1', domain: NODE_ONLY_DOMAIN, pem: files.pem, key: files.key },
    })).json();
    expect(added.success, 'node manual cert addOver: ' + added.msg).toBe(true);
    nodeCertId = added.obj.id;

    hubContext = await browser.newContext({ baseURL: BASE_URL });
    hub = await hubContext.newPage();
    await login(hub);
    for (const leftover of (await allTable()).filter((n) => n.ip === '127.0.0.1' && String(n.port) === String(NODE_PORT))) {
      await csrfPost(hub, '/adminPage/remote/del', { form: { id: leftover.id } });
    }
    // 驗證碼要先向節點取：節點在測試模式把它設成固定值
    await (await fetch(NODE_BASE + '/adminPage/login/getRemoteCode')).arrayBuffer();
    const registered = await hubJson(await csrfPost(hub, '/adminPage/remote/addOver', {
      form: {
        protocol: 'http', ip: '127.0.0.1', port: String(NODE_PORT), descr: NODE_DESCR,
        name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA, auth: '', monitor: '0',
      },
    }));
    expect(registered.success, 'hub remote/addOver ' + JSON.stringify({ success: registered.success, msg: registered.msg })).toBe(true);
    const listed = (await allTable()).find((n) => n.descr === NODE_DESCR && n.ip === '127.0.0.1');
    expect(listed, 'registered node in allTable').toBeTruthy();
    nodeRemoteId = listed.id;
    const before = await hubJson(await hub.request.get('/adminPage/cert/detail', { params: { id: nodeCertId } }));
    detailBeforeSwitch = before.obj ?? null;
    directKey = await creditKeyOnNode();
  });

  test.afterAll(async () => {
    // 只動主控端（切回與刪登記都不連節點），B5-10 停掉節點之後也做得完；每一步放 finally
    try {
      if (hub) await switchLocal();
    } finally {
      try {
        if (hub && nodeRemoteId) await csrfPost(hub, '/adminPage/remote/del', { form: { id: nodeRemoteId } });
      } catch (e) {
        console.log(`[e726] cleanup remote del failed: ${e.message}`);
      } finally {
        for (const ctx of [hubContext, nodeContext]) {
          try {
            if (ctx) await ctx.close();
          } catch (e) {
            console.log(`[e726] cleanup context close failed: ${e.message}`);
          }
        }
        hub = hubContext = nodeContext = null;
        nodeRemoteId = nodeCertId = directKey = null;
      }
    }
  });

  test('forwarded chinese text is readable in the browser', async () => {
    const text = '憑證已更新，請重新載入';
    const sent = Buffer.from(JSON.stringify({ success: true, msg: text }), 'utf8');
    const stub = await startRemoteStub({ handlers: {
      '/adminPage/server/pageData': (_, res) => {
        res.setHeader('Content-Type', 'application/json;charset=utf-8');
        res.end(sent);
      },
    } });
    const descr = 'e726-stub-' + stub.port;
    let id;
    try {
      await evidence('b5-08-browser', async (row) => {
        row.nodeSent = { status: 200, contentType: 'application/json;charset=utf-8', length: sent.length, hex: hex(sent) };
        const added = await hubJson(await csrfPost(hub, '/adminPage/remote/addOver', {
          form: { protocol: 'http', name: 'stub-user', pass: randomBytes(16).toString('hex'), ip: stub.host, port: String(stub.port), code: TEST_CAPTCHA, descr },
        }));
        expect(added.success, JSON.stringify(added)).toBe(true);
        id = (await allTable()).find((n) => n.descr === descr).id;
        row.change = await switchTo(id);
        await hub.goto('/adminPage/server/pageData');
        row.bodyText = await hub.evaluate(() => document.body.innerText);
        row.characterSet = await hub.evaluate(() => document.characterSet);
        row.xhrResponseText = await hub.evaluate(() => new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', '/adminPage/server/pageData');
          xhr.onload = () => resolve(xhr.responseText);
          xhr.onerror = () => reject(new Error('xhr failed'));
          xhr.send();
        }));
        row.stubCalls = stub.calls.filter((c) => c.path === '/adminPage/server/pageData').length;
        expect(row.bodyText).toContain(text);
        expect(row.characterSet).toBe('UTF-8');
        expect(JSON.parse(row.xhrResponseText).msg).toBe(text);
      });
    } finally {
      try {
        await switchLocal();
        if (id) await csrfPost(hub, '/adminPage/remote/del', { form: { id } });
      } finally {
        await stub.close();
      }
    }
  });

  test('forwarded download returns the node zip', async () => {
    test.setTimeout(180000);
    await ensureNode();
    try {
      await evidence('b5-01-download-zip', async (row) => {
        Object.assign(row, identity({ id: { direct: nodeCertId, hub: nodeCertId, same: true } }));
        row.change = await switchTo(nodeRemoteId);
        await expectHubPointsAtNode(row);

        // 兩邊都先記完（原始標頭、長度、能不能解開），最後才斷言：主控端那一邊即使預期會失敗也有紀錄
        const got = await direct('/adminPage/cert/download', { form: { creditKey: directKey, adminName: TEST_ADMIN, id: nodeCertId } });
        row.direct = { request: got.request, status: got.status, contentType: got.contentType, mediaType: mediaType(got.contentType), length: got.bytes.length };
        const directZip = tryZip(got.bytes, row.direct);

        const viaHub = await untraced(hub.request, '/adminPage/cert/download', { params: { id: nodeCertId } });
        const hubBytes = await viaHub.body();
        row.hub = { request: { method: 'GET', url: BASE_URL + '/adminPage/cert/download', params: ['id'] }, status: viaHub.status(), length: hubBytes.length };
        const hubZip = tryZip(hubBytes, row.hub);

        expect(got.status).toBe(200);
        expect(row.direct.mediaType).toBe('application/octet-stream');
        expect(directZip, 'direct unzip: ' + row.direct.unzip).not.toBeNull();
        expectPair(directZip, sourceFiles);

        expect(viaHub.status()).toBe(200);
        expect(hubZip, 'hub unzip: ' + row.hub.unzip).not.toBeNull();
        expectPair(hubZip, sourceFiles);
        for (const entry of hubZip.entries) {
          const same = directZip.entries.find((e) => e.name === entry.name);
          expect(same && same.bytes.equals(entry.bytes), entry.name + ' differs from the direct download').toBe(true);
        }
      });
    } finally {
      await switchLocal();
    }
  });

  test('forwarded download of a missing id returns the node 404', async () => {
    test.setTimeout(180000);
    await ensureNode();
    try {
      await evidence('b5-03-download-404', async (row) => {
        Object.assign(row, identity({ id: { direct: 'no-such-cert', hub: 'no-such-cert', same: true }, sameKeyForExistingAndMissing: true }));
        row.change = await switchTo(nodeRemoteId);
        await expectHubPointsAtNode(row);

        // 同一個身分先下載有資料的那一筆：證明這把 directKey 進得到下載處理
        const existing = await direct('/adminPage/cert/download', { form: { creditKey: directKey, adminName: TEST_ADMIN, id: nodeCertId } });
        row.existingDirect = { request: existing.request, status: existing.status, contentType: existing.contentType };
        expect(existing.status).toBe(200);
        expectPair(zipEntries(existing.bytes), sourceFiles);

        const nodeSide = await rawRequest(NODE_BASE + '/adminPage/cert/download', {
          method: 'POST', form: { creditKey: directKey, adminName: TEST_ADMIN, id: 'no-such-cert' },
        });
        row.direct = { method: nodeSide.method, url: nodeSide.url, paramNames: nodeSide.paramNames, status: nodeSide.status,
          contentLength: nodeSide.contentLength, transferEncoding: nodeSide.transferEncoding, length: nodeSide.bytes.length, hex: hex(nodeSide.bytes) };

        const { cookies } = await hubContext.storageState();
        const hubSide = await rawRequest(BASE_URL + '/adminPage/cert/download?id=no-such-cert', {
          method: 'GET', cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; '),
        });
        row.hub = { method: hubSide.method, url: hubSide.url, paramNames: hubSide.paramNames, status: hubSide.status,
          contentLength: hubSide.contentLength, transferEncoding: hubSide.transferEncoding, length: hubSide.bytes.length, hex: hex(hubSide.bytes) };

        // 兩邊都記完才斷言；以直連實際收到的為準，不預設是幾個位元組
        expect(nodeSide.status).toBe(404);
        expect(hubSide.status).toBe(404);
        expect(hex(hubSide.bytes)).toBe(hex(nodeSide.bytes));
      });
    } finally {
      await switchLocal();
    }
  });

  test('forwarded upload returns the node success json', async () => {
    test.setTimeout(180000);
    await ensureNode();
    try {
      await evidence('b5-11-upload-ok', async (row) => {
        Object.assign(row, identity());
        row.change = await switchTo(nodeRemoteId);
        await expectHubPointsAtNode(row);

        const got = await direct('/adminPage/main/upload', {
          form: { creditKey: directKey },
          file: { name: 'e726-direct.txt', mimeType: 'text/plain', buffer: Buffer.from('e726 direct upload') },
        });
        const directJson = JSON.parse(got.bytes.toString('utf8'));
        row.direct = { request: got.request, status: got.status, body: directJson };
        expect(got.status).toBe(200);
        expect(directJson.success).toBe(true);
        expect(typeof directJson.obj).toBe('string');

        const response = await csrfPost(hub, '/adminPage/main/upload', {
          multipart: { file: { name: 'e726-hub.txt', mimeType: 'text/plain', buffer: Buffer.from('e726 hub upload') } },
        });
        const hubJsonBody = await hubJson(response);
        // 瀏覽器送給主控端的只有 file；creditKey 由主控端轉發時加上
        row.hub = { request: { method: 'POST', url: BASE_URL + '/adminPage/main/upload', paramNames: ['file'] }, status: response.status(), body: hubJsonBody };
        expect(response.status()).toBe(200);
        expect(hubJsonBody.success).toBe(true);
        expect(Object.keys(hubJsonBody).sort()).toEqual(Object.keys(directJson).sort());
        expect(typeof hubJsonBody.obj).toBe(typeof directJson.obj);
      });
    } finally {
      await switchLocal();
    }
  });

  // 會停掉節點，排最後
  test('unreachable node redirects to noServer', async () => {
    test.setTimeout(180000);
    await ensureNode();
    try {
      await evidence('b5-10-unreachable', async (row) => {
        row.change = await switchTo(nodeRemoteId);
        await expectHubPointsAtNode(row);

        await stopNode();
        row.directConnect = await probePort(NODE_PORT);
        row.node = { status: '無回應', body: '無回應' };
        expect(row.directConnect.listening).toBe(false);

        const response = await hub.request.get('/adminPage/cert/download', { params: { id: nodeCertId }, maxRedirects: 0 });
        row.hub = { status: response.status(), location: response.headers().location ?? null };
        expect(row.hub.location).toContain('/adminPage/login/noServer');
        expect(row.hub.status).toBeGreaterThanOrEqual(300);
        expect(row.hub.status).toBeLessThanOrEqual(399);
      });
    } finally {
      await switchLocal();
    }
  });
});
