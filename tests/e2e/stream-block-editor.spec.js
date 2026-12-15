const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

// E-562：/adminPage/stream 預設為 Vue 頁；工具列按鈕與編輯鈕改用 #app 內的按鈕文字
let messages;

/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function spaced(text) {
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}
const button = (scope, key) => scope.getByRole('button', { name: spaced(messages[key]), exact: true });
const addBlock = page => button(page.locator('#app .spa-toolbar'), 'stream.add').click();
const editRow = (page, text) => button(page.locator('#app tr', { hasText: text }), 'commonStr.edit').click();

/** 以 id 找列：取該列區塊內容的第一行當作 #app tr 的 hasText */
async function rowText(page, id) {
  const rows = (await (await page.request.get('/adminPage/stream/pageData')).json()).obj;
  return rows.find(r => r.id === id).rawContent.split('\n')[0];
}

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});

test('Stream preview combines persisted sources with unsaved draft without saving it', async ({ page }) => {
  const created = await csrfPost(page, '/adminPage/stream/saveBlock', { form: { header: 'server', rawContent: 'listen 19401;\nproxy_pass 127.0.0.1:9000;' } });
  const saved = await created.json();
  expect(saved.success).toBeTruthy();
  const id = saved.obj.id;
  try {
    await page.goto('/adminPage/stream');
    await addBlock(page);
    await page.locator('#blockHeader').fill('server');
    const draft = '# <img src=x onerror="window.previewXss=1">\nlisten 19402;\nproxy_pass 127.0.0.1:9000;';
    await page.locator('#blockBody').fill(draft);
    await page.locator('#blockPreview').click();
    await expect(page.locator('#blockOutput')).toContainText('listen 19401;');
    await expect(page.locator('#blockOutput')).toContainText('listen 19402;');
    await expect(page.locator('#blockOutput')).toContainText('stream {');
    await expect(page.locator('#blockOutput')).toContainText('<img src=x');
    expect(await page.evaluate(() => window.previewXss)).toBeUndefined();
    await expect(page.locator('#blockBody')).toHaveValue(draft);
    await page.locator('#blockBody').fill('listen 19402;\n}');
    await page.locator('#blockPreview').click();
    await expect(page.locator('#blockError')).not.toBeEmpty();
    await expect(page.locator('#blockBody')).toHaveValue('listen 19402;\n}');
    await page.locator('#blockClose').click();
    await editRow(page, await rowText(page, id));
    await expect(page.locator('#blockBody')).toHaveValue('listen 19401;\nproxy_pass 127.0.0.1:9000;');
    await page.locator('#blockBody').fill('listen 19403;\nproxy_pass 127.0.0.1:9000;');
    await page.locator('#blockPreview').click();
    await expect(page.locator('#blockOutput')).toContainText('listen 19403;');
    await expect(page.locator('#blockOutput')).not.toContainText('listen 19401;');
    await page.reload();
    await expect(page.locator('#app h1')).toBeVisible();
    await expect(page.locator('#app tr', { hasText: 'listen 19402;' })).toHaveCount(0);
    await expect(page.locator('#app tr', { hasText: 'listen 19403;' })).toHaveCount(0);
    await expect(page.locator('#app tr', { hasText: 'listen 19401;' })).toHaveCount(1);
  } finally {
    await csrfPost(page, '/adminPage/stream/del', { form: { id } });
  }
});

test('three Stream server blocks retain distinct bodies and reject outer stream without losing input', async ({ page }) => {
  await page.goto('/adminPage/stream');
  const ids = [];
  for (let i = 0; i < 3; i++) {
    await addBlock(page);
    await expect(page.locator('#blockHeader')).toBeVisible();
    // 每次重開都是空白草稿，上一次的錯誤與預覽不殘留
    await expect(page.locator('#blockBody')).toHaveValue('');
    await expect(page.locator('#blockError')).toBeEmpty();
    await expect(page.locator('#blockOutput')).toBeHidden();
    await page.locator('#blockHeader').fill('server');
    await page.locator('#blockBody').fill('# e287_stream_' + i + '\nlisten ' + (9200 + i) + ';\nproxy_pass 127.0.0.1:9000;');
    const listed = page.waitForResponse(r => r.url().includes('/adminPage/stream/pageData') && r.ok());
    await page.locator('#blockSave').click();
    await listed;
    await expect(page.locator('#blockSave')).toBeHidden();
    await expect(page.locator('#app tr', { hasText: '# e287_stream_' + i })).toHaveCount(1);
    ids.push((await (await page.request.get('/adminPage/stream/pageData')).json()).obj.find(r => (r.rawContent ?? '').includes('# e287_stream_' + i)).id);
  }
  for (let i = 0; i < 3; i++) {
    await editRow(page, await rowText(page, ids[i]));
    await expect(page.locator('#blockHeader')).toHaveValue('server');
    await expect(page.locator('#blockBody')).toHaveValue('# e287_stream_' + i + '\nlisten ' + (9200 + i) + ';\nproxy_pass 127.0.0.1:9000;');
    await page.locator('#blockClose').click();
  }
  await addBlock(page);
  await expect(page.locator('#blockBody')).toHaveValue('');
  await expect(page.locator('#blockError')).toBeEmpty();
  await expect(page.locator('#blockOutput')).toBeHidden();
  await page.locator('#blockBody').fill('stream { server { listen 9300; } }');
  await page.locator('#blockParse').click();
  await expect(page.locator('#blockError')).not.toBeEmpty();
  await expect(page.locator('#blockBody')).toHaveValue('stream { server { listen 9300; } }');
  for (const id of ids) await csrfPost(page, '/adminPage/stream/del', { form: { id } });
});
