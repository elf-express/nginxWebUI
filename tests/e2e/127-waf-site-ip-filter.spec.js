const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const { PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, csrfPost, syncWafEvents } = require('./helpers');

// 「CrowdSec 防護」頁 WAF 事件的站台與 IP 篩選（E-867）：
// 本檔另起一個 server（18102）與假 LAPI，事件經過真的同步、存入與查詢，驗證使用者在畫面上篩得到對的列；
// 站台判斷與 SQL 的細節由 JUnit（WafEventServiceTest、WafSiteQueryIntegrationTest）驗證。

const PORT = 18102;
const BASE = `http://localhost:${PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下；helpers.cleanTestData() 只刪 test-data/sqlite.db
const DATA_DIR = path.join(__dirname, 'test-data', 'waf-filter').replace(/\\/g, '/');
// 每次執行隨機產生
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const IP_NO_HOST = '203.0.113.5'; // 沒有 Host 的請求
const IP_SHOP = '203.0.113.15'; // host 是 shop.e2e.test
const SITE_SHOP = 'shop.e2e.test';
const SITE_DEFAULT = 'default.e2e.test'; // 80 埠上標為預設的站台

async function api(page, p, form) {
  const res = form ? await csrfPost(page, p, { form }) : await page.request.get(p);
  const json = await res.json();
  expect(json.success, JSON.stringify(json)).toBe(true);
  return json.obj;
}

// 帶一個每次不同的查詢字串，頁面重新載入
async function openWafTab(page) {
  await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}#waf`);
  const app = page.locator('#crowdsecGuardApp');
  await expect(app.locator('.waf-table')).toBeVisible();
  return app;
}

async function chooseSite(page, app, name) {
  await app.locator('.waf-site').click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: name }).first().click();
}

// ---------- 假 LAPI ----------

const meta = (o) => Object.entries(o).map(([key, value]) => ({ key, value }));

function vpatchAlert(id, ip, at, fqdn) {
  const iso = new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  const rule = 'crowdsecurity/vpatch-env-access';
  const message = 'Detect access to .env files';
  return {
    id, kind: 'waf', message: `WAF block: ${rule} from ${ip} (127.0.0.1)`,
    created_at: iso, start_at: iso, stop_at: iso,
    source: { ip, value: ip, scope: 'Ip' },
    meta: meta({ msg: JSON.stringify([message]), method: '["GET"]', target_uri: '["/.env"]', name: JSON.stringify([rule]) }),
    events: [{ meta: meta({ rule_name: rule, message, uri: '/.env', ...(fqdn ? { target_fqdn: fqdn } : {}) }) }],
  };
}

function startFakeLapi(alerts) {
  const tokens = new Set();
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const send = (code, body) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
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
        return send(200, url.searchParams.get('limit') === '1' ? [] : alerts);
      }
      if (url.pathname === '/v1/decisions') {
        return send(200, null);
      }
      return send(404, { message: 'not found' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function waitForReady(base, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`WAF 篩選測試 server 未在 ${timeoutMs}ms 內啟動`));
      }
      const req = http.get(base, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => setTimeout(check, 1000));
    };
    check();
  });
}

test.describe('WAF 事件的站台與 IP 篩選（假 LAPI）', () => {
  let lapi = null;
  let proc = null;
  let context = null;
  let page = null;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    const at = Date.now() - 2 * 60 * 1000;
    lapi = await startFakeLapi([vpatchAlert(1, IP_NO_HOST, at, null), vpatchAlert(2, IP_SHOP, at - 30000, SITE_SHOP)]);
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
    await waitForReady(BASE);

    context = await browser.newContext({ baseURL: BASE });
    page = await context.newPage();
    await login(page);
    // 同一個埠上兩個站台，標為預設的那個不是列表裡的第一個
    for (const [serverName, def] of [[SITE_DEFAULT, 1], [SITE_SHOP, 0]]) {
      const serverJson = JSON.stringify({ proxyType: 0, serverName, listen: '18992', enable: true, def });
      await api(page, '/adminPage/server/addOver', { serverJson, serverParamJson: '[]', locationJson: '[]' });
    }
    // 先同步一次，之後的測試不必等排程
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

  test('沒有 Host 的事件出現在預設站台', async () => {
    const app = await openWafTab(page);
    const rows = app.locator('.waf-table tbody tr.ant-table-row');
    await expect(rows).toHaveCount(2);

    await chooseSite(page, app, SITE_DEFAULT);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(IP_NO_HOST);

    await chooseSite(page, app, SITE_SHOP);
    await expect(rows.first()).toContainText(IP_SHOP);
    await expect(rows).toHaveCount(1);
  });

  test('IP 欄輸入 .113.1 只列 203.0.113.15', async () => {
    const app = await openWafTab(page);
    const rows = app.locator('.waf-table tbody tr.ant-table-row');
    await expect(rows).toHaveCount(2);

    const input = app.locator('.waf-ip input');
    await input.fill('.113.1');
    await input.press('Enter');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(IP_SHOP);

    // 底線是一般字元，不是萬用字元
    await input.fill('_');
    await input.press('Enter');
    await expect(rows).toHaveCount(0);
  });

  test('ipLookup 正常時 wafEventsFailed 為 false', async () => {
    const withEvents = await api(page, `/adminPage/crowdsecGuard/ipLookup?ip=${IP_SHOP}`);
    expect(withEvents.wafEventsFailed).toBe(false);
    expect(withEvents.wafEvents.map((e) => e.ip)).toEqual([IP_SHOP]);

    // 沒有事件也不算讀取失敗
    const withoutEvents = await api(page, '/adminPage/crowdsecGuard/ipLookup?ip=203.0.113.200');
    expect(withoutEvents.wafEventsFailed).toBe(false);
    expect(withoutEvents.wafEvents).toEqual([]);
  });
});
