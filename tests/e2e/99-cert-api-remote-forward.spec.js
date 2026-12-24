// E-726：憑證 API 的失敗回應（B3）與遠端轉發原樣帶回節點的回應（B5）。
// 第二個服務（節點）由本檔在同一個容器自己啟動，埠 18089、自己的資料夾；啟停只歸檔案層級的 hook。
// 不用 mode: 'serial'：一則失敗後 Playwright 換新 worker、重跑檔案層級的 beforeAll，後面各則照跑。
// 測試不連外網：節點用 -Djdk.net.hosts.file 把 ACME-DNS 的主機名指到本機（80 埠沒有人聽）。
const { test, expect, request } = require('@playwright/test');
const { spawn } = require('child_process');
const { once } = require('events');
const { randomBytes } = require('crypto');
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

const NODE_PORT = 18089;
const NODE_BASE = 'http://127.0.0.1:' + NODE_PORT;
const NODE_DATA_DIR = path.join(__dirname, 'test-data', 'e726-node');
const NODE_DESCR = 'e726-node'; // Task 2 的 remote forwarding 用來登記節點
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
