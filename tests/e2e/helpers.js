const { expect, request } = require('@playwright/test');
const { testEnv, fixturePass } = require('./test-env');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const PROJECT_ROOT = path.resolve(__dirname, '../..');

function projectVersion() {
  const pom = fs.readFileSync(path.join(PROJECT_ROOT, 'pom.xml'), 'utf8');
  const match = pom.match(/<artifactId>nginxWebUI<\/artifactId>\s*<version>([^<]+)<\/version>/);
  if (!match) throw new Error('Missing nginxWebUI project version in pom.xml');
  return match[1].trim();
}

// 動態解析 target/ 下的 jar（不綁死版本，避免每次 release 後測試找不到 jar）。
// 取最新修改的 nginxWebUI-*.jar，相容 mvn clean package 後只有單一 jar 的情況。
function resolveJarPath() {
  const targetDir = path.join(PROJECT_ROOT, 'target');
  let jars = [];
  try {
    jars = fs.readdirSync(targetDir)
      .filter((f) => /^nginxWebUI-.*\.jar$/.test(f))
      .map((f) => ({ f, m: fs.statSync(path.join(targetDir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
  } catch (e) {
    // target 目錄不存在
  }
  if (jars.length === 0) {
    throw new Error('找不到 target/nginxWebUI-*.jar，請先執行：mvn clean package -DskipTests');
  }
  return path.join(targetDir, jars[0].f);
}
const JAR_PATH = resolveJarPath();
const TEST_DATA_DIR = path.join(__dirname, 'test-data').replace(/\\/g, '/');
const TEST_PORT = 18080;
const BASE_URL = `http://localhost:${TEST_PORT}`;
const TEST_CAPTCHA = '1234';

// 測試帳號
const TEST_ADMIN = 'admin';
const TEST_PASS = testEnv('NWU_TEST_ADMIN_PASS');

let serverProcess = null;

/**
 * 清空測試資料目錄（刪除資料庫）
 */
function cleanTestData() {
  const dbFile = path.join(TEST_DATA_DIR, 'sqlite.db');
  if (fs.existsSync(dbFile)) {
    fs.unlinkSync(dbFile);
  }
  // 清掉 geoip 目錄裡的 mmdb 與下載中途的 .tmp：E2E 一律在「沒有 mmdb」的環境起跑
  const geoipDir = path.join(TEST_DATA_DIR, 'geoip');
  if (fs.existsSync(geoipDir)) {
    for (const name of fs.readdirSync(geoipDir)) {
      if (name.endsWith('.mmdb') || name.endsWith('.tmp')) {
        fs.rmSync(path.join(geoipDir, name), { force: true });
      }
    }
  }
}

/**
 * 等待 HTTP 端口就緒
 */
function waitForReady(timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('App failed to start within timeout'));
      }
      const req = http.get(BASE_URL, (res) => {
        resolve();
      });
      req.on('error', () => {
        setTimeout(check, 1000);
      });
      req.end();
    };
    setTimeout(check, 3000);
  });
}

/**
 * 啟動測試用 app（使用獨立資料庫和固定驗證碼）
 */
async function startApp() {
  cleanTestData();

  // 確保 test-data 目錄存在
  if (!fs.existsSync(TEST_DATA_DIR)) {
    fs.mkdirSync(TEST_DATA_DIR, { recursive: true });
  }

  const args = [
    '-jar',
    '-Dfile.encoding=UTF-8',
    // GeoIP 資料庫目錄指到測試資料夾：不讀也不寫本機 /etc/nginx/geoip，E2E 一律在「沒有 mmdb」的環境跑
    `-Dgeoip.dir=${TEST_DATA_DIR}/geoip/`,
    // E-538：nginx -t 時限預設 60 秒，E2E 縮成 10 秒，逾時測試才不用等一分鐘
    '-Dnginxwebui.nginxTestTimeoutSeconds=10',
    '-Dnginxwebui.confLockTimeoutSeconds=8', // E-787 替換與還原等設定鎖的上限，預設 30 秒
    '-Dnginxwebui.reloadTimeoutSeconds=25', // E-848 重載逾時測試；大於 111 假重載的 20 秒
    '-Dnginxwebui.remoteContentTimeoutSeconds=3', // E-548 遠端 conf 逾時測試
    JAR_PATH,
    `--server.port=${TEST_PORT}`,
    `--project.home=${TEST_DATA_DIR}/`,
    `--init.admin=${TEST_ADMIN}`,
    `--init.pass=${TEST_PASS}`,
    `--project.testCaptcha=${TEST_CAPTCHA}`,
    '--project.skipSeedFetch=true',
    '--project.skipKillSelf=true',
    // 排程不要在整點補抓 mmdb（約 75 MB），否則 geoip 目錄會被污染
    '--project.skipGeoipFetch=true',
    // 排程到 asn.meta.syncTime（預設 04:15）不要連網同步 ASN 目錄，否則 54 的空目錄前提會失效
    '--project.skipAsnMetaSync=true',
    // 每小時換新節點 creditKey 的排程不要打到假節點，否則 stub.calls 的精確計數會多一筆
    '--project.skipCreditRenew=true',
  ];

  // PG smoke 模式:E2E_DB=postgresql 時連 PostgreSQL(容器由 global-setup-pg.js 啟動,fresh DB)
  if (process.env.E2E_DB === 'postgresql') {
    args.push(
      '--spring.database.type=postgresql',
      `--spring.datasource.url=${process.env.E2E_PG_URL || 'jdbc:postgresql://localhost:15432/nginxwebui'}`,
      `--spring.datasource.username=${process.env.E2E_PG_USER || 'nginxwebui'}`,
      `--spring.datasource.password=${process.env.E2E_PG_PASS || 'nginxwebui123'}`,
    );
  }

  // PATH 上的 java 可能是 Java 8(跑不動 Java 17 jar);優先用 JAVA_HOME
  const javaBin = process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, 'bin', 'java')
    : 'java';

  serverProcess = spawn(javaBin, args, {
    cwd: PROJECT_ROOT,
    stdio: 'pipe',
  });

  // stdout / stderr 都要讀掉:pipe 緩衝區寫滿後 app 寫 log 會被阻塞,請求跟著卡死
  // E-611: 同時把「本次啟動」的 stdout 存成檔（覆寫），讓測試能讀啟動日誌
  const stdoutLog = fs.createWriteStream(path.join(TEST_DATA_DIR, 'server-stdout.log'), { flags: 'w' });
  stdoutLog.on('error', (err) => console.warn(`server-stdout.log write failed: ${err.message}`));
  serverProcess.stdout.pipe(stdoutLog);
  serverProcess.stdout.on('data', () => {});
  serverProcess.stderr.on('data', () => {});

  await waitForReady();
}

/**
 * 停止測試用 app
 */
function stopApp() {
  if (serverProcess) {
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/F', '/PID', String(serverProcess.pid), '/T'], { stdio: 'ignore' });
      } catch (e) {
        // ignore
      }
    } else {
      serverProcess.kill('SIGTERM');
    }
    serverProcess = null;
  }
}

/**
 * 等驗證碼圖載完：伺服器送出圖之前已把答案存進 session。圖的大小由 CSS 決定，沒載完也算「可見」。
 */
async function captchaReady(page) {
  await expect.poll(
    () => page.locator('#codeImg').evaluate((img) => img.complete && img.naturalWidth > 0),
    { timeout: 15000, message: '等驗證碼圖載完' },
  ).toBe(true);
}

/**
 * 登入流程
 */
async function login(page) {
  await page.goto('/adminPage/login');
  await page.waitForSelector('#name');

  await page.locator('#name').fill(TEST_ADMIN);
  await page.locator('#pass').fill(TEST_PASS);

  // 先載入驗證碼圖片（觸發 session 設定固定驗證碼）
  await captchaReady(page);

  await page.locator('#code').fill(TEST_CAPTCHA);
  await page.getByRole('button', { name: /登入|登录/ }).click();

  // 等待跳轉到首頁：預設是 Vue 殼，載入失敗會加 ?legacy=1 回舊頁（E-739），兩種都算落地
  await page.waitForURL((url) => url.pathname === '/adminPage/monitor', { timeout: 10000 });
  await page.locator('#netDiv, #app h1').first().waitFor({ state: 'visible', timeout: 10000 });
}

/** 網址是不是 Vue 版監控首頁（預設網址；?legacy=1 是舊頁） */
function isVueMonitorUrl(value) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return /^\/adminPage\/monitor\/?$/i.test(url.pathname) && url.searchParams.get('legacy') !== '1';
}

/**
 * 關掉監控首頁的初始化引導（nginx 路徑未設定時超管會看到），遮罩消失才返回。
 * Vue 監控首頁：以伺服器實值（page.request 不經 page.route）判斷引導會不會開，會開才等它出現並關閉；
 * 同一次載入只關一次，重新載入後可以再關。該是 Vue 版卻沒掛載、或自動回落到舊頁都會失敗。
 * 其他頁（含 ?legacy=1）關 layui 彈窗。不等外框啟用，外框啟用前也能呼叫。
 */
async function closeNginxGuide(page) {
  if (!isVueMonitorUrl(page.url())) {
    // 回落是由 Vue 網址 location.replace 過來的，referrer 會是它；直接開 ?legacy=1 沒有
    const referrer = await page.evaluate(() => document.referrer);
    const fellBack = /[?&]legacy=1(&|$)/.test(page.url()) && isVueMonitorUrl(referrer);
    expect(fellBack, `Vue monitor fell back to ${page.url()}`).toBe(false);
    await expect.poll(async () => {
      await page.evaluate(() => window.layer?.closeAll?.());
      return page.locator('.layui-layer-shade:visible').count();
    }, { message: 'layui shade should disappear' }).toBe(0);
    return;
  }

  await expect(page.locator('#app h1'), 'Vue monitor should be mounted').toBeVisible({ timeout: 15000 });
  if (await page.evaluate(() => window.__nginxGuideClosed === true)) return;

  const read = async (url) => {
    const body = await (await page.request.get(url)).json();
    expect(body.success, `${url}: ${JSON.stringify(body).slice(0, 200)}`).toBe(true);
    return body.obj;
  };
  const [data, shell] = await Promise.all([read('/adminPage/monitor/pageData'), read('/adminPage/shell/bootstrap')]);
  // 頁面讀到 pageData 才有這一區；讀取失敗會回落到舊頁
  await expect(page.locator('#app #dashboardApp'), 'Vue monitor should load its data').toBeAttached({ timeout: 15000 });
  if (shell.admin.type === 0 && !data.isInit) {
    const guide = page.locator('.ant-modal').filter({ has: page.locator('[data-testid^="guide-step"]') });
    await expect(guide, 'nginx guide should open').toBeVisible({ timeout: 15000 });
    await guide.locator('.ant-modal-close').click();
    await expect(page.locator('.ant-modal-mask:visible')).toHaveCount(0);
  }
  expect(isVueMonitorUrl(page.url()), `Vue monitor fell back to ${page.url()}`).toBe(true);
  await page.evaluate(() => { window.__nginxGuideClosed = true; });
}

/**
 * 後台 CSRF token（E-161）：登入後由 NWUI_CSRF cookie 帶給前端，POST 時放進 X-CSRF-Token header。
 * 測試直接用 page.request 打 POST 端點時要自己帶，瀏覽器內的請求由前端程式帶。
 */
async function csrfHeaders(page) {
  const url = page.url();
  const cookies = await page.context().cookies(url.startsWith('http') ? url : undefined);
  const token = cookies.find((c) => c.name === 'NWUI_CSRF');
  return token ? { 'X-CSRF-Token': token.value } : {};
}

/** 帶 CSRF token 的 page.request.post */
async function csrfPost(page, url, options = {}) {
  const headers = { ...(await csrfHeaders(page)), ...(options.headers || {}) };
  return page.request.post(url, { ...options, headers });
}

/**
 * 立即同步 WAF 事件，回傳 outcome。背景排程每分鐘第 30 秒也會同步，一次只跑一輪，撞上時回 busy：
 * 只有 busy 會每 200ms 重送、最多 5 秒；其他結果（含 failed、notConfigured）立刻回傳，由呼叫端斷言。
 */
async function syncWafEvents(page) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const json = await (await csrfPost(page, '/adminPage/crowdsecGuard/waf/sync')).json();
    expect(json.success, JSON.stringify(json)).toBe(true);
    if (json.obj.outcome !== 'busy' || Date.now() >= deadline) {
      return json.obj.outcome;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * 獨立 APIRequestContext（request.newContext 或 page.request）版的 CSRF header：
 * token cookie 在登入後第一個後台請求才發，還沒有時先讀一次後台首頁
 */
async function apiCsrfHeaders(api) {
  const find = async () => (await api.storageState()).cookies.find((c) => c.name === 'NWUI_CSRF');
  let token = await find();
  if (!token) {
    await api.get('/adminPage/monitor');
    token = await find();
  }
  if (!token) {
    // 拿不到 token 時請求會被 403 擋下，測試可能因錯的原因通過，直接失敗
    throw new Error('NWUI_CSRF cookie not found: is this API context logged in?');
  }
  return { 'X-CSRF-Token': token.value };
}

/** 帶 CSRF token 的 APIRequestContext.post */
async function apiPost(api, url, options = {}) {
  const headers = { ...(await apiCsrfHeaders(api)), ...(options.headers || {}) };
  return api.post(url, { ...options, headers });
}

async function pageRecords(ctx, path, limit = 100) {
  const api = ctx.request ?? ctx;
  const result = await (await api.get(`${path}/pageData?curr=1&limit=${limit}`)).json();
  if (result.success !== true) throw new Error(result.msg || path + '/pageData failed');
  return result.obj.records;
}

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

/** 以 API 登入，回傳帶 session 的 request context；登入失敗回傳 null */
async function loginAs(name, pass, authCode = '') {
  const api = await request.newContext({ baseURL: BASE_URL });
  await api.get('/adminPage/login/getCode');
  const res = await api.post('/adminPage/login/login', {
    form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA), authCode: b64(authCode) },
  });
  const body = await res.json();
  if (!body.success) {
    await api.dispose();
    return null;
  }
  return api;
}

/** 以 API 登入後，建立使用同一個 session 的瀏覽器 context */
async function newSessionAs(browser, name, pass) {
  const api = await loginAs(name, pass);
  if (!api) throw new Error(`Unable to log in as ${name}`);
  let storageState;
  try {
    storageState = await api.storageState();
  } finally {
    await api.dispose();
  }
  return browser.newContext({ baseURL: BASE_URL, storageState });
}

/** 從管理員列表找出名稱完全相符的帳號 id */
async function adminIdByName(ctx, name) {
  const records = await pageRecords(ctx, '/adminPage/admin', 1000);
  return records.find(record => record.name === name)?.id ?? null;
}

/** 由超管建立受限帳號並設定密碼，回傳 id */
async function createLimitedAdmin(root, { name, pass }) {
  const added = await (await apiPost(root, '/adminPage/admin/addOver', { form: { name, api: 'false', type: '1' } })).json();
  expect(added.success).toBe(true);
  const id = await adminIdByName(root, name);
  expect(id).toBeTruthy();
  const changed = await (await apiPost(root, '/adminPage/admin/changePassOver', { form: { id, pass, auth: 'false' } })).json();
  expect(changed.success).toBe(true);
  return id;
}

async function selectServerFile(page, filePath) {
  const tree = page.locator('.ant-modal:visible .ant-tree');
  const parts = filePath.split(path.sep).filter(Boolean);
  for (const [depth, name] of parts.entries()) {
    // Ant Tree renders a flat list with one indent unit per ancestor.
    const indent = depth === 0
      ? '.ant-tree-indent:empty'
      : `.ant-tree-indent-unit:nth-child(${depth}):last-child`;
    const title = page.getByText(name, { exact: true });
    const row = tree.locator('.ant-tree-treenode').filter({ has: page.locator(indent) }).filter({ has: title });
    if (depth < parts.length - 1) {
      await row.locator('.ant-tree-switcher').click();
    } else {
      await row.getByText(name, { exact: true }).click();
    }
  }
}

module.exports = {
  captchaReady,
  selectServerFile,
  projectVersion,
  loginAs,
  newSessionAs,
  adminIdByName,
  createLimitedAdmin,
  pageRecords,
  PROJECT_ROOT,
  JAR_PATH,
  TEST_DATA_DIR,
  TEST_PORT,
  BASE_URL,
  TEST_CAPTCHA,
  TEST_ADMIN,
  TEST_PASS,
  fixturePass,
  cleanTestData,
  startApp,
  stopApp,
  login,
  closeNginxGuide,
  csrfHeaders,
  csrfPost,
  syncWafEvents,
  apiCsrfHeaders,
  apiPost,
};
