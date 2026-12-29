const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const {
  PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, csrfPost, pageRecords, syncWafEvents,
} = require('./helpers');

// WAF 自動封鎖的端點（E-941）：讀與存設定，同步後封鎖時間窗內被擋達門檻的 IP。
// 本檔另起一個 server（18146），CROWDSEC_LAPI_URL 指向本檔的假 LAPI；共用的 fake-lapi.js 不讀 body，看不到封鎖內容，所以自己起。
// 背景排程（每分鐘第 30 秒）也會同步：斷言只看總結果，不管是哪一次同步觸發的。
// 假 LAPI 的封鎖名單一直是 null（封鎖後也不列出）：名單擋不住重封，「沒有新事件就不重封」只能靠上次封鎖的時間點。

const PORT = 18146;
const BASE = `http://localhost:${PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下
const DATA_DIR = path.join(__dirname, 'test-data', 'waf-auto-ban').replace(/\\/g, '/');
// 每次執行隨機產生
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const WAF = '/adminPage/crowdsecGuard/waf';
const OPERATE_LOG = '/adminPage/operateLog';
const IP = '198.51.100.46';
const BLOCKS = 20;
const SETTINGS = { windowMinutes: 10, threshold: 20, hours: 4 };

// ---------- 假 LAPI ----------

const list = (...v) => JSON.stringify(v);
const meta = (values) => Object.entries(values).map(([key, value]) => ({ key, value }));

// in-band 的 vpatch 命中（格式照 crowdsec v1.8.1），結果是擋下
function blockAlert(id, second) {
  const iso = new Date(second * 1000).toISOString().replace('.000Z', 'Z');
  const uri = `/e941-${id}/.env`;
  const rule = 'crowdsecurity/vpatch-env-access';
  return {
    id,
    kind: 'waf',
    message: `WAF block: ${rule} from ${IP} (127.0.0.1)`,
    created_at: iso,
    start_at: iso,
    stop_at: iso,
    source: { ip: IP, value: IP, scope: 'Ip' },
    meta: meta({ method: list('GET'), target_uri: list(uri), name: list(rule), user_agent: list('Mozilla/5.0 e941-e2e') }),
    events: [{ meta: meta({ rule_name: rule, message: 'Detect access to .env files', uri, target_fqdn: 'shop.e2e.test' }) }],
  };
}

// 最新一筆在 30 秒前、每筆相隔 2 秒（共約 70 秒）：都在 10 分鐘內、不晚於現在，也不會併成同一個事件。由新到舊
function blockAlerts() {
  const newest = Math.floor(Date.now() / 1000) - 30;
  return Array.from({ length: BLOCKS }, (_, i) => blockAlert(BLOCKS - i, newest - i * 2));
}

// alerts：GET /v1/alerts 回的內容（重複拉取由 alert id 去重）；posts：每則 POST /v1/alerts 的 body
async function startFakeLapi() {
  const state = { alerts: [], posts: [], server: null };
  const tokens = new Set();
  state.server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const send = (code, body) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      if (pathname === '/v1/watchers/login') {
        const token = crypto.randomBytes(8).toString('hex');
        tokens.add(token);
        return send(200, { code: 200, expire: '2099-01-01T00:00:00Z', token });
      }
      if (pathname === '/v1/alerts') {
        if (!tokens.has(String(req.headers.authorization || '').replace(/^Bearer /, ''))) {
          return send(401, { message: 'Token is expired' });
        }
        if (req.method === 'POST') {
          state.posts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          return send(201, [String(state.posts.length)]);
        }
        return send(200, state.alerts);
      }
      if (pathname === '/v1/decisions') {
        return send(200, null);
      }
      return send(404, { message: 'not found' });
    });
  });
  await new Promise((resolve) => state.server.listen(0, '127.0.0.1', resolve));
  return state;
}

function waitForReady(timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`WAF 自動封鎖測試 server 未在 ${timeoutMs}ms 內啟動`));
      }
      const req = http.get(BASE, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => setTimeout(check, 1000));
    };
    check();
  });
}

test.describe('WAF 自動封鎖（假 LAPI）', () => {
  let lapi = null;
  let proc = null;
  let context = null;
  let page = null;

  // 先看狀態碼：端點不存在時直接指出是哪個網址回 404／405
  async function objOf(response) {
    expect(response.status(), response.url()).toBe(200);
    const json = await response.json();
    expect(json.success, JSON.stringify(json)).toBe(true);
    return json.obj;
  }

  const settings = async () => objOf(await page.request.get(`${WAF}/autoBan`));

  const enableAutoBan = async () => objOf(await csrfPost(page, `${WAF}/autoBanSave`, {
    form: { enabled: 'true', windowMinutes: '10', threshold: '20', hours: '4' },
  }));

  // 操作紀錄頁的列表只有帳號與時間，內容在每一筆的 detail
  async function autoBanLogs() {
    const lines = [];
    for (const { id } of await pageRecords(page, OPERATE_LOG)) {
      const log = await objOf(await csrfPost(page, `${OPERATE_LOG}/detail`, { form: { id } }));
      if (String(log.afterConf).includes('auto-ban')) {
        lines.push(log.afterConf);
      }
    }
    return lines;
  }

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
    await waitForReady();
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

  // 要在第一次存設定之前：saved 為 false 只有從沒存過時看得到
  test('autoBanDefaultsAndSave：預設關閉與 10、20、4，存開後再讀是開啟且已存過', async () => {
    expect(await settings()).toMatchObject({ enabled: false, ...SETTINGS, saved: false });
    await enableAutoBan();
    expect(await settings()).toMatchObject({ enabled: true, ...SETTINGS, saved: true });
  });

  // 自己開啟設定，不靠上一則，可單獨重跑
  test('syncBansIpOverThreshold：20 次擋下後封鎖一次並記操作紀錄，沒有新事件不重封', async () => {
    // 先開啟才放出 alert：不論哪一次同步先拉到，都是在開啟狀態下看到完整 20 筆
    await enableAutoBan();
    lapi.alerts = blockAlerts();
    expect(await syncWafEvents(page)).toBe('ok');

    const events = await objOf(await page.request.get(`${WAF}/events?ip=${IP}&limit=200`));
    expect(events.count).toBe(BLOCKS);
    expect(events.records).toHaveLength(BLOCKS);
    expect(new Set(events.records.map((e) => `${e.ip} ${e.action}`))).toEqual(new Set([`${IP} block`]));

    // 一則 POST 的 body 是一個 alert 的陣列，帶一個 decision
    const ban = { scenario: 'nginxwebui:waf-auto-ban', duration: '4h', value: IP, scope: 'ip', type: 'ban' };
    const expectOneBan = () => {
      expect(lapi.posts).toHaveLength(1);
      expect(lapi.posts[0]).toHaveLength(1);
      expect(lapi.posts[0][0].scenario).toBe(ban.scenario);
      expect(lapi.posts[0][0].decisions).toHaveLength(1);
      expect(lapi.posts[0][0].decisions[0]).toMatchObject(ban);
    };
    const line = `[CrowdSec] auto-ban ${IP} 4h (WAF blocks: 20 in 10 min)`;
    await expect.poll(() => lapi.posts.length).toBeGreaterThan(0);
    expectOneBan();
    await expect.poll(autoBanLogs).toEqual([line]);

    // 封鎖在 sync 回來之前就做完，回 ok 後 POST 數不會再變；假 LAPI 又回同一批 alert、名單仍是 null
    expect(await syncWafEvents(page)).toBe('ok');
    expectOneBan();
    expect(await autoBanLogs()).toEqual([line]);
  });
});
