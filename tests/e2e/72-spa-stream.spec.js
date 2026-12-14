const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

const url = '/adminPage/stream';
// 本 spec 建立的 stream 名稱都以這個前綴開頭，清理時只刪這些
const PREFIX = 'e562-';
let messages;
// 名稱不帶前綴的列（例如照 brief 用 proxy_timeout 建的指令），測試記下 id，afterEach 一併刪掉
let extraIds = [];

/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function spaced(text) {
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}
const label = key => spaced(messages[key]);
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const button = (scope, key) => scope.getByRole('button', { name: label(key), exact: true });
const toolbar = page => page.locator('#app .spa-toolbar');
const rows = page => page.locator('#app tbody tr.ant-table-row');
const rowOf = (page, name) => rows(page).filter({ has: page.locator('.stream-name', { hasText: new RegExp('^' + escapeRe(name) + '$') }) });
const rowWith = (page, text) => rows(page).filter({ hasText: text });
const names = async page => (await rows(page).locator('.stream-name').allTextContents()).map(text => text.trim());
const dialog = (page, key) => page.locator('.ant-modal-wrap:visible .ant-modal')
  .filter({ has: page.locator('.ant-modal-title', { hasText: new RegExp('^' + escapeRe(messages[key]) + '$') }) });
const confirmBox = page => page.locator('.ant-modal-confirm:visible');
const toast = (page, text) => page.locator('.ant-message-notice').filter({ hasText: text }).last();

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
  ids.push(...extraIds);
  extraIds = [];
  if (ids.length) await json(await csrfPost(page, url + '/del', { form: { id: ids.join(',') } }));
}

/** 舊頁列表的名稱欄（第 2 欄） */
async function legacyNames(page) {
  await page.goto(url + '?legacy=1');
  return (await page.locator('.layui-body table.layui-table > tbody > tr > td:nth-child(2)').allTextContents()).map(text => text.trim());
}

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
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

// ---------- Vue 頁 ----------

async function addDirective(page, name, value = 'off') {
  await json(await csrfPost(page, url + '/addOver', { form: { name, value } }));
}

async function addBlock(page, rawContent, header = 'server') {
  return json(await csrfPost(page, url + '/saveBlock', { form: { header, rawContent } }));
}

async function open(page) {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.stream']);
  await expect(page.locator('#app .ant-table')).toBeVisible();
}

async function legacy(page) {
  await expect(page).toHaveURL(/legacy=1/);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('.layui-body .layui-table').first()).toBeVisible();
}

/** 等清單重新載入 */
function listed(page) {
  return page.waitForResponse(r => r.url().includes('/adminPage/stream/pageData') && r.ok());
}

test('loads Vue version by default', async ({ page }) => {
  await open(page);
  await expect(page.locator('script[src*="/js/spa/stream.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-table')).toHaveCount(0);
  await expect(page.locator('#app h1')).toHaveCount(1);
  await expect(page.locator('#app .spa-breadcrumb .ant-breadcrumb-link')).toHaveText([messages['commonStr.home'], messages['menuStr.stream']]);
  const bar = toolbar(page);
  for (const key of ['stream.add', 'blockEditorStr.addDirective', 'httpStr.guide', 'upstreamStr.selectTemplateAsParam', 'commonStr.preview', 'commonStr.delAll']) {
    await expect(button(bar, key)).toBeVisible();
  }
  const headers = (await page.locator('#app thead th').allTextContents()).map(text => text.trim()).filter(Boolean);
  expect(headers).toEqual([messages['commonStr.name'], messages['commonStr.value'], messages['commonStr.operation']]);
});

test('legacy=1 shows old page', async ({ page }) => {
  await page.goto(url + '?legacy=1');
  await expect(page.locator('#windowDiv')).toHaveCount(1);
  await expect(page.locator('.layui-table').first()).toBeVisible();
  await expect(page.locator('#app')).toHaveCount(0);
});

for (const [name, pattern, response] of [
  ['bundle 404', '**/js/spa/stream.js*', { status: 404, body: '' }],
  ['bundle runtime error', '**/js/spa/stream.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }],
]) {
  test('falls back on ' + name, async ({ page }) => {
    await page.route(pattern, route => route.fulfill(response));
    await page.goto(url);
    await legacy(page);
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/stream/pageData*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await page.goto(url);
  await expect(page.locator('#app .ant-alert-error')).toContainText(messages['spaStr.loadFailed']);
  await expect(page.locator('#app .ant-table')).toHaveCount(0);
  await page.unroute(pattern);
  await button(page, 'spaStr.reload').click();
  await expect(page.locator('#app .ant-alert-error')).toHaveCount(0);
  await expect(page.locator('#app .ant-table')).toBeVisible();
});

test('session expired redirects to login', async ({ page, context }) => {
  const name = PREFIX + 'session';
  await addDirective(page, name);
  await open(page);
  await expect(rowOf(page, name)).toBeVisible();
  await context.clearCookies();
  await button(rowOf(page, name), 'commonStr.edit').click();
  await expect(page).toHaveURL(/adminPage\/login/);
  await login(page);
});

test('list matches legacy and shows literal text', async ({ page }) => {
  const name = PREFIX + '<b>x</b>';
  await addDirective(page, name, '<b>off</b>');
  const raw = '# ' + PREFIX + 'list\nlisten 19566;\nproxy_pass 127.0.0.1:9000;';
  await addBlock(page, raw);
  const legacyOrder = await legacyNames(page);

  await open(page);
  expect(await names(page)).toEqual(legacyOrder);
  await expect(rowOf(page, name)).toContainText('<b>off</b>');
  const pre = rowWith(page, '# ' + PREFIX + 'list').locator('pre');
  await expect(pre).toHaveText(raw);
  expect(await pre.evaluate(el => el.innerText.split('\n').length)).toBe(3);
  await expect(page.locator('#app b')).toHaveCount(0);

  // 不刪其他 spec 的資料：攔截 pageData 回空陣列看空狀態
  await page.route('**/adminPage/stream/pageData*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj: [] }) }));
  await page.reload();
  await expect(page.locator('#app h1')).toBeVisible();
  await expect(page.locator('#app tbody')).toContainText(messages['commonStr.noData']);
  await expect(rows(page)).toHaveCount(0);
});

test('long block line scrolls inside the table', async ({ page }) => {
  const marker = '# ' + PREFIX + 'long';
  await addBlock(page, marker + '\nlisten 19573;\nproxy_pass 127.0.0.1:9000; # ' + 'x'.repeat(200));
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const pre = rowWith(page, marker).locator('pre');
  await expect(pre).toBeVisible();
  expect(await pre.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  const tableWidth = await page.locator('#app .ant-table').evaluate(el => el.getBoundingClientRect().width);
  const appWidth = await page.locator('#app').evaluate(el => el.clientWidth);
  expect(tableWidth).toBeLessThanOrEqual(appWidth);
  expect(await page.locator('.layui-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

/** 新開的區塊編輯器：內文空白、沒有錯誤與預覽輸出 */
async function expectFreshEditor(page) {
  await expect(page.locator('#blockBody')).toHaveValue('');
  await expect(page.locator('#blockError')).toBeEmpty();
  await expect(page.locator('#blockOutput')).toBeHidden();
}

test('add block rejects outer stream and previews merge', async ({ page }) => {
  await addBlock(page, '# ' + PREFIX + 'saved\nlisten 19567;\nproxy_pass 127.0.0.1:9000;');
  await open(page);
  await button(toolbar(page), 'stream.add').click();
  await expect(page.locator('#blockHeader')).toBeVisible();
  await expect(page.locator('.ant-select').filter({ has: page.locator('#blockContext') })).toHaveClass(/ant-select-disabled/);
  await expectFreshEditor(page);

  await page.locator('#blockHeader').fill('server');
  await page.locator('#blockBody').fill('stream { proxy_timeout 1s; }');
  await page.locator('#blockParse').click();
  await expect(page.locator('#blockError')).toBeVisible();
  await expect(page.locator('#blockError')).not.toBeEmpty();
  await expect(page.locator('#blockBody')).toHaveValue('stream { proxy_timeout 1s; }');

  const before = await pageData(page);
  const draft = '# ' + PREFIX + 'draft\nlisten 19568;\nproxy_pass 127.0.0.1:9000;';
  await page.locator('#blockBody').fill(draft);
  await page.locator('#blockPreview').click();
  await expect(page.locator('#blockOutput')).toContainText('listen 19567;');
  await expect(page.locator('#blockOutput')).toContainText('listen 19568;');
  await expect(page.locator('#blockOutput')).toContainText('stream {');
  await page.locator('#blockClose').click();
  await expect(page.locator('#blockBody')).toBeHidden();
  expect(await pageData(page)).toEqual(before);

  await button(toolbar(page), 'stream.add').click();
  await expectFreshEditor(page);
  await page.locator('#blockHeader').fill('server');
  await page.locator('#blockBody').fill(draft);
  const reload = listed(page);
  await page.locator('#blockSave').click();
  await reload;
  await expect(page.locator('#blockSave')).toBeHidden();
  await expect(rowWith(page, '# ' + PREFIX + 'draft')).toHaveCount(1);
});

test('block syntax error shows in editor with caret', async ({ page }) => {
  await open(page);
  await button(toolbar(page), 'stream.add').click();
  await page.locator('#blockHeader').fill('server');
  // 第 3 行的引號沒有收尾（UNTERMINATED_QUOTE 回報引號所在位置）
  const bad = '# ' + PREFIX + 'bad\nlisten 19569;\nproxy_pass "127.0.0.1:9000;';
  await page.locator('#blockBody').fill(bad);
  await page.locator('#blockParse').click();
  await expect(page.locator('#blockError')).toBeVisible();
  await expect(page.locator('#blockError')).not.toBeEmpty();
  const lineStart = ('# ' + PREFIX + 'bad\nlisten 19569;\n').length;
  await expect.poll(() => page.locator('#blockBody').evaluate(el => el.selectionStart)).toBeGreaterThanOrEqual(lineStart);
  expect(await page.locator('#blockBody').evaluate(el => el.selectionStart)).toBeLessThanOrEqual(bad.length);
});

test('edit block row', async ({ page }) => {
  const marker = '# ' + PREFIX + 'edit';
  const raw = marker + '\nlisten 19570;\nproxy_pass 127.0.0.1:9000;';
  await addBlock(page, raw);
  await open(page);
  await button(rowWith(page, marker), 'commonStr.edit').click();
  await expect(page.locator('#blockHeader')).toHaveValue('server');
  await expect(page.locator('#blockBody')).toHaveValue(raw);
  await expect(page.locator('#name')).toHaveCount(0);
  await page.locator('#blockBody').fill(marker + '\nlisten 19571;\nproxy_pass 127.0.0.1:9000;');
  const reload = listed(page);
  await page.locator('#blockSave').click();
  await reload;
  await expect(page.locator('#blockSave')).toBeHidden();
  await expect(rowWith(page, marker)).toHaveCount(1);
  await expect(rowWith(page, marker)).toContainText('listen 19571;');
  await expect(rowWith(page, marker)).not.toContainText('listen 19570;');
});

test('directive add and edit', async ({ page }) => {
  const known = new Set((await pageData(page)).map(row => row.id));
  await open(page);
  await button(toolbar(page), 'blockEditorStr.addDirective').click();
  const add = dialog(page, 'stream.add');
  await expect(add).toBeVisible();
  await add.locator('.ant-btn-primary').click();
  await expect(toast(page, messages['stream.noname'])).toBeVisible();
  await expect(add).toBeVisible();

  await add.locator('#name').fill('proxy_timeout');
  await add.locator('#value').fill('10s');
  let reload = listed(page);
  await add.locator('.ant-btn-primary').click();
  await reload;
  await expect(add).toBeHidden();
  const created = (await pageData(page)).filter(row => !known.has(row.id));
  extraIds.push(...created.map(row => row.id));
  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({ name: 'proxy_timeout', value: '10s', configMode: 'legacy' });
  const index = (await pageData(page)).findIndex(row => row.id === created[0].id);
  const row = rows(page).nth(index);
  await expect(row.locator('.stream-name')).toHaveText('proxy_timeout');
  await expect(row).toContainText('10s');

  await button(row, 'commonStr.edit').click();
  const edit = dialog(page, 'stream.edit');
  await expect(edit).toBeVisible();
  await expect(edit.locator('#name')).toHaveValue('proxy_timeout');
  await expect(edit.locator('#value')).toHaveValue('10s');
  await edit.locator('#value').fill('20s');
  reload = listed(page);
  await edit.locator('.ant-btn-primary').click();
  await reload;
  await expect(edit).toBeHidden();
  await expect(rows(page).nth(index)).toContainText('20s');
  expect((await pageData(page)).find(r => r.id === created[0].id)).toMatchObject({ name: 'proxy_timeout', value: '20s' });
});

test('legacy overwrite of block row is blocked', async ({ page }) => {
  const block = await addBlock(page, '# ' + PREFIX + 'guard\nlisten 19572;\nproxy_pass 127.0.0.1:9000;');
  const res = await (await csrfPost(page, url + '/addOver', { form: { id: block.id, name: 'proxy_timeout', value: '1s' } })).json();
  expect(res.success).toBe(false);
  expect(res.msg).toBe(messages['blockEditorStr.legacyOverwriteBlocked']);
  const after = await json(await page.request.get(url + '/detail?id=' + block.id));
  expect(after.configMode).toBe('block');
  expect(after.rawContent).toContain('listen 19572;');
});

test('order up and down match legacy', async ({ page }) => {
  const [a, b] = [PREFIX + 'ord-a', PREFIX + 'ord-b'];
  await addDirective(page, a);
  await addDirective(page, b);
  await open(page);
  const mine = async () => (await names(page)).filter(n => n === a || n === b);
  expect(await mine()).toEqual([a, b]);

  let reload = listed(page);
  await button(rowOf(page, b), 'commonStr.up').click();
  await reload;
  await expect.poll(mine).toEqual([b, a]);

  reload = listed(page);
  await button(rowOf(page, b), 'commonStr.down').click();
  await reload;
  await expect.poll(mine).toEqual([a, b]);
  const vue = await names(page);
  expect(await legacyNames(page)).toEqual(vue);

  // 第一列再上移、最後一列再下移：不出錯、順序不變
  await open(page);
  reload = listed(page);
  await button(rows(page).first(), 'commonStr.up').click();
  await reload;
  reload = listed(page);
  await button(rows(page).last(), 'commonStr.down').click();
  await reload;
  await expect(page.locator('.ant-message-error')).toHaveCount(0);
  expect(await names(page)).toEqual(vue);
});

test('delete and batch delete', async ({ page }) => {
  for (const suffix of ['del-1', 'del-2', 'del-3']) await addDirective(page, PREFIX + suffix);
  await open(page);
  await button(toolbar(page), 'commonStr.delAll').click();
  await expect(toast(page, messages['commonStr.unselected'])).toBeVisible();
  await expect(confirmBox(page)).toHaveCount(0);

  await rowOf(page, PREFIX + 'del-1').locator('input[type=checkbox]').check();
  await rowOf(page, PREFIX + 'del-2').locator('input[type=checkbox]').check();
  await button(toolbar(page), 'commonStr.delAll').click();
  await confirmBox(page).locator('.ant-btn-primary').click();
  await expect(rowOf(page, PREFIX + 'del-1')).toHaveCount(0);
  await expect(rowOf(page, PREFIX + 'del-2')).toHaveCount(0);
  await expect(rowOf(page, PREFIX + 'del-3')).toHaveCount(1);

  await button(rowOf(page, PREFIX + 'del-3'), 'commonStr.del').click();
  await confirmBox(page).locator('.ant-btn-primary').click();
  await expect(rowOf(page, PREFIX + 'del-3')).toHaveCount(0);
  expect((await pageData(page)).filter(row => (row.name || '').startsWith(PREFIX + 'del-'))).toHaveLength(0);
});
