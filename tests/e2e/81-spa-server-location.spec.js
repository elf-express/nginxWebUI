const { randomBytes } = require('node:crypto');
const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, apiPost, adminIdByName, login, csrfPost } = require('./helpers');
const url = '/adminPage/server';
let messages;
let cleanup;

async function json(response) {
  const result = await response.json();
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.obj;
}

async function post(page, path, form) {
  return json(await csrfPost(page, '/adminPage/' + path, { form }));
}

test.beforeEach(async ({ page }) => {
  cleanup = [];
  await login(page);
  messages = (await json(await page.request.get('/adminPage/i18n'))).messages;
});

test.afterEach(async ({ page }) => {
  for (const [path, id] of cleanup.reverse()) await post(page, path + '/del', { id });
});
let tokenApi, apiAdminId, adminSession;
const apiUser = { name: 'e549-api598', pass: randomBytes(16).toString('hex') };

test.beforeAll(async () => {
  const encode = value => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
  adminSession = await request.newContext({ baseURL: BASE_URL });
  await adminSession.get('/adminPage/login/getCode');
  const session = await (await adminSession.post('/adminPage/login/login', {
    form: { name: encode(TEST_ADMIN), pass: encode(TEST_PASS), code: encode(TEST_CAPTCHA), authCode: encode('') },
  })).json();
  expect(session.success).toBe(true);
  const added = await (await apiPost(adminSession, '/adminPage/admin/addOver', {
    form: { name: apiUser.name, api: 'true', type: '0' },
  })).json();
  expect(added.success).toBe(true);
  apiAdminId = await adminIdByName(adminSession, apiUser.name);
  expect(apiAdminId).toBeTruthy();
  const changed = await (await apiPost(adminSession, '/adminPage/admin/changePassOver', {
    form: { id: apiAdminId, pass: apiUser.pass, auth: 'false' },
  })).json();
  expect(changed.success).toBe(true);
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    const result = await (await anonymous.post('/token/getToken', { form: apiUser })).json();
    expect(result.success).toBe(true);
    tokenApi = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: result.obj.token } });
  } finally {
    await anonymous.dispose();
  }
});

test.afterAll(async () => {
  try {
    if (apiAdminId) await json(await apiPost(adminSession, '/adminPage/admin/del', { form: { id: apiAdminId } }));
  } finally {
    await Promise.all([tokenApi?.dispose(), adminSession?.dispose()]);
  }
});

const legacy = url + '?legacy=1';
const detail = async (page, id) => json(await page.request.get(url + '/detail', { params: { id } }));
const preview = (page, id) => post(page, 'main/preview', { id, type: 'server' });

async function editLegacy(page) {
  const serverName = 'e549-legacy598.test';
  const { id } = await json(await tokenApi.post('/api/server/insertOrUpdate', {
    form: { proxyType: 0, listen: '18898', serverName, enable: true },
  }));
  cleanup.push(['server', id]);
  await json(await tokenApi.post('/api/server/insertOrUpdateLocation', {
    form: { serverId: id, path: '/original', type: 0, enable: 1, value: 'http://127.0.0.1:8080', websocket: 1, cros: 1 },
  }));
  await page.goto(legacy + '&keywords=' + serverName);
  await page.locator(`button[onclick="edit('${id}', false)"]`).click();
  await expect(page.locator('#itemList input[name=path]')).toHaveValue('/original');
  return id;
}

async function saveLegacy(page, id) {
  const reload = page.waitForEvent('load');
  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await page.locator(".layui-layer button[onclick='addOver()']").click();
  expect((await saved).ok()).toBe(true);
  await reload;
  return (await detail(page, id)).locationList;
}

test('legacy keywords escaped', async ({ page }) => {
  const keywords = '"><img src=x onerror=window.__x=1>';
  await page.goto(legacy + '&keywords=' + encodeURIComponent(keywords));
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
  expect(await page.locator('input[name=keywords]').inputValue()).toBe(keywords);
  await expect(page.locator('#searchForm img')).toHaveCount(0);
});

test('websocket and cors kept in legacy', async ({ page }) => {
  const id = await editLegacy(page);
  await page.locator('#itemList input[name=path]').fill('/edited');
  const locations = await saveLegacy(page, id);
  expect(locations).toMatchObject([{ path: '/edited', websocket: 1, cros: 1 }]);
  const conf = await preview(page, id);
  expect(conf).toContain('proxy_set_header Upgrade');
  expect(conf).toContain('Access-Control-Allow-Origin');
});

test('legacy new location sends zero', async ({ page }) => {
  const id = await editLegacy(page);
  await page.getByRole('button', { name: messages['serverStr.addLocation'] }).click();
  await page.locator('#itemList input[name=path]').nth(1).fill('/new');
  await page.locator('#itemList input[name=value]').nth(1).fill('http://127.0.0.1:8081');
  const locations = await saveLegacy(page, id);
  expect(locations.find(l => l.path === '/new')).toMatchObject({ websocket: 0, cros: 0 });
});

const p = '/adminPage/server';
const host = 'e549-location.test';
const port = '18958';
const target = 'http://127.0.0.1:1';
const msg = key => messages['serverStr.' + key];
const action = (scope, name) => scope.locator('[data-action="' + name + '"]');
const dialog = (page, name) => page.locator('.ant-modal:visible:has([data-dialog="' + name + '"])');
const form = page => dialog(page, 'server-form');
const ok = modal => modal.locator('.ant-modal-footer .ant-btn-primary').click();
const serverRow = (page, id) => page.locator('[data-row-key="' + id + '"]');
const rows = page => form(page).locator('[data-location-row]');
const named = (row, role, key) => row.getByRole(role, { name: msg(key), exact: true });
const inputFor = (row, key) => named(row, 'textbox', key);
const selectFor = (row, key) => row.locator('.ant-select').filter({ has: named(row.page(), 'combobox', key) });
const options = page => page.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
const typeLabel = type => msg('serverType' + type);

async function choose(select, label) {
  const items = options(select.page());
  await select.locator('.ant-select-selector').click();
  await items.and(select.page().getByText(label, { exact: true })).click();
  await expect(items).toHaveCount(0);
}
const setType = (row, type) => choose(selectFor(row, 'proxyType'), typeLabel(type));

async function checkOptions(select, labels) {
  await select.locator('.ant-select-selector').click();
  await expect(options(select.page())).toHaveText(labels);
  await select.locator('.ant-select-selector').click();
  await expect(options(select.page())).toHaveCount(0);
}

async function pageData(page, keywords = host) {
  return json(await page.request.get(url + '/pageData', { params: { keywords } }));
}

async function trackServer(page, name) {
  const record = (await pageData(page, name)).records.find(r => r.serverName === name);
  expect(record).toBeDefined();
  cleanup.push(['server', record.id]);
  return record.id;
}

async function createPool(page) {
  const name = 'e549-location-pool';
  await post(page, 'upstream/addOver', {
    upstreamJson: JSON.stringify({ name, proxyType: 0 }), upstreamParamJson: '[]',
    upstreamServerJson: JSON.stringify([{ server: '127.0.0.1', port: 18959, enable: 1, status: 'none' }]),
  });
  const pool = (await pageData(page)).upstreamList.find(u => u.name === name);
  expect(pool).toBeDefined();
  cleanup.push(['upstream', pool.id]);
  return pool;
}

async function addServer(page, name = host, listen = port) {
  await page.goto(p);
  await action(page, 'add-server').click();
  await page.locator('#server-port').fill(listen);
  await page.locator('#server-serverName').fill(name);
}

async function openServer(page, id, mode = 'edit') {
  await page.goto(p);
  await action(serverRow(page, id), mode).click();
  if (mode === 'clone') await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(page.locator('#server-port')).toHaveValue(port);
}

async function addRow(page) {
  await action(form(page), 'add-location').click();
  return rows(page).last();
}

async function submit(page) {
  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await ok(form(page));
  const response = await saved;
  await json(response);
  const server = JSON.parse(new URLSearchParams(response.request().postData()).get('serverJson'));
  await expect(form(page)).toBeHidden();
  return server.id || trackServer(page, server.serverName);
}

async function blocked(page) {
  const sent = [];
  const observe = request => {
    if (request.url().endsWith('/server/addOver')) sent.push(request.url());
  };
  const warnings = page.locator('.ant-message-warning');
  await expect(warnings).toHaveCount(0);
  page.on('request', observe);
  try {
    await ok(form(page));
    await expect(warnings).toContainText(msg('noFill'));
    await expect(form(page)).toBeVisible();
    expect(sent).toEqual([]);
  } finally {
    page.off('request', observe);
  }
}

test('location area and new row defaults', async ({ page }) => {
  await addServer(page);
  const add = action(form(page), 'add-location');
  const headers = form(page).locator('.locations th');
  await expect(add).toHaveText(msg('addLocation'));
  await expect(headers).toHaveText([msg('status'), msg('listenPath'), msg('proxyType'), msg('proxyTarget'), messages['commonStr.operation']]);
  const proxy = form(page).locator('.ant-select:has(#server-proxyType)');
  for (const protocol of ['TCP', 'UDP']) {
    await choose(proxy, protocol);
    await expect(add).toHaveCount(0);
    await expect(headers).toHaveCount(0);
  }
  await choose(proxy, 'http/https');
  const row = await addRow(page);
  await expect(named(row, 'switch', 'status')).toBeChecked();
  await expect(inputFor(row, 'listenPath')).toHaveValue('/');
  await expect(selectFor(row, 'proxyType').locator('.ant-select-selection-item')).toHaveText(typeLabel(0));
  await checkOptions(selectFor(row, 'proxyType'), [0, 1, 2, 4, 3].map(typeLabel));
  await expect(named(row, 'checkbox', 'headerAddHost')).toBeChecked();
  await expect(selectFor(row, 'headerAddHost')).toHaveText('$host');
  const buttons = row.locator('td:last-child button');
  await expect(buttons).toHaveCount(4);
  const labels = [msg('extParm'), ...['del', 'up', 'down'].map(key => messages['commonStr.' + key])];
  // Ant Design 會在兩個中文字之間插入空白。
  const compact = text => text.replace(/\s/g, '');
  expect((await buttons.allTextContents()).map(compact)).toEqual(labels.map(compact));
  await expect(inputFor(row, 'proxyTarget')).toHaveValue('');
  await inputFor(row, 'proxyTarget').fill(target);
  const id = await submit(page);
  expect((await detail(page, id)).locationList).toMatchObject([{
    enable: 1, path: '/', type: 0, value: target, rootType: 'root', upstreamType: 'http',
    header: 1, headerHost: '$host', returnPath: 0, websocket: 0, cros: 0,
  }]);
});

test('five location types fields', async ({ page }) => {
  // 只清空本頁選項，避免依賴其他測試留下的 upstream。
  await page.route('**/adminPage/server/pageData*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.obj.upstreamList = [];
    await route.fulfill({ response, json: body });
  });
  await addServer(page);
  const row = await addRow(page);
  const targetInput = inputFor(row, 'proxyTarget');
  async function checkHost() {
    await expect(named(row, 'checkbox', 'headerAddHost')).toBeChecked();
    await checkOptions(selectFor(row, 'headerAddHost'), ['$host', '$http_host', '$host:$proxy_port', '$host:$server_port']);
  }
  await expect(targetInput).toHaveAttribute('placeholder', msg('example') + '：http://127.0.0.1:8080');
  await checkHost();
  await setType(row, 1);
  await expect(selectFor(row, 'rootModel')).toHaveText(msg('rootModel'));
  await checkOptions(selectFor(row, 'rootModel'), [msg('rootModel'), msg('aliasModel')]);
  await expect(targetInput).toHaveValue('');
  await expect(inputFor(row, 'defaultPage')).toHaveAttribute('placeholder', msg('defaultPage'));
  const picker = action(row, 'pick-root');
  await expect(picker).toHaveAttribute('aria-label', messages['commonStr.selectPath']);
  await picker.focus();
  await expect(picker).toBeFocused();
  await setType(row, 2);
  await expect(selectFor(row, 'proxyTarget')).toHaveText('http');
  await checkOptions(selectFor(row, 'proxyTarget'), ['http', 'https']);
  await checkOptions(selectFor(row, 'toUpstream'), [msg('noUpstream')]);
  await expect(inputFor(row, 'extPathTips')).toHaveAttribute('placeholder', msg('extPathTips'));
  await checkHost();
  await setType(row, 4);
  await expect(targetInput).toHaveValue('');
  await expect(named(row, 'checkbox', 'returnPath')).not.toBeChecked();
  await setType(row, 3);
  await expect(row.locator('td').nth(3)).toBeEmpty();
});

test('location controls have names', async ({ page }) => {
  await addServer(page);
  const row = await addRow(page);
  const controls = [
    [['textbox', 'proxyTarget'], ['checkbox', 'headerAddHost'], ['combobox', 'headerAddHost']],
    [['combobox', 'rootModel'], ['textbox', 'proxyTarget'], ['textbox', 'defaultPage']],
    [['combobox', 'proxyTarget'], ['combobox', 'toUpstream'], ['textbox', 'extPathTips'], ['checkbox', 'headerAddHost'], ['combobox', 'headerAddHost']],
    [],
    [['textbox', 'proxyTarget'], ['checkbox', 'returnPath']],
  ];
  for (const [type, fields] of controls.entries()) {
    if (type) await setType(row, type);
    for (const [role, key] of [['switch', 'status'], ['textbox', 'listenPath'], ['combobox', 'proxyType'], ...fields]) {
      await expect(named(row, role, key)).toBeVisible();
    }
    if (type === 1) await expect(row.getByRole('button', { name: messages['commonStr.selectPath'] })).toBeVisible();
  }
});

test('location required checks', async ({ page }) => {
  await addServer(page);
  const row = await addRow(page);
  await inputFor(row, 'proxyTarget').fill(target);
  await inputFor(row, 'listenPath').fill('');
  await blocked(page);
  await inputFor(row, 'listenPath').fill('/');
  await inputFor(row, 'proxyTarget').fill('');
  for (const type of [1, 2, 4, 0]) {
    await setType(row, type);
    await blocked(page);
  }
  await setType(row, 3);
  expect((await detail(page, await submit(page))).locationList).toMatchObject([{ type: 3 }]);
});

test('deleted upstream blocks save', async ({ page }) => {
  const pool = await createPool(page);
  await post(page, 'server/addOver', {
    serverJson: JSON.stringify({ proxyType: 0, listen: port, serverName: host, enable: true }),
    serverParamJson: '[]', locationJson: JSON.stringify([{
      path: '/', type: 2, enable: 1, upstreamId: pool.id, upstreamType: 'http', locationParamJson: '[]',
    }]),
  });
  const id = await trackServer(page, host);
  await post(page, 'upstream/del', { id: pool.id });
  cleanup = cleanup.filter(([kind, key]) => kind !== 'upstream' || key !== pool.id);
  expect((await detail(page, id)).locationList[0].upstreamId).toBe(pool.id);
  await openServer(page, id);
  const upstream = selectFor(rows(page), 'toUpstream');
  await expect(upstream).toBeVisible();
  await expect(upstream.locator('.ant-select-selection-item')).toHaveCount(0);
  await expect(upstream).not.toContainText(pool.id);
  await blocked(page);
});

const proxyLocation = (path, extras = {}) => ({ enable: 1, path, type: 0, value: target, ...extras });
const input = locations => ({ serverName: host, port, locations });
const pairs = location => JSON.parse(location.locationParamJson || '[]').map(({ name, value }) => [name, value]);

async function vueParams(page, row, { params = [], batch }) {
  await action(row, 'location-params').click();
  const modal = dialog(page, 'param-list');
  for (const param of params) {
    await modal.locator('.param-toolbar button').first().click();
    const tr = modal.locator('tr.ant-table-row').last();
    await tr.locator('textarea').first().fill(param.name);
    await tr.locator('textarea').last().fill(param.value);
    if (param.position === 1) await choose(tr.locator('.ant-select'), msg('paramPrepend'));
  }
  if (batch) {
    await action(modal, 'batch-input').click();
    const editor = dialog(page, 'batch-input');
    await editor.locator('textarea').fill(batch);
    await action(editor, 'batch-confirm').click();
    await expect(editor).toBeHidden();
  }
  await ok(modal);
  await expect(modal).toBeHidden();
}

async function fillVueRow(page, loc) {
  const row = await addRow(page);
  if (loc.enable === 0) await named(row, 'switch', 'status').click();
  await inputFor(row, 'listenPath').fill(loc.path);
  if (loc.type) await setType(row, loc.type);
  const targetValue = loc.value ?? loc.rootPath ?? loc.returnUrl;
  if (targetValue != null) await inputFor(row, 'proxyTarget').fill(targetValue);
  if (loc.rootType) await choose(selectFor(row, 'rootModel'), msg(loc.rootType + 'Model'));
  if (loc.rootPage) await inputFor(row, 'defaultPage').fill(loc.rootPage);
  if (loc.upstreamType) await choose(selectFor(row, 'proxyTarget'), loc.upstreamType);
  if (loc.upstreamName) await choose(selectFor(row, 'toUpstream'), loc.upstreamName);
  if (loc.upstreamPath) await inputFor(row, 'extPathTips').fill(loc.upstreamPath);
  if (loc.header === 0) await named(row, 'checkbox', 'headerAddHost').uncheck();
  if (loc.headerHost) await choose(selectFor(row, 'headerAddHost'), loc.headerHost);
  if (loc.returnPath) await named(row, 'checkbox', 'returnPath').check();
  if (loc.params || loc.batch) await vueParams(page, row, loc);
}

async function saveLocationsViaVue(page, input) {
  await addServer(page, input.serverName, input.port);
  for (const loc of input.locations) await fillVueRow(page, loc);
  return submit(page);
}

async function saveLocationsViaLegacy(page, input) {
  const click = fn => page.locator('[onclick="' + fn + '()"]').click();
  await page.goto(legacy);
  await click('add');
  await page.locator('#serverName').fill(input.serverName);
  await page.locator('#listen').fill(input.port);
  for (const loc of input.locations) {
    await click('addItem');
    const row = page.locator('#itemList > tr').last();
    for (const key of ['type', 'rootType', 'upstreamType', 'upstreamName', 'headerHost']) {
      if (!loc[key]) continue;
      const name = key === 'upstreamName' ? 'upstreamId' : key;
      const widget = row.locator('select[name="' + name + '"] + .layui-form-select');
      await widget.locator('input').click();
      const item = key === 'upstreamName' ? widget.getByText(loc[key], { exact: true })
        : widget.locator('dd[lay-value="' + loc[key] + '"]');
      await item.click();
    }
    for (const key of ['path', 'value', 'rootPath', 'rootPage', 'upstreamPath', 'returnUrl']) {
      if (loc[key] != null) await row.locator('input[name="' + key + '"]').fill(loc[key]);
    }
    if (loc.enable === 0) await row.locator('[name=enable] + .layui-form-switch').click();
    if (loc.header === 0) await row.locator('[name=header] + .layui-form-checkbox').click();
    if (loc.returnPath) await row.locator('[name=returnPath] + .layui-form-checkbox').click();
    if (!loc.params && !loc.batch) continue;
    await row.locator('[onclick^="locationParam("]').click();
    for (const param of loc.params || []) {
      await click('addParam');
      const tr = page.locator('#paramList tr').last();
      await tr.locator('[name=name]').fill(param.name);
      await tr.locator('[name=value]').fill(param.value);
      if (param.position === 1) {
        await tr.locator('.layui-form-select input').click();
        await tr.locator('dd[lay-value="1"]').click();
      }
    }
    if (loc.batch) {
      await click('showBatchInput');
      await page.locator('#batchInputText').fill(loc.batch);
      await click('parseBatchInput');
    }
    await click('addParamOver');
  }
  const reload = page.waitForEvent('load');
  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await click('addOver');
  expect((await saved).ok()).toBe(true);
  await reload;
  return trackServer(page, input.serverName);
}

async function compareLocations(page, input) {
  const old = await saveLocationsViaLegacy(page, input);
  const expected = await preview(page, old);
  const original = (await detail(page, old)).locationList;
  await post(page, 'server/del', { id: old });
  cleanup.pop();
  const id = await saveLocationsViaVue(page, input);
  const locations = (await detail(page, id)).locationList;
  const conf = await preview(page, id);
  for (const list of [original, locations]) {
    expect(list.map(({ path, type }) => [path, type])).toEqual(input.locations.map(({ path, type }) => [path, type]));
  }
  const params = loc => JSON.parse(loc.locationParamJson || '[]').map(({ name, value, position }) => ({ name, value, position }));
  expect(locations.map(params)).toEqual(original.map(params));
  expect(conf).toBe(expected);
  return { conf, locations };
}

test('location order and disable', async ({ page }) => {
  await addServer(page);
  for (const path of ['/one', '/two', '/three']) await fillVueRow(page, proxyLocation(path));
  const up = new RegExp([...messages['commonStr.up']].join('\\s*'));
  await rows(page).last().getByRole('button', { name: up }).click();
  const paths = ['/one', '/three', '/two'];
  for (const [i, path] of paths.entries()) await expect(inputFor(rows(page).nth(i), 'listenPath')).toHaveValue(path);
  const id = await submit(page);
  const locationPaths = conf => Array.from(conf.matchAll(/\blocation\s+(\/\w+)/g), match => match[1]);
  expect(locationPaths(await preview(page, id))).toEqual(paths);
  await openServer(page, id);
  await named(rows(page).nth(1), 'switch', 'status').click();
  await submit(page);
  expect(locationPaths(await preview(page, id))).toEqual(['/one', '/two']);
  await expect(serverRow(page, id).locator('.location-item .path')).toHaveText(['/one', '/two']);
  await openServer(page, id);
  await expect(inputFor(rows(page).nth(1), 'listenPath')).toHaveValue('/three');
  await expect(named(rows(page).nth(1), 'switch', 'status')).not.toBeChecked();
});

async function editFlagged(page) {
  const { id } = await json(await tokenApi.post('/api/server/insertOrUpdate', {
    form: { proxyType: 0, listen: port, serverName: host, enable: true },
  }));
  cleanup.push(['server', id]);
  await json(await tokenApi.post('/api/server/insertOrUpdateLocation', {
    form: { serverId: id, ...proxyLocation('/original'), websocket: 1, cros: 1 },
  }));
  await openServer(page, id);
  return id;
}

test('websocket and cors kept in Vue', async ({ page }) => {
  const id = await editFlagged(page);
  await inputFor(rows(page), 'listenPath').fill('/edited');
  await fillVueRow(page, proxyLocation('/new'));
  await submit(page);
  const flags = [{ path: '/edited', websocket: 1, cros: 1 }, { path: '/new', websocket: 0, cros: 0 }];
  expect((await detail(page, id)).locationList).toMatchObject(flags);
  const conf = await preview(page, id);
  expect(conf).toContain('proxy_set_header Upgrade');
  expect(conf).toContain('Access-Control-Allow-Origin');
  await openServer(page, id, 'clone');
  await page.locator('#server-serverName').fill('e549-location-clone.test');
  const copy = await submit(page);
  expect(copy).not.toBe(id);
  expect((await detail(page, copy)).locationList).toMatchObject(flags);
});

test('websocket and cors kept on passthrough', async ({ page }) => {
  const id = await editFlagged(page);
  await setType(rows(page), 4);
  await inputFor(rows(page), 'proxyTarget').fill('https://e549-redirect.test');
  await submit(page);
  expect((await detail(page, id)).locationList).toMatchObject([{ type: 4, websocket: 1, cros: 1 }]);
  await openServer(page, id);
  await setType(rows(page), 0);
  await inputFor(rows(page), 'proxyTarget').fill(target);
  await submit(page);
  expect((await detail(page, id)).locationList).toMatchObject([{ type: 0, websocket: 1, cros: 1 }]);
});

const readTimeout = { name: 'proxy_read_timeout', value: '61s' };
const sendTimeout = { name: 'proxy_send_timeout', value: '62s' };

test('location params per row', async ({ page }) => {
  const id = await saveLocationsViaVue(page, input([
    proxyLocation('/one', { params: [readTimeout] }), proxyLocation('/two', { params: [sendTimeout] }),
  ]));
  const { locationList } = await detail(page, id);
  expect(locationList.map(loc => [loc.path, pairs(loc)])).toEqual([
    ['/one', [['proxy_read_timeout', '61s']]], ['/two', [['proxy_send_timeout', '62s']]],
  ]);
});

test('prepend param before location body', async ({ page }) => {
  const id = await saveLocationsViaVue(page, input([proxyLocation('/first', { params: [{ ...readTimeout, position: 1 }] })]));
  expect(await preview(page, id)).toMatch(/location\s+\/first\s*\{[^}]*proxy_read_timeout 61s;[^}]*proxy_pass /);
});

test('location batch input matches legacy', async ({ page }) => {
  const block = 'if ($http_authorization !~ "^Bearer (xxx|yyy)$") {\n    return 401;\n}';
  const batch = '# e535 auth\nproxy_read_timeout 600s;\n' + block + '\nproxy_set_header X-Real-IP $remote_addr;';
  const { locations, conf } = await compareLocations(page, input([proxyLocation('/', { batch })]));
  expect(pairs(locations[0])).toEqual([
    ['#', 'e535 auth'], ['proxy_read_timeout', '600s'], ['if', block.substring(3)], ['proxy_set_header', 'X-Real-IP $remote_addr'],
  ]);
  expect(conf).toContain('return 401;');
});

test('config with locations matches legacy', async ({ page }) => {
  test.slow(); // headed 模式每個操作會有 1.2 秒延遲，兩版各填五列。
  const pool = await createPool(page);
  const { conf, locations } = await compareLocations(page, input([
    proxyLocation('/dynamic', { headerHost: '$http_host', params: [readTimeout] }),
    { enable: 1, path: '/files', type: 1, rootType: 'alias', rootPath: '/srv/e549-files', rootPage: 'index.html' },
    { enable: 1, path: '/pool', type: 2, upstreamType: 'https', upstreamName: pool.name, upstreamPath: '/app', params: [sendTimeout] },
    { enable: 1, path: '/redirect', type: 4, returnUrl: 'https://e549-redirect.test', returnPath: 1 },
    { enable: 1, path: '/blank', type: 3 },
  ]));
  expect(pairs(locations[0])).toEqual([['proxy_read_timeout', '61s']]);
  expect(pairs(locations[2])).toEqual([['proxy_send_timeout', '62s']]);
  expect(conf).toContain('https://' + pool.name + '/app');
});

test('path with quotes matches legacy', async ({ page }) => {
  const paths = ['/a"b', '/<x>'];
  const { conf } = await compareLocations(page, input(paths.map(path => proxyLocation(path))));
  for (const path of paths) expect(conf).toContain('location ' + path);
});

async function finalServer(serverName, listen) {
  const { id } = await json(await tokenApi.post('/api/server/insertOrUpdate', {
    form: { serverName, listen: String(listen), proxyType: 0, enable: true },
  }));
  cleanup.push(['server', id]);
  return id;
}

test('default is Vue', async ({ page }) => {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.server']);
  await expect(page.locator('#searchForm')).toHaveCount(0);
});

test('legacy and legacy paging stay legacy', async ({ page }) => {
  const keywords = 'e549-paging598-';
  const form = page.locator('#searchForm');
  const rows = form.locator('.layui-table tbody > tr');
  async function finalLegacyPage(count) {
    await expect(form).toBeVisible();
    await expect(page.locator('#windowDiv')).toHaveCount(1);
    await expect(page.locator('#app')).toHaveCount(0);
    await expect(form.locator('.layui-table')).toBeVisible();
    await expect(rows).toHaveCount(count);
    await expect(rows.filter({ hasText: keywords })).toHaveCount(count);
  }
  async function finalSearch() {
    await form.locator('input[name=keywords]').fill(keywords);
    await form.locator('button[onclick="search()"]').click();
  }

  await finalServer(keywords + '0.test', 18920);
  await page.goto(legacy);
  await expect(form).toBeVisible();
  await expect(page.locator('#windowDiv')).toHaveCount(1);
  await expect(page.locator('#app')).toHaveCount(0);
  await finalSearch();
  const { count } = await json(await page.request.get(url + '/pageData', { params: { keywords, limit: 10 } }));
  expect(count).toBe(1);
  await finalLegacyPage(count);
  for (let i = 1; i < 12; i++) await finalServer(keywords + i + '.test', 18920 + i);
  await finalSearch();
  await finalLegacyPage(10);
  await page.locator('#pageInfo .layui-laypage-next').click();
  await finalLegacyPage(2);
  await expect(form.locator('input[name=curr]')).toHaveValue('2');
});

async function finalFallback(page, pattern, status) {
  let intercepted = false;
  await page.route(pattern, route => {
    intercepted = true;
    return route.fulfill({ status });
  }, { times: 1 });
  await page.goto(url, { waitUntil: 'commit' });
  await expect(page.locator('#searchForm')).toBeVisible();
  expect(intercepted).toBe(true);
  expect(new URL(page.url()).searchParams.get('legacy')).toBe('1');
}

test('bundle 404 falls back', async ({ page }) => {
  await finalFallback(page, '**/js/spa/server.js*', 404);
});

test('i18n 500 falls back', async ({ page }) => {
  await finalFallback(page, '**/adminPage/i18n', 500);
});

test('english has no CJK', async ({ page }) => {
  const id = await finalServer('e549-english598.test', 18932);
  const original = await json(await page.request.get('/adminPage/i18n'));
  const finalAction = (name, scope = page) => scope.locator('[data-action="' + name + '"]');
  const row = page.locator('[data-row-key="' + id + '"]');
  const modals = page.locator('.ant-modal:visible');
  async function finalEnglish(depth) {
    await expect(modals).toHaveCount(depth);
    for (const scope of [page.locator('#app'), ...await modals.all()]) {
      expect(await scope.innerText()).not.toMatch(/[㐀-鿿]/);
      for (const input of await scope.locator('[placeholder]:visible').all()) {
        expect(await input.getAttribute('placeholder')).not.toMatch(/[㐀-鿿]/);
      }
    }
  }
  async function finalChoose(select, index) {
    await select.locator('.ant-select-selector').click();
    const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
    await options.nth(index).click();
    await expect(options).toHaveCount(0);
  }
  async function finalClose(depth) {
    await modals.last().locator('.ant-modal-close, .ant-modal-confirm-btns button:not(.ant-btn-primary):not(.ant-btn-dangerous)').first().click();
    await expect(modals).toHaveCount(depth - 1);
  }

  try {
    await post(page, 'login/changeLang', { lang: 'en_US' });
    const english = await json(await page.request.get('/adminPage/i18n'));
    expect(english.lang).toBe('en_US');
    await page.goto(url);
    await expect(page.locator('#app h1')).toHaveText(english.messages['menuStr.server']);
    await expect(row).toBeVisible();
    await finalEnglish(0);

    await finalAction('add-server').click();
    await expect(page.locator('#server-serverName')).toBeVisible();
    await finalEnglish(1);
    const proxy = page.locator('.ant-select:has(#server-proxyType)');
    await finalChoose(proxy, 1);
    await expect(page.locator('#server-proxyUpstreamId')).toBeAttached();
    await finalEnglish(1);
    await finalChoose(proxy, 0);
    await finalChoose(page.locator('.ant-select:has(#server-ssl)'), 1);
    await expect(finalAction('select-cert')).toBeVisible();
    await finalEnglish(1);

    await finalAction('add-location').click();
    const type = page.locator('[data-location-row] .ant-select').first();
    for (const [index, value] of [0, 1, 2, 4, 3].entries()) {
      if (index) await finalChoose(type, index);
      await expect(type).toContainText(english.messages['serverStr.serverType' + value]);
      await finalEnglish(1);
    }
    await finalAction('server-params').click();
    await expect(finalAction('batch-input')).toBeVisible();
    await finalEnglish(2);
    await finalAction('batch-input').click();
    await expect(page.locator('[data-dialog=batch-input] textarea')).toBeVisible();
    await finalEnglish(3);
    await finalClose(3);
    // 內建模板名稱是資料（例如中英雙語的 Proxy Headers），只置換名稱，保留真實的分組與控制項翻譯。
    await page.route('**/adminPage/template/getTemplate', async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.obj.forEach((item, i) => { item.name = 'e549-template-' + i; });
      await route.fulfill({ response, json: body });
    }, { times: 1 });
    await page.locator('.param-toolbar button').nth(1).click();
    await expect(page.locator('.template-picker')).toBeVisible();
    await expect(page.locator('.template-picker [role=option]').first()).toContainText('e549-template-');
    await finalEnglish(3);
    await finalClose(3);
    await finalClose(2);
    await finalClose(1);

    for (const trigger of [finalAction('import'), finalAction('descr', row), finalAction('del', row), finalAction('test-port')]) {
      await trigger.click();
      await finalEnglish(1);
      await finalClose(1);
    }
  } finally {
    await json(await apiPost(adminSession, '/adminPage/login/changeLang', { form: { lang: original.lang } }));
  }
});

test('listenInvalid in three properties', async () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  for (const suffix of ['', '_zh_TW', '_en_US']) {
    const file = join(__dirname, '../../src/main/resources/messages' + suffix + '.properties');
    const lines = readFileSync(file, 'latin1').split(/\r?\n/);
    const entries = lines.filter(line => /^serverStr\.listenInvalid\s*=/.test(line));
    expect(entries, file).toHaveLength(1);
    expect(entries[0], file).toMatch(/=\s*\S/);
  }
});
