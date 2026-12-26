/**
 * E-783（Spec E-780，A-GE-15）：預設國家規則只在沒有規則時建立。
 * 建立寫在啟動流程 InitConfig.start() 裡，不能單獨呼叫，所以另外啟動一份服務（埠 18101、全新的空資料目錄），
 * 同一個目錄啟動兩次：第一次建出預設的一筆，改掉後重新啟動仍是改過的那一筆。
 * 這份服務一律用預設的資料庫（SQLite），pg 那個 job 也一樣，資料才會落在自己的目錄。
 */
const { test, expect, request } = require('@playwright/test');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { JAR_PATH, TEST_CAPTCHA, TEST_ADMIN, TEST_PASS, apiPost } = require('./helpers');

const PORT = 18101;
const BASE_URL = `http://localhost:${PORT}`;
const REPO_ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.join(__dirname, 'test-data', `e783-${process.pid}-${Date.now()}`).replace(/\\/g, '/');
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;
const DEFAULT_COUNTRIES = 'CN,JP,HK,KR,SG,TH,MY,TW,VN,GB,FR,DE,GR,CA,US,MO,LA';

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');
const hasExited = (proc) => proc.exitCode !== null || proc.signalCode !== null;

/** 參數照 helpers.js 的 startApp()，只有埠、project.home 與 geoip.dir 不同 */
function spawnApp() {
  const javaBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  const proc = spawn(javaBin, [
    '-jar',
    '-Dfile.encoding=UTF-8',
    `-Dgeoip.dir=${DATA_DIR}/geoip/`,
    '-Dnginxwebui.nginxTestTimeoutSeconds=10',
    '-Dnginxwebui.remoteContentTimeoutSeconds=3',
    JAR_PATH,
    `--server.port=${PORT}`,
    `--project.home=${DATA_DIR}/`,
    `--init.admin=${TEST_ADMIN}`,
    `--init.pass=${TEST_PASS}`,
    `--project.testCaptcha=${TEST_CAPTCHA}`,
    '--project.skipSeedFetch=true',
    '--project.skipKillSelf=true',
    '--project.skipGeoipFetch=true',
    '--project.skipAsnMetaSync=true',
    '--project.skipCreditRenew=true',
  ], { cwd: REPO_ROOT, stdio: 'pipe' });
  // stdout / stderr 都要讀掉：pipe 緩衝區寫滿後服務寫 log 會被阻塞
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', () => {});
  proc.on('error', (err) => { proc.spawnError = err; });
  return proc;
}

function homeResponds() {
  return new Promise((resolve) => {
    const req = http.get(BASE_URL, (res) => {
      res.resume();
      resolve(true);
    });
    req.setTimeout(2000, () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

/** 首頁有回應才算啟動；程序先結束就直接失敗，不等到逾時 */
async function waitUntilReady(proc) {
  await expect.poll(async () => {
    if (proc.spawnError) return `spawn failed: ${proc.spawnError.message}`;
    if (hasExited(proc)) return `exited early: code=${proc.exitCode} signal=${proc.signalCode}`;
    return (await homeResponds()) ? 'ready' : 'starting';
  }, { message: `app on ${PORT} should start`, timeout: START_TIMEOUT_MS, intervals: [500] }).not.toBe('starting');
  expect(proc.spawnError?.message ?? null).toBeNull();
  expect(hasExited(proc), `app exited: code=${proc.exitCode} signal=${proc.signalCode}`).toBe(false);
}

function waitForExit(proc, timeoutMs) {
  if (hasExited(proc)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      proc.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    proc.once('exit', onExit);
  });
}

/** 只停自己啟動的程序；SIGTERM 停不下來才強制結束，不留程序佔住埠 */
async function stopApp(proc) {
  if (proc.pid === undefined) return;
  proc.kill('SIGTERM');
  if (await waitForExit(proc, STOP_TIMEOUT_MS)) return;
  proc.kill('SIGKILL');
  expect(await waitForExit(proc, STOP_TIMEOUT_MS), `app pid ${proc.pid} should stop`).toBe(true);
}

async function login() {
  const api = await request.newContext({ baseURL: BASE_URL });
  try {
    await api.get('/adminPage/login/getCode');
    const body = await (await api.post('/adminPage/login/login', {
      form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), authCode: b64('') },
    })).json();
    expect(body.success, JSON.stringify(body)).toBe(true);
    return api;
  } catch (err) {
    await api.dispose();
    throw err;
  }
}

async function geoRules(api) {
  const body = await (await api.get('/adminPage/geo/list')).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

test.describe('Default geo rule', () => {
  test('default geo rule is seeded once and kept on restart', async () => {
    // 兩次啟動各最多 30 秒，超過設定檔預設的 60 秒
    test.setTimeout(150_000);
    let proc = null;
    let api = null;

    const start = async () => {
      proc = spawnApp();
      await waitUntilReady(proc);
      api = await login();
    };
    const stop = async () => {
      const [oldApi, oldProc] = [api, proc];
      api = null;
      try {
        if (oldApi) await oldApi.dispose();
      } finally {
        if (oldProc) await stopApp(oldProc);
        proc = null;
      }
    };

    expect(fs.existsSync(DATA_DIR), `${DATA_DIR} should not exist yet`).toBe(false);
    expect(await homeResponds(), `port ${PORT} should be free`).toBe(false);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    try {
      // A-GE-15-1：全新的空目錄，第一次啟動建出預設的一筆
      await start();
      const seeded = await geoRules(api);
      expect(seeded).toHaveLength(1);
      expect(seeded[0].mode).toBe(0);
      expect(seeded[0].enable).toBe(true);
      expect(seeded[0].serverId ?? null).toBeNull();
      expect(seeded[0].countries).toBe(DEFAULT_COUNTRIES);
      const { id } = seeded[0];
      expect(id).toBeTruthy();

      const saved = await (await apiPost(api, '/adminPage/geo/addOver', {
        form: { id, mode: '1', countries: 'JP', enable: 'true' },
      })).json();
      expect(saved.success, JSON.stringify(saved)).toBe(true);
      const changed = await geoRules(api);
      expect(changed).toHaveLength(1);
      expect(changed[0]).toMatchObject({ id, mode: 1, countries: 'JP' });
      await stop();

      // A-GE-15-2：已經有規則，同一個目錄再啟動不會多建，也不會蓋掉
      await start();
      const kept = await geoRules(api);
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({ id, mode: 1, countries: 'JP' });
    } finally {
      try {
        await stop();
      } finally {
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
      }
    }
  });
});
