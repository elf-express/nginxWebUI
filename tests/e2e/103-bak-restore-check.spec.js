/**
 * E-635：還原備份前先對這份備份跑一次 nginx -t。
 * 假 nginx（fixtures/e599-bad-nginx）遇到含 BAD 的檔案就失敗。會改 nginx 三個路徑，afterAll 還原。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL, TEST_DATA_DIR } = require('./helpers');

const FAKE_DIR = path.join(__dirname, 'fixtures', 'e599-bad-nginx');
const FAKE_EXE = path.join(FAKE_DIR, process.platform === 'win32' ? 'nginx.cmd' : 'nginx').replace(/\\/g, '/');

let original;
let root;
let nginxPath;
let confd;

async function result(response) {
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success, body.msg).toBe(true);
  return body.obj;
}

async function post(page, name, form = {}) {
  return result(await csrfPost(page, '/adminPage/' + name, { form }));
}

async function listData(page, resource = 'bak') {
  return result(await page.request.get('/adminPage/' + resource + '/pageData?curr=1&limit=10'));
}

async function setPaths(page, paths) {
  const saved = await post(page, 'conf/saveCmd', paths);
  expect(saved.nginxPath).toBe(paths.nginxPath);
}

async function translations(page) {
  return (await result(await page.request.get('/adminPage/i18n'))).messages;
}

// 以 conf/replace 寫一份備份（舊內容會進備份列表），回傳備份列表第一筆的 id，再把磁碟上的檔案寫回 A／subA。
async function seed(page, main, subs) {
  const encode = text => Buffer.from(text).toString('base64');
  await page.waitForTimeout(1100); // Bak.time 的精度為秒
  await post(page, 'conf/replace', {
    json: JSON.stringify({
      nginxPath,
      nginxContent: encode(main),
      subContent: subs.map(([, content]) => encode(content)),
      subName: subs.map(([name]) => name),
    }),
  });
  const bak = (await listData(page)).records[0];
  await page.waitForTimeout(1100);
  fs.writeFileSync(nginxPath, 'A');
  fs.rmSync(confd, { recursive: true, force: true });
  fs.mkdirSync(confd);
  fs.writeFileSync(confd + '/a.conf', 'subA');
  return bak.id;
}

async function counts(page) {
  return [(await listData(page)).count, (await listData(page, 'operateLog')).count];
}

test.beforeAll(async ({ browser }) => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'e599-bak-'));
  nginxPath = root + '/nginx.conf';
  confd = root + '/conf.d';
  fs.writeFileSync(nginxPath, 'A');
  fs.mkdirSync(confd);
  if (process.platform !== 'win32') fs.chmodSync(path.join(FAKE_DIR, 'nginx'), 0o755);
  const page = await browser.newPage({ baseURL: BASE_URL });
  try {
    await login(page);
    original = await result(await page.request.get('/adminPage/conf/pageData'));
  } finally { await page.close(); }
});

test.afterAll(async ({ browser }) => {
  try {
    if (original) {
      const page = await browser.newPage({ baseURL: BASE_URL });
      try {
        await login(page);
        const missing = original.nginxPath && !fs.existsSync(original.nginxPath);
        if (missing) fs.writeFileSync(original.nginxPath, '', { flag: 'wx' });
        try {
          await setPaths(page, { nginxPath: original.nginxPath, nginxExe: original.nginxExe, nginxDir: original.nginxDir });
        } finally {
          if (missing) fs.unlinkSync(original.nginxPath);
        }
      } finally { await page.close(); }
    }
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test.beforeEach(async ({ page }) => { await login(page); });

test.describe.configure({ mode: 'serial' });

async function expectRefused(page, id, before) {
  const response = await csrfPost(page, '/adminPage/bak/replace', { form: { id } });
  expect(response.status()).toBe(200);
  const body = await response.json();
  const messages = await translations(page);
  expect(body.success).toBe(false);
  expect(messages['bakStr.restoreCheckFail']).toBeTruthy();
  expect(body.msg.startsWith(messages['bakStr.restoreCheckFail'])).toBe(true);
  expect(body.msg).toContain('&lt;b&gt;bad');
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
  expect(fs.readdirSync(confd)).toEqual(['a.conf']);
  expect(fs.readFileSync(confd + '/a.conf', 'utf8')).toBe('subA');
  expect(await counts(page)).toEqual(before);
}

test('restore api main file BAD is refused', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seed(page, 'BAD', [['a.conf', 'ok']]);
  await expectRefused(page, id, await counts(page));
});

test('restore api sub file BAD is refused', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seed(page, 'GOOD', [['a.conf', 'x BAD']]);
  await expectRefused(page, id, await counts(page));
});

test('restore api clean backup restores without obj', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seed(page, 'GOOD', [['a.conf', 'ok']]);
  const [bakCount, logCount] = await counts(page);
  const response = await csrfPost(page, '/adminPage/bak/replace', { form: { id } });
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success, body.msg).toBe(true);
  expect(body.obj ?? null).toBeNull();
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('GOOD');
  expect(fs.readFileSync(confd + '/a.conf', 'utf8')).toBe('ok');
  expect(await counts(page)).toEqual([bakCount + 1, logCount + 1]);
  const current = (await listData(page)).records[0];
  expect((await post(page, 'bak/content', { id: current.id })).content).toBe('A');
});

test('restore api empty exe skips and warns', async ({ page }) => {
  const dir = fs.mkdtempSync(path.join(root, 'dir-'));
  await setPaths(page, { nginxPath, nginxExe: '', nginxDir: dir });
  fs.rmSync(dir, { recursive: true });
  const id = await seed(page, 'BAD', [['a.conf', 'ok']]);
  const [bakCount, logCount] = await counts(page);
  const marker = TEST_DATA_DIR + '/temp/e599-marker';
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, 'keep');
  try {
    const response = await csrfPost(page, '/adminPage/bak/replace', { form: { id } });
    expect(response.status()).toBe(200);
    const body = await response.json();
    const messages = await translations(page);
    expect(body.success, body.msg).toBe(true);
    expect(messages['bakStr.restoreCheckSkipped']).toBeTruthy();
    expect(body.obj).toBe(messages['bakStr.restoreCheckSkipped']);
    expect(fs.readFileSync(nginxPath, 'utf8')).toBe('BAD');
    expect(await counts(page)).toEqual([bakCount + 1, logCount + 1]);
    // logback 的版型把訊息放在 WARN 標頭的下一行
    const warned = new RegExp('WARN[^\\n]*BakController[^\\n]*\\n[^\\n]*' + id);
    await expect.poll(() => warned.test(fs.readFileSync(TEST_DATA_DIR + '/server-stdout.log', 'utf8'))).toBe(true);
    expect(fs.readFileSync(marker, 'utf8')).toBe('keep');
  } finally {
    fs.rmSync(marker, { force: true });
  }
});
