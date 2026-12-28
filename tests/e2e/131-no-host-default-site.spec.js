const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const { PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, csrfPost, syncWafEvents, closeNginxGuide } = require('./helpers');

// 沒有 Host 的請求與 WAF 事件算進預設站台（E-880）：「最近被擋下的 IP」與首頁儀表板。
// 另含 E-889：使用者代理後只多一個欄位的行沒有站台欄位。
// 本檔另起一個 server（18103）與假 LAPI，日誌由測試寫進該 server 的 log/access.log；
// 站台判斷的細節由 JUnit（BlockedRequestLogReaderTest、CrowdSecGuardControllerTest、DashboardServiceTest）驗證。

const PORT = 18103;
const BASE = `http://localhost:${PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下
const DATA_DIR = path.join(__dirname, 'test-data', 'no-host-site').replace(/\\/g, '/');
// 每次執行隨機產生
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const IP_DASH_HOST = '203.0.113.31'; // host 欄位是 "-"
const IP_NO_FIELD = '203.0.113.32'; // 舊格式，沒有 host 欄位
const IP_SITE_B = '203.0.113.33'; // host 是 B 的名稱
const IP_ONE_FIELD = '203.0.113.34'; // 使用者代理後只多一個欄位
const SITE_A = 'default.nohost.e2e.test'; // 標為預設
const SITE_B = 'b.nohost.e2e.test';
const MESSAGE_FILES = { zh: 'messages.properties', zh_TW: 'messages_zh_TW.properties', en_US: 'messages_en_US.properties' };

async function api(page, p, form) {
  const res = form ? await csrfPost(page, p, { form }) : await page.request.get(p);
  const json = await res.json();
  expect(json.success, JSON.stringify(json)).toBe(true);
  return json.obj;
}

/** 目前語系的文案（properties 是 ISO-8859-1，中文以 \uXXXX 存放） */
async function message(page, key) {
  const { lang } = await api(page, '/adminPage/i18n');
  const file = path.join(PROJECT_ROOT, 'src/main/resources', MESSAGE_FILES[lang]);
  const line = fs.readFileSync(file, 'latin1').split(/\r?\n/).find((l) => l.startsWith(`${key}=`));
  expect(line, `${MESSAGE_FILES[lang]} 缺少 ${key}`).toBeTruthy();
  return line.slice(key.length + 1).replace(/\\u([0-9a-fA-F]{4})/g, (whole, hex) => String.fromCharCode(parseInt(hex, 16)));
}

// ---------- access.log ----------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** nginx 的 $time_local（UTC） */
function timeLocal(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${two(date.getUTCDate())}/${MONTHS[date.getUTCMonth()]}/${date.getUTCFullYear()}`
    + `:${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} +0000`;
}

/** host 為 null 代表舊格式，整個欄位都沒有 */
function logLine(ip, host) {
  const line = `${ip} - - [${timeLocal(new Date(Date.now() - 30 * 1000))}] "GET /a HTTP/1.1" 444 0 "-" "curl/8.0"`
    + ' "TW" "Taipei" "3462" "Chunghwa Telecom"';
  return host === null ? line : `${line} "${host}"`;
}

/** 自訂 log_format：使用者代理後只接一個引號欄位（沒有 GeoIP 欄位） */
function oneFieldLine(ip, field) {
  return `${ip} - - [${timeLocal(new Date(Date.now() - 30 * 1000))}] "GET /a HTTP/1.1" 444 0 "-" "curl/8.0" "${field}"`;
}

function writeAccessLog(lines) {
  fs.mkdirSync(path.join(DATA_DIR, 'log'), { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'log', 'access.log'), lines.join('\n') + '\n');
}

// ---------- 假 LAPI ----------

const meta = (o) => Object.entries(o).map(([key, value]) => ({ key, value }));

/** 沒有 target_fqdn 的 AppSec 封鎖事件 */
function vpatchAlert(id, ip, at) {
  const iso = new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  const rule = 'crowdsecurity/vpatch-env-access';
  const text = 'Detect access to .env files';
  return {
    id, kind: 'waf', message: `WAF block: ${rule} from ${ip} (127.0.0.1)`,
    created_at: iso, start_at: iso, stop_at: iso,
    source: { ip, value: ip, scope: 'Ip' },
    meta: meta({ msg: JSON.stringify([text]), method: '["GET"]', target_uri: '["/.env"]', name: JSON.stringify([rule]) }),
    events: [{ meta: meta({ rule_name: rule, message: text, uri: '/.env' }) }],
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
        return reject(new Error(`沒有 Host 測試 server 未在 ${timeoutMs}ms 內啟動`));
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

test.describe('沒有 Host 的請求與 WAF 事件算進預設站台（假 LAPI）', () => {
  let lapi = null;
  let proc = null;
  let context = null;
  let page = null;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    lapi = await startFakeLapi([vpatchAlert(1, IP_DASH_HOST, Date.now() - 2 * 60 * 1000)]);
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
    // 同一個 listen 上兩個站台，A 標為預設
    for (const [serverName, def] of [[SITE_A, 1], [SITE_B, 0]]) {
      const serverJson = JSON.stringify({ proxyType: 0, serverName, listen: '18993', enable: true, def });
      await api(page, '/adminPage/server/addOver', { serverJson, serverParamJson: '[]', locationJson: '[]' });
    }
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

  async function openDashboard() {
    await page.goto('/adminPage/monitor');
    // 測試 server 沒有 nginx，monitor 頁會先彈出安裝方式視窗，遮罩會擋住點擊
    await closeNginxGuide(page);
    await expect(page.locator('.layui-layer-shade:visible, .ant-modal-mask:visible')).toHaveCount(0);
    await expect(page.locator('#dashboardApp .dashboard')).toBeVisible();
  }

  async function chooseSite(select, name) {
    await select.click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: name }).first().click();
  }

  const card = (name) => page.getByTestId(`stat-${name}`).locator('.stat-value');

  test('最近被擋下的 IP：沒有 Host 的請求出現在預設站台', async () => {
    writeAccessLog([logLine(IP_DASH_HOST, '-'), logLine(IP_NO_FIELD, null), logLine(IP_SITE_B, SITE_B)]);
    await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}#ip`);
    const blocked = page.locator('#crowdsecGuardApp .blocked');
    const rows = blocked.locator('tbody tr.ant-table-row');
    await expect(rows).toHaveCount(3);

    await chooseSite(blocked.locator('.blocked-site'), SITE_A);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(IP_DASH_HOST);

    await chooseSite(blocked.locator('.blocked-site'), SITE_B);
    await expect(rows.first()).toContainText(IP_SITE_B);
    await expect(rows).toHaveCount(1);
  });

  test('儀表板流量：沒有 Host 的請求算進預設站台', async () => {
    writeAccessLog([logLine(IP_DASH_HOST, '-'), logLine(IP_SITE_B, SITE_B)]);
    await openDashboard();
    const ambiguous = await message(page, 'dashboardStr.reason_ambiguous_host');
    await expect(card('requests')).toHaveText('2');

    await chooseSite(page.locator('.dash-site'), SITE_A);
    await expect(card('requests')).toHaveText('1');
    await expect(page.getByTestId('section-traffic')).not.toContainText(ambiguous);

    await chooseSite(page.locator('.dash-site'), SITE_B);
    await expect(page.locator('.dash-site .ant-select-selection-item')).toHaveText(SITE_B);
    await expect(card('requests')).toHaveText('1');
  });

  test('儀表板 WAF：沒有 Host 的事件算進預設站台', async () => {
    await openDashboard();
    const ambiguous = await message(page, 'dashboardStr.reason_ambiguous_host');
    await expect(card('wafBlocks')).toHaveText('1');

    await chooseSite(page.locator('.dash-site'), SITE_A);
    await expect(page.locator('.dash-site .ant-select-selection-item')).toHaveText(SITE_A);
    await expect(card('wafBlocks')).toHaveText('1');
    await expect(page.getByTestId('section-waf')).not.toContainText(ambiguous);

    await chooseSite(page.locator('.dash-site'), SITE_B);
    await expect(card('wafBlocks')).toHaveText('0');
  });

  test('最近被擋下的 IP：使用者代理後只多一個欄位時不當站台', async () => {
    writeAccessLog([oneFieldLine(IP_ONE_FIELD, '198.51.100.9')]);
    await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}#ip`);
    const blocked = page.locator('#crowdsecGuardApp .blocked');
    const rows = blocked.locator('tbody tr.ant-table-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(IP_ONE_FIELD);

    await expect(blocked).toContainText(await message(page, 'crowdsecGuardStr.noHostColumn'));
    // 第三欄是站台
    await expect(rows.first().locator('td').nth(2)).toHaveText('—');
  });
});
