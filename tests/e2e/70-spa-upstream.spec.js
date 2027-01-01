const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, login, csrfPost, loginAs, apiPost, createLimitedAdmin, newSessionAs } = require('./helpers');
const { fixturePass } = require('./test-env');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const url = '/adminPage/upstream';
// 本 spec 建立的 upstream 名稱都以這個前綴開頭，清理時只刪這些
const PREFIX = 'e561-';
const TPL_PREFIX = 'e561-tpl-';
const SECRET = 'e561-vue-secret';
const LIMITED = { name: 'e561-vue-limited', pass: fixturePass('e561-vue-limited-pass') };
const MAIL_BASE = { mail_host: 'smtp.e561.local', mail_port: '2525', mail_from: 'e561@example.com', mail_user: 'e561-user', mail_ssl: 'false', mail_interval: '7' };
const CJK = /[一-鿿]/;
let messages;
let root;
let originalMail;
let originalMonitor;

/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function spaced(text) {
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}
const label = key => spaced(messages[key]);
/** 舊頁「確定」按鈕文字（英文字典含 &nbsp;） */
const okName = () => spaced(messages['commonStr.ok'].replaceAll('&nbsp;', '').trim());
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const button = (scope, key) => scope.getByRole('button', { name: label(key), exact: true });
const okButton = scope => scope.getByRole('button', { name: okName(), exact: true });
const toolbar = page => page.locator('#app .spa-toolbar');
const rows = page => page.locator('#app tbody tr.ant-table-row');
const rowOf = (page, name) => rows(page).filter({ has: page.locator('.upstream-name', { hasText: new RegExp('^' + escapeRe(name) + '$') }) });
const actions = (page, name) => rowOf(page, name).locator('.actions');
const names = async page => (await rows(page).locator('.upstream-name').allTextContents()).map(text => text.trim());
const dialog = (page, key) => page.locator('.ant-modal-wrap:visible .ant-modal')
  .filter({ has: page.locator('.ant-modal-title', { hasText: new RegExp('^' + escapeRe(messages[key]) + '$') }) });
const footer = modal => modal.locator('.ant-modal-footer');
const confirmBox = page => page.locator('.ant-modal-confirm:visible');
const toast = (page, text) => page.locator('.ant-message-notice').filter({ hasText: text }).last();
const headerTexts = async page => (await page.locator('#app thead th').allTextContents()).map(text => text.trim());
const pageOf = scope => (typeof scope.page === 'function' ? scope.page() : scope);
const selectOf = (scope, id) => scope.locator('.ant-select').filter({ has: pageOf(scope).locator('#' + id) });
const serverRows = modal => modal.locator('.server-rows tbody tr.ant-table-row');

async function pick(page, id, text) {
  await selectOf(page, id).locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: new RegExp('^' + escapeRe(text) + '$') }).click();
  await expect(selectOf(page, id).locator('.ant-select-selection-item')).toHaveText(text);
}

async function json(res) {
  const body = await res.json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

async function pageData(page, query = '?curr=1&limit=1000') {
  return json(await page.request.get(url + '/pageData' + query));
}

/** 以舊版 addOver 建一筆舊模式（非區塊）upstream */
async function createUpstream(page, name, servers, extra = {}, params = []) {
  const upstream = { id: '', name, proxyType: 0, tactics: '', monitor: 0, ...extra };
  const serverRows = servers.map(server => ({ status: 'none', enable: 1, ...server }));
  await json(await csrfPost(page, url + '/addOver', {
    form: {
      upstreamJson: JSON.stringify(upstream),
      upstreamParamJson: JSON.stringify(params),
      upstreamServerJson: JSON.stringify(serverRows),
    },
  }));
  return (await pageData(page)).records.find(row => row.name === name);
}

async function createBlock(page, name, rawContent = 'server 127.0.0.1:18561;', proxyType = 0) {
  return json(await csrfPost(page, url + '/saveBlock', { form: { id: '', name, proxyType, rawContent, convertLegacy: 'false' } }));
}

async function detail(page, id) {
  return json(await page.request.get(url + '/detail?id=' + id));
}

async function setMonitorSetting(api, mail, upstreamMonitor) {
  await json(await apiPost(api, url + '/upstreamOver', { form: { mail, upstreamMonitor } }));
}

async function getMail(api) {
  return json(await apiPost(api, '/adminPage/admin/getMailSetting', { form: {} }));
}

async function saveMail(api, form) {
  await json(await apiPost(api, '/adminPage/admin/updateMailSetting', { form }));
}

async function allTemplates(page) {
  const data = await json(await page.request.get('/adminPage/template/pageData'));
  return data.groups.flatMap(group => group.templates);
}

async function cleanup(page) {
  const ids = (await pageData(page)).records.filter(row => row.name.startsWith(PREFIX)).map(row => row.id);
  if (ids.length) await json(await csrfPost(page, url + '/del', { form: { id: ids.join(',') } }));
  const tpl = (await allTemplates(page)).filter(row => row.name.startsWith(TPL_PREFIX)).map(row => row.id);
  if (tpl.length) await json(await csrfPost(page, '/adminPage/template/del', { form: { id: tpl.join(',') } }));
  // 恢復每頁筆數
  await page.request.get(url + '/pageData?curr=1&limit=10');
}

/** 開 Vue 頁；預設先把 session 每頁筆數調大，避免其他 spec 的資料把本檔的列擠到第 2 頁 */
async function open(page, { suffix = '', limit = 100 } = {}) {
  if (limit) await page.request.get(`${url}/pageData?curr=1&limit=${limit}`);
  await page.goto(url + suffix);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.upstream']);
  await expect(page.locator('#app .ant-table')).toBeVisible();
}

/** pageData 回的名稱，依回傳順序 */
async function apiNames(page, query) {
  return (await pageData(page, query)).records.map(row => row.name.trim());
}

/** 等清單重新載入 */
function listed(page) {
  return page.waitForResponse(r => r.url().includes('/adminPage/upstream/pageData') && r.ok());
}

/** 建一個指向 upstream 的 TCP 反向代理，回傳 server id */
async function createStreamServer(page, upstreamId, listen) {
  const saved = await (await csrfPost(page, '/adminPage/server/addOver', { form: {
    serverJson: JSON.stringify({ proxyType: 1, proxyUpstreamId: upstreamId, listen, enable: true }),
    serverParamJson: '[]',
    locationJson: '[]',
  } })).json();
  expect(saved.success, JSON.stringify(saved)).toBeTruthy();
  const list = await (await page.request.get('/adminPage/server/pageData', { params: { keywords: listen } })).json();
  expect(list.success).toBe(true);
  const server = list.obj.records.find(record => record.listen === listen);
  expect(server?.id).toBeTruthy();
  return server.id;
}

async function openMonitor(page) {
  await button(toolbar(page), 'upstreamStr.upstreamMonitor').click();
  const modal = dialog(page, 'upstreamStr.upstreamMonitor');
  await expect(modal).toBeVisible();
  return modal;
}

/** SMTP 設定在「管理員管理」頁的卡片 */
async function openSmtp(page) {
  await page.goto('/adminPage/admin');
  const card = page.locator('#smtp-card');
  await expect(card.locator('#mail_host')).toBeVisible();
  return card;
}

async function openEdit(page, name) {
  await button(actions(page, name), 'commonStr.edit').click();
}

async function withLimited(browser, fn) {
  const id = await createLimitedAdmin(root, LIMITED);
  const ctx = await newSessionAs(browser, LIMITED.name, LIMITED.pass);
  try {
    const page = await ctx.newPage();
    await page.goto(url);
    await expect(page.locator('#app h1')).toHaveText(messages['menuStr.upstream']);
    await fn(page);
  } finally {
    await ctx.close();
    await apiPost(root, '/adminPage/admin/del', { form: { id } });
  }
}

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  originalMail = await getMail(root);
  originalMonitor = await json(await apiPost(root, url + '/upstreamStatus', { form: {} }));
});

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  await cleanup(page);
  await setMonitorSetting(root, originalMonitor.mail ?? '', 'false');
  await saveMail(root, { ...MAIL_BASE, mail_pass: SECRET });
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await login(page);
  await cleanup(page);
  await page.close();
  await setMonitorSetting(root, originalMonitor.mail ?? '', originalMonitor.upstreamMonitor ?? 'false');
  // 盡力還原：六欄還原原值；密碼 API 不回明文，只能留空保留
  await saveMail(root, {
    mail_host: originalMail.mail_host ?? '', mail_port: originalMail.mail_port ?? '', mail_from: originalMail.mail_from ?? '',
    mail_user: originalMail.mail_user ?? '', mail_ssl: originalMail.mail_ssl ?? 'true', mail_interval: originalMail.mail_interval ?? '',
    mail_pass: '',
  });
  await root.dispose();
});

test('pageData lists structured servers', async ({ page }) => {
  const name = PREFIX + 'pagedata';
  await createUpstream(page, name, [
    { server: '10.0.0.1', port: 80, weight: 2, failTimeout: 10, maxFails: 3, maxConns: 5, param: 'backup' },
    { server: '::1', port: 8080 },
  ]);

  const res = await page.request.get(`${url}/pageData?curr=1&keywords=${encodeURIComponent('pagedata')}`);
  const text = await res.text();
  expect(text).not.toContain('serverStr');
  const body = JSON.parse(text);
  expect(body.success, text).toBe(true);
  const obj = body.obj;

  expect(obj.count).toBeGreaterThanOrEqual(1);
  expect(typeof obj.upstreamMonitor).toBe('boolean');
  const row = obj.records.find(item => item.name === name);
  expect(row).toBeTruthy();
  expect(row.servers.length).toBe(2);
  // 序列化器不輸出 null 欄位：填滿的那台每個鍵都在，空欄位的那台缺鍵視同 null
  const [full, sparse] = row.servers;
  for (const key of ['server', 'port', 'weight', 'failTimeout', 'maxFails', 'maxConns', 'status', 'param', 'monitorStatus']) {
    expect(full, key).toHaveProperty(key);
  }
  expect(full).toMatchObject({ server: '10.0.0.1', port: 80, weight: 2, failTimeout: 10, maxFails: 3, maxConns: 5, param: 'backup' });
  for (const key of ['server', 'port', 'status', 'monitorStatus']) expect(sparse, key).toHaveProperty(key);
  for (const key of ['weight', 'failTimeout', 'maxFails', 'maxConns']) expect(sparse[key] ?? null, key).toBeNull();
  expect(row.servers.map(server => server.server)).toEqual(['10.0.0.1', '::1']);
});

// ---------- Vue 頁 ----------

test('loads Vue version by default', async ({ page }) => {
  await open(page);
  await expect(page.locator('script[src*="/js/spa/upstream.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-table')).toHaveCount(0);
  await expect(page.locator('#app h1')).toHaveCount(1);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.upstream']);
  await expect(page.locator('#app .spa-breadcrumb .ant-breadcrumb-link')).toHaveText([messages['commonStr.home'], messages['menuStr.upstream']]);
  const bar = toolbar(page);
  for (const key of ['upstreamStr.addBlock', 'upstreamStr.add', 'upstreamStr.upstreamMonitor', 'commonStr.delAll', 'commonStr.search']) {
    await expect(button(bar, key)).toBeVisible();
  }
  await expect(page.locator('#upstream-keywords')).toHaveAttribute('aria-label', messages['commonStr.search']);
  expect(await headerTexts(page)).toEqual(expect.arrayContaining([
    messages['upstreamStr.proxyType'], messages['commonStr.name'], messages['commonStr.descr'], messages['upstreamStr.strategy'],
    messages['upstreamStr.server'], messages['commonStr.operation'],
  ]));
});

for (const [name, pattern, response, textOf] of [
  ['bundle 404', '**/js/spa/upstream.js*', { status: 404, body: '' }, dictionaryText],
  ['bundle runtime error', '**/js/spa/upstream.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }, dictionaryText],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }, builtInText],
]) {
  test('shows load failure on ' + name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(pattern, route => route.fulfill(response));
    await expectStaysOnLoadFailure(page, url, text, '.layui-body .layui-table, .page-shell-body .layui-table');
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/upstream/pageData*';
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
  await createUpstream(page, name, [{ server: '10.0.0.3', port: 80 }]);
  await open(page);
  await expect(rowOf(page, name)).toBeVisible();
  await page.waitForLoadState('networkidle');
  await context.clearCookies();
  await openEdit(page, name);
  await expect(page).toHaveURL(/adminPage\/login/);
  await login(page);
});

test('paging search and order match pageData', async ({ page }) => {
  for (let i = 1; i <= 12; i++) await createUpstream(page, PREFIX + 'pg-' + String(i).padStart(2, '0'), [{ server: '10.1.0.' + i, port: 80 }]);
  const page1 = await apiNames(page, '?curr=1&limit=10');
  const page2 = await apiNames(page, '?curr=2&limit=10');
  const matched = await apiNames(page, '?curr=1&limit=10&keywords=' + encodeURIComponent(PREFIX + 'pg-1'));
  await open(page, { limit: 10 });
  await expect(rows(page)).toHaveCount(10);
  expect(await names(page)).toEqual(page1);
  await page.locator('#app .ant-pagination-item-2').click();
  await expect(page.locator('#app .ant-pagination-item-active')).toHaveText('2');
  await expect.poll(() => names(page)).toEqual(page2);

  let requests = 0;
  page.on('request', r => { if (r.url().includes('/adminPage/upstream/pageData')) requests++; });
  const before = await names(page);
  await page.locator('#upstream-keywords').fill(PREFIX + 'pg-1');
  await page.locator('#upstream-keywords').press('Enter');
  await page.waitForTimeout(500);
  expect(requests).toBe(0);
  expect(await names(page)).toEqual(before);
  await expect(page.locator('#app .ant-pagination-item-active')).toHaveText('2');

  await button(toolbar(page), 'commonStr.search').click();
  await expect(page.locator('#app .ant-pagination-item-active')).toHaveText('1');
  await expect.poll(() => names(page)).toEqual(matched);
  expect(matched).toHaveLength(3);
  expect(matched.every(n => n.startsWith(PREFIX + 'pg-1'))).toBe(true);
  expect(requests).toBe(1);
});

// E-890：_ 照字面比對；當成萬用字元時 upx1 會一起列出
test('keyword search treats underscore literally', async ({ page }) => {
  const name = PREFIX + 'e890-up_1';
  const other = PREFIX + 'e890-upx1';
  for (const item of [name, other]) await createUpstream(page, item, [{ server: '10.3.0.1', port: 80 }]);
  await open(page);
  await expect(rowOf(page, name)).toBeVisible();
  await expect(rowOf(page, other)).toBeVisible();
  await page.locator('#upstream-keywords').fill(name);
  await button(toolbar(page), 'commonStr.search').click();
  await expect.poll(() => names(page)).toEqual([name]);
});

test('columns show servers literally', async ({ page }) => {
  // E-586：name 不再接受 < > /，HTML 原樣顯示的檢查改用允許這些字元的 descr
  const name = PREFIX + 'col';
  await createUpstream(page, name, [{ server: '1.2.3.4', port: 80, weight: 1 }, { server: '::1', port: 80 }], { descr: '<b>x</b>' });
  await open(page);
  const row = rowOf(page, name);
  await expect(row).toContainText('<b>x</b>');
  await expect(row).toContainText('1.2.3.4:80 weight=');
  await expect(row).toContainText('[::1]:80');
  await expect(row).not.toContainText('undefined');
  await expect(page.locator('#app b')).toHaveCount(0);
  expect(await headerTexts(page)).not.toContain(messages['upstreamStr.mailNotice']);
  await expect(row.locator('.ant-switch')).toHaveCount(0);

  await setMonitorSetting(root, 'x@e561.test', 'true');
  await open(page);
  await expect.poll(() => headerTexts(page)).toContain(messages['upstreamStr.mailNotice']);
  const status = new RegExp([messages['upstreamStr.gray'], messages['upstreamStr.green'], messages['upstreamStr.red']].map(escapeRe).join('|'));
  const lines = rowOf(page, name).locator('.upstream-server');
  await expect(lines).toHaveCount(2);
  for (let i = 0; i < 2; i++) await expect(lines.nth(i)).toContainText(status);
  await expect(rowOf(page, name).locator('.ant-switch')).toHaveCount(1);
});

// E-586：區塊編輯器的名稱仍可含 < >，名稱欄必須照字面顯示、不當成 HTML
test('block-mode names show literally', async ({ page }) => {
  const name = PREFIX + 'blk<b>x';
  await createBlock(page, name);
  await open(page);
  await expect(rowOf(page, name)).toBeVisible();
  await expect(page.locator('#app b')).toHaveCount(0);
});

test('mail notice switch persists and reverts on failure', async ({ page }) => {
  const name = PREFIX + 'switch';
  const blockName = PREFIX + 'switch-block';
  await createUpstream(page, name, [{ server: '10.0.0.4', port: 80 }]);
  await createBlock(page, blockName);
  await setMonitorSetting(root, 'x@e561.test', 'true');
  await open(page);
  const sw = () => rowOf(page, name).locator('.ant-switch');
  await expect(sw()).toHaveAttribute('aria-checked', 'false');
  const saved = page.waitForResponse(r => r.url().includes('/adminPage/upstream/setMonitor') && r.ok());
  await sw().click();
  await saved;
  await expect(sw()).toHaveAttribute('aria-checked', 'true');
  await open(page);
  await expect(sw()).toHaveAttribute('aria-checked', 'true');

  await page.route('**/adminPage/upstream/setMonitor*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: false, status: '500', msg: 'e561-switch-fail' }) }));
  await sw().click();
  await expect(toast(page, 'e561-switch-fail')).toBeVisible();
  await expect(sw()).toHaveAttribute('aria-checked', 'true');
  await page.unroute('**/adminPage/upstream/setMonitor*');

  await expect(rowOf(page, blockName).locator('.ant-switch')).toHaveClass(/ant-switch-disabled/);
  await expect(rowOf(page, blockName)).toContainText(messages['blockEditorStr.monitor']);
});

test('preview shows config', async ({ page }) => {
  const name = PREFIX + 'preview';
  await createUpstream(page, name, [{ server: '10.0.0.5', port: 80 }]);
  await open(page);
  await button(actions(page, name), 'commonStr.preview').click();
  const modal = dialog(page, 'commonStr.preview');
  await expect(modal.locator('input, textarea, [contenteditable]')).toHaveCount(0);
  await expect.poll(() => modal.locator('.code-text').textContent()).toContain('upstream ' + name);
  await button(footer(modal), 'commonStr.close').click();
  await expect(modal).toBeHidden();
});

test('row actions stay on one line and show tooltips', async ({ page }) => {
  const name = PREFIX + 'icons';
  await createUpstream(page, name, [{ server: '10.0.0.9', port: 80 }]);
  await open(page);
  const cell = rowOf(page, name).locator('td').filter({ has: page.locator('.actions') });
  // 表格自動分配欄寬會有 1/64px 的零頭，取整數像素
  expect(await cell.evaluate(el => Math.round(el.getBoundingClientRect().width))).toBe(224);
  const boxes = await cell.locator('button').evaluateAll(els => els.map(el => {
    const first = els[0].getBoundingClientRect();
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x - first.x, y - first.y, width, height].map(Math.round);
  }));
  expect(boxes).toEqual(Array.from({ length: 6 }, (_, i) => [i * 34, 0, 30, 30]));

  const tip = page.locator('.ant-tooltip:visible');
  await button(cell, 'commonStr.clone').focus();
  await page.keyboard.press('Tab');
  await expect(button(cell, 'commonStr.del')).toBeFocused();
  await expect(tip).toHaveText([messages['commonStr.del']]);
  await page.keyboard.press('Shift+Tab');
  await expect(tip).toHaveText([messages['commonStr.clone']]);
  await page.evaluate(() => document.activeElement.blur());
  await expect(tip).toHaveCount(0);
  await button(cell, 'commonStr.preview').hover();
  await expect(tip).toHaveText([messages['commonStr.preview']]);
});

test('order up and down', async ({ page }) => {
  const a = PREFIX + 'ord-a';
  const b = PREFIX + 'ord-b';
  await createUpstream(page, a, [{ server: '10.0.0.6', port: 80 }]);
  await createUpstream(page, b, [{ server: '10.0.0.7', port: 80 }]);
  await open(page);
  await expect(rowOf(page, a)).toBeVisible();
  await expect(rowOf(page, b)).toBeVisible();
  const mine = async () => (await names(page)).filter(n => n === a || n === b);
  const [first, second] = await mine();

  let reload = listed(page);
  await button(actions(page, second), 'commonStr.up').click();
  await reload;
  await expect.poll(mine).toEqual([second, first]);

  reload = listed(page);
  await button(actions(page, second), 'commonStr.down').click();
  await reload;
  await expect.poll(mine).toEqual([first, second]);
  expect(await names(page)).toEqual(await apiNames(page, '?curr=1&limit=100'));
});

test('first up and last down are disabled until a search is applied', async ({ page }) => {
  for (let i = 1; i <= 12; i++) await createUpstream(page, PREFIX + 'edge-' + String(i).padStart(2, '0'), [{ server: '10.2.0.' + i, port: 80 }]);
  const { count } = await pageData(page, '?curr=1&limit=10');
  const lastPage = String(Math.ceil(count / 10));
  const order = (row, key) => button(row.locator('.actions'), key);
  const activePage = page.locator('#app .ant-pagination-item-active');
  await open(page, { limit: 10 });
  await expect(rows(page)).toHaveCount(10);
  await expect(order(rows(page).first(), 'commonStr.up')).toBeDisabled();
  await expect(order(rows(page).first(), 'commonStr.up')).toHaveCSS('opacity', '0.32');
  // 停用的按鈕外面多一層 span，大小與位置仍要和其他按鈕一致
  const boxes = await rows(page).first().locator('.actions button').evaluateAll(els => els.map(el => {
    const first = els[0].getBoundingClientRect();
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x - first.x, y - first.y, width, height].map(Math.round);
  }));
  expect(boxes).toEqual(Array.from({ length: 6 }, (_, i) => [i * 34, 0, 30, 30]));
  await expect(order(rows(page).first(), 'commonStr.down')).toBeEnabled();
  await expect(order(rows(page).nth(1), 'commonStr.up')).toBeEnabled();
  // 第 1 頁的最後一列不是整體最後一列
  await expect(order(rows(page).last(), 'commonStr.down')).toBeEnabled();

  await page.locator('#app .ant-pagination-item-' + lastPage).click();
  await expect(activePage).toHaveText(lastPage);
  await expect(order(rows(page).first(), 'commonStr.up')).toBeEnabled();
  await expect(order(rows(page).last(), 'commonStr.down')).toBeDisabled();

  // 只打字、還沒按搜尋：不影響
  await page.locator('#upstream-keywords').fill(PREFIX + 'edge-');
  await expect(order(rows(page).last(), 'commonStr.down')).toBeDisabled();

  await button(toolbar(page), 'commonStr.search').click();
  await expect(activePage).toHaveText('1');
  await expect(rows(page)).toHaveCount(10);
  await expect(order(rows(page).first(), 'commonStr.up')).toBeEnabled();
  const request = page.waitForRequest(r => r.url().includes('/adminPage/upstream/setOrder'));
  const reload = listed(page);
  await order(rows(page).first(), 'commonStr.up').click();
  expect(new URLSearchParams((await request).postData()).get('count')).toBe('1');
  await reload;
  await page.locator('#app .ant-pagination-item-2').click();
  await expect(activePage).toHaveText('2');
  await expect(rows(page)).toHaveCount(2);
  await expect(order(rows(page).last(), 'commonStr.down')).toBeEnabled();
});

test('delete in use shows TCP 15529', async ({ page }) => {
  const up = await createBlock(page, PREFIX + 'stream-up', 'server 127.0.0.1:18529;', 1);
  let serverId = null;
  try {
    serverId = await createStreamServer(page, up.id, '15529');
    await open(page);
    await button(actions(page, PREFIX + 'stream-up'), 'commonStr.del').click();
    await confirmBox(page).locator('.ant-btn-primary').click();
    await expect(page.locator('.ant-message')).toContainText(messages['upstreamStr.inUse']);
    await expect(page.locator('.ant-message')).toContainText('TCP 15529');
    await open(page);
    await expect(rowOf(page, PREFIX + 'stream-up')).toHaveCount(1);
  } finally {
    if (serverId) await csrfPost(page, '/adminPage/server/del', { form: { id: serverId } });
  }
});

test('delete and batch delete', async ({ page }) => {
  for (let i = 1; i <= 11; i++) await createUpstream(page, PREFIX + 'del-' + String(i).padStart(2, '0'), [{ server: '10.2.0.' + i, port: 80 }]);
  await open(page, { limit: 10 });
  await button(toolbar(page), 'commonStr.delAll').click();
  await expect(toast(page, messages['commonStr.unselected'])).toBeVisible();
  await expect(confirmBox(page)).toHaveCount(0);

  await page.locator('#upstream-keywords').fill(PREFIX + 'del-');
  await button(toolbar(page), 'commonStr.search').click();
  await expect(rows(page)).toHaveCount(10);
  await page.locator('#app .ant-pagination-item-2').click();
  await expect(rows(page)).toHaveCount(1);
  const last = (await names(page))[0];
  await button(actions(page, last), 'commonStr.del').click();
  await confirmBox(page).locator('.ant-btn-primary').click();
  await expect(page.locator('#app .ant-pagination-item-active')).toHaveText('1');
  await expect(rows(page)).toHaveCount(10);
  await expect(rowOf(page, last)).toHaveCount(0);

  await rows(page).nth(0).locator('input[type=checkbox]').check();
  await rows(page).nth(1).locator('input[type=checkbox]').check();
  await button(toolbar(page), 'commonStr.delAll').click();
  await confirmBox(page).locator('.ant-btn-primary').click();
  await expect(rows(page)).toHaveCount(8);
  expect((await pageData(page)).records.filter(row => row.name.startsWith(PREFIX + 'del-'))).toHaveLength(8);
});

test('descr dialog title and multiline', async ({ page }) => {
  const name = PREFIX + 'descr-vue';
  await createUpstream(page, name, [{ server: '10.0.0.8', port: 80 }]);
  await open(page);
  await rowOf(page, name).locator('.descr-button').click();
  const modal = dialog(page, 'upstreamStr.descr');
  await expect(modal).toBeVisible();
  await modal.locator('textarea').fill('line one\n<i>two</i>');
  await okButton(footer(modal)).click();
  await expect(modal).toBeHidden();
  const descr = rowOf(page, name).locator('.upstream-descr');
  await expect(descr).toHaveText('line one\n<i>two</i>');
  expect(await descr.evaluate(el => el.innerText.split('\n').length)).toBe(2);
  await expect(page.locator('#app i')).toHaveCount(0);
});

test('block editor add with title conflict, preview, error caret and save', async ({ page }) => {
  await open(page);
  await button(toolbar(page), 'upstreamStr.addBlock').click();
  await expect(page.locator('#blockHeader')).toBeVisible();
  await expect(page.locator('.block-row')).toHaveCSS('grid-template-columns', /^170px /);
  const context = page.locator('.ant-select').filter({ has: page.locator('#blockContext') });
  await expect(context).not.toHaveClass(/ant-select-disabled/);
  await context.locator('.ant-select-selector').click();
  await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option')).toHaveText(['HTTP', 'TCP/UDP']);
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'TCP/UDP' }).click();
  await expect(context.locator('.ant-select-selection-item')).toHaveText('TCP/UDP');
  await pick(page, 'blockContext', 'HTTP');

  await page.locator('#blockHeader').fill(PREFIX + 'a');
  await page.locator('#blockBody').fill(`upstream ${PREFIX}b { server 1.1.1.1:80; }`);
  await page.locator('#blockParse').click();
  await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(messages['blockEditorStr.titleConflict']);
  await confirmBox(page).locator('.ant-btn-primary').click();
  await expect(page.locator('#blockHeader')).toHaveValue(PREFIX + 'b');

  let dialogs = 0;
  page.on('dialog', d => { dialogs++; void d.dismiss(); });
  await page.locator('#blockBody').fill('# <img src=x onerror=alert(1)>\nserver 1.1.1.1:80;');
  await page.locator('#blockPreview').click();
  await expect(page.locator('#blockOutput')).toContainText('<img src=x onerror=alert(1)>');
  expect(dialogs).toBe(0);

  const bad = 'server 1.1.1.1:80;\nserver 2.2.2.2:80;\n}';
  await page.locator('#blockBody').fill(bad);
  await page.locator('#blockSave').click();
  await expect(page.locator('#blockError')).toBeVisible();
  await expect(page.locator('#blockError')).not.toBeEmpty();
  const lineStart = 'server 1.1.1.1:80;\nserver 2.2.2.2:80;\n'.length;
  await expect.poll(() => page.locator('#blockBody').evaluate(el => el.selectionStart)).toBeGreaterThanOrEqual(lineStart);
  expect(await page.locator('#blockBody').evaluate(el => el.selectionStart)).toBeLessThanOrEqual(bad.length);

  // E-582：body 第一行的錯誤，游標要停在出錯的 }，不能被合成的「upstream 名稱 {」往右推
  const firstLineBad = 'server 1.1.1.1:80 }';
  await page.locator('#blockBody').fill(firstLineBad);
  await page.locator('#blockSave').click();
  await expect.poll(() => page.locator('#blockBody').evaluate(el => el.selectionStart)).toBe(firstLineBad.indexOf('}'));

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('#blockSave').scrollIntoViewIfNeeded();
  const box = await page.locator('#blockSave').boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(box.y + box.height).toBeLessThanOrEqual(800);

  await page.locator('#blockBody').fill('server 1.1.1.1:80;');
  const reload = listed(page);
  await page.locator('#blockSave').click();
  await reload;
  await expect(page.locator('#blockSave')).toBeHidden();
  await expect(rowOf(page, PREFIX + 'b')).toContainText(messages['blockEditorStr.monitor']);
});

// E-584：ant Select 沒有原生 option，選項的 value 只能靠「選了 → 存檔 → 落庫」驗證，
// 否則 UI 的 value↔label 對應接錯時 API 層測試仍會全綠。
test('block editor stores proxyType from the context select', async ({ page }) => {
  await open(page);
  for (const [context, proxyType] of [['TCP/UDP', 1], ['HTTP', 0]]) {
    const name = PREFIX + 'proxy-type-' + proxyType;
    await button(toolbar(page), 'upstreamStr.addBlock').click();
    await expect(page.locator('#blockHeader')).toBeVisible();
    await pick(page, 'blockContext', context);
    await page.locator('#blockHeader').fill(name);
    await page.locator('#blockBody').fill('server 127.0.0.1:18564;');
    const reload = listed(page);
    await page.locator('#blockSave').click();
    await reload;
    await expect(page.locator('#blockSave')).toBeHidden();
    const row = (await pageData(page)).records.find(item => item.name === name);
    expect(row, context).toBeTruthy();
    expect((await detail(page, row.id)).upstream.proxyType, context).toBe(proxyType);
  }
});

test('edit block row shows monitor note', async ({ page }) => {
  await createBlock(page, PREFIX + 'blk-edit', 'server 127.0.0.1:18562;');
  await open(page);
  await openEdit(page, PREFIX + 'blk-edit');
  await expect(page.locator('#blockHeader')).toHaveValue(PREFIX + 'blk-edit');
  await expect(page.locator('#blockBody')).toHaveValue('server 127.0.0.1:18562;');
  await expect(page.locator('#blockMonitorNote')).toHaveText(messages['blockEditorStr.monitor']);
  await expect(page.locator('#name')).toHaveCount(0);
});

test('clone block upstream', async ({ page }) => {
  await createBlock(page, PREFIX + 'blk-src', 'server 127.0.0.1:18563;');
  await open(page);
  await expect(rowOf(page, PREFIX + 'blk-src')).toBeVisible();
  const before = await rows(page).count();
  await button(actions(page, PREFIX + 'blk-src'), 'commonStr.clone').click();
  await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(messages['serverStr.confirmClone']);
  await confirmBox(page).locator('.ant-btn-primary').click();
  await expect(page.locator('#blockHeader')).toHaveValue('');
  await expect(page.locator('#blockBody')).toHaveValue('server 127.0.0.1:18563;');
  await page.locator('#blockHeader').fill(PREFIX + 'blk-copy');
  const reload = listed(page);
  await page.locator('#blockSave').click();
  await reload;
  await expect(rows(page)).toHaveCount(before + 1);
  await expect(rowOf(page, PREFIX + 'blk-copy')).toHaveCount(1);
  await expect(rowOf(page, PREFIX + 'blk-src')).toHaveCount(1);
});

test('monitor settings load save and failure', async ({ page }) => {
  await setMonitorSetting(root, 'old@e561.test', 'false');
  await open(page);
  let modal = await openMonitor(page);
  await expect(button(footer(modal), 'commonStr.submit')).toBeVisible();
  await expect(button(footer(modal), 'commonStr.close')).toBeVisible();
  await expect(modal.locator('#monitor-mail')).toHaveValue('old@e561.test');
  await expect(modal.locator('#monitor-mail')).not.toBeEditable();
  await expect(selectOf(modal, 'monitor-switch').locator('.ant-select-selection-item')).toHaveText(messages['commonStr.close']);
  await pick(page, 'monitor-switch', messages['commonStr.open']);
  const reload = listed(page);
  await button(footer(modal), 'commonStr.submit').click();
  await reload;
  await expect(modal).toBeHidden();
  await expect.poll(() => headerTexts(page)).toContain(messages['upstreamStr.mailNotice']);

  modal = await openMonitor(page);
  await expect(modal.locator('#monitor-mail')).toHaveValue('old@e561.test');
  await expect(selectOf(modal, 'monitor-switch').locator('.ant-select-selection-item')).toHaveText(messages['commonStr.open']);
  await button(footer(modal), 'commonStr.close').click();
  await expect(modal).toBeHidden();

  await page.route('**/adminPage/upstream/upstreamStatus*', route => route.fulfill({ status: 500, body: '' }));
  await button(toolbar(page), 'upstreamStr.upstreamMonitor').click();
  await expect(toast(page, messages['commonStr.errorInfo'])).toBeVisible();
  await expect(dialog(page, 'upstreamStr.upstreamMonitor')).toHaveCount(0);
});

test('test mail validates and reports', async ({ page, browser }) => {
  test.setTimeout(120000);
  await setMonitorSetting(root, '', 'false');
  await open(page);
  let testMails = 0;
  page.on('request', r => { if (r.url().includes('/adminPage/admin/testMail')) testMails++; });
  // 收件人唯讀、後端也不收錯的格式，這裡只剩「沒有收件人」會被擋；錯的格式在卡片上測（74 的 test mail flows）
  let modal = await openMonitor(page);
  await button(modal, 'remoteStr.testMail').click();
  await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(messages['remoteStr.testSend']);
  await confirmBox(page).locator('.ant-btn-primary').click();
  await expect(toast(page, messages['remoteStr.emailTips'])).toBeVisible();
  expect(testMails).toBe(0);

  // SMTP 指向本機立即拒絕連線的埠（不碰外網、不會卡住）：後端回錯誤訊息
  await saveMail(root, { ...MAIL_BASE, mail_host: '127.0.0.1', mail_port: '1', mail_pass: '' });
  await setMonitorSetting(root, 'a@b.c', 'false');
  await button(footer(modal), 'commonStr.close').click();
  await expect(modal).toBeHidden();
  modal = await openMonitor(page);
  await expect(modal.locator('#monitor-mail')).toHaveValue('a@b.c');
  await button(modal, 'remoteStr.testMail').click();
  await confirmBox(page).locator('.ant-btn-primary').click();
  await expect(toast(page, messages['commonStr.error'])).toBeVisible({ timeout: 60000 });
  expect(testMails).toBe(1);

  await withLimited(browser, async (limited) => {
    await expect(toolbar(limited).locator('[data-action=monitor]')).toHaveCount(0);
    const result = await (await csrfPost(limited, '/adminPage/admin/testMail', { form: { mail: 'a@b.c' } })).json();
    expect(result).toMatchObject({ success: false, msg: messages['loginStr.notPermission'] });
  });
});

test('smtp settings for super admin only', async ({ page, browser }) => {
  let card = await openSmtp(page);
  await expect(button(card, 'aiStr.save')).toBeVisible();
  await expect(button(card, 'remoteStr.testMail')).toBeVisible();
  for (const key of ['mail_host', 'mail_port', 'mail_from', 'mail_user']) await expect(card.locator('#' + key)).toHaveValue(MAIL_BASE[key]);
  await expect(card.locator('#mail_interval')).toHaveValue(MAIL_BASE.mail_interval);
  await expect(selectOf(card, 'mail_ssl').locator('.ant-select-selection-item')).toHaveText(messages['commonStr.close']);
  await expect(card.locator('#mail_pass')).toHaveValue('');
  await expect(card).toContainText(messages['mailStr.passSet']);
  await expect(card).not.toContainText(messages['mailStr.passUnset']);

  await card.locator('#mail_host').fill('');
  await button(card, 'aiStr.save').click();
  await expect(card.locator('#smtp-alert')).toHaveText(messages['mailStr.noFill']);
  await expect(card.locator('#mail_host')).toBeFocused();
  expect((await getMail(root)).mail_host).toBe(MAIL_BASE.mail_host);
  await card.locator('#mail_host').fill(MAIL_BASE.mail_host);
  await card.locator('#mail_port').fill('2727');
  await button(card, 'aiStr.save').click();
  await expect(card.locator('#smtp-alert')).toContainText(messages['mailStr.saved']);
  expect((await getMail(root)).mail_port).toBe('2727');
  card = await openSmtp(page);
  await expect(card.locator('#mail_port')).toHaveValue('2727');

  await page.route('**/adminPage/admin/updateMailSetting*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: false, status: '500', msg: 'e561-smtp-fail' }) }));
  await card.locator('#mail_port').fill('2929');
  await button(card, 'aiStr.save').click();
  // 卡片只指出哪一塊沒存到，不顯示後端訊息；輸入的內容留著
  await expect(card.locator('#smtp-alert')).toContainText(messages['mailStr.savePartial']);
  await expect(card.locator('#smtp-alert li')).toHaveText([messages['mailStr.smtpNotSaved']]);
  await expect(card.locator('#mail_port')).toHaveValue('2929');
  expect((await getMail(root)).mail_port).toBe('2727');
  await page.unroute('**/adminPage/admin/updateMailSetting*');

  await withLimited(browser, async (limited) => {
    await expect(toolbar(limited).locator('[data-action=monitor]')).toHaveCount(0);
    const result = await (await csrfPost(limited, '/adminPage/admin/getMailSetting', { form: {} })).json();
    expect(result).toMatchObject({ success: false, msg: messages['loginStr.notPermission'] });
    await expect(limited.locator('#mail_host')).toHaveCount(0);
  });
});

test('smtp password mask in Vue', async ({ page }) => {
  const loaded = page.waitForResponse(r => r.url().includes('/adminPage/admin/getMailSetting'));
  let card = await openSmtp(page);
  const text = await (await loaded).text();
  expect(text).not.toContain(SECRET);
  expect(JSON.parse(text).obj).not.toHaveProperty('mail_pass');
  await expect(card.locator('#mail_pass')).toHaveValue('');
  await expect(card).toContainText(messages['mailStr.passSet']);
  await card.locator('#mail_port').fill('2828');
  await button(card, 'aiStr.save').click();
  await expect(card.locator('#smtp-alert')).toContainText(messages['mailStr.passKept']);
  let after = await getMail(root);
  expect(after.mail_port).toBe('2828');
  expect(after.mail_passSet).toBe(true);

  card = await openSmtp(page);
  await expect(card.locator('#mail_pass')).toHaveValue('');
  await card.locator('#mail_pass').fill('e561-new-secret');
  const saved = page.waitForResponse(r => r.url().includes('/adminPage/admin/updateMailSetting'));
  await button(card, 'aiStr.save').click();
  expect((await (await saved).json()).success).toBe(true);
  await expect(card.locator('#smtp-alert')).toHaveText(messages['mailStr.saved']);
  after = await getMail(root);
  expect(after.mail_passSet).toBe(true);
});

test('english labels', async ({ page }) => {
  const name = PREFIX + 'en';
  await createUpstream(page, name, [{ server: '10.0.0.9', port: 80 }]);
  try {
    await json(await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } }));
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
    await open(page);
    // 只看本檔自己的 fixture，不受其他 spec 留下的中文資料影響
    await page.locator('#upstream-keywords').fill(name);
    await page.locator('#upstream-keywords').press('Enter');
    await expect(page.locator('#app .ant-table-tbody tr.ant-table-row')).toHaveCount(1);
    await expect(page.locator('#app .ant-table-tbody tr.ant-table-row')).toContainText(name);
    expect(await page.locator('#app').textContent()).not.toMatch(CJK);
    // 圖示按鈕的名稱在 aria-label，上面的文字比對看不到
    const iconNames = await page.locator('#app .actions button').evaluateAll(els => els.map(el => el.getAttribute('aria-label')).join(' '));
    expect(iconNames).toContain(messages['commonStr.edit']);
    expect(iconNames).not.toMatch(CJK);

    await button(toolbar(page), 'upstreamStr.addBlock').click();
    const editor = dialog(page, 'blockEditorStr.title');
    await expect(editor).toBeVisible();
    expect(await editor.textContent()).not.toMatch(CJK);
    await page.locator('#blockClose').click();
    await expect(editor).toBeHidden();

    const monitor = await openMonitor(page);
    expect(await monitor.textContent()).not.toMatch(CJK);
    await button(footer(monitor), 'commonStr.close').click();
    await expect(monitor).toBeHidden();

    await page.route('**/adminPage/upstream/del*', route => route.abort());
    await rowOf(page, name).locator('input[type=checkbox]').check();
    await button(toolbar(page), 'commonStr.delAll').click();
    expect(await confirmBox(page).textContent()).not.toMatch(CJK);
    await confirmBox(page).locator('.ant-btn-primary').click();
    await expect(toast(page, messages['commonStr.requestFailed'])).toBeVisible();
    expect(messages['commonStr.requestFailed']).not.toMatch(CJK);
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});

// ---------- 舊表單（UpstreamFormModal） ----------

test('legacy form add validations', async ({ page }) => {
  const ext = PREFIX + 'with-ext';
  await createUpstream(page, ext, [{ server: '10.3.0.1', port: 80 }], {}, [{ name: 'keepalive', value: '8', position: 0 }]);
  await open(page);
  await openEdit(page, ext);
  let form = dialog(page, 'commonStr.edit');
  await expect(form.locator('#name')).toHaveValue(ext);
  await expect(serverRows(form)).toHaveCount(1);
  await button(footer(form), 'commonStr.close').click();
  await expect(form).toBeHidden();

  await button(toolbar(page), 'upstreamStr.add').click();
  form = dialog(page, 'upstreamStr.add');
  await expect(form).toBeVisible();
  await expect(form.locator('#name')).toHaveValue('');
  await expect(serverRows(form)).toHaveCount(0);
  await expect(form.locator('#convertBlock')).toHaveCount(0);
  await button(form, 'upstreamStr.extParam').click();
  const extModal = dialog(page, 'upstreamStr.extParam');
  await expect(extModal.locator('tbody tr.ant-table-row')).toHaveCount(0);
  await button(footer(extModal), 'commonStr.close').click();
  await expect(extModal).toBeHidden();

  await button(footer(form), 'commonStr.submit').click();
  await expect(toast(page, messages['upstreamStr.noName'])).toBeVisible();
  const name = PREFIX + 'legacy-new';
  await form.locator('#name').fill(name);
  await button(form, 'upstreamStr.addServer').click();
  await serverRows(form).nth(0).getByLabel('ip').fill('10.3.0.2');
  await button(footer(form), 'commonStr.submit').click();
  await expect(toast(page, messages['upstreamStr.noFill'])).toBeVisible();
  await button(serverRows(form).nth(0), 'commonStr.del').click();
  await expect(serverRows(form)).toHaveCount(0);
  const reload = listed(page);
  await button(footer(form), 'commonStr.submit').click();
  await reload;
  await expect(form).toBeHidden();
  await expect(rowOf(page, name)).toHaveCount(1);

  await button(toolbar(page), 'upstreamStr.add').click();
  form = dialog(page, 'upstreamStr.add');
  await expect(form.locator('#upstream-tactics')).toBeVisible();
  await pick(page, 'upstream-proxy-type', 'TCP/UDP');
  await expect(form.locator('#upstream-tactics')).toHaveCount(0);
  await form.locator('#name').fill(name);
  await button(footer(form), 'commonStr.submit').click();
  await expect(toast(page, messages['upstreamStr.sameName'])).toBeVisible();
  await expect(form).toBeVisible();
});

// E-581：port 欄保留使用者輸入的原字串，不合格就警告且不送出；不能被輸入框悄悄改成別的數字
test('invalid ports are rejected before save, whether typed, pasted or batched', async ({ page }) => {
  const name = PREFIX + 'bad-port';
  await open(page);
  await button(toolbar(page), 'upstreamStr.add').click();
  const form = dialog(page, 'upstreamStr.add');
  await form.locator('#name').fill(name);
  await button(form, 'upstreamStr.addServer').click();
  await serverRows(form).nth(0).getByLabel('ip').fill('10.58.1.10');
  const port = serverRows(form).nth(0).getByLabel(messages['upstreamStr.port'], { exact: true });

  let saves = 0;
  page.on('request', req => { if (req.url().includes('/adminPage/upstream/addOver')) saves++; });
  const expectRejected = async (what) => {
    // 等上一則提示消失，避免把舊的 toast 當成這次的結果
    await expect(page.locator('.ant-message-notice')).toHaveCount(0, { timeout: 10000 });
    await button(footer(form), 'commonStr.submit').click();
    await expect(toast(page, messages['upstreamStr.invalidPort']), what).toBeVisible();
    await expect(form, what).toBeVisible();
    expect(saves, what).toBe(0);
  };

  for (const typed of ['80abc', '70000', '0', '-1']) {
    await port.fill('');
    await port.pressSequentially(typed, { delay: 30 });
    await port.blur();
    await expect(port, typed).toHaveValue(typed);
    await expectRejected('typed ' + typed);
  }
  await port.fill('80.5');
  await port.blur();
  await expect(port).toHaveValue('80.5');
  await expectRejected('pasted 80.5');

  await port.fill('8080');
  await button(form, 'upstreamStr.addServerBatch').click();
  const batch = dialog(page, 'upstreamStr.addServerBatch');
  await batch.locator('#batch-ip').fill('10.58.1.11:80abc');
  await okButton(footer(batch)).click();
  await expect(batch).toBeHidden();
  await expect(serverRows(form)).toHaveCount(2);
  await expectRejected('batch 80abc');

  await serverRows(form).nth(1).getByLabel(messages['upstreamStr.port'], { exact: true }).fill('8081');
  const reload = listed(page);
  await button(footer(form), 'commonStr.submit').click();
  await reload;
  await expect(form).toBeHidden();
  expect(saves).toBe(1);
  const saved = (await pageData(page)).records.find(row => row.name === name);
  const servers = (await detail(page, saved.id)).upstreamServerList;
  expect(servers.map(s => [s.server, s.port]).sort()).toEqual([['10.58.1.10', 8080], ['10.58.1.11', 8081]]);
});

test('legacy edit updates weight', async ({ page }) => {
  const name = PREFIX + 'weight';
  await createUpstream(page, name, [{ server: '10.3.0.3', port: 80, weight: 1 }]);
  await open(page);
  await openEdit(page, name);
  const form = dialog(page, 'commonStr.edit');
  const weight = serverRows(form).nth(0).getByLabel(messages['upstreamStr.weight'], { exact: true });
  await expect(weight).toHaveValue('1');
  await weight.fill('5');
  const reload = listed(page);
  await button(footer(form), 'commonStr.submit').click();
  await reload;
  await expect(form).toBeHidden();
  await expect(rowOf(page, name)).toContainText('10.3.0.3:80 weight=5');
});

test('convert to block', async ({ page }) => {
  const name = PREFIX + 'convert';
  await createUpstream(page, name, [{ server: '10.3.0.4', port: 8089 }]);
  await open(page);
  await openEdit(page, name);
  await page.locator('#convertBlock').click();
  await expect(page.locator('#blockSnapshot')).toBeVisible();
  expect(await page.locator('#blockBody').inputValue()).toContain('10.3.0.4:8089');
  await page.locator('#blockSave').click();
  await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(messages['blockEditorStr.confirmConvert']);
  const reload = listed(page);
  await confirmBox(page).locator('.ant-btn-primary').click();
  await reload;
  await expect(page.locator('#blockSave')).toBeHidden();
  await expect(rowOf(page, name)).toContainText(messages['blockEditorStr.monitor']);
  expect((await pageData(page)).records.find(row => row.name === name).configMode).toBe('block');
});

test('type change in use is rejected', async ({ page }) => {
  const name = PREFIX + 'stream-legacy';
  const up = await createUpstream(page, name, [{ server: '127.0.0.1', port: 18530 }], { proxyType: 1 });
  let serverId = null;
  try {
    serverId = await createStreamServer(page, up.id, '15530');
    await open(page);
    await openEdit(page, name);
    const form = dialog(page, 'commonStr.edit');
    await expect(form.locator('#name')).toHaveValue(name);
    await pick(page, 'upstream-proxy-type', 'http/https');
    await button(footer(form), 'commonStr.submit').click();
    await expect(toast(page, messages['upstreamStr.inUseTypeChange'])).toBeVisible();
    await expect(toast(page, messages['upstreamStr.inUseTypeChange'])).toContainText('TCP 15530');
    await expect(form).toBeVisible();
    expect((await detail(page, up.id)).upstream.proxyType).toBe(1);
  } finally {
    if (serverId) await csrfPost(page, '/adminPage/server/del', { form: { id: serverId } });
  }
});

test('legacy overwrite of block row is blocked', async ({ page }) => {
  const block = await createBlock(page, PREFIX + 'blk-guard');
  const res = await (await csrfPost(page, url + '/addOver', { form: {
    upstreamJson: JSON.stringify({ id: block.id, name: PREFIX + 'blk-guard', proxyType: 0, tactics: '' }),
    upstreamParamJson: '[]',
    upstreamServerJson: JSON.stringify([{ server: '10.3.0.5', port: 80, enable: 1, status: 'none' }]),
  } })).json();
  expect(res.success).toBe(false);
  expect(res.msg).toBe(messages['blockEditorStr.legacyOverwriteBlocked']);
  expect((await detail(page, block.id)).upstream.configMode).toBe('block');
});

test('clone legacy upstream', async ({ page }) => {
  const name = PREFIX + 'cl-src';
  await createUpstream(page, name, [{ server: '10.3.0.6', port: 80 }]);
  await open(page);
  await button(actions(page, name), 'commonStr.clone').click();
  await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(messages['serverStr.confirmClone']);
  await confirmBox(page).locator('.ant-btn-primary').click();
  const form = dialog(page, 'upstreamStr.add');
  await expect(form.locator('#name')).toHaveValue(name);
  await expect(serverRows(form)).toHaveCount(1);
  await expect(serverRows(form).nth(0).getByLabel('ip')).toHaveValue('10.3.0.6');
  await expect(form.locator('#convertBlock')).toHaveCount(0);
  await form.locator('#name').fill(PREFIX + 'cl-copy');
  const reload = listed(page);
  await button(footer(form), 'commonStr.submit').click();
  await reload;
  await expect(form).toBeHidden();
  await expect(rowOf(page, PREFIX + 'cl-copy')).toContainText('10.3.0.6:80');
  await expect(rowOf(page, name)).toContainText('10.3.0.6:80');
});

test('batch add appends enabled servers', async ({ page }) => {
  const name = PREFIX + 'batch';
  await createUpstream(page, name, [{ server: '10.0.0.1', port: 80 }]);
  await open(page);
  await openEdit(page, name);
  const form = dialog(page, 'commonStr.edit');
  await expect(serverRows(form)).toHaveCount(1);
  await button(form, 'upstreamStr.addServerBatch').click();
  const batch = dialog(page, 'upstreamStr.addServerBatch');
  await expect(batch).toBeVisible();
  await expect(batch.locator('#batch-ip')).toHaveAttribute('placeholder', messages['upstreamStr.example']);
  await expect(okButton(footer(batch))).toBeVisible();
  await expect(button(footer(batch), 'commonStr.close')).toBeVisible();
  await expect(batch.getByRole('button', { name: label('commonStr.submit') })).toHaveCount(0);
  await batch.locator('#batch-ip').fill(' 10.0.0.2:81, 10.0.0.3:82 ');
  await okButton(footer(batch)).click();
  await expect(batch).toBeHidden();
  await expect(serverRows(form)).toHaveCount(3);
  for (let i = 0; i < 3; i++) await expect(serverRows(form).nth(i).locator('.ant-switch')).toHaveAttribute('aria-checked', 'true');
  await expect(serverRows(form).nth(1).getByLabel('ip')).toHaveValue('10.0.0.2');
  await expect(serverRows(form).nth(2).getByLabel(messages['upstreamStr.port'], { exact: true })).toHaveValue('82');
  const reload = listed(page);
  await button(footer(form), 'commonStr.submit').click();
  await reload;
  await expect(form).toBeHidden();

  await openEdit(page, name);
  const again = dialog(page, 'commonStr.edit');
  await expect(serverRows(again)).toHaveCount(3);
  for (let i = 0; i < 3; i++) await expect(serverRows(again).nth(i).locator('.ant-switch')).toHaveAttribute('aria-checked', 'true');
  expect(await serverRows(again).getByLabel('ip').evaluateAll(els => els.map(el => el.value))).toEqual(['10.0.0.1', '10.0.0.2', '10.0.0.3']);
});

test('ext params with templates', async ({ page }) => {
  const tplName = TPL_PREFIX + 'T';
  await json(await csrfPost(page, '/adminPage/template/addOver', { form: {
    id: '', name: tplName, groupName: 'upstream_ext', def: '', paramJson: JSON.stringify([{ name: 'keepalive_timeout', value: '61s' }]),
  } }));
  const name = PREFIX + 'ext';
  await createUpstream(page, name, [{ server: '10.3.0.7', port: 80 }]);
  await open(page);

  async function editParams(form) {
    await button(form, 'upstreamStr.extParam').click();
    const ext = dialog(page, 'upstreamStr.extParam');
    await expect(ext).toBeVisible();
    return ext;
  }
  const paramRows = ext => ext.locator('tbody tr.ant-table-row');
  async function choose(ext, key) {
    await button(ext, key).click();
    const picker = dialog(page, 'templatePickerStr.title');
    await expect(picker).toBeVisible();
    await picker.getByRole('option', { name: tplName, exact: true }).click();
    await okButton(footer(picker)).click();
    await expect(picker).toBeHidden();
  }
  async function build(ext) {
    await button(ext, 'upstreamStr.addParam').click();
    await paramRows(ext).nth(0).getByLabel(messages['commonStr.name'], { exact: true }).fill('keepalive');
    await paramRows(ext).nth(0).getByLabel(messages['commonStr.value'], { exact: true }).fill('16');
    await choose(ext, 'upstreamStr.selectTemplate');
    await expect(paramRows(ext)).toHaveCount(2);
    await expect(paramRows(ext).nth(1)).toContainText(messages['templateStr.template']);
    await expect(paramRows(ext).nth(1)).toContainText(tplName);
    await choose(ext, 'upstreamStr.selectTemplateAsParam');
    await expect(paramRows(ext)).toHaveCount(3);
    await expect(paramRows(ext).nth(2).getByLabel(messages['commonStr.name'], { exact: true })).toHaveValue('keepalive_timeout');
    await button(paramRows(ext).nth(1), 'commonStr.up').click();
    await expect(paramRows(ext).nth(0).locator('.param-template-ref')).toContainText(tplName);
    await button(footer(ext), 'commonStr.submit').click();
    await expect(ext).toBeHidden();
  }

  await openEdit(page, name);
  let form = dialog(page, 'commonStr.edit');
  await build(await editParams(form));
  // 不送表單直接關閉 → 不保存
  await button(footer(form), 'commonStr.close').click();
  await expect(form).toBeHidden();
  await openEdit(page, name);
  form = dialog(page, 'commonStr.edit');
  let ext = await editParams(form);
  await expect(paramRows(ext)).toHaveCount(0);
  await button(footer(ext), 'commonStr.close').click();

  await build(await editParams(form));
  const reload = listed(page);
  await button(footer(form), 'commonStr.submit').click();
  await reload;
  await expect(form).toBeHidden();

  await openEdit(page, name);
  form = dialog(page, 'commonStr.edit');
  ext = await editParams(form);
  await expect(paramRows(ext)).toHaveCount(3);
  await expect(paramRows(ext).nth(0).locator('.param-template-ref')).toContainText(tplName);
  await expect(paramRows(ext).nth(1).getByLabel(messages['commonStr.name'], { exact: true })).toHaveValue('keepalive');
  await expect(paramRows(ext).nth(1).getByLabel(messages['commonStr.value'], { exact: true })).toHaveValue('16');
  await expect(paramRows(ext).nth(2).getByLabel(messages['commonStr.name'], { exact: true })).toHaveValue('keepalive_timeout');
});

test('english labels in legacy form', async ({ page }) => {
  try {
    await json(await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } }));
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
    await open(page);
    await button(toolbar(page), 'upstreamStr.add').click();
    const form = dialog(page, 'upstreamStr.add');
    await expect(form).toBeVisible();
    await button(form, 'upstreamStr.addServer').click();
    expect(await form.textContent()).not.toMatch(CJK);
    await button(form, 'upstreamStr.addServerBatch').click();
    const batch = dialog(page, 'upstreamStr.addServerBatch');
    await expect(batch).toBeVisible();
    expect(await batch.textContent()).not.toMatch(CJK);
    expect(await batch.locator('#batch-ip').getAttribute('placeholder')).not.toMatch(CJK);
    await button(footer(batch), 'commonStr.close').click();
    await button(form, 'upstreamStr.extParam').click();
    const ext = dialog(page, 'upstreamStr.extParam');
    await expect(ext).toBeVisible();
    await button(ext, 'upstreamStr.addParam').click();
    expect(await ext.textContent()).not.toMatch(CJK);
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});

/** 標題欄有焦點，且開啟動畫（約 200 ms）結束後仍在 */
async function expectTitleFocused(page) {
  await expect(page.locator('#blockHeader')).toBeFocused();
  await page.waitForTimeout(500);
  await expect(page.locator('#blockHeader')).toBeFocused();
}

test('block editor focuses the title', async ({ page }) => {
  for (const [path, action] of [[url, 'add-block'], ['/adminPage/http', 'map-add']]) {
    await page.goto(path);
    const trigger = page.locator(`[data-action="${action}"]`);
    await trigger.click();
    await expectTitleFocused(page);
    await page.locator('#blockClose').click();
    await expect(page.locator('#blockHeader')).toBeHidden();
    await expect(trigger).toBeFocused();
  }
});

test('convert to block focuses the title', async ({ page }) => {
  const name = PREFIX + 'convert-focus';
  await createUpstream(page, name, [{ server: '10.3.0.5', port: 8090 }]);
  await open(page);
  await openEdit(page, name);
  await page.locator('#convertBlock').click();
  await expect(page.locator('#blockSnapshot')).toBeVisible();
  await expectTitleFocused(page);
});

// 表單關閉動畫結束時，antd 會把焦點還給開表單前的元素；這時區塊編輯器已經開著
test('convert to block keeps the title focused when the form hands focus back', async ({ page }) => {
  const name = PREFIX + 'convert-return';
  await createUpstream(page, name, [{ server: '10.3.0.6', port: 8091 }]);
  await open(page);
  const keywords = page.locator('#upstream-keywords');
  // 編輯鈕讀取明細時會重建而失去焦點；讀取中（開表單前）先移到搜尋框，表單才有元素可以還
  await page.route('**/adminPage/upstream/detail?*', async route => {
    await keywords.focus();
    await route.continue();
  }, { times: 1 });
  await openEdit(page, name);
  await expect(page.locator('#convertBlock')).toBeVisible();
  await expect(keywords).not.toBeFocused();
  await page.locator('#convertBlock').click();
  await expect(page.locator('#blockSnapshot')).toBeVisible();
  await expectTitleFocused(page);
  await page.locator('#blockClose').click();
  await expect(page.locator('#blockHeader')).toBeHidden();
  await expect(keywords).toBeFocused();
});

function withDb(fn) {
  const db = new DatabaseSync(path.join(TEST_DATA_DIR, 'sqlite.db'), { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/**
 * 直接寫資料庫建一筆 upstream，回傳 id：proxyType 是資料庫原值（字串或 null），API 不收 0、1 以外的值。
 * name 要以 PREFIX 開頭，cleanup 才清得掉（刪除 API 會連同 upstream_server 一起刪）。
 */
function seedUpstream({ name, proxyType, configMode = 'legacy', rawContent = null, servers = [] }) {
  const now = String(Date.now());
  withDb(db => {
    db.prepare('INSERT INTO upstream(id,name,proxy_type,monitor,config_mode,raw_content,tactics,seq,create_time,update_time)'
      + " VALUES(?,?,?,'0',?,?,'',?,?,?)").run(name, name, proxyType, configMode, rawContent, now, now, now);
    const insertServer = db.prepare('INSERT INTO upstream_server(id,upstream_id,server,port,status,monitor_status,enable,create_time,update_time)'
      + " VALUES(?,?,?,?,'none','-1','1',?,?)");
    servers.forEach(({ server, port }, i) => insertServer.run(`${name}-${i}`, name, server, String(port), now, now));
  });
  return name;
}

/** 資料庫裡的 proxy_type 原值 */
const proxyTypeOf = id => withDb(db => db.prepare('SELECT proxy_type FROM upstream WHERE id = ?').get(id).proxy_type);

test('invalid type must be chosen before save', async ({ page }) => {
  const name = PREFIX + 'bad-type';
  const id = seedUpstream({ name, proxyType: '2', servers: [{ server: '10.8.13.1', port: 8080 }] });
  await open(page);
  await openEdit(page, name);
  const form = dialog(page, 'commonStr.edit');
  await expect(form.locator('#name')).toHaveValue(name);
  await expect(selectOf(form, 'upstream-proxy-type')).toBeVisible();
  await expect(selectOf(form, 'upstream-proxy-type').locator('.ant-select-selection-item')).toHaveCount(0);
  await expect(form.locator('#convertBlock')).toBeDisabled();

  let saves = 0;
  page.on('request', req => { if (req.url().includes('/adminPage/upstream/addOver')) saves++; });
  await button(footer(form), 'commonStr.submit').click();
  await expect(toast(page, messages['upstreamStr.invalidProxyType'])).toBeVisible();
  await expect(form).toBeVisible();
  expect(saves).toBe(0);
  expect(proxyTypeOf(id)).toBe('2');

  await pick(page, 'upstream-proxy-type', 'http/https');
  await expect(form.locator('#convertBlock')).toBeEnabled();
  const reload = listed(page);
  await button(footer(form), 'commonStr.submit').click();
  await reload;
  await expect(form).toBeHidden();
  expect(saves).toBe(1);
  expect(proxyTypeOf(id)).toBe('0');
});

/** 列表的類型欄（第一欄是勾選框） */
const typeCell = (page, name) => rowOf(page, name).locator('td').nth(1);

// E-615：舊資料的 proxy_type 可能是 NULL，啟動不回填，頁面照舊當成 http
test('null type row saves as http', async ({ page }) => {
  const name = PREFIX + 'null-type';
  const id = seedUpstream({ name, proxyType: null, servers: [{ server: '10.8.13.2', port: 8080 }] });
  await open(page);
  await expect(typeCell(page, name)).toHaveText('http/https');

  await openEdit(page, name);
  const form = dialog(page, 'commonStr.edit');
  await expect(form.locator('#name')).toHaveValue(name);
  await expect(selectOf(form, 'upstream-proxy-type').locator('.ant-select-selection-item')).toHaveText('http/https');
  await expect(form.locator('#upstream-tactics')).toBeVisible();
  // 存檔前資料庫仍是 NULL，下面的 '0' 才是這次提交寫的
  expect(proxyTypeOf(id)).toBeNull();

  const reload = listed(page);
  await button(footer(form), 'commonStr.submit').click();
  await reload;
  await expect(form).toBeHidden();
  expect(proxyTypeOf(id)).toBe('0');
  await expect(typeCell(page, name)).toHaveText('http/https');
});

test('null type block row opens in http context', async ({ page }) => {
  const name = PREFIX + 'null-block';
  const id = seedUpstream({ name, proxyType: null, configMode: 'block', rawContent: 'server 10.8.13.3:80;' });
  await open(page);
  await expect(typeCell(page, name)).toHaveText('http/https');

  await openEdit(page, name);
  await expect(page.locator('#blockHeader')).toHaveValue(name);
  await expect(page.locator('#blockBody')).toHaveValue('server 10.8.13.3:80;');
  await expect(selectOf(page, 'blockContext').locator('.ant-select-selection-item')).toHaveText('HTTP');
  expect(proxyTypeOf(id)).toBeNull();
});
