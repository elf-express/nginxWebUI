/**
 * E-722：替換與還原寫檔後的終態。途中狀態由 JUnit 證明，這裡只看回應、磁碟與備份。
 * nginx 執行檔預設留空，不跑 nginx -t 也不重載；重載卡住與重載逾時的三則改用假 nginx。會改 nginx 三個路徑，afterAll 還原。
 */
const fs = require('node:fs');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL, TEST_DATA_DIR } = require('./helpers');

const mainConf = (...subs) =>
  `events {}\nhttp {\n${subs.map(name => `    include conf.d/${name};\n`).join('')}}\n`;

// 原始狀態：舊主檔引用 a.conf、c.conf
const OLD_MAIN = mainConf('a.conf', 'c.conf');
const OLD_SUBS = { 'a.conf': '# a old\n', 'c.conf': '# c old\n' };
// 標準替換：a.conf 改過、新增 b.conf，不再有 c.conf
const NEW_MAIN = mainConf('a.conf', 'b.conf');
const NEW_SUBS = { 'a.conf': '# a new\n', 'b.conf': '# b new\n' };

let original;
let root;
let nginxPath;
let confd;
let fakeNginx;
let reloadStarted;

async function result(response) {
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success, body.msg).toBe(true);
  return body.obj;
}

async function post(page, name, form = {}) {
  return result(await csrfPost(page, '/adminPage/' + name, { form }));
}

async function get(page, name) {
  return result(await page.request.get('/adminPage/' + name));
}

async function setPaths(page, paths) {
  await post(page, 'conf/saveCmd', paths);
  expect(await get(page, 'conf/pageData')).toMatchObject(paths);
}

/** 全部備份的 id 與操作日誌筆數；備份一次讀完並用 count 核對，不靠精度只到秒的時間排序 */
async function records(page) {
  const baks = await get(page, 'bak/pageData?curr=1&limit=1000000');
  expect(baks.records).toHaveLength(baks.count);
  return {
    bakIds: baks.records.map(bak => bak.id),
    logCount: (await get(page, 'operateLog/pageData?curr=1&limit=1')).count,
  };
}

/** 確認從 before 之後只多一份備份與一筆操作日誌，回傳新備份的 id */
async function expectOneNewRecord(page, before) {
  const after = await records(page);
  const added = after.bakIds.filter(id => !before.bakIds.includes(id));
  expect(added).toHaveLength(1);
  expect(after.bakIds).toHaveLength(before.bakIds.length + 1);
  expect(after.logCount).toBe(before.logCount + 1);
  return added[0];
}

async function bakContent(page, id) {
  return (await post(page, 'bak/content', { id })).content;
}

/** 把磁碟擺回原始狀態，另加 extra 的檔案 */
function writeOriginalState(extra = {}) {
  fs.rmSync(confd, { recursive: true, force: true });
  fs.mkdirSync(confd);
  fs.writeFileSync(nginxPath, OLD_MAIN);
  for (const [name, content] of Object.entries({ ...OLD_SUBS, ...extra })) {
    fs.writeFileSync(confd + '/' + name, content);
  }
}

/** conf.d 的每個項目（含點開頭的暫時檔）與內容；不是一般檔案的記成 null */
function readConfd() {
  return Object.fromEntries(fs.readdirSync(confd, { withFileTypes: true })
    .map(entry => [entry.name, entry.isFile() ? fs.readFileSync(confd + '/' + entry.name, 'utf8') : null]));
}

/** 標準替換 */
async function replaceConf(page) {
  const encode = text => Buffer.from(text).toString('base64');
  await post(page, 'conf/replace', {
    json: JSON.stringify({
      nginxPath,
      nginxContent: encode(NEW_MAIN),
      subContent: Object.values(NEW_SUBS).map(encode),
      subName: Object.keys(NEW_SUBS),
    }),
  });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  root = fs.mkdtempSync(TEST_DATA_DIR + '/e722-');
  nginxPath = root + '/nginx.conf';
  confd = root + '/conf.d';
  // 執行檔檔名必須是 nginx 才過得了路徑檢查
  fakeNginx = root + '/bin/nginx';
  reloadStarted = root + '/reload-started';
  writeOriginalState();
  const page = await browser.newPage({ baseURL: BASE_URL });
  try {
    await login(page);
    original = await get(page, 'conf/pageData');
  } finally { await page.close(); }
});

test.afterAll(async ({ browser }) => {
  try {
    if (original) {
      const page = await browser.newPage({ baseURL: BASE_URL });
      try {
        await login(page);
        // saveCmd 只收存在的主檔，原本就不存在時先補一個空檔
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

test.beforeEach(async ({ page }) => {
  await login(page);
  await setPaths(page, { nginxPath, nginxExe: '', nginxDir: root });
});

test('replace leaves only the listed files (E-722)', async ({ page }) => {
  writeOriginalState({ 'old.conf': '# old\n' });
  fs.mkdirSync(confd + '/stale');
  fs.writeFileSync(confd + '/stale/inner.conf', '# stale\n');
  const before = await records(page);

  await replaceConf(page);

  expect(readConfd()).toEqual(NEW_SUBS);
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe(NEW_MAIN);
  const id = await expectOneNewRecord(page, before);
  expect(await bakContent(page, id)).toBe(NEW_MAIN);
});

test('restore leaves only the backup files (E-722)', async ({ page }) => {
  writeOriginalState();
  const beforeSeed = await records(page);
  await replaceConf(page);
  const id = await expectOneNewRecord(page, beforeSeed);

  writeOriginalState({ 'old.conf': '# old\n' });
  const before = await records(page);
  const { messages } = await get(page, 'i18n');
  expect(messages['bakStr.restoreCheckSkipped']).toBeTruthy();

  const obj = await post(page, 'bak/replace', { id });

  expect(obj).toBe(messages['bakStr.restoreCheckSkipped']);
  expect(readConfd()).toEqual(NEW_SUBS);
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe(NEW_MAIN);
  // 多出來的那一份是還原前的快照
  const snapshotId = await expectOneNewRecord(page, before);
  expect(await bakContent(page, snapshotId)).toBe(OLD_MAIN);
});

// ---- 重載卡住時，替換與還原等不到鎖就放棄（等待上限由 helpers.js 縮成 8 秒）----

const action = (page, name) => page.locator('[data-action="' + name + '"]');

/** 按確認框的確定；text 是確認框的提示 */
async function confirmDialog(page, text) {
  const dialog = page.locator('.ant-modal-confirm:visible');
  await expect(dialog).toContainText(text);
  await dialog.locator('.ant-btn-primary').click();
}

/** -t 立即成功；-s reload 先留下記號檔再停 reloadSeconds 秒 */
function writeFakeNginx(reloadSeconds = 20) {
  fs.mkdirSync(root + '/bin', { recursive: true });
  fs.writeFileSync(fakeNginx, `#!/bin/sh
case "$1 $2" in
  "-s reload") : > '${reloadStarted}'; sleep ${reloadSeconds} ;;
  "-t "*) echo 'nginx: configuration file test is successful' ;;
esac
`, { mode: 0o755 });
}

/** 送出重載，等假 nginx 開始執行（這時重載持有設定鎖）才跑 body；不論 body 成敗，重載回應後才返回 */
async function whileReloadHangs(page, messages, body) {
  fs.rmSync(reloadStarted, { force: true });
  const reload = csrfPost(page, '/adminPage/conf/reload', {
    form: { nginxPath, nginxExe: fakeNginx, nginxDir: root },
    timeout: 40000, // 20 秒的停頓加餘裕；預設 30 秒
  });
  const settled = Promise.allSettled([reload]);
  try {
    await expect.poll(() => fs.existsSync(reloadStarted)).toBe(true);
    await body();
  } finally {
    await settled;
  }
  expect(await result(await reload)).toContain(messages['confStr.reloadSuccess']);
}

/** 磁碟是原始狀態，備份與操作日誌和 before 相同 */
async function expectNothingWritten(page, before) {
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe(OLD_MAIN);
  expect(readConfd()).toEqual(OLD_SUBS);
  const after = await records(page);
  expect([...after.bakIds].sort()).toEqual([...before.bakIds].sort());
  expect(after.logCount).toBe(before.logCount);
}

test('replace shows the busy message while reload hangs (E-722)', async ({ page }) => {
  test.skip(process.platform === 'win32', '假 nginx 用 sh 腳本');
  // 登入與開頁最多約 20 秒、重載請求最多 40 秒、再按一次與核對約 15 秒，合計 75 秒
  test.setTimeout(90000);
  writeFakeNginx();
  writeOriginalState();
  const { messages } = await get(page, 'i18n');
  expect(messages['confStr.busyRetry']).toBeTruthy();
  const generated = await post(page, 'conf/loadConf');
  const before = await records(page);
  await page.goto('/adminPage/conf');
  await expect(action(page, 'replace')).toBeEnabled();
  const clickReplace = async () => {
    await action(page, 'replace').click();
    await confirmDialog(page, messages['confStr.replaceConfirm']);
  };

  await whileReloadHangs(page, messages, async () => {
    await clickReplace();
    const error = page.locator('.ant-modal-confirm-error');
    await expect(error).toContainText(messages['confStr.busyRetry'], { timeout: 15000 });
    await expectNothingWritten(page, before);
    await error.locator('button').click();
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
  });
  await expectNothingWritten(page, before);

  await clickReplace();
  await expect(page.locator('.ant-message')).toContainText(messages['confStr.replaceSuccess']);
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe(generated.conf);
  expect(readConfd()).toEqual(Object.fromEntries(generated.fileList.map(file => [file.name, file.conf])));
  const id = await expectOneNewRecord(page, before);
  expect(await bakContent(page, id)).toBe(generated.conf);
});

test('restore shows the busy message while reload hangs (E-722)', async ({ page }) => {
  test.skip(process.platform === 'win32', '假 nginx 用 sh 腳本');
  test.setTimeout(90000); // 算式同上一則
  writeFakeNginx();
  await setPaths(page, { nginxPath, nginxExe: fakeNginx, nginxDir: root });
  writeOriginalState();
  const beforeSeed = await records(page);
  await replaceConf(page);
  const id = await expectOneNewRecord(page, beforeSeed);
  writeOriginalState();
  const { messages } = await get(page, 'i18n');
  expect(messages['confStr.busyRetry']).toBeTruthy();
  const before = await records(page);
  // 每頁筆數記在 session，records 最後留下 1；改回 10，對話框才列得出這份備份
  await get(page, 'bak/pageData?curr=1&limit=10');
  await page.goto('/adminPage/conf');
  await action(page, 'bak-open').click();
  const restore = page.locator('[data-action="bak-restore"][data-row-id="' + id + '"]');
  await expect(restore).toBeEnabled();
  const clickRestore = async () => {
    await restore.click();
    await confirmDialog(page, messages['bakStr.restoreNotice']);
  };

  await whileReloadHangs(page, messages, async () => {
    await clickRestore();
    await expect(page.locator('[data-role="bak-restore-error"]')).toContainText(messages['confStr.busyRetry'], { timeout: 15000 });
    await expectNothingWritten(page, before);
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
  });
  await expectNothingWritten(page, before);

  // 還原成功後對話框會重讀列表，也會改 session 的每頁筆數；等它回來，才不會和 records 交錯
  const relisted = page.waitForResponse(r => r.url().includes('/adminPage/bak/pageData') && r.ok());
  await clickRestore();
  await expect(page.getByText(messages['bakStr.operationSuccess'], { exact: true })).toBeVisible();
  await relisted;
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe(NEW_MAIN);
  expect(readConfd()).toEqual(NEW_SUBS);
  // 多出來的那一份是還原前的快照
  const snapshotId = await expectOneNewRecord(page, before);
  expect(await bakContent(page, snapshotId)).toBe(OLD_MAIN);
});

// ---- 重載逾時（時限由 helpers.js 縮成 25 秒，大於上面假重載的 20 秒）----

test('reload shows the timeout message and frees the lock (E-843)', async ({ page }) => {
  test.skip(process.platform === 'win32', '假 nginx 用 sh 腳本');
  // 登入與開頁最多約 20 秒、等逾時訊息最多 40 秒、替換與核對約 15 秒，合計 75 秒
  test.setTimeout(90000);
  writeFakeNginx(60);
  await setPaths(page, { nginxPath, nginxExe: fakeNginx, nginxDir: root });
  writeOriginalState();
  const { messages } = await get(page, 'i18n');
  expect(messages['confStr.reloadTimeout']).toBeTruthy();
  const generated = await post(page, 'conf/loadConf');
  await page.goto('/adminPage/conf');
  await expect(action(page, 'reload')).toBeEnabled();

  await action(page, 'reload').click();

  const error = page.locator('.ant-modal-confirm-error');
  await expect(error).toContainText(messages['confStr.reloadTimeout'], { timeout: 40000 });
  await error.locator('button').click();
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);

  await action(page, 'replace').click();
  await confirmDialog(page, messages['confStr.replaceConfirm']);
  await expect(page.locator('.ant-message')).toContainText(messages['confStr.replaceSuccess']);
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe(generated.conf);
});
