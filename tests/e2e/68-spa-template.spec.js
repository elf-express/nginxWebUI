const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, login, csrfPost, loginAs, apiPost, createLimitedAdmin } = require('./helpers');
const { fixturePass } = require('./test-env');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const url = '/adminPage/template';
const PREFIX = 'e546-tpl-';
let messages;

/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function label(key) {
  const text = messages[key];
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}
const button = (scope, key) => scope.getByRole('button', { name: label(key), exact: true });
const toolbar = page => page.locator('#app .spa-toolbar');
const items = page => page.locator('#app .ant-collapse-item');
const rowOf = (page, name) => page.locator('#app tr.ant-table-row').filter({ has: page.locator(`td span[title="${name}"]`) });
// seed 模板名稱帶中文說明（例如「WebSocket Proxy (WebSocket 代理)」），以前綴找列
const seedRow = (page, name) => page.locator('#app tr.ant-table-row').filter({ has: page.locator(`td span[title^="${name} ("]`) });
const modal = page => page.locator('.ant-modal-wrap:visible .ant-modal').filter({ has: page.locator('#paramList') });
const confirmBox = page => page.locator('.ant-modal-confirm:visible');
const defInput = (page, tag) => page.locator(`#defTags input[name=defTag][value=${tag}]`);
const paramRows = page => modal(page).locator('#paramList tbody tr.ant-table-row');
const toast = page => page.locator('.ant-message-notice').last();

async function open(page) {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.template']);
}

async function legacy(page) {
  await expect(page).toHaveURL(/legacy=1/);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('.layui-body .layui-collapse')).toBeVisible();
}

async function json(res) {
  const body = await res.json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

async function allTemplates(page) {
  const data = await json(await page.request.get(url + '/pageData'));
  return data.groups.flatMap(group => group.templates);
}

async function findTemplate(page, name) {
  return (await allTemplates(page)).find(row => row.name === name);
}

async function createTemplate(page, { name, groupName = 'cors', def = '', params = [{ name: 'add_header', value: 'X-E546 1' }] }) {
  await json(await csrfPost(page, url + '/addOver', { form: { id: '', name, groupName, def, paramJson: JSON.stringify(params) } }));
  const row = await findTemplate(page, name);
  expect(row).toBeTruthy();
  return row;
}

async function cleanup(page) {
  const ids = (await allTemplates(page)).filter(row => row.name.startsWith(PREFIX)).map(row => row.id);
  if (ids.length) await json(await csrfPost(page, url + '/del', { form: { id: ids.join(',') } }));
}

async function openAdd(page) {
  await button(toolbar(page), 'templateStr.add').click();
  await expect(modal(page)).toBeVisible();
  await expect(modal(page).locator('.ant-modal-title')).toHaveText(messages['templateStr.add']);
}

async function openEdit(page, name) {
  await button(rowOf(page, name), 'commonStr.edit').click();
  await expect(modal(page).locator('.ant-modal-title')).toHaveText(messages['templateStr.edit']);
  await expect(modal(page).locator('#name')).toHaveValue(name);
}

async function chooseGroup(page, optionLabel) {
  await modal(page).locator('#groupName').press('ArrowDown');
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText(optionLabel, { exact: true }).click();
}

async function addParam(page, name, value) {
  await button(modal(page), 'templateStr.addParam').click();
  const row = paramRows(page).last();
  await row.locator('textarea').nth(0).fill(name);
  await row.locator('textarea').nth(1).fill(value);
}

async function submitForm(page) {
  await button(modal(page), 'commonStr.submit').click();
}

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  await cleanup(page);
});

test.afterEach(async ({ page }) => {
  await cleanup(page);
});

test('loads Vue version by default', async ({ page }) => {
  await open(page);
  await expect(page.locator('script[src*="/js/spa/template.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-collapse')).toHaveCount(0);
  await expect(button(toolbar(page), 'templateStr.add')).toBeVisible();
  await expect(button(toolbar(page), 'commonStr.delAll')).toBeVisible();
});

test('legacy=1 shows old page', async ({ page }) => {
  await page.goto(url + '?legacy=1');
  await legacy(page);
});

for (const [name, pattern, response, textOf] of [
  ['bundle 404', '**/js/spa/template.js*', { status: 404, body: '' }, dictionaryText],
  ['bundle runtime error', '**/js/spa/template.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }, dictionaryText],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }, builtInText],
]) {
  test('shows load failure on ' + name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(pattern, route => route.fulfill(response));
    await expectStaysOnLoadFailure(page, url, text, '.layui-body .layui-collapse');
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/template/pageData*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await open(page);
  await expect(page.locator('#app .ant-alert-error')).toContainText(messages['spaStr.loadFailed']);
  await expect(page.locator('#app .ant-collapse')).toHaveCount(0);
  await page.unroute(pattern);
  await button(page, 'spaStr.reload').click();
  await expect(page.locator('#app .ant-alert-error')).toHaveCount(0);
  await expect(page.locator('#app .ant-collapse')).toBeVisible();
});

test('session expired redirects to login', async ({ page, context }) => {
  await open(page);
  await expect(seedRow(page, 'WebSocket Proxy')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await context.clearCookies();
  await button(seedRow(page, 'WebSocket Proxy'), 'commonStr.edit').click();
  await expect(page).toHaveURL(/adminPage\/login/);
  // afterEach 的清理要用登入中的 session
  await login(page);
});

test('restricted admin can read pageData', async () => {
  const root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  const user = { name: 'e546-tpl-limited', pass: fixturePass('e546-limited-pass') };
  let id;
  let api;
  try {
    id = await createLimitedAdmin(root, user);
    api = await loginAs(user.name, user.pass);
    expect(api).not.toBeNull();
    // GET 不帶 CSRF header
    const data = await (await api.get(url + '/pageData')).json();
    expect(data.success).toBe(true);
    expect(data.obj.groups.length).toBeGreaterThanOrEqual(2);
    expect(data.obj.groupOptions).toHaveLength(18);
  } finally {
    await api?.dispose();
    if (id) await apiPost(root, '/adminPage/admin/del', { form: { id } });
    await root.dispose();
  }
});

test('groups show count and description', async ({ page }) => {
  await open(page);
  const count = await items(page).count();
  expect(count).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#app .ant-collapse-item-active')).toHaveCount(count);
  for (let i = 0; i < count; i++) {
    const item = items(page).nth(i);
    const rows = await item.locator('tbody tr.ant-table-row').count();
    await expect(item.locator('.ant-collapse-header .ant-tag')).toHaveText(String(rows));
  }
  await expect(seedRow(page, 'WebSocket Proxy').locator('td').nth(2)).toHaveText('3');
  await expect(seedRow(page, 'Large File Upload').locator('td').nth(2)).toHaveText('5');
  await expect(page.locator('#app')).toContainText(messages['templateGroup.corsDesc']);
  await expect(page.locator('#app')).toContainText(messages['templateGroup.compressDesc']);
});

test('empty state shows noData', async ({ page }) => {
  // 不真的刪光模板：會連帶刪掉其他 spec 建立的引用參數
  await page.route('**/adminPage/template/pageData*', async route => {
    const res = await route.fetch();
    const body = await res.json();
    body.obj.groups = [];
    await route.fulfill({ response: res, json: body });
  });
  await open(page);
  await expect(page.locator('#app .ant-empty')).toHaveText(messages['commonStr.noData']);
  await expect(page.locator('#app .ant-collapse')).toHaveCount(0);
});

test('group select all checks only that group', async ({ page }) => {
  await open(page);
  const first = items(page).nth(0);
  const second = items(page).nth(1);
  await first.locator('thead input[type=checkbox]').check();
  const firstBoxes = first.locator('tbody input[type=checkbox]');
  const total = await firstBoxes.count();
  for (let i = 0; i < total; i++) await expect(firstBoxes.nth(i)).toBeChecked();
  await expect(second.locator('tbody input[type=checkbox]:checked')).toHaveCount(0);
  await first.locator('thead input[type=checkbox]').uncheck();
  await expect(first.locator('tbody input[type=checkbox]:checked')).toHaveCount(0);
});

test('batch delete across groups', async ({ page }) => {
  const a = PREFIX + 'batch-a';
  const b = PREFIX + 'batch-b';
  await createTemplate(page, { name: a, groupName: 'cors' });
  await createTemplate(page, { name: b, groupName: 'compress' });
  const before = (await allTemplates(page)).length;
  await open(page);
  await rowOf(page, a).locator('input[type=checkbox]').check();
  await rowOf(page, b).locator('input[type=checkbox]').check();
  await button(toolbar(page), 'commonStr.delAll').click();
  await expect(confirmBox(page)).toContainText(messages['commonStr.confirmDel']);
  await button(confirmBox(page), 'commonStr.submit').click();
  await expect(rowOf(page, a)).toHaveCount(0);
  await expect(rowOf(page, b)).toHaveCount(0);
  expect((await allTemplates(page)).length).toBe(before - 2);
});

test('batch delete without selection shows unselected', async ({ page }) => {
  await open(page);
  await button(toolbar(page), 'commonStr.delAll').click();
  await expect(toast(page)).toHaveText(messages['commonStr.unselected']);
  await expect(confirmBox(page)).toHaveCount(0);
});

test('add validates name, custom group and same name', async ({ page }) => {
  const existing = PREFIX + 'dup';
  await createTemplate(page, { name: existing });
  await open(page);
  await openAdd(page);
  await submitForm(page);
  await expect(toast(page)).toHaveText(messages['templateStr.noname']);
  await modal(page).locator('#name').fill(existing);
  await chooseGroup(page, messages['templateGroup.custom']);
  await expect(modal(page).locator('#groupNameCustom')).toHaveAttribute('placeholder', messages['templateStr.groupCustomPlaceholder']);
  await submitForm(page);
  await expect(toast(page)).toHaveText(messages['templateStr.groupRequired']);
  await modal(page).locator('#groupNameCustom').fill('myGroup');
  await submitForm(page);
  await expect(toast(page)).toHaveText(messages['templateStr.sameName']);
  await expect(modal(page)).toBeVisible();
});

test('add custom group then edit shows custom', async ({ page }) => {
  const name = PREFIX + 'custom';
  await open(page);
  await openAdd(page);
  await modal(page).locator('#name').fill(name);
  await chooseGroup(page, messages['templateGroup.custom']);
  await modal(page).locator('#groupNameCustom').fill('myGroup');
  await submitForm(page);
  await expect(modal(page)).toHaveCount(0);
  await expect(rowOf(page, name)).toBeVisible();
  expect((await findTemplate(page, name)).groupName).toBe('myGroup');
  await openEdit(page, name);
  await expect(modal(page).locator('.ant-select-selection-item')).toHaveText(messages['templateGroup.custom']);
  await expect(modal(page).locator('#groupNameCustom')).toHaveValue('myGroup');
});

test('def tags follow allowedDefs', async ({ page }) => {
  await open(page);
  await openAdd(page);
  await expect(page.locator('#defTags input[name=defTag]')).toHaveCount(7);
  await expect(page.locator('#defTags input[name=defTag]:disabled')).toHaveCount(0);
  await addParam(page, 'if', '($x) { return 403; }');
  await expect(defInput(page, 'stream')).toBeDisabled();
  await expect(defInput(page, 'server1')).toBeDisabled();
  await expect(defInput(page, 'server')).toBeEnabled();
  await expect(defInput(page, 'stream').locator('xpath=..')).toHaveAttribute('title', messages['templateStr.defDisabledTip']);
  await button(paramRows(page).first(), 'commonStr.del').click();
  await expect(page.locator('#defTags input[name=defTag]:disabled')).toHaveCount(0);
  await page.route('**/adminPage/template/allowedDefs*', route => route.fulfill({ status: 500 }));
  await addParam(page, 'add_header', 'X 1');
  await expect(page.locator('#defTags input[name=defTag]:disabled')).toHaveCount(7);
});

test('def saved in fixed order', async ({ page }) => {
  const name = PREFIX + 'order';
  await open(page);
  await openAdd(page);
  await modal(page).locator('#name').fill(name);
  await defInput(page, 'server').click();
  await defInput(page, 'http').click();
  await expect(defInput(page, 'server')).toBeChecked();
  await expect(defInput(page, 'http')).toBeChecked();
  await submitForm(page);
  await expect(rowOf(page, name)).toBeVisible();
  expect((await findTemplate(page, name)).def).toBe('http,server');
  await expect(rowOf(page, name).locator('td').nth(3).locator('.ant-tag'))
    .toHaveText([messages['templateStr.defHttpLabel'], messages['templateStr.defServerLabel']]);
});

test('legacy def with semicolon is checked', async ({ page }) => {
  const name = PREFIX + 'legacy-def';
  const created = await createTemplate(page, { name, def: 'server,http' });
  // addOver 會正規化 def；舊資料的分號格式只能由 detail 回應模擬
  await page.route('**/adminPage/template/detail*', async route => {
    const res = await route.fetch();
    const body = await res.json();
    if (body.obj?.template?.id === created.id) body.obj.template.def = 'server; http';
    await route.fulfill({ response: res, json: body });
  });
  await open(page);
  await openEdit(page, name);
  await expect(defInput(page, 'server')).toBeChecked();
  await expect(defInput(page, 'http')).toBeChecked();
  await expect(page.locator('#defTags input[name=defTag]:checked')).toHaveCount(2);
});

test('params reorder and persist', async ({ page }) => {
  const name = PREFIX + 'reorder';
  await open(page);
  await openAdd(page);
  await modal(page).locator('#name').fill(name);
  for (const [n, v] of [['a', '1'], ['b', '2'], ['c', '3']]) await addParam(page, n, v);
  await button(paramRows(page).nth(2), 'commonStr.up').click();
  await button(paramRows(page).nth(1), 'commonStr.up').click();
  await submitForm(page);
  await expect(rowOf(page, name)).toBeVisible();
  await openEdit(page, name);
  await expect(paramRows(page)).toHaveCount(3);
  const names = await paramRows(page).evaluateAll(rows => rows.map(row => row.querySelector('textarea').value));
  expect(names).toEqual(['c', 'a', 'b']);
});

test('param value with html stays literal', async ({ page }) => {
  const name = PREFIX + 'html';
  const value = '</textarea><b>x</b>';
  await open(page);
  await openAdd(page);
  await modal(page).locator('#name').fill(name);
  await addParam(page, 'add_header', value);
  await submitForm(page);
  await expect(rowOf(page, name)).toBeVisible();
  await openEdit(page, name);
  const textarea = paramRows(page).first().locator('textarea').nth(1);
  await expect(textarea).toHaveValue(value);
  await expect(page.locator('#app b')).toHaveCount(0);
  await expect(modal(page).locator('b')).toHaveCount(0);
  // 用版面高度（offsetHeight），不受對話框開啟動畫的縮放影響
  const height = await textarea.evaluate(el => el.offsetHeight);
  expect(height).toBeGreaterThanOrEqual(32);
  expect(height).toBeLessThanOrEqual(56);
});

test('delete warns about references', async ({ page }) => {
  const refName = PREFIX + 'ref';
  const plainName = PREFIX + 'noref';
  const serverName = 'e546-tpl-ref.example.test';
  const ref = await createTemplate(page, { name: refName });
  await createTemplate(page, { name: plainName });
  const serverJson = JSON.stringify({ proxyType: 0, serverName, listen: '18991', enable: false, def: 0 });
  const serverParamJson = JSON.stringify([{ templateValue: ref.id, templateName: refName }]);
  await json(await csrfPost(page, '/adminPage/server/addOver', { form: { serverJson, serverParamJson, locationJson: '[]' } }));
  const servers = await json(await page.request.get('/adminPage/crowdsecGuard/servers'));
  const server = servers.find(s => s.name === serverName);
  expect(server, JSON.stringify(servers)).toBeTruthy();
  try {
    expect((await findTemplate(page, refName)).refCount).toBe(1);
    const withRefs = n => messages['templateStr.confirmDelWithRefs'].replace('{0}', String(n));
    await open(page);

    await button(rowOf(page, plainName), 'commonStr.del').click();
    await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(messages['commonStr.confirmDel']);
    await button(confirmBox(page), 'commonStr.close').click();
    await expect(confirmBox(page)).toHaveCount(0);

    await rowOf(page, refName).locator('input[type=checkbox]').check();
    await rowOf(page, plainName).locator('input[type=checkbox]').check();
    await button(toolbar(page), 'commonStr.delAll').click();
    await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(withRefs(1));
    await button(confirmBox(page), 'commonStr.close').click();
    await expect(confirmBox(page)).toHaveCount(0);

    await button(rowOf(page, refName), 'commonStr.del').click();
    await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(withRefs(1));
    await button(confirmBox(page), 'commonStr.submit').click();
    await expect(rowOf(page, refName)).toHaveCount(0);
    await expect(rowOf(page, plainName)).toBeVisible();
    const detail = await json(await page.request.get('/adminPage/server/detail', { params: { id: server.id } }));
    const params = JSON.parse(detail.paramJson || '[]');
    expect(params.filter(p => p.templateValue === ref.id)).toEqual([]);
  } finally {
    await json(await csrfPost(page, '/adminPage/server/del', { form: { id: server.id } }));
  }
});

test('english labels', async ({ page }) => {
  try {
    await json(await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } }));
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
    await open(page);
    await expect(page.locator('#app h1')).toHaveText('Parameters template');
    await expect(button(toolbar(page), 'templateStr.add')).toBeVisible();
    await expect(button(toolbar(page), 'commonStr.delAll')).toBeVisible();
    await expect(page.locator('#app')).toContainText(messages['templateGroup.cors']);
    // seed 模板名稱是資料（含中文說明），不屬於介面字串，比對前先移除名稱欄
    const chrome = await page.locator('#app').evaluate(el => {
      const copy = el.cloneNode(true);
      copy.querySelectorAll('tbody td span.template-name').forEach(span => span.remove());
      return copy.textContent;
    });
    expect(chrome).not.toMatch(/[\u4e00-\u9fff]/);
    // 圖示按鈕的名稱在 aria-label，上面的文字比對看不到
    const iconNames = await page.locator('#app .actions button').evaluateAll(els => els.map(el => el.getAttribute('aria-label')).join(' '));
    expect(iconNames).toContain(messages['commonStr.edit']);
    expect(iconNames).not.toMatch(/[\u4e00-\u9fff]/);
    await openAdd(page);
    await expect(modal(page)).toContainText(messages['templateStr.group']);
    await expect(modal(page)).toContainText(messages['templateStr.defTip']);
    await expect(modal(page)).not.toContainText(/[\u4e00-\u9fff]/);
    await modal(page).locator('#name').fill(PREFIX + 'english');
    await page.route('**/adminPage/template/addOver*', route => route.fulfill({ status: 500 }));
    await submitForm(page);
    await expect(page.locator('.ant-message-error')).toHaveText(messages['commonStr.errorInfo']);
    await expect(page.locator('.ant-message-error')).not.toContainText(/[\u4e00-\u9fff]/);
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});
