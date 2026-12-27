const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const { PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, syncWafEvents } = require('./helpers');

// WAF 事件同步狀態（E-866）：本檔另起一個 server（18099），CROWDSEC_LAPI_URL 指向本檔的假 LAPI，
// 由 lapi.alertsStatus 決定 /v1/alerts 的回應。背景排程（每分鐘第 30 秒）可能先同步一次，不論誰先跑結果都相同。

const PORT = 18099;
const BASE = `http://localhost:${PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下
const DATA_DIR = path.join(__dirname, 'test-data', 'waf-sync').replace(/\\/g, '/');
// 每次執行隨機產生
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');

// 同一秒 500 筆（一頁的上限）非 WAF 的 alert；翻頁後還是同一秒，同步器就把 [拉取起點, 這一秒] 記成缺口
function burst(at) {
  const iso = new Date(at).toISOString().replace('.000Z', 'Z');
  return Array.from({ length: 500 }, (_, i) => ({
    id: at / 1000 + i,
    scenario: 'crowdsecurity/http-probing',
    message: "Ip 198.51.100.20 performed 'crowdsecurity/http-probing'",
    created_at: iso,
    start_at: iso,
    stop_at: iso,
    source: { ip: '198.51.100.20', value: '198.51.100.20', scope: 'Ip' },
    meta: [],
    events: [],
    decisions: [],
  }));
}

// alertsStatus：/v1/alerts 的狀態碼，200 時回空陣列；一開始回 503，測試改成 200 之前不會有成功的同步
// burstAt：這個時間（整秒的 epoch 毫秒）在拉取範圍內時，回那一秒的 500 筆
function startFakeLapi() {
  const state = { alertsStatus: 503, burstAt: null, server: null };
  const tokens = new Set();
  state.server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const send = (code, body) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
      };
      if (url.pathname === '/v1/watchers/login') {
        const token = crypto.randomBytes(8).toString('hex');
        tokens.add(token);
        return send(200, { code: 200, expire: '2099-01-01T00:00:00Z', token });
      }
      if (url.pathname === '/v1/alerts') {
        if (!tokens.has(String(req.headers.authorization || '').replace(/^Bearer /, ''))) {
          return send(401, { message: 'Token is expired' });
        }
        if (state.alertsStatus !== 200) {
          return send(state.alertsStatus, { message: 'error' });
        }
        const since = parseInt(url.searchParams.get('since'), 10) * 1000;
        const inRange = state.burstAt !== null && Date.now() - since <= state.burstAt;
        return send(200, inRange && url.searchParams.get('limit') !== '1' ? burst(state.burstAt) : []);
      }
      if (url.pathname === '/v1/decisions') {
        return send(200, 'null');
      }
      return send(404, { message: 'not found' });
    });
  });
  return new Promise((resolve) => state.server.listen(0, '127.0.0.1', () => resolve(state)));
}

function waitForReady(base, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`WAF 同步狀態測試 server 未在 ${timeoutMs}ms 內啟動`));
      }
      const req = http.get(base, () => resolve());
      req.on('error', () => setTimeout(check, 1000));
      req.end();
    };
    check();
  });
}

test.describe('WAF 事件同步狀態', () => {
  let lapi = null;
  let proc = null;
  let context = null;
  let page = null;

  async function status() {
    const json = await (await page.request.get('/adminPage/crowdsecGuard/waf/status')).json();
    expect(json.success, JSON.stringify(json)).toBe(true);
    return json.obj;
  }

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    lapi = await startFakeLapi();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    fs.mkdirSync(DATA_DIR, { recursive: true });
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
      '--project.skipKillSelf=true',
    ], {
      cwd: PROJECT_ROOT,
      stdio: 'pipe',
      env: {
        ...process.env,
        CROWDSEC_LAPI_URL: `http://127.0.0.1:${lapi.server.address().port}`,
        CROWDSEC_MACHINE_PASSWORD: MACHINE_PASSWORD,
        CROWDSEC_BOUNCER_KEY: BOUNCER_KEY,
      },
    });
    proc.stdout.on('data', () => {});
    proc.stderr.on('data', () => {});
    await waitForReady(BASE);
    context = await browser.newContext({ baseURL: BASE });
    page = await context.newPage();
    await login(page);
  });

  test.afterAll(async () => {
    if (context) {
      await context.close();
    }
    if (proc) {
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/F', '/PID', String(proc.pid), '/T'], { stdio: 'ignore' });
        } catch (e) {
          // 已經自己結束了
        }
      } else {
        proc.kill('SIGTERM');
      }
      proc = null;
    }
    if (lapi) {
      lapi.server.close();
    }
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (e) {
      console.warn(`清除 ${DATA_DIR} 失敗（不影響測試結果）：${e.message}`);
    }
  });

  // 要在第一次成功的同步之前：第一段缺口從保留期起點算起
  test('兩段缺口時 status 回兩段', async () => {
    const secondsAgo = (n) => (Math.floor(Date.now() / 1000) - n) * 1000;
    expect((await status()).gaps).toEqual([]);

    const first = secondsAgo(3600);
    lapi.burstAt = first;
    lapi.alertsStatus = 200;
    expect(await syncWafEvents(page)).toBe('ok');
    const one = await status();
    expect(one.gaps).toHaveLength(1);
    expect(one.gaps[0].to).toBe(first);

    const second = secondsAgo(60);
    lapi.burstAt = second;
    expect(await syncWafEvents(page)).toBe('ok');
    lapi.burstAt = null;
    const two = await status();
    expect(two.gaps).toHaveLength(2);
    expect(two.gaps[0]).toEqual(one.gaps[0]);
    expect(two.gaps[1].to).toBe(second);
    expect(two.gaps[1].from).toBeGreaterThan(first);
    expect({ from: two.gapFrom, to: two.gapTo }).toEqual(two.gaps[1]);
  });

  test('alerts 回 503 時 lastError 是 crowdsec_lapi_unavailable', async () => {
    lapi.alertsStatus = 200;
    expect(await syncWafEvents(page)).toBe('ok');
    lapi.alertsStatus = 503;
    // 第一次把可能還在跑的成功同步排掉，之後的水位才固定
    expect(await syncWafEvents(page)).toBe('failed');
    const before = await status();
    expect(before.syncedUntil).toBeTruthy();
    expect(await syncWafEvents(page)).toBe('failed');
    const after = await status();
    expect(after.lastError).toBe('crowdsec_lapi_unavailable');
    expect(after.syncedUntil).toBe(before.syncedUntil);
  });

  test('回 400 時是 crowdsec_error', async () => {
    lapi.alertsStatus = 400;
    expect(await syncWafEvents(page)).toBe('failed');
    expect((await status()).lastError).toBe('crowdsec_error');
  });
});
