/**
 * E-635：還原備份前先對這份備份跑一次 nginx -t。
 * 假 nginx（fixtures/e599-bad-nginx）遇到含 BAD 的檔案就失敗。會改 nginx 三個路徑，afterAll 還原。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL, TEST_DATA_DIR, TEST_ADMIN } = require('./helpers');

const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');
const FAKE_DIR = path.join(__dirname, 'fixtures', 'e599-bad-nginx');
const FAKE_EXE = path.join(FAKE_DIR, process.platform === 'win32' ? 'nginx.cmd' : 'nginx').replace(/\\/g, '/');

let original;
let root;
let nginxPath;
let confd;

function withDb(fn) {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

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

// 備份裡的子項名稱含空格（E-844 之前建立的備份），主檔卻引用底線名。conf/replace 會改名，所以直接改資料表。
async function seedSpacedSub(page) {
  const id = await seed(page, 'GOOD', [['my_site.conf', 'S1']]);
  withDb(db => {
    expect(db.prepare('UPDATE bak_sub SET name = ? WHERE bak_id = ?').run('my site.conf', id).changes).toBe(1);
    expect(db.prepare('UPDATE bak SET content = ? WHERE id = ?').run('include conf.d/my_site.conf;', id).changes).toBe(1);
  });
  return id;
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

test('restore api spaced sub name is checked under its own name', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seedSpacedSub(page);
  const before = await counts(page);
  const response = await csrfPost(page, '/adminPage/bak/replace', { form: { id } });
  expect(response.status()).toBe(200);
  const body = await response.json();
  const messages = await translations(page);
  expect(body.success, body.obj).toBe(false);
  expect(messages['bakStr.restoreCheckFail']).toBeTruthy();
  expect(body.msg.startsWith(messages['bakStr.restoreCheckFail'])).toBe(true);
  expect(body.msg).toContain('my_site.conf');
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
  expect(fs.readdirSync(confd)).toEqual(['a.conf']);
  expect(fs.readFileSync(confd + '/a.conf', 'utf8')).toBe('subA');
  expect(await counts(page)).toEqual(before);
});

test('restore api unreadable subs returns error json', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seed(page, 'GOOD', [['a.conf', 'ok']]);
  const messages = await translations(page);
  expect(messages['commonStr.errorInfo']).toBeTruthy();
  withDb(db => db.exec('ALTER TABLE bak_sub RENAME TO bak_sub_hidden'));
  try {
    const response = await csrfPost(page, '/adminPage/bak/replace', { form: { id } });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.msg).toBe(messages['commonStr.errorInfo']);
    expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
  } finally {
    withDb(db => db.exec('ALTER TABLE bak_sub_hidden RENAME TO bak_sub'));
  }
  await post(page, 'bak/replace', { id });
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('GOOD');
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

// ---- Task 2：畫面呈現（Vue BackupDialog）----

async function clearExe(page) {
  const dir = fs.mkdtempSync(path.join(root, 'dir-'));
  await setPaths(page, { nginxPath, nginxExe: '', nginxDir: dir });
  fs.rmSync(dir, { recursive: true });
}

async function openVueBackups(page) {
  await page.goto('/adminPage/conf');
  await page.locator('[data-action="bak-open"]').click();
}

test('restore ui vue shows skipped warning separately', async ({ page }) => {
  await clearExe(page);
  const id = await seed(page, 'BAD', [['a.conf', 'ok']]);
  const m = await translations(page);
  expect(m['bakStr.operationSuccess']).toBeTruthy();
  expect(m['bakStr.restoreCheckSkipped']).toBeTruthy();
  await openVueBackups(page);
  await page.locator('[data-action="bak-restore"][data-row-id="' + id + '"]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(page.getByText(m['bakStr.operationSuccess'], { exact: true })).toBeVisible();
  await expect(page.locator('.ant-message-warning')).toHaveText(m['bakStr.restoreCheckSkipped']);
  await expect(page.locator('.ant-modal:visible')).toHaveCount(1);
});

test('restore ui vue lists failed check lines as text', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seed(page, 'BAD', [['a.conf', 'ok']]);
  const m = await translations(page);
  expect(m['bakStr.restoreCheckFail']).toBeTruthy();
  await openVueBackups(page);
  const buttons = page.locator('[data-action="bak-restore"]');
  await expect(buttons.first()).toBeVisible();
  const buttonCount = await buttons.count();
  const before = await counts(page);
  await page.locator('[data-action="bak-restore"][data-row-id="' + id + '"]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  const box = page.locator('[data-role="bak-restore-error"]');
  await expect(box).toContainText(m['bakStr.restoreCheckFail']);
  await expect(box).toContainText('[emerg] <b>bad</b>');
  const text = await box.evaluate(el => el.innerText);
  expect(text).not.toContain('<br>');
  expect(text).not.toContain('&lt;');
  await expect(box.locator('b')).toHaveCount(0);
  await expect(buttons).toHaveCount(buttonCount);
  expect(await counts(page)).toEqual(before);
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
});

test('restore ui vue shows missing include for spaced sub name', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seedSpacedSub(page);
  const m = await translations(page);
  expect(m['bakStr.restoreCheckFail']).toBeTruthy();
  await openVueBackups(page);
  await page.locator('[data-action="bak-restore"][data-row-id="' + id + '"]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  const box = page.locator('[data-role="bak-restore-error"]');
  await expect(box).toContainText(m['bakStr.restoreCheckFail']);
  await expect(box).toContainText('my_site.conf');
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
});

test('restore ui vue warns when operation log is not written', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seed(page, 'GOOD', [['a.conf', 'ok']]);
  const m = await translations(page);
  expect(m['bakStr.restoreLogMissing']).toBeTruthy();
  await openVueBackups(page);
  withDb(db => db.exec('ALTER TABLE operate_log RENAME TO operate_log_hidden'));
  try {
    await page.locator('[data-action="bak-restore"][data-row-id="' + id + '"]').click();
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();
    await expect(page.getByText(m['bakStr.operationSuccess'], { exact: true })).toBeVisible();
    await expect(page.locator('.ant-message-warning')).toHaveText(m['bakStr.restoreLogMissing']);
  } finally {
    withDb(db => db.exec('ALTER TABLE operate_log_hidden RENAME TO operate_log'));
  }
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('GOOD');
});

test('restore ui vue failure after closing the dialog is still shown', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  const id = await seed(page, 'BAD', [['a.conf', 'ok']]);
  const m = await translations(page);
  expect(m['bakStr.restoreCheckFail']).toBeTruthy();
  expect(m['commonStr.close']).toBeTruthy();
  await openVueBackups(page);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let intercepted;
  const seen = new Promise(resolve => { intercepted = resolve; });
  await page.route('**/adminPage/bak/replace', async route => {
    intercepted();
    await gate;
    await route.continue();
  });
  await page.locator('[data-action="bak-restore"][data-row-id="' + id + '"]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await seen;
  // antd 會在兩個中文字之間補空格（「关 闭」），所以用結構定位 commonStr.close 那顆鈕，再比對去空白後的文字。
  const closeButton = page.locator('.ant-modal-confirm-btns .ant-btn:not(.ant-btn-primary)');
  await expect(closeButton).toHaveText(new RegExp(m['commonStr.close'].split('').join('\\s*')));
  await closeButton.click();
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
  await page.locator('.ant-modal-wrap:visible .ant-modal-close').click();
  await expect(page.locator('[data-action="bak-restore"]').first()).toBeHidden();
  release();
  const toast = page.locator('.ant-message-error');
  await expect(toast).toContainText(m['bakStr.restoreCheckFail']);
  await expect(toast).toContainText('[emerg] <b>bad</b>');
  const text = await toast.evaluate(el => el.innerText);
  expect(text).not.toContain('<br>');
  expect(text).not.toContain('&lt;');
  await expect(toast.locator('b')).toHaveCount(0);
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
});

// ---- Task 3：身分與缺值 ----

test('bak msg missing id on three endpoints', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  fs.writeFileSync(nginxPath, 'A');
  const m = await translations(page);
  expect(m['bakStr.fileNotExist']).toBeTruthy();
  const before = await counts(page);
  for (const endpoint of ['getCompare', 'replace', 'content']) {
    for (const form of [{ id: 'nope' }, {}]) {
      const response = await csrfPost(page, '/adminPage/bak/' + endpoint, { form });
      expect(response.status(), endpoint).toBe(200);
      const body = await response.json();
      expect(body.success, endpoint).toBe(false);
      expect(body.msg, endpoint).toBe(m['bakStr.fileNotExist']);
    }
  }
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
  expect(await counts(page)).toEqual(before);
});

test('bak msg no earlier backup follows language', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  await post(page, 'bak/delAll');
  await post(page, 'conf/replace', {
    json: JSON.stringify({ nginxPath, nginxContent: Buffer.from('A').toString('base64'), subContent: [], subName: [] }),
  });
  expect((await listData(page)).count).toBe(1);
  const changeLang = async lang => {
    await post(page, 'login/changeLang', { lang });
    const data = await result(await page.request.get('/adminPage/i18n'));
    expect(data.lang).toBe(lang);
    return data.messages;
  };
  const previous = (await result(await page.request.get('/adminPage/i18n'))).lang;
  try {
    const seen = {};
    for (const lang of ['zh_TW', 'en_US']) {
      const m = await changeLang(lang);
      expect(m['bakStr.noPrevious']).toBeTruthy();
      seen[lang] = m['bakStr.noPrevious'];
      await openVueBackups(page);
      await page.locator('[data-action="bak-compare"]').first().click();
      await expect(page.getByText(m['bakStr.noPrevious'], { exact: true })).toBeVisible();
    }
    expect(seen.zh_TW).not.toBe(seen.en_US);
    expect(seen.en_US).not.toMatch(/\p{Script=Han}/u);
  } finally {
    await changeLang(previous);
  }
});

test('bak msg replace logs session account and new message', async ({ page }) => {
  await setPaths(page, { nginxPath, nginxExe: FAKE_EXE, nginxDir: original.nginxDir });
  fs.writeFileSync(nginxPath, 'A');
  const m = await translations(page);
  expect(m['confStr.replaceSuccess']).toBeTruthy();
  await page.waitForTimeout(1100); // Bak.time 的精度為秒，要與上一份備份分開
  const body = await (await csrfPost(page, '/adminPage/conf/replace', {
    form: {
      adminName: 'spoofed',
      json: JSON.stringify({ nginxPath, nginxContent: Buffer.from('B').toString('base64'), subContent: [], subName: [] }),
    },
  })).json();
  expect(body.success, body.msg).toBe(true);
  expect(body.obj).toBe(m['confStr.replaceSuccess']);
  const latest = (await listData(page, 'operateLog')).records[0];
  expect(latest.adminName).toBe(TEST_ADMIN);
  expect(await post(page, 'operateLog/detail', { id: latest.id })).toMatchObject({ beforeConf: 'A', afterConf: 'B' });
  const newest = (await listData(page)).records[0];
  expect((await post(page, 'bak/content', { id: newest.id })).content).toBe('B');
});
