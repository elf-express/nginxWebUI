// E-821：頁面進入點一律回 Vue 殼，legacy=1 與舊頁的分頁表單 POST 不再打開舊頁。
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect } = require('@playwright/test');
const { login, csrfHeaders, TEST_DATA_DIR } = require('./helpers');

const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');

function withDb(fn) {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 記下 setting 表裡指定鍵的原列（沒有就記 null），供 restoreSettings 還原。 */
function snapshotSettings(keys) {
  return withDb((db) => keys.map((key) => ({
    key,
    row: db.prepare('SELECT id, key, value FROM setting WHERE key = ?').get(key) || null,
  })));
}

function restoreSettings(snapshot) {
  withDb((db) => {
    for (const { key, row } of snapshot) {
      if (!row) {
        db.prepare('DELETE FROM setting WHERE key = ?').run(key);
      } else if (db.prepare('UPDATE setting SET value = ? WHERE id = ?').run(row.value, row.id).changes === 0) {
        const now = String(Date.now());
        db.prepare('INSERT INTO setting(id,key,value,create_time,update_time) VALUES(?,?,?,?,?)').run(row.id, row.key, row.value, now, now);
      }
    }
  });
}

function readSetting(key) {
  return withDb((db) => db.prepare('SELECT value FROM setting WHERE key = ?').get(key)?.value);
}

/** 直接寫資料表，繞過 conf/saveCmd 的路徑檢查 */
function writeSetting(key, value) {
  withDb((db) => {
    if (db.prepare('UPDATE setting SET value = ? WHERE key = ?').run(value, key).changes === 0) {
      const now = String(Date.now());
      db.prepare('INSERT INTO setting(id,key,value,create_time,update_time) VALUES(?,?,?,?,?)').run('e821-' + key, key, value, now, now);
    }
  });
}

/** 照舊頁的表單送出：token 放在 _csrf 欄位，不帶 header */
async function formPost(page, url, form) {
  const token = (await csrfHeaders(page))['X-CSRF-Token'];
  return page.request.post(url, { form: { ...form, _csrf: token } });
}

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

/** page 同時是網址、入口檔與選單字典鍵的名稱；legacyOnly 是只有舊頁才有的元素 */
const PAGES = [
  { page: 'server', legacyOnly: '#searchForm, #windowDiv, .layui-table, #certId, #pemPath, #keyPath' },
  { page: 'conf', legacyOnly: '#cmdForm, #nginxContent' },
];

for (const row of PAGES) {
  test(`legacy flag shows vue page: ${row.page}`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await login(page);
    const url = `/adminPage/${row.page}?legacy=1`;

    const response = await page.request.get(url);
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).toContain(`/js/spa/${row.page}.js`);
    expect(html).toContain('id="app"');
    expect(html).not.toContain('/js/adminPage/');

    await page.goto(url);
    await expect(page.locator('#app h1')).toHaveText((await messages(page))[`menuStr.${row.page}`]);
    await expect(page.locator(row.legacyOnly)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('server ignores legacy paging form and keywords', async ({ page }) => {
  await login(page);

  const response = await formPost(page, '/adminPage/server', { curr: '2', limit: '10' });
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('/js/spa/server.js');
  expect(html).not.toContain('id="searchForm"');

  const keywords = '"><img src=x onerror=window.__x=1>';
  await page.goto('/adminPage/server?legacy=1&keywords=' + encodeURIComponent(keywords));
  await expect(page.locator('#app .ant-table')).toBeVisible();
  await expect(page.locator('#searchForm')).toHaveCount(0);
  await expect(page.locator('#server-keywords')).toHaveValue('');
  expect(await page.evaluate(() => typeof window.__x)).toBe('undefined');

  const templateId = 'e821-template';
  const now = String(Date.now());
  try {
    withDb((db) => db.prepare('INSERT INTO template(id,name,def,group_name,create_time,update_time) VALUES(?,?,?,?,?,?)')
      .run(templateId, '</option><img src=x onerror=window.__x=1>', '', 'server', now, now));
    const pickerRequests = [];
    page.on('request', (request) => {
      if (request.url().includes('select_template')) pickerRequests.push(request.url());
    });
    await page.goto('/adminPage/server?legacy=1');
    await expect(page.locator('#app .ant-table')).toBeVisible();
    expect(pickerRequests).toEqual([]);
    expect(await page.evaluate(() => typeof window.__x)).toBe('undefined');
  } finally {
    withDb((db) => db.prepare('DELETE FROM template WHERE id = ?').run(templateId));
  }
});

test('conf legacy flag keeps vue behaviour', async ({ page }) => {
  await login(page);
  const url = '/adminPage/conf?legacy=1';
  const dir = path.join(TEST_DATA_DIR, 'e821-conf');
  const openedFile = path.join(dir, 'opened.conf');
  const confFile = path.join(dir, 'nginx.conf');
  const settings = snapshotSettings(['nginxPath', 'nginxExe', 'nginxDir']);
  try {
    // 開頁不把整理後的路徑寫回設定
    const rawPath = '/tmp/conf};/nginx.conf';
    writeSetting('nginxPath', rawPath);
    await page.goto(url);
    await expect(page.locator('input#conf-nginxPath')).toBeVisible();
    await expect(page.locator('#cmdForm')).toHaveCount(0);
    expect(readSetting('nginxPath')).toBe(rawPath);

    // 路徑照字面顯示
    const evil = '"><i id=p1>';
    writeSetting('nginxDir', evil);
    await page.goto(url);
    await expect(page.locator('input#conf-nginxDir')).toHaveValue(evil);
    await expect(page.locator('#p1')).toHaveCount(0);

    // 逐字輸入，停約 500 毫秒才存一次
    writeSetting('nginxDir', '');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(confFile, 'events {}\n');
    // 開頁時的路徑要存在，否則載入會跳錯誤視窗，輸入途中搶走焦點
    fs.writeFileSync(openedFile, 'events {}\n');
    writeSetting('nginxPath', openedFile);
    let saves = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/conf/saveCmd')) saves++;
    });
    await page.goto(url);
    const field = page.locator('input#conf-nginxPath');
    await expect(field).toBeEnabled();
    await expect(page.locator('#cmdForm')).toHaveCount(0);
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await field.fill('');
    await field.pressSequentially(confFile);
    await page.clock.runFor(499);
    expect(saves).toBe(0);
    await page.clock.runFor(1);
    await expect.poll(() => readSetting('nginxPath')).toBe(confFile);
    await page.clock.runFor(1000);
    expect(saves).toBe(1);
  } finally {
    restoreSettings(settings);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('paging form post without token is rejected', async ({ page }) => {
  await login(page);
  const response = await page.request.post('/adminPage/server', { form: { curr: '2', limit: '10' } });
  expect(response.status()).toBe(403);
});

test('anonymous legacy flag still redirects to login', async ({ page }) => {
  await page.goto('/adminPage/server?legacy=1');
  expect(new URL(page.url()).pathname).toBe('/adminPage/login');
});
