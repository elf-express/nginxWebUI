/**
 * E-722：替換與還原寫檔後的終態。途中狀態由 JUnit 證明，這裡只看回應、磁碟與備份。
 * nginx 執行檔留空，不跑 nginx -t 也不重載。會改 nginx 三個路徑，afterAll 還原。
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
