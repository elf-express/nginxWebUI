const { test, expect } = require('@playwright/test');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { once } = require('events');
const fs = require('fs');
const http = require('http');
const { BlockList } = require('net');
const path = require('path');
const { PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, apiPost } = require('./helpers');

// WAF 事件頁一次封鎖或放行多個 IP 與網段的後端（E-940）：targets/preview 與 targets/apply。
// 本檔另起一個 server（18145）與假 LAPI；解析與判準的細節由 JUnit（CrowdSecTargetServiceTest）驗證。
// 放行網段（E-954）：只刪本機名單裡段內的 IP 封鎖；經節點放行網段會失敗。

const PORT = 18145;
const BASE = `http://localhost:${PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下
const DATA_DIR = path.join(__dirname, 'test-data', 'waf-ip-actions').replace(/\\/g, '/');
const MACHINE_ID = 'nginxwebui';
// 每次執行隨機產生
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const IP = '198.51.100.24';
const RANGE = '203.0.113.0/28';

// ---------- 假 LAPI ----------

/** 決定的值（IPv4 位址或網段）是否涵蓋這個 IP */
function coversIp(value, ip) {
  const [address, prefix = '32'] = value.split('/');
  const list = new BlockList();
  list.addSubnet(address, Number(prefix));
  return list.check(ip);
}

/**
 * decisions、deleteStatus 由測試設定；requests 依到達順序記下每則請求。
 * server 的排程（WAF 事件同步、舊 whitelist 清理）也會打進來，斷言用 sent() 只看相關的 method 與 path。
 */
async function startFakeLapi() {
  const tokens = new Set();
  const lapi = {
    decisions: [],
    deleteStatus: 200,
    requests: [],
    reset() {
      Object.assign(lapi, { decisions: [], deleteStatus: 200, requests: [] });
    },
    sent: (method, pattern) => lapi.requests.filter((r) => r.method === method && pattern.test(r.path)),
  };

  const handle = (req, url, body, send) => {
    if (url.pathname === '/v1/watchers/login') {
      if (body?.machine_id !== MACHINE_ID || body.password !== MACHINE_PASSWORD) {
        return send(401, { code: 401, message: 'incorrect Username or Password' });
      }
      const token = crypto.randomBytes(8).toString('hex');
      tokens.add(token);
      return send(200, { code: 200, expire: '2099-01-01T00:00:00Z', token });
    }
    // 讀決定用 bouncer 金鑰，其他都要登入取得的 token
    if (req.method === 'GET' && url.pathname === '/v1/decisions') {
      if (req.headers['x-api-key'] !== BOUNCER_KEY) {
        return send(403, { message: 'access forbidden' });
      }
      const type = url.searchParams.get('type');
      const ip = url.searchParams.get('ip');
      const origins = url.searchParams.get('origins')?.split(',');
      const found = lapi.decisions.filter((d) => (!type || d.type === type) && (!ip || coversIp(d.value, ip))
        && (!origins || origins.includes(d.origin)));
      // 沒有決定時真的 LAPI 回 null
      return send(200, found.length ? found : null);
    }
    if (!tokens.has(String(req.headers.authorization || '').replace(/^Bearer /, ''))) {
      return send(401, { code: 401, message: 'Token is expired' });
    }
    if (url.pathname === '/v1/alerts') {
      return req.method === 'POST' ? send(201, ['1']) : send(200, []);
    }
    const id = url.pathname.match(/^\/v1\/decisions\/(\d+)$/)?.[1];
    if (req.method === 'DELETE' && id) {
      if (lapi.deleteStatus !== 200) {
        return send(lapi.deleteStatus, { message: 'error' });
      }
      lapi.decisions = lapi.decisions.filter((d) => String(d.id) !== id);
      return send(200, { nbDeleted: '1' });
    }
    return send(404, { message: 'not found' });
  };

  const server = http.createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const body = text ? JSON.parse(text) : null;
      lapi.requests.push({ method: req.method, path: url.pathname, query: url.search.slice(1), body });
      handle(req, url, body, (status, value) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  lapi.url = `http://127.0.0.1:${server.address().port}`;
  lapi.close = () => {
    server.close();
    server.closeAllConnections();
  };
  return lapi;
}

const ban = (id, origin, value) => ({
  id, origin, type: 'ban', scope: value.includes('/') ? 'Range' : 'Ip', value, scenario: 'e2e', duration: '4h',
});

// ---------- 端點 ----------

async function objOf(res) {
  expect(res.status(), res.url()).toBe(200);
  const json = await res.json();
  expect(json.success, JSON.stringify(json)).toBe(true);
  return json.obj;
}

/** 放行寫入的白名單：pageData 只有摘要，用名稱找出 id，再從明細核對 IP 與類型 */
async function expectAllowlisted(api, value) {
  const { whiteList } = await objOf(await api.get('/adminPage/protectionCert/pageData'));
  const row = whiteList.find((r) => r.name === `CrowdSec FP ${value}`);
  expect(row, `白名單沒有 CrowdSec FP ${value}`).toBeTruthy();
  const detail = await objOf(await api.get(`/adminPage/denyAllow/detail?id=${encodeURIComponent(row.id)}`));
  expect(detail).toMatchObject({ ip: value, type: 'allow' });
}

/** 結束 server 並等它真的結束；10 秒不理 SIGTERM 就強制結束，再等不到就丟例外 */
async function endProcess(proc) {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) {
    return;
  }
  const exited = once(proc, 'exit', { signal: AbortSignal.timeout(15000) });
  const force = setTimeout(() => proc.kill('SIGKILL'), 10000);
  try {
    proc.kill('SIGTERM');
    await exited;
  } finally {
    clearTimeout(force);
  }
}

test.describe('WAF 事件頁批次封鎖與放行的端點（假 LAPI）', () => {
  let lapi = null;
  let proc = null;
  let context = null;
  let api = null;

  const preview = async (action, targets) => objOf(await apiPost(api, '/adminPage/crowdsecGuard/targets/preview', {
    form: { action, targets: targets.join('\n') },
  }));
  const apply = async (action, targets) => objOf(await apiPost(api, '/adminPage/crowdsecGuard/targets/apply', {
    form: { action, targets: targets.join('\n'), duration: '', reason: '' },
  }));

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    lapi = await startFakeLapi();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    fs.mkdirSync(DATA_DIR, { recursive: true });

    // PATH 上的 java 可能是 Java 8（跑不動 Java 17 jar）；優先用 JAVA_HOME（同 helpers.js）
    const javaBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
    proc = spawn(javaBin, [
      '-jar',
      '-Dfile.encoding=UTF-8',
      JAR_PATH,
      `--server.port=${PORT}`,
      `--project.home=${DATA_DIR}/`,
      `--init.admin=${TEST_ADMIN}`,
      `--init.pass=${TEST_PASS}`,
      `--project.testCaptcha=${TEST_CAPTCHA}`,
      '--project.skipSeedFetch=true',
      '--project.skipGeoipFetch=true',
      '--project.skipAsnMetaSync=true',
      // 節點的 creditKey 不在測試途中換新（同 helpers.js）
      '--project.skipCreditRenew=true',
      // 不終止已在執行的共用 server
      '--project.skipKillSelf=true',
    ], {
      cwd: PROJECT_ROOT,
      stdio: 'ignore',
      env: {
        ...process.env,
        CROWDSEC_LAPI_URL: lapi.url,
        CROWDSEC_MACHINE_ID: MACHINE_ID,
        CROWDSEC_MACHINE_PASSWORD: MACHINE_PASSWORD,
        CROWDSEC_BOUNCER_KEY: BOUNCER_KEY,
      },
    });
    await once(proc, 'spawn');
    await expect.poll(async () => {
      if (proc.exitCode !== null) {
        throw new Error(`測試 server 啟動失敗，exit code ${proc.exitCode}`);
      }
      return fetch(`${BASE}/adminPage/login`).then((res) => res.ok, () => false);
    }, { timeout: 90000, message: '等測試 server 啟動' }).toBe(true);

    context = await browser.newContext({ baseURL: BASE });
    const page = await context.newPage();
    await login(page);
    await page.close();
    api = context.request;
  });

  test.afterAll(async () => {
    try {
      await context?.close();
    } finally {
      try {
        // 等它結束再離開：測試失敗時 Playwright 會重跑 beforeAll，同一個埠與資料目錄要先放掉
        await endProcess(proc);
        fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } finally {
        lapi?.close();
      }
    }
  });

  test.beforeEach(() => {
    lapi.reset();
  });

  test('previewCountsIpsAndRanges', async () => {
    expect(await preview('ban', [IP, RANGE])).toEqual({
      items: [{ value: IP, kind: 'ip' }, { value: RANGE, kind: 'range' }],
      ips: 1,
      ranges: 1,
      invalidLine: null,
    });
    // 預覽不寫入
    expect(lapi.sent('POST', /^\/v1\/alerts$/)).toEqual([]);
  });

  test('applyBanPostsDecisions', async () => {
    const done = { skipped: false, denyConflicts: [], allowExact: false };
    expect(await apply('ban', [IP, RANGE])).toEqual({
      done: [{ value: IP, ...done }, { value: RANGE, ...done }],
      failed: [],
    });
    const decision = { type: 'ban', duration: '4h', scenario: 'nginxwebui:manual' };
    const sent = lapi.sent('POST', /^\/v1\/alerts$/).map((r) => r.body[0].decisions[0]);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ scope: 'ip', value: IP, ...decision });
    expect(sent[1]).toMatchObject({ scope: 'range', value: RANGE, ...decision });
  });

  test('allowRetryDeletesSameId', async () => {
    const deletedIds = () => lapi.sent('DELETE', /^\/v1\/decisions/).map((r) => r.path.split('/').pop());
    // 只有社群名單封鎖這個 IP；8 是涵蓋它的網段，查這個 IP 也會回，但放行單一 IP 不能刪它
    lapi.decisions = [ban(7, 'CAPI', IP), ban(8, 'CAPI', '198.51.100.0/24')];

    // 刪除失敗：白名單已寫入，但這一項算失敗，再預覽仍列出
    lapi.deleteStatus = 503;
    const first = await apply('allow', [IP]);
    expect(first.done).toEqual([]);
    expect(first.failed).toHaveLength(1);
    expect(first.failed[0].value).toBe(IP);
    expect(deletedIds()).toEqual(['7']);
    await expectAllowlisted(api, IP);
    expect(await preview('allow', [IP])).toMatchObject({ items: [{ value: IP, kind: 'ip' }], ips: 1, ranges: 0 });

    // 重試刪的是同一個 id，之後沒有要變更的項目
    lapi.deleteStatus = 200;
    const second = await apply('allow', [IP]);
    expect(second.failed).toEqual([]);
    expect(second.done).toHaveLength(1);
    expect(second.done[0]).toMatchObject({ value: IP, skipped: false });
    expect(deletedIds()).toEqual(['7', '7']);
    expect(lapi.decisions.map((d) => d.id)).toEqual([8]);
    expect(await preview('allow', [IP])).toEqual({ items: [], ips: 0, ranges: 0, invalidLine: null });
  });

  test('allowRangeDeletesOnlyLocalIds', async () => {
    // 兩個 IP 都在段內，只有 11 是本機名單的
    lapi.decisions = [ban(11, 'cscli', '203.0.113.5'), ban(12, 'CAPI', '203.0.113.6')];

    const { done, failed } = await apply('allow', [RANGE]);
    expect(failed).toEqual([]);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ value: RANGE, skipped: false });

    // 排程清理舊 whitelist 時也會不帶 ip 查 /v1/decisions（type=whitelist），要排除；
    // 其他不帶 ip 的查詢都算名單請求，去重後剛好一種，表示至少有一則而且每一則都只查本機來源
    const origins = lapi.sent('GET', /^\/v1\/decisions$/)
      .map((r) => new URLSearchParams(r.query))
      .filter((query) => !query.has('ip') && query.get('type') !== 'whitelist')
      .map((query) => query.get('origins'));
    expect([...new Set(origins)]).toEqual(['crowdsec,cscli,cscli-import,console,appsec']);

    expect(lapi.sent('DELETE', /^\/v1\/decisions/).map((r) => r.path)).toEqual(['/v1/decisions/11']);
    expect(lapi.decisions.map((d) => d.id)).toEqual([12]);
    await expectAllowlisted(api, RANGE);
    // 社群名單的 12 還在，但放行網段不處理它，所以沒有要變更的項目
    expect(await preview('allow', [RANGE])).toEqual({ items: [], ips: 0, ranges: 0, invalidLine: null });
  });

  test('rangeAllowFailsViaNode', async () => {
    const range = '198.18.0.0/28';
    const ip = '198.18.1.9';
    const descr = 'e954-node';
    const remote = async (action, form) => objOf(await apiPost(api, `/adminPage/remote/${action}`, { form }));
    // remote 底下的端點不轉發，切到節點後讀到的仍是這個 session 目前選的節點
    const nodes = async () => (await (await api.get('/adminPage/remote/allTable')).json()).data;
    const selectedIds = async () => (await nodes()).filter((r) => r.select).map((r) => r.id);

    // 切換後 i18n 會轉發到節點，所以先讀；toMatch 遇到不是字串的值也會失敗
    const { messages } = await objOf(await api.get('/adminPage/i18n'));
    const notPermission = messages['loginStr.notPermission'];
    expect(notPermission, '語系檔的 loginStr.notPermission').toMatch(/\S/);

    let nodeId = null;
    try {
      // 以本服務自己當節點：先產生節點用的驗證碼，新增時才能取得授權
      await api.get('/adminPage/login/getRemoteCode');
      await remote('addOver', {
        protocol: 'http', ip: '127.0.0.1', port: PORT, descr, parentId: '',
        name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA, auth: '', monitor: '0',
      });
      nodeId = (await nodes()).find((r) => r.descr === descr)?.id;
      expect(nodeId, '新增的節點不在清單裡').toBeTruthy();
      await remote('change', { id: nodeId });
      // 確認真的切過去了，下面的結果才是經節點得到的
      expect(await selectedIds()).toEqual([nodeId]);

      const { done, failed } = await apply('allow', [range, ip]);
      expect(failed).toEqual([{ value: range, msg: notPermission }]);
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ value: ip, skipped: false });
    } finally {
      // 其他測試共用這個 session，一定要還原。還原失敗用 expect.soft 記錄：
      // 這一則仍算失敗，但不會丟例外蓋掉上面原本的失敗原因，也不會略過下一步
      for (const [action, id] of [['change', 'local'], ['del', nodeId]]) {
        if (id) {
          const error = await remote(action, { id }).then(() => '', (e) => e.message);
          expect.soft(error, `還原：remote/${action}`).toBe('');
        }
      }
    }

    // 回到本機再看白名單；IP 那一項查得到，才表示網段那一項是真的沒有寫入
    expect(await selectedIds()).toEqual(['local']);
    await expectAllowlisted(api, ip);
    const { whiteList } = await objOf(await api.get('/adminPage/protectionCert/pageData'));
    expect(whiteList.map((r) => r.name)).not.toContain(`CrowdSec FP ${range}`);
  });
});
