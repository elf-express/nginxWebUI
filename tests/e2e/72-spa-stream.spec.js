const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

const url = '/adminPage/stream';
// 本 spec 建立的 stream 名稱都以這個前綴開頭，清理時只刪這些
const PREFIX = 'e562-';

async function json(res) {
  const body = await res.json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

async function pageData(page) {
  return json(await page.request.get(url + '/pageData'));
}

// 區塊列的名稱是 header（server），不帶前綴，改以內容裡的標記辨識
async function cleanup(page) {
  const ids = (await pageData(page)).filter(row => (row.name || '').startsWith(PREFIX) || (row.rawContent || '').includes(PREFIX)).map(row => row.id);
  if (ids.length) await json(await csrfPost(page, url + '/del', { form: { id: ids.join(',') } }));
}

/** 舊頁列表的名稱欄（第 2 欄） */
async function legacyNames(page) {
  await page.goto(url + '?legacy=1');
  return (await page.locator('.layui-body table.layui-table > tbody > tr > td:nth-child(2)').allTextContents()).map(text => text.trim());
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await cleanup(page);
});

test.afterEach(async ({ page }) => {
  await cleanup(page);
});

test('pageData lists streams in seq order', async ({ page }) => {
  for (const name of [PREFIX + 'first', PREFIX + 'second']) {
    await json(await csrfPost(page, url + '/addOver', { form: { name, value: 'off' } }));
  }
  const block = await json(await csrfPost(page, url + '/saveBlock', { form: { header: 'server', rawContent: '# ' + PREFIX + 'block\nlisten 19562;\nproxy_pass 127.0.0.1:9000;' } }));

  // 不帶 CSRF header 的 GET 也要能讀
  const rows = await pageData(page);
  const apiNames = rows.map(row => (row.name || '').trim());
  expect(apiNames.filter(name => name.startsWith(PREFIX))).toEqual([PREFIX + 'first', PREFIX + 'second']);
  expect(await legacyNames(page)).toEqual(apiNames);

  const blockRow = rows.find(row => row.id === block.id);
  expect(blockRow.configMode).toBe('block');
  expect(blockRow.rawContent).toContain('listen 19562;');
});
