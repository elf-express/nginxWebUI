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
});
