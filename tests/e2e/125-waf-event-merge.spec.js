const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const { PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, syncWafEvents } = require('./helpers');

// E-865「WAF 事件」分頁：同一個請求的 vpatch 與 CRS alert 差一秒也只列一列；同一列的同名規則只列一次。
// 要經過真的同步、資料庫交易與畫面，單元測試看不到最後列出的列數與規則。
// 本檔另起一個 server（18098），CROWDSEC_LAPI_URL 指向本檔的假 LAPI（回固定的 WAF alert，格式照 crowdsec v1.8.1）。

const PORT = 18098;
const BASE = `http://localhost:${PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下
const DATA_DIR = path.join(__dirname, 'test-data', 'waf-merge').replace(/\\/g, '/');
// 每次執行隨機產生
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const IP_MERGE = '198.51.100.21'; // GET /.env：vpatch 在第 s 秒，CRS 930130 在第 s+1 秒
const IP_DUP = '198.51.100.22'; // 同秒、同網址兩次請求都命中 CRS 942100
const SQLI_URI = '/search?q=1%27%20UNION%20SELECT%20password%20FROM%20users--';
const UA = 'Mozilla/5.0 e865-e2e';

// ---------- 假 LAPI ----------

const list = (...v) => JSON.stringify(v);
function meta(...kv) {
  const a = [];
  for (let i = 0; i < kv.length; i += 2) {
    a.push({ key: kv[i], value: kv[i + 1] });
  }
  return a;
}

function wafAlert(id, message, ip, second, uri, rule, ruleMessage) {
  const iso = new Date(second * 1000).toISOString().replace('.000Z', 'Z');
  return {
    id, kind: 'waf', message: `${message} from ${ip} (127.0.0.1)`, created_at: iso, start_at: iso, stop_at: iso,
    source: { ip, value: ip, scope: 'Ip' },
    meta: meta('method', list('GET'), 'target_uri', list(uri), 'name', list(rule), 'user_agent', list(UA)),
    events: [{ meta: meta('rule_name', rule, 'message', ruleMessage, 'uri', uri, 'target_fqdn', 'shop.e2e.test') }],
  };
}

function alerts() {
  const s = Math.floor(Date.now() / 1000) - 120;
  // LAPI 由新到舊回
  return JSON.stringify([
    wafAlert(2, 'WAF out-of-band match: anomaly score out-of-band: lfi: 5, anomaly: 5, ', IP_MERGE, s + 1, '/.env',
      'native_rule:930130', 'Restricted File Access Attempt'),
    wafAlert(1, 'WAF block: crowdsecurity/vpatch-env-access', IP_MERGE, s, '/.env',
      'crowdsecurity/vpatch-env-access', 'Detect access to .env files'),
    ...[4, 3].map((id) => wafAlert(id, 'WAF out-of-band match: anomaly score out-of-band: sql_injection: 5, anomaly: 5, ', IP_DUP, s - 30,
      SQLI_URI, 'native_rule:942100', `SQL Injection Attack Detected (alert ${id})`)),
  ]);
}

function startFakeLapi(body) {
  const tokens = new Set();
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const send = (code, value) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(typeof value === 'string' ? value : JSON.stringify(value));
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
        // 缺口探測（limit=1）回空陣列；其他回固定的 alert（重複拉取由 alert id 去重）
        return send(200, url.searchParams.get('limit') === '1' ? '[]' : body);
      }
      if (url.pathname === '/v1/decisions') {
        return send(200, 'null');
      }
      return send(404, { message: 'not found' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function waitForReady(timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`WAF 測試 server 未在 ${timeoutMs}ms 內啟動`));
      }
      const req = http.get(BASE, () => resolve());
      req.on('error', () => setTimeout(check, 1000));
      req.end();
    };
    setTimeout(check, 3000);
  });
}

test.describe('WAF 事件合併（假 LAPI）', () => {
  let lapi = null;
  let proc = null;
  let context = null;
  let page = null;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    lapi = await startFakeLapi(alerts());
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
        CROWDSEC_LAPI_URL: `http://127.0.0.1:${lapi.address().port}`,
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
    expect(await syncWafEvents(page)).toBe('ok');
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
      lapi.close();
    }
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (e) {
      console.warn(`清除 ${DATA_DIR} 失敗（不影響測試結果）：${e.message}`);
    }
  });

  // 開 WAF 事件分頁，只留這個 IP 的列
  async function rowsOf(ip) {
    await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}#waf`);
    const app = page.locator('#crowdsecGuardApp');
    const rows = app.locator('.waf-table tbody tr.ant-table-row');
    await expect(rows.first()).toBeVisible();
    return { app, rows: rows.filter({ hasText: ip }) };
  }

  test('vpatch 與 CRS 差一秒顯示成一列', async () => {
    const { app, rows } = await rowsOf(IP_MERGE);
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('.waf-rule')).toHaveText(['vpatch-env-access', 'CRS 930130']);
    await expect(rows.locator('.waf-action')).toHaveAttribute('data-action', 'block');
    await rows.locator('.ant-table-row-expand-icon').click();
    await expect(app.locator('.waf-detail-rules li')).toHaveCount(2);
    await expect(app.locator('.waf-detail-rules')).toContainText('Detect access to .env files');
    await expect(app.locator('.waf-detail-rules')).toContainText('Restricted File Access Attempt');
  });

  test('同秒同網址兩次請求的規則只列一次', async () => {
    const { app, rows } = await rowsOf(IP_DUP);
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('.waf-rule')).toHaveText(['CRS 942100']);
    await rows.locator('.ant-table-row-expand-icon').click();
    await expect(app.locator('.waf-detail-rules li')).toHaveCount(1);
    await expect(app.locator('.waf-detail-rules')).toContainText('CRS 942100');
  });
});
