const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, apiPost, csrfPost, login, loginAs, newSessionAs, pageRecords, selectServerFile } = require('./helpers');

// E-634：設定檔只收 .conf 結尾且不在校驗暫存目錄內；執行檔須可執行且不在上傳與暫存目錄
test.describe.configure({ mode: 'serial' });

const E634 = path.join(TEST_DATA_DIR, 'e634');
const CERT_DIR = path.join(TEST_DATA_DIR, 'cert');
const CERT_EXE = path.join(CERT_DIR, 'nginx');
const MARKER = path.join(E634, 'executed.marker');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const json = JSON.stringify({ nginxContent: b64('events {}\nhttp {\n}\n'), subContent: [], subName: [] });
let root, rootCtx, orig, messages;
const extraDirs = [];

async function post(api, route, form = {}) {
  return (await apiPost(api, '/adminPage/' + route, { form })).json();
}

function expectInvalid(saved, field) {
  expect(saved.success).toBe(false);
  expect(saved.msg).toBe(messages['confStr.nginxPathInvalid']);
  expect(saved.obj[field] ?? null).toBeNull();
}

async function readPaths() {
  const response = await (await root.get('/adminPage/conf/pageData')).json();
  expect(response.success).toBe(true);
  const { nginxExe, nginxDir, nginxPath } = response.obj;
  return { nginxExe, nginxDir, nginxPath };
}

async function restorePaths() {
  await post(root, 'monitor/addNginxGiudeOver', { nginxDir: orig.nginxDir, nginxExe: orig.nginxExe });
  await post(root, 'conf/saveCmd', { nginxPath: orig.nginxPath });
}

function writeFile(file, body, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  fs.chmodSync(file, mode);
  return file;
}

test.beforeAll(async ({ browser }) => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  rootCtx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
  orig = await readPaths();
  fs.rmSync(E634, { recursive: true, force: true });
  fs.mkdirSync(E634, { recursive: true });
});

test.afterAll(async () => {
  try {
    if (orig) {
      await restorePaths();
      expect(await readPaths()).toEqual(orig);
    }
  } finally {
    fs.rmSync(E634, { recursive: true, force: true });
    fs.rmSync(CERT_EXE, { force: true });
    for (const dir of extraDirs) fs.rmSync(dir, { recursive: true, force: true });
    await rootCtx?.close();
    await root?.dispose();
  }
});

test('config path must end with .conf', async () => {
  try {
    const secret = path.join(E634, 'secret.txt');
    fs.writeFileSync(secret, 'S3CRET');
    const before = await readPaths();
    const rejected = await post(root, 'conf/saveCmd', { nginxPath: secret });
    expectInvalid(rejected, 'nginxPath');
    expect(await readPaths()).toEqual(before);

    const upper = path.join(E634, 'upper', 'Nginx.CONF');
    fs.mkdirSync(path.dirname(upper), { recursive: true });
    fs.writeFileSync(upper, 'events {}\n');
    const accepted = await post(root, 'conf/saveCmd', { nginxPath: upper });
    expect(accepted.success).toBe(true);
    expect(accepted.obj.nginxPath).toBe(upper);
    expect((await readPaths()).nginxPath).toBe(upper);

    await post(root, 'conf/saveCmd', { nginxPath: before.nginxPath });
    const suffixOnly = path.join(E634, 'dot', '.conf');
    fs.mkdirSync(path.dirname(suffixOnly), { recursive: true });
    fs.writeFileSync(suffixOnly, 'events {}\n');
    expectInvalid(await post(root, 'conf/saveCmd', { nginxPath: suffixOnly }), 'nginxPath');
    expect(await readPaths()).toEqual(before);

    const reload = await post(root, 'conf/reload', { nginxPath: secret, nginxExe: 'nginx', nginxDir: '' });
    expect(reload.success).toBe(false);
    expect(reload.msg).toBe(messages['confStr.nginxPathInvalid']);
  } finally {
    await restorePaths();
  }
});

test('config path inside the check temp dir is rejected', async () => {
  try {
    const checked = await post(root, 'conf/checkDetail', { json });
    expect(checked.success).toBe(true);
    const tempConf = path.join(TEST_DATA_DIR, 'temp', 'nginx.conf');
    expect(fs.existsSync(tempConf)).toBe(true);
    const before = await readPaths();
    expectInvalid(await post(root, 'conf/saveCmd', { nginxPath: tempConf }), 'nginxPath');
    expect(await readPaths()).toEqual(before);
    if (process.platform !== 'win32') {
      const link = path.join(E634, 't.conf');
      fs.symlinkSync(tempConf, link);
      expectInvalid(await post(root, 'conf/saveCmd', { nginxPath: link }), 'nginxPath');
      expect(await readPaths()).toEqual(before);
    }
  } finally {
    await restorePaths();
  }
});

test('executable must be runnable and outside upload and temp dirs', async () => {
  test.skip(process.platform === 'win32', 'POSIX execute bits and symlinks');
  try {
    const before = await readPaths();
    const script = `#!/bin/sh\ntouch '${MARKER}'\n`;
    writeFile(CERT_EXE, script, 0o755);
    expectInvalid(await post(root, 'conf/saveCmd', { nginxExe: CERT_EXE }), 'nginxExe');
    const detail = await post(root, 'conf/checkDetail', { nginxExe: CERT_EXE, json });
    expect(detail.success).toBe(false);
    expect(detail.msg).toBe(messages['confStr.nginxPathInvalid']);
    expect(fs.existsSync(MARKER)).toBe(false);
    expect((await readPaths()).nginxExe).toBe(before.nginxExe);

    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e634-'));
    extraDirs.push(outsideDir);
    const outside = path.join(outsideDir, 'nginx');
    writeFile(outside, script, 0o755);
    const link = path.join(E634, 'link', 'nginx');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(outside, link);
    expectInvalid(await post(root, 'conf/saveCmd', { nginxExe: link }), 'nginxExe');

    const bare = await post(root, 'conf/saveCmd', { nginxExe: 'nginx' });
    expect(bare.success).toBe(true);
    expect(bare.obj.nginxExe).toBe('nginx');

    const bin = path.join(E634, 'bin', 'nginx');
    writeFile(bin, script, 0o755);
    const runnable = await post(root, 'conf/saveCmd', { nginxExe: bin });
    expect(runnable.success).toBe(true);
    expect(runnable.obj.nginxExe).toBe(bin);
    await post(root, 'conf/saveCmd', { nginxExe: 'nginx' });

    // 有些檔案系統（例如容器掛載目錄）不看執行位元：探測不到差異就略過這一段，由 JUnit 驗
    const probe = writeFile(path.join(E634, 'probe'), 'x', 0o644);
    let ignoresExecuteBit = true;
    try { fs.accessSync(probe, fs.constants.X_OK); } catch { ignoresExecuteBit = false; }
    test.skip(ignoresExecuteBit, 'file system ignores the execute bit; covered by NginxPathGuardTest.exeRequiresExecutePermission');
    fs.chmodSync(bin, 0o644);
    expectInvalid(await post(root, 'conf/saveCmd', { nginxExe: bin }), 'nginxExe');
    fs.chmodSync(bin, 0o755);
    const again = await post(root, 'conf/saveCmd', { nginxExe: bin });
    expect(again.success).toBe(true);
    expect(again.obj.nginxExe).toBe(bin);
  } finally {
    await restorePaths();
  }
});

test('invalid path message explains the new rules', async () => {
  const originalLang = (await (await root.get('/adminPage/i18n')).json()).obj.lang;
  const page = await rootCtx.newPage();
  try {
    expect((await post(root, 'login/changeLang', { lang: 'en_US' })).success).toBe(true);
    const txt = path.join(E634, 'x.txt');
    fs.writeFileSync(txt, 'x');
    await page.goto('/adminPage/conf');
    await expect(page.locator('#app h1')).toBeVisible();
    await page.locator('#conf-nginxPath').fill(txt);
    await expect(page.locator('#conf-error-nginxPath')).toHaveText(
      'Paths cannot contain special characters or whitespace and files must exist. The config file must end with .conf and must not be inside the check temp directory. The executable must be executable and must not be inside an upload or temp directory. Paths must match those saved on the configuration generation page.');
  } finally {
    await page.close();
    if (originalLang) await post(root, 'login/changeLang', { lang: originalLang });
    await restorePaths();
  }
});

test('saveCmd reports invalid fields and keeps valid ones', async () => {
  try {
    const before = await readPaths();
    const dir = path.join(E634, 'dirs', 'a');
    fs.mkdirSync(dir, { recursive: true });
    const mixed = await post(root, 'conf/saveCmd', { nginxDir: dir, nginxExe: '/bin/sh' });
    expect(mixed.success).toBe(false);
    expect(mixed.msg).toBe(messages['confStr.nginxPathInvalid']);
    expect(mixed.obj.nginxDir).toBeTruthy();
    expect(mixed.obj.nginxExe ?? null).toBeNull();
    const afterMixed = await readPaths();
    expect(afterMixed.nginxDir).toBe(mixed.obj.nginxDir);
    expect(afterMixed.nginxExe).toBe(before.nginxExe);

    const mainConf = writeFile(path.join(E634, 'valid', 'nginx.conf'), 'events {}\n', 0o644);
    const onlyValid = await post(root, 'conf/saveCmd', { nginxPath: mainConf });
    expect(onlyValid.success).toBe(true);
    const afterValid = await readPaths();
    expect(afterValid.nginxPath).toBe(mainConf);
    expect(afterValid.nginxExe).toBe(afterMixed.nginxExe);
    expect(afterValid.nginxDir).toBe(afterMixed.nginxDir);

    const cleared = await post(root, 'conf/saveCmd', { nginxDir: '' });
    expect(cleared.success).toBe(true);
    expect((await readPaths()).nginxDir).toBe('');
  } finally {
    await restorePaths();
  }
});

test('Vue marks the invalid field without a request error', async () => {
  const page = await rootCtx.newPage();
  try {
    await page.goto('/adminPage/conf');
    await expect(page.locator('#app h1')).toBeVisible();
    await page.locator('#conf-nginxExe').fill('/bin/sh');
    await expect(page.locator('#conf-error-nginxExe')).toHaveText(messages['confStr.nginxPathInvalid']);
    await expect(page.locator('.ant-message-error')).toHaveCount(0);
  } finally {
    await page.close();
    await restorePaths();
  }
});

test('Vue shows a general error for status 401', async () => {
  const page = await rootCtx.newPage();
  try {
    await page.route('**/conf/saveCmd', (route) => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ success: false, status: '401', msg: 'X' }),
    }));
    await page.goto('/adminPage/conf');
    await expect(page.locator('#app h1')).toBeVisible();
    await page.locator('#conf-nginxExe').fill('nginx');
    await expect(page.locator('.ant-message-error')).toHaveText('X');
    await expect(page.locator('#conf-error-nginxExe')).toHaveCount(0);
  } finally {
    await page.close();
    await restorePaths();
  }
});

// 另起一個獨立實例（Task 3 會重用）：home 由呼叫端建立與清除，stdout 寫到 logFile。
// 回傳 { baseURL, stop }；啟動失敗時自己停掉子程序再丟錯。
async function startSecondInstance(home, logFile) {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const jdk = (name) => (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name) : name);
  const fd = fs.openSync(logFile, 'a');
  const app = spawn(jdk('java'), [
    '-Dfile.encoding=UTF-8', `-Dgeoip.dir=${home}/geoip/`, '-jar', JAR_PATH,
    '--server.host=127.0.0.1', `--server.port=${port}`, `--project.home=${home}/`,
    `--init.admin=${TEST_ADMIN}`, `--init.pass=${TEST_PASS}`, `--project.testCaptcha=${TEST_CAPTCHA}`,
    '--project.skipSeedFetch=true', '--project.skipGeoipFetch=true', '--project.skipKillSelf=true',
  ], { stdio: ['ignore', fd, fd], cwd: home });
  fs.closeSync(fd);
  const stop = async () => {
    if (app.exitCode === null && !app.signalCode) {
      const exited = new Promise((resolve) => app.once('exit', resolve));
      app.kill();
      await exited;
    }
  };
  try {
    let ready = false;
    // 總期限 30 秒：一次測試最多啟動兩次，加總要遠小於測試逾時（120 秒）；fetch 自己也要有逾時
    const deadline = Date.now() + 30000;
    while (!ready && Date.now() < deadline) {
      if (app.exitCode !== null || app.signalCode) throw new Error('second instance exited early');
      try {
        ready = (await fetch(`http://127.0.0.1:${port}/adminPage/login`, { signal: AbortSignal.timeout(2000) })).ok;
      } catch { /* 尚未可連線或逾時 */ }
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!ready) throw new Error('second instance did not start in time');
  } catch (error) {
    await stop();
    throw error;
  }
  return { baseURL: `http://127.0.0.1:${port}`, stop };
}

test('stored path that fails the rules is not used', async () => {
  test.skip(process.platform === 'win32', 'symlinks');
  const dir = path.join(E634, 'stored');
  const real = writeFile(path.join(dir, 'real.conf'), 'events {}\n', 0o644);
  const stored = path.join(dir, 'stored.conf');
  try {
    fs.symlinkSync(real, stored);
    expect((await post(root, 'monitor/addNginxGiudeOver', { nginxDir: '', nginxExe: 'nginx' })).success).toBe(true);
    expect((await post(root, 'conf/saveCmd', { nginxPath: stored })).obj.nginxPath).toBe(stored);
    expect((await post(root, 'conf/replace', { json })).success).toBe(true);
    const backupId = (await pageRecords(root, '/adminPage/bak', 1))[0].id;
    expect(backupId).toBeTruthy();
    const realBefore = fs.readFileSync(real, 'utf8');

    expect((await post(root, 'conf/checkDetail', { json })).success).toBe(true);
    const tempConf = path.join(TEST_DATA_DIR, 'temp', 'nginx.conf');
    expect(fs.existsSync(tempConf)).toBe(true);
    const tempBefore = fs.readFileSync(tempConf, 'utf8');
    fs.rmSync(stored);
    fs.symlinkSync(tempConf, stored);

    expect((await readPaths()).nginxPath).toBe(stored);
    for (const [route, form] of [['conf/loadOrg', { nginxPath: stored }], ['conf/replace', { json }],
      ['bak/replace', { id: backupId }], ['conf/reload', {}]]) {
      const result = await post(root, route, form);
      expect(result.success, route).toBe(false);
      expect(result.msg, route).toBe(messages['confStr.nginxPathInvalid']);
    }
    const content = await root.get('/adminPage/remote/readContent');
    expect(await content.text()).toBe(messages['remoteStr.noFile']);
    expect(fs.readFileSync(real, 'utf8')).toBe(realBefore);
    expect(fs.readFileSync(tempConf, 'utf8')).toBe(tempBefore);
    expect((await readPaths()).nginxPath).toBe(stored);
    expect((await post(root, 'conf/checkDetail', { json })).success).toBe(true);
  } finally {
    await restorePaths();
  }
});

test('startup logs one warning per unusable stored path', async ({ browser }) => {
  test.setTimeout(120000);
  const home = fs.mkdtempSync(path.join(TEST_DATA_DIR, 'e634-home-'));
  const logFile = path.join(E634, 'second-instance.log');
  const siteConf = path.join(home, 'site.conf');
  const lines = () => fs.readFileSync(logFile, 'utf8').split('\n').filter((line) => line.includes('does not pass the nginx path rules'));
  const withPage = async (baseURL, use) => {
    const page = await browser.newPage({ baseURL });
    try {
      await login(page);
      return await use(page);
    } finally {
      await page.close();
    }
  };
  try {
    let first = await startSecondInstance(home, logFile);
    try {
      expect(lines()).toEqual([]);
      await withPage(first.baseURL, async (page) => {
        fs.writeFileSync(siteConf, 'events {}\n');
        const saved = await (await csrfPost(page, '/adminPage/conf/saveCmd', { form: { nginxPath: siteConf } })).json();
        expect(saved.obj.nginxPath).toBe(siteConf);
      });
    } finally {
      await first.stop();
    }
    fs.rmSync(siteConf);
    fs.writeFileSync(logFile, '');
    const second = await startSecondInstance(home, logFile);
    try {
      const warned = lines().filter((line) => line.includes('nginxPath does not pass the nginx path rules'));
      expect(warned).toHaveLength(1);
      expect(warned[0]).not.toContain('site.conf');
      await withPage(second.baseURL, async (page) => {
        const response = await (await page.request.get('/adminPage/conf/pageData')).json();
        expect(response.obj.nginxPath).toBe(siteConf);
      });
    } finally {
      await second.stop();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});

const SUPPORT_FILES = ['koi-utf', 'koi-win', 'mime.types', 'scgi_params', 'uwsgi_params', 'win-utf', 'fastcgi.conf', 'fastcgi_params'];

test('replace keeps existing support files', async () => {
  const site = path.join(E634, 'site');
  const mainConf = writeFile(path.join(site, 'nginx.conf'), 'events {}\n', 0o644);
  writeFile(path.join(site, 'fastcgi.conf'), '# mine', 0o644);
  try {
    expect((await post(root, 'conf/saveCmd', { nginxPath: mainConf })).obj.nginxPath).toBe(mainConf);
    for (let i = 0; i < 2; i++) {
      expect((await post(root, 'conf/replace', { json })).success).toBe(true);
    }
    expect(fs.readFileSync(path.join(site, 'fastcgi.conf'), 'utf8')).toBe('# mine');
    expect(fs.existsSync(path.join(site, 'mime.types'))).toBe(true);
    expect((await post(root, 'conf/checkDetail', { json })).success).toBe(true);
    for (const name of SUPPORT_FILES) {
      expect(fs.existsSync(path.join(TEST_DATA_DIR, 'temp', name)), name).toBe(true);
    }
  } finally {
    await restorePaths();
  }
});

test('startup creates only missing support files', async () => {
  test.setTimeout(120000);
  const home = fs.mkdtempSync(path.join(TEST_DATA_DIR, 'e634-home-'));
  const logFile = path.join(E634, 'second-instance-support.log');
  try {
    fs.writeFileSync(path.join(home, 'mime.types'), '# mine');
    const instance = await startSecondInstance(home, logFile);
    try {
      expect(fs.readFileSync(path.join(home, 'mime.types'), 'utf8')).toBe('# mine');
      for (const name of SUPPORT_FILES) {
        expect(fs.existsSync(path.join(home, name)), name).toBe(true);
      }
    } finally {
      await instance.stop();
    }
    for (const name of SUPPORT_FILES) {
      expect(fs.existsSync(path.join(TEST_DATA_DIR, name)), name).toBe(true);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('Vue pick reloads when only another field is invalid', async () => {
  const main = writeFile(path.join(E634, 'pick', 'main.conf'), 'events {}\n', 0o644);
  const picked = writeFile(path.join(E634, 'pick', 'a.conf'), 'e634-a', 0o644);
  const page = await rootCtx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    expect((await post(root, 'conf/saveCmd', { nginxPath: main })).obj.nginxPath).toBe(main);
    await page.goto('/adminPage/conf');
    const target = page.locator('.target-main .CodeMirror');
    await expect.poll(() => target.evaluate((el) => el.CodeMirror.getValue())).toBe('events {}\n');
    let loads = 0;
    page.on('request', (r) => { if (r.url().endsWith('/conf/loadOrg')) loads++; });

    await page.locator('#conf-nginxExe').fill('/bin/sh');
    await expect(page.locator('#conf-error-nginxExe')).toHaveText(messages['confStr.nginxPathInvalid']);
    await page.locator('[data-action="pick-nginxPath"]').click();
    await selectServerFile(page, picked);
    const reply = page.waitForResponse((r) => r.url().endsWith('/conf/saveCmd'));
    await page.locator('.ant-modal:visible .ant-modal-footer .ant-btn-primary').click();
    const saved = await (await reply).json();
    expect(saved.success).toBe(false);
    expect(saved.obj.nginxPath).toBe(picked);
    await expect.poll(() => target.evaluate((el) => el.CodeMirror.getValue())).toBe('e634-a');
    expect(loads).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await restorePaths();
  }
});
