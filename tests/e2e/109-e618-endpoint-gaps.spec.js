/**
 * E-781（E-618 第 65、77、79 條）：受限帳號仍可讀國家規則列表；新增手動憑證沒帶到期日時，
 * 伺服器從憑證檔取 notAfter，帶了就照存；ASN 名錄同步失敗時，連線的主機名稱只留在服務 log，不回給前端。
 * fixture 前綴 e781-；憑證、帳號與資料夾都只刪自己建的，前面失敗也會收尾。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { X509Certificate } = require('node:crypto');
const { test, expect, request } = require('@playwright/test');
const {
  JAR_PATH, PROJECT_ROOT, TEST_ADMIN, TEST_CAPTCHA, TEST_DATA_DIR, TEST_PASS,
  adminIdByName, apiPost, createLimitedAdmin, loginAs,
} = require('./helpers');
const { PEM_CERT, copyPemPair } = require('./fixtures/e553-pem');
const { fixturePass } = require('./test-env');

const LIMITED = { name: 'e781-limited', pass: fixturePass('e781-limited-2026') };
// 不放系統暫存目錄：那裡的檔案會被當成未發票證的上傳檔擋下
const CERT_DIR = path.join(TEST_DATA_DIR, 'e781-certs');
const certIds = [];
// 第 77 條要換掉 JVM 的代理，所以另起一份服務：自己的埠與資料目錄，不碰 helpers 的那一份
const SYNC_PORT = 18100;
const SYNC_DIR = path.join(TEST_DATA_DIR, 'e781-sync');
const SECRET_HOST = 'secret-host.invalid';

let root, limited;
/** 第 77 條自己啟動的服務：{ proc, exited, log, api }；undefined＝沒有啟動 */
let syncApp;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  await createLimitedAdmin(root, LIMITED);
  limited = await loginAs(LIMITED.name, LIMITED.pass);
  expect(limited).not.toBeNull();
});

// 放在 hook 而不是測試裡的 finally：測試逾時也會收尾
test.afterEach(async () => {
  if (!syncApp) return;
  const { proc, exited, api } = syncApp;
  syncApp = undefined;
  try {
    await api?.dispose();
  } finally {
    const force = setTimeout(() => proc.kill('SIGKILL'), 10_000);
    proc.kill('SIGTERM');
    await exited;
    clearTimeout(force);
    fs.rmSync(SYNC_DIR, { recursive: true, force: true });
  }
});

test.afterAll(async () => {
  try {
    if (root && certIds.length) await deleteOwn('/adminPage/cert/del', certIds.join(','));
  } finally {
    try {
      const limitedId = root && await adminIdByName(root, LIMITED.name);
      if (limitedId) await deleteOwn('/adminPage/admin/del', limitedId);
    } finally {
      fs.rmSync(CERT_DIR, { recursive: true, force: true });
      await limited?.dispose();
      await root?.dispose();
    }
  }
});

async function deleteOwn(url, id) {
  const body = await (await apiPost(root, url, { form: { id } })).json();
  expect(body.success, `${url}: ${JSON.stringify(body)}`).toBe(true);
}

/** 新增一筆手動憑證（不帶 id），再從 cert/detail 讀回存下的到期日 */
async function savedEndTime(name, endTime) {
  const { pem, key } = copyPemPair(CERT_DIR, `${name}.pem`, `${name}.key`);
  const added = await (await apiPost(root, '/adminPage/cert/addOver', {
    form: { type: '1', domain: `${name}.invalid`, pem, key, endTime },
  })).json();
  if (added.obj?.id) certIds.push(added.obj.id);
  expect(added.success, JSON.stringify(added)).toBe(true);
  const detail = await (await root.get(`/adminPage/cert/detail?id=${added.obj.id}`)).json();
  expect(detail.success, JSON.stringify(detail)).toBe(true);
  return detail.obj.endTime;
}

/** 啟動參數照 helpers.startApp()，另把 HTTPS 代理指到不存在的主機，讓名錄同步一定失敗且不連外網 */
function startSyncApp() {
  fs.rmSync(SYNC_DIR, { recursive: true, force: true });
  fs.mkdirSync(SYNC_DIR, { recursive: true });
  const javaBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  const proc = spawn(javaBin, [
    '-jar',
    '-Dfile.encoding=UTF-8',
    `-Dgeoip.dir=${SYNC_DIR}/geoip/`,
    '-Dnginxwebui.nginxTestTimeoutSeconds=10',
    '-Dnginxwebui.remoteContentTimeoutSeconds=3',
    // 要放在命令列才會蓋過環境變數 JAVA_TOOL_OPTIONS 帶的代理
    `-Dhttps.proxyHost=${SECRET_HOST}`,
    '-Dhttps.proxyPort=9',
    JAR_PATH,
    `--server.port=${SYNC_PORT}`,
    `--project.home=${SYNC_DIR}/`,
    `--init.admin=${TEST_ADMIN}`,
    `--init.pass=${TEST_PASS}`,
    `--project.testCaptcha=${TEST_CAPTCHA}`,
    '--project.skipSeedFetch=true',
    '--project.skipKillSelf=true',
    '--project.skipGeoipFetch=true',
    '--project.skipAsnMetaSync=true',
    '--project.skipCreditRenew=true',
  ], { cwd: PROJECT_ROOT, stdio: 'pipe' });
  const app = { proc, log: '' };
  app.exited = new Promise((resolve) => {
    proc.once('exit', resolve);
    proc.once('error', resolve);
  });
  // 兩個都要一直讀掉，管線寫滿會卡住服務
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk) => { app.log += chunk; });
  }
  return app;
}

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

test('restricted account can read geo list', async () => {
  const response = await limited.get('/adminPage/geo/list');
  expect(response.status()).toBe(200);
  const list = await response.json();
  expect(list.success, JSON.stringify(list)).toBe(true);
  expect(Array.isArray(list.obj), JSON.stringify(list)).toBe(true);

  // 同一個登入寫入會被擋，證明上面讀得到的真的是受限帳號
  const { messages } = (await (await root.get('/adminPage/i18n')).json()).obj;
  expect(messages['loginStr.notPermission']).toBeTruthy();
  const denied = await (await apiPost(limited, '/adminPage/geo/addOver', {
    form: { id: '', mode: '0', countries: '', enable: 'false' },
  })).json();
  expect(denied.success, JSON.stringify(denied)).toBe(false);
  expect(denied.msg).toBe(messages['loginStr.notPermission']);
});

test('new cert with empty endTime stores notAfter', async () => {
  const notAfter = Date.parse(new X509Certificate(PEM_CERT).validTo);
  expect(await savedEndTime('e781-empty', '')).toBe(notAfter);

  const given = 1900000000000;
  expect(given).not.toBe(notAfter);
  expect(await savedEndTime('e781-given', String(given))).toBe(given);
});

test('asn sync failure hides the host over http', async () => {
  test.setTimeout(120_000);
  syncApp = startSyncApp();
  // helpers.loginAs 固定連 18080，這裡照同樣流程登入自己的服務
  const api = await request.newContext({ baseURL: `http://localhost:${SYNC_PORT}` });
  syncApp.api = api;
  await expect.poll(
    async () => (await api.get('/adminPage/login/getCode').catch(() => null))?.status(),
    { message: 'second app should be ready', timeout: 60_000 },
  ).toBe(200);
  const login = await (await api.post('/adminPage/login/login', {
    form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), authCode: b64('') },
  })).json();
  expect(login.success, JSON.stringify(login)).toBe(true);

  const started = await (await apiPost(api, '/adminPage/asn/syncMeta')).json();
  expect(started.success, JSON.stringify(started)).toBe(true);
  let text;
  await expect.poll(async () => {
    text = await (await apiPost(api, '/adminPage/asn/syncStatus')).text();
    return JSON.parse(text).obj?.syncing;
  }, { message: 'sync should finish', timeout: 30_000 }).toBe(false);

  expect(JSON.parse(text).obj.lastSyncError).toBe('sync_failed');
  expect(text).not.toContain('secret-host');
  // 原始例外真的帶了主機名稱，只是沒有回給前端
  await expect.poll(
    () => syncApp.log.split('\n').find((line) => line.includes('AsMeta sync failed after')),
    { message: 'server log should keep the host' },
  ).toContain('secret-host');
});
