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
/** 舊頁「確定」按鈕文字（英文字典含 &nbsp;） */
const okName = () => spaced(messages['commonStr.ok'].replaceAll('&nbsp;', '').trim());
const okButton = scope => scope.getByRole('button', { name: okName(), exact: true });
const footer = modal => modal.locator('.ant-modal-footer');
const CJK = /\p{Script=Han}/u;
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
  await page.waitForLoadState('networkidle');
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

test('name column keeps short names on one line', async ({ page }) => {
  const name = PREFIX + 'proxy_timeout';
  await addDirective(page, name, '10s');
  await addBlock(page, '# ' + PREFIX + 'width\nlisten 19575;\nproxy_pass 127.0.0.1:9000; # ' + 'x'.repeat(200));
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const box = await rowOf(page, name).locator('.stream-name').boundingBox();
  // 最多折成兩行；逐字直排時高度會是字數乘行高（修正前實測 368px）
  expect(box.height).toBeLessThan(70);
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

// ---------- 設定精靈、模板、預覽 ----------

const GUIDE_NAMES = ['log_format basic', 'access_log', 'open_log_file_cache'];

test('guide confirms and replaces legacy entries only', async ({ page }) => {
  const known = new Set((await pageData(page)).map(row => row.id));
  try {
    await addDirective(page, 'access_log', '/tmp/' + PREFIX + 'old.log');
    const oldAccess = (await pageData(page)).find(row => !known.has(row.id) && row.name === 'access_log');
    const block = await addBlock(page, '# ' + PREFIX + 'guard\nlisten 19574;\nproxy_pass 127.0.0.1:9000;');
    await open(page);

    // 勾選 → 確認框 → 確定
    await button(toolbar(page), 'httpStr.guide').click();
    let guide = dialog(page, 'httpStr.guide');
    await expect(guide).toBeVisible();
    await expect(guide.locator('#logStatus')).not.toBeChecked();
    await expect(guide).toContainText(messages['httpStr.logStatusTips']);
    await guide.locator('#logStatus').check();
    await button(footer(guide), 'commonStr.submit').click();
    await expect(confirmBox(page)).toBeVisible();
    for (const word of ['log_format', 'access_log', 'open_log_file_cache']) await expect(confirmBox(page)).toContainText(word);
    await expect(confirmBox(page)).toContainText(messages['stream.guideConfirm']);
    const reload = listed(page);
    await confirmBox(page).locator('.ant-btn-primary').click();
    await reload;
    await expect(guide).toBeHidden();

    const after = await pageData(page);
    for (const name of GUIDE_NAMES) expect(after.filter(row => row.name === name && row.configMode !== 'block').length, name).toBeGreaterThanOrEqual(1);
    expect(after.some(row => row.id === oldAccess.id)).toBe(false);
    expect(after.find(row => row.id === block.id)).toMatchObject({ configMode: 'block' });
    await expect(rowOf(page, 'log_format basic')).toHaveCount(1);
    await expect(rowOf(page, 'access_log')).toHaveCount(1);
    await expect(rowOf(page, 'open_log_file_cache')).toHaveCount(1);

    // 勾選 → 取消：沒有請求，列表不變
    const snapshot = await pageData(page);
    let sent = 0;
    await page.route('**/adminPage/stream/addGiudeOver*', route => { sent++; return route.continue(); });
    await button(toolbar(page), 'httpStr.guide').click();
    guide = dialog(page, 'httpStr.guide');
    await guide.locator('#logStatus').check();
    await button(footer(guide), 'commonStr.submit').click();
    await expect(confirmBox(page)).toBeVisible();
    await button(confirmBox(page), 'commonStr.close').click();
    await expect(confirmBox(page)).toHaveCount(0);
    await expect(guide).toBeVisible();
    expect(sent).toBe(0);
    expect(await pageData(page)).toEqual(snapshot);
    await button(footer(guide), 'commonStr.close').click();
    await expect(guide).toBeHidden();

    // 不勾送出：沒有確認框，列表不變（舊行為）
    await button(toolbar(page), 'httpStr.guide').click();
    guide = dialog(page, 'httpStr.guide');
    await expect(guide.locator('#logStatus')).not.toBeChecked();
    await button(footer(guide), 'commonStr.submit').click();
    await expect(guide).toBeHidden();
    await expect(confirmBox(page)).toHaveCount(0);
    expect(sent).toBe(1);
    expect(await pageData(page)).toEqual(snapshot);
  } finally {
    // 精靈建立的三筆（連同其他可能新建的列）都不留給其他 spec
    extraIds.push(...(await pageData(page)).filter(row => !known.has(row.id)).map(row => row.id));
  }
});

async function createTemplate(page, name, params) {
  await json(await csrfPost(page, '/adminPage/template/addOver', { form: { id: '', name, groupName: 'upstream_ext', def: '', paramJson: JSON.stringify(params) } }));
  const data = await json(await page.request.get('/adminPage/template/pageData'));
  return data.groups.flatMap(group => group.templates).find(row => row.name === name);
}

/** picker 開啟動畫結束、搜尋框拿到焦點後才按鍵（動畫中按 Esc 可能不會關） */
async function waitPickerReady(picker) {
  await expect(picker).not.toHaveClass(/ant-zoom-enter/);
  await expect(picker.locator('input')).toBeFocused();
}

async function pickTemplate(page, name) {
  await button(toolbar(page), 'upstreamStr.selectTemplateAsParam').click();
  const picker = dialog(page, 'templatePickerStr.title');
  await expect(picker).toBeVisible();
  await picker.getByRole('option', { name, exact: true }).click();
  await okButton(footer(picker)).click();
  await expect(picker).toBeHidden();
}

// E-585：groupI18n 是靜態對照表；開picker 不該為了拿它打整份 template/pageData（1+2N 查詢）
test('template picker opens without fetching the heavy template pageData', async ({ page }) => {
  await open(page);
  let pageDataCalls = 0;
  page.on('request', r => { if (r.url().includes('/adminPage/template/pageData')) pageDataCalls++; });

  await button(toolbar(page), 'upstreamStr.selectTemplateAsParam').click();
  const picker = dialog(page, 'templatePickerStr.title');
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('listbox')).toBeVisible(); // 載入完成、分組與選項都畫出來
  await expect(picker.getByRole('group').first()).toBeVisible();

  expect(pageDataCalls, 'TemplatePicker 不該為了 groupI18n 打整份 template/pageData').toBe(0);
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
});

test('add from template copies params', async ({ page }) => {
  const tpl = await createTemplate(page, PREFIX + 'tpl', [{ name: PREFIX + 'p1', value: 'v1' }, { name: PREFIX + 'p2', value: 'v2' }]);
  const empty = await createTemplate(page, PREFIX + 'tpl-empty', []);
  try {
    expect(tpl).toBeTruthy();
    expect(empty).toBeTruthy();
    await open(page);
    const count = (await pageData(page)).length;

    let reload = listed(page);
    await pickTemplate(page, tpl.name);
    await reload;
    await expect(rows(page)).toHaveCount(count + 2);
    await expect(rowOf(page, PREFIX + 'p1')).toContainText('v1');
    await expect(rowOf(page, PREFIX + 'p2')).toContainText('v2');
    const created = (await pageData(page)).filter(row => (row.name || '').startsWith(PREFIX + 'p'));
    expect(created.map(row => [row.name, row.value, row.configMode ?? 'legacy'])).toEqual([[PREFIX + 'p1', 'v1', 'legacy'], [PREFIX + 'p2', 'v2', 'legacy']]);

    // Esc 關閉：不新增
    await button(toolbar(page), 'upstreamStr.selectTemplateAsParam').click();
    const picker = dialog(page, 'templatePickerStr.title');
    await expect(picker).toBeVisible();
    await waitPickerReady(picker);
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(rows(page)).toHaveCount(count + 2);

    // 沒有參數的模板：成功、列數不變、沒有錯誤訊息
    reload = listed(page);
    await pickTemplate(page, empty.name);
    await reload;
    await expect(rows(page)).toHaveCount(count + 2);
    await expect(page.locator('.ant-message-error')).toHaveCount(0);
  } finally {
    const ids = [tpl, empty].filter(Boolean).map(row => row.id);
    if (ids.length) await json(await csrfPost(page, '/adminPage/template/del', { form: { id: ids.join(',') } }));
  }
});

test('whole stream preview', async ({ page }) => {
  await addDirective(page, PREFIX + 'prev', 'on');
  await open(page);
  const expected = await json(await csrfPost(page, '/adminPage/main/preview', { form: { type: 'stream' } }));
  expect(expected).toContain(PREFIX + 'prev');
  await button(toolbar(page), 'commonStr.preview').click();
  const modal = dialog(page, 'commonStr.preview');
  await expect(modal).toBeVisible();
  await expect.poll(() => modal.locator('.code-text').textContent()).toBe(expected);
  await expect(modal.locator('input, textarea, [contenteditable]')).toHaveCount(0);
  await button(footer(modal), 'commonStr.close').click();
  await expect(modal).toBeHidden();
});

test('english labels', async ({ page }) => {
  try {
    await json(await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } }));
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
    // 其他 spec 的資料可能含中文，列表固定回空，只看頁面自己的文字
    await page.route('**/adminPage/stream/pageData*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj: [] }) }));
    await open(page);
    expect(await page.locator('#app').textContent()).not.toMatch(CJK);

    await button(toolbar(page), 'stream.add').click();
    const editor = dialog(page, 'blockEditorStr.title');
    await expect(editor).toBeVisible();
    expect(await editor.textContent()).not.toMatch(CJK);
    await page.locator('#blockClose').click();
    await expect(editor).toBeHidden();

    await button(toolbar(page), 'blockEditorStr.addDirective').click();
    const add = dialog(page, 'stream.add');
    await expect(add).toBeVisible();
    expect(await add.textContent()).not.toMatch(CJK);
    await button(footer(add), 'commonStr.close').click();
    await expect(add).toBeHidden();

    await button(toolbar(page), 'httpStr.guide').click();
    const guide = dialog(page, 'httpStr.guide');
    await expect(guide).toBeVisible();
    expect(await guide.textContent()).not.toMatch(CJK);
    await guide.locator('#logStatus').check();
    await button(footer(guide), 'commonStr.submit').click();
    await expect(confirmBox(page)).toBeVisible();
    expect(await confirmBox(page).textContent()).not.toMatch(CJK);
    await button(confirmBox(page), 'commonStr.close').click();
    await button(footer(guide), 'commonStr.close').click();
    await expect(guide).toBeHidden();

    // 內建模板名稱含中文括號，只檢查選擇器的框架文字
    await button(toolbar(page), 'upstreamStr.selectTemplateAsParam').click();
    const picker = dialog(page, 'templatePickerStr.title');
    await expect(picker).toBeVisible();
    expect(await picker.locator('.ant-modal-title').textContent()).not.toMatch(CJK);
    expect(await footer(picker).textContent()).not.toMatch(CJK);
    expect(await picker.locator('input').getAttribute('placeholder')).not.toMatch(CJK);
    await waitPickerReady(picker);
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();

    await page.route('**/adminPage/stream/del*', route => route.abort());
    await page.unroute('**/adminPage/stream/pageData*');
    await page.route('**/adminPage/stream/pageData*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, status: '200', obj: [{ id: 'e562-fake', name: PREFIX + 'en', value: 'x', configMode: 'legacy' }] }) }));
    await page.reload();
    await rows(page).first().locator('input[type=checkbox]').check();
    await button(toolbar(page), 'commonStr.delAll').click();
    expect(await confirmBox(page).textContent()).not.toMatch(CJK);
    await confirmBox(page).locator('.ant-btn-primary').click();
    await expect(toast(page, messages['commonStr.requestFailed'])).toBeVisible();
    expect(messages['commonStr.requestFailed']).not.toMatch(CJK);
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});
