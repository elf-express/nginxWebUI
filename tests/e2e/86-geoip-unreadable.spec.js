const { test, expect } = require('@playwright/test');
const { spawn } = require('child_process');
const { once } = require('events');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, csrfPost } = require('./helpers');

test.describe.configure({ mode: 'serial' });

const ENV_PORT = 18088;
const ENV_BASE = 'http://localhost:' + ENV_PORT;
const ENV_DATA_DIR = path.join(__dirname, 'test-data', 'geoip-unreadable');
const GEOIP_DIR = path.join(ENV_DATA_DIR, 'geoip');
const LOG_DIR = path.join(ENV_DATA_DIR, 'log');
const file = path.join(GEOIP_DIR, 'GeoLite2-Country.mmdb');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const LOCAL_ORIGINS = 'crowdsec,cscli,cscli-import,console,appsec';
const LOOKUP_FAIL = 'GeoLite2-Country.mmdb cannot be loaded';
const VERSION_FAIL = '讀取 MMDB 版本失敗 GeoLite2-Country.mmdb';
const pageErrors = [];
const lapiMisses = [];
let lapiHits = 0;
let serverLog = '';
let badWrittenAt, badMtime, proc, context, page;

function writeUnreadable() {
  badWrittenAt = Date.now();
  fs.writeFileSync(file, Buffer.from([1, 2, 3]));
  const sec = Math.floor(Date.now() / 1000) - 60;
  fs.utimesSync(file, sec, sec);
  badMtime = fs.statSync(file).mtimeMs;
}

// 同 GeoLookupTest 的單節點 IPv4 mmdb，所有 IP 都指到第一筆資料。
function writeReadable(code) {
  const str = (s) => [0x40 | s.length, ...Buffer.from(s)];
  const db = Buffer.from([
    0, 0, 17, 0, 0, 17, ...Buffer.alloc(16),
    0xe1, ...str('country'), 0xe1, ...str('iso_code'), ...str(code),
    0xab, 0xcd, 0xef, ...Buffer.from('MaxMind.com'), 0xe8,
    ...str('node_count'), 0xc1, 1,
    ...str('record_size'), 0xa1, 24,
    ...str('ip_version'), 0xa1, 4,
    ...str('database_type'), ...str('Test'),
    ...str('languages'), 0, 4,
    ...str('binary_format_major_version'), 0xa1, 2,
    ...str('binary_format_minor_version'), 0xa0,
    ...str('build_epoch'), 4, 2, 0x65, 0, 0, 0,
  ]);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, db);
  fs.utimesSync(tmp, new Date(badMtime), new Date(badMtime));
  fs.renameSync(tmp, file);
  expect(fs.statSync(file).mtimeMs).toBe(badMtime);
  expect(fs.statSync(file).size).not.toBe(3);
}

function writeBlockedLog() {
  const now = new Date(Date.now() - 60000);
  const iso = now.toISOString();
  const month = now.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const time = iso.slice(8, 10) + '/' + month + '/' + iso.slice(0, 4) + ':' + iso.slice(11, 19) + ' +0000';
  const lines = Array.from({ length: 200 }, (_, i) =>
    '203.0.113.' + i + ' - - [' + time + '] "GET /a HTTP/1.1" 444 0 "-" "curl/8.0" "TW" "Taipei" "3462" "Chunghwa Telecom" "a.example.com"');
  fs.writeFileSync(path.join(LOG_DIR, 'access.log'), lines.join('\n') + '\n');
}

const lapi = http.createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
  const authorized = req.headers['x-api-key'] === BOUNCER_KEY;
  if (!authorized || req.method !== 'GET' || pathname !== '/v1/decisions' ||
      searchParams.get('type') !== 'ban' || searchParams.get('origins') !== LOCAL_ORIGINS) {
    lapiMisses.push(req.method + ' ' + pathname);
    res.writeHead(authorized ? 404 : 403).end();
    return;
  }
  lapiHits++;
  const decisions = [
    { id: 1, scope: 'Range', value: '198.51.100.0/24' },
    { id: 2, scope: 'Ip', value: '198.51.100.21' },
    { id: 3, scope: 'Ip', value: '198.51.100.22' },
    { id: 4, scope: 'Country', value: 'JP' },
  ];
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(decisions.map(d => ({ ...d, type: 'ban', origin: 'cscli', scenario: 'manual', duration: '4h' }))));
});

function waitForReady(base, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`CrowdSec 測試 server 未在 ${timeoutMs}ms 內啟動`));
      }
      const req = http.get(base, () => resolve());
      req.on('error', () => setTimeout(check, 1000));
      req.end();
    };
    setTimeout(check, 3000);
  });
}
async function setLang(page, lang) {
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await res.json()).success).toBe(true);
}
async function waitForShell(page) {
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180000);
  fs.rmSync(ENV_DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(GEOIP_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  lapi.listen(0, '127.0.0.1');
  await once(lapi, 'listening');
  const env = { ...process.env, CROWDSEC_BOUNCER_KEY: BOUNCER_KEY,
    CROWDSEC_LAPI_URL: 'http://127.0.0.1:' + lapi.address().port };
  delete env.CROWDSEC_MACHINE_ID;
  delete env.CROWDSEC_MACHINE_PASSWORD;
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  proc = spawn(java, [
    '-jar', '-Dfile.encoding=UTF-8', '-Dgeoip.dir=' + GEOIP_DIR + '/', JAR_PATH,
    '--server.port=' + ENV_PORT, '--project.home=' + ENV_DATA_DIR + '/',
    '--init.admin=' + TEST_ADMIN, '--init.pass=' + TEST_PASS, '--project.testCaptcha=' + TEST_CAPTCHA,
    '--project.skipSeedFetch=true', '--project.skipGeoipFetch=true', '--project.skipAsnMetaSync=true', '--project.skipKillSelf=true',
  ], { cwd: PROJECT_ROOT, env });
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => { serverLog += chunk; });
  }
  await waitForReady(ENV_BASE);
  writeBlockedLog();
  writeUnreadable();
  context = await browser.newContext({ baseURL: ENV_BASE });
  page = await context.newPage();
  page.on('pageerror', e => pageErrors.push(e.message));
  await login(page);
  await setLang(page, 'zh_TW');
});

async function stopServer() {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode) return;
  const exited = once(proc, 'exit');
  const timer = setTimeout(() => proc.kill('SIGKILL'), 10000);
  try {
    proc.kill();
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

test.afterAll(async () => {
  try {
    await context?.close();
  } finally {
    try {
      await stopServer();
    } finally {
      try {
        if (lapi.listening) {
          const closed = once(lapi, 'close');
          lapi.close();
          await closed;
        }
      } finally {
        fs.rmSync(ENV_DATA_DIR, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  }
});

const count = text => serverLog.split('\n').filter(line => line.includes(text)).length;

async function versions() {
  const res = await page.request.get('/adminPage/geoip/versions');
  expect(res.status()).toBe(200);
  const { success, obj } = await res.json();
  expect(success).toBe(true);
  expect(obj).toHaveLength(4);
  expect(obj.map(row => row.key).sort()).toEqual(['asn', 'city', 'cloudflare', 'country']);
  return obj.find(row => row.key === 'country');
}

async function open(n, hash, endpoint) {
  const response = page.waitForResponse(r => new URL(r.url()).pathname === endpoint);
  await page.goto('/adminPage/crowdsecGuard?e533=' + n + hash);
  await waitForShell(page);
  const res = await response;
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.success, JSON.stringify(lapiMisses)).toBe(true);
  return json;
}

const cells = section => page.locator('.' + section + ' .ant-table tbody tr.ant-table-row td:nth-child(2)');

test('unreadable database is opened once across both CrowdSec screens', async () => {
  for (const n of [1, 3]) {
    const { obj: blocked } = await open(n, '', '/adminPage/crowdsecGuard/blocked');
    expect(blocked.rows).toHaveLength(200);
    expect(blocked.rows.every(row => row.country == null)).toBe(true);
    await expect(cells('blocked').first()).toHaveText('—');
    const { obj: bans } = await open(n + 1, '#bans', '/adminPage/crowdsecGuard/bans');
    expect(bans.records.map(r => r.country ?? null)).toEqual([null, null, null, 'JP']);
    await expect(cells('bans')).toHaveText(['—', '—', '—', 'JP 日本']);
  }
  const country = await versions();
  expect(country.version == null).toBe(true);
  expect(country.status).toBe('warn');
  expect(country.statusReasons).toEqual(['無法讀取版本,檔案可能損壞']);
  expect(lapiHits, JSON.stringify(lapiMisses)).toBe(2);
  expect(count(LOOKUP_FAIL)).toBe(1);
  expect(count(VERSION_FAIL)).toBe(1);
  expect(count('geo lookup failed')).toBe(0);
  expect(pageErrors).toEqual([]);
});

test('readable replacement shows countries immediately', async () => {
  writeReadable('TW');
  await open(5, '#bans', '/adminPage/crowdsecGuard/bans');
  expect(Date.now() - badWrittenAt).toBeLessThan(60000);
  const country = await versions();
  expect(Date.now() - badWrittenAt).toBeLessThan(60000);
  expect(country.version != null).toBe(true);
  await expect(cells('bans')).toHaveText(['—', 'TW 台灣', 'TW 台灣', 'JP 日本']);
  await open(6, '', '/adminPage/crowdsecGuard/blocked');
  await expect(cells('blocked').first()).toHaveText('TW 台灣');
  expect(count(LOOKUP_FAIL)).toBe(1);
  expect(count(VERSION_FAIL)).toBe(1);
  expect(lapiHits).toBe(3);
  expect(pageErrors).toEqual([]);
});
