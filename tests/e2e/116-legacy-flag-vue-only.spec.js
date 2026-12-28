// E-821：頁面進入點一律回 Vue 殼，legacy=1 與舊頁的分頁表單 POST 不再打開舊頁。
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

test('paging form post without token is rejected', async ({ page }) => {
  await login(page);
  const response = await page.request.post('/adminPage/server', { form: { curr: '2', limit: '10' } });
  expect(response.status()).toBe(403);
});

test('anonymous legacy flag still redirects to login', async ({ page }) => {
  await page.goto('/adminPage/server?legacy=1');
  expect(new URL(page.url()).pathname).toBe('/adminPage/login');
});
