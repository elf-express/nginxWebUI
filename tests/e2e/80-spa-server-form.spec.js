const { randomBytes } = require('node:crypto');
const { test, expect } = require('@playwright/test');
const { TEST_DATA_DIR, login, csrfPost } = require('./helpers');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { copyPemPair } = require('./fixtures/e553-pem');
const p = '/adminPage/server';
const action = (scope, name) => scope.locator('[data-action="' + name + '"]');
const dialog = (page, name) => page.locator('.ant-modal:visible').filter({ has: page.locator('[data-dialog="' + name + '"]') });
const form = page => dialog(page, 'server-form');
const ok = modal => modal.locator('.ant-modal-footer .ant-btn-primary').click();
const cancel = modal => modal.locator('.ant-modal-footer button').first().click();
const field = (page, id) => page.locator('#server-' + id);
const selection = (page, id) => page.locator('.ant-select').filter({ has: field(page, id) });
const row = (page, id) => page.locator('[data-row-key="' + id + '"]');
const options = page => page.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
let cleanup, messages, certDir;
const msg = key => messages['serverStr.' + key];

async function json(response) {
  const result = await response.json();
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.obj;
}
async function post(page, endpoint, form = {}) {
  return json(await csrfPost(page, '/adminPage/' + endpoint, { form }));
}
const data = async page => json(await page.request.get('/adminPage/server/pageData?limit=100'));
const detail = async (page, id) => json(await page.request.get('/adminPage/server/detail', { params: { id } }));
const preview = (page, id) => post(page, 'main/preview', { id, type: 'server' });
test.beforeAll(() => { certDir = mkdtempSync(path.join(TEST_DATA_DIR, 'e549-form-')); });
test.afterAll(() => { rmSync(certDir, { recursive: true, force: true }); });
test.beforeEach(async ({ page }) => {
  cleanup = [];
  await login(page);
  messages = (await json(await page.request.get('/adminPage/i18n'))).messages;
});
test.afterEach(async ({ page }) => {
  for (const [kind, id] of cleanup.reverse()) await post(page, kind + '/del', { id });
});
async function trackServer(page, listen) {
  const saved = (await data(page)).records.find(r => r.listen === listen);
  expect(saved).toBeDefined();
  cleanup.push(['server', saved.id]);
  return saved.id;
}
async function seed(page, fields = {}, locations = [], params = []) {
  const server = { proxyType: 0, listen: '18888', serverName: 'e549-form.test', ...fields };
  await post(page, 'server/addOver', {
    serverJson: JSON.stringify(server), locationJson: JSON.stringify(locations), serverParamJson: JSON.stringify(params),
  });
  return trackServer(page, server.listen);
}
async function pool(page) {
  const { id } = await post(page, 'upstream/saveBlock', {
    id: '', name: 'e549-stream-form', proxyType: 1, rawContent: 'server 127.0.0.1:18529;', convertLegacy: false,
  });
  cleanup.push(['upstream', id]);
  return id;
}
async function add(page, port = '') {
  await page.goto(p);
  await action(page, 'add-server').click();
  await field(page, 'port').fill(port);
}
async function choose(page, id, index) {
  await selection(page, id).locator('.ant-select-selector').click();
  await options(page).nth(index).click();
  await expect(options(page)).toHaveCount(0);
}
async function submit(page) {
  const response = page.waitForResponse('**/adminPage/server/addOver');
  await ok(form(page));
  const saved = await response;
  await json(saved);
  const body = new URLSearchParams(saved.request().postData());
  const server = JSON.parse(body.get('serverJson'));
  const id = server.id || await trackServer(page, server.listen);
  await expect(form(page)).toBeHidden();
  return { server, id, body };
}

test('three buttons titles', async ({ page }) => {
  const id = await seed(page);
  await page.goto(p);
  await expect(action(page, 'add-server')).toBeVisible({ timeout: 5000 });
  for (const name of ['edit', 'clone']) await expect(action(row(page, id), name)).toBeVisible();
  await action(page, 'add-server').click();
  await expect(form(page).locator('.ant-modal-title')).toHaveText(msg('add'));
  for (const key of ['port', 'serverName']) await expect(field(page, key)).toHaveValue('');
  await cancel(form(page));
  for (const name of ['edit', 'clone']) {
    await action(row(page, id), name).click();
    if (name === 'clone') {
      const confirm = page.locator('.ant-modal-confirm');
      await expect(confirm).toContainText(msg('confirmClone'));
      await confirm.locator('.ant-btn-primary').click();
    }
    await expect(form(page).locator('.ant-modal-title')).toHaveText(msg('edit'));
    await expect(field(page, 'serverName')).toHaveValue('e549-form.test');
    await expect(field(page, 'port')).toHaveValue('18888');
    await cancel(form(page));
  }
});

test('add defaults after editing', async ({ page }) => {
  await pool(page);
  const id = await seed(page, { ssl: 1, rewrite: 1, rewriteListen: '1.2.3.4:8080' });
  await page.goto(p);
  await action(row(page, id), 'edit').click();
  await expect(field(page, 'rewriteIp')).toHaveValue('1.2.3.4');
  await cancel(form(page));
  await action(page, 'add-server').click();
  await expect(selection(page, 'proxyType')).toContainText('http/https');
  for (const key of ['def', 'ipv6', 'proxyProtocol']) await expect(field(page, key)).not.toBeChecked();
  await expect(selection(page, 'passwordId')).toContainText('--' + msg('noPass') + '--');
  await expect(selection(page, 'ssl')).toContainText(messages['commonStr.no']);
  await choose(page, 'ssl', 1);
  await expect(selection(page, 'rewrite')).toContainText(messages['commonStr.yes']);
  await expect(selection(page, 'http2')).toContainText(msg('http2New'));
  await expect(field(page, 'rewriteIp')).toHaveValue('');
  await expect(field(page, 'rewritePort')).toHaveValue('80');
  for (const name of ['TLSv1.2', 'TLSv1.3']) await expect(page.getByRole('checkbox', { name })).toBeChecked();
  await choose(page, 'proxyType', 1);
  await expect(selection(page, 'proxyUpstreamId')).toContainText((await data(page)).upstreamTcpList[0].name);
});

test('basic fields and visibility', async ({ page }) => {
  await add(page);
  for (const [key, text] of [['ip', msg('ipDefault')], ['port', msg('port')], ['serverName', msg('example') + ': www.baidu.com']])
    await expect(field(page, key)).toHaveAttribute('placeholder', text);
  await expect(selection(page, 'passwordId')).toContainText('--' + msg('noPass') + '--');
  await field(page, 'serverName').fill('e549-keep.test');
  await expect(field(page, 'proxyUpstreamId')).toHaveCount(0);
  for (const index of [1, 2]) {
    await selection(page, 'proxyType').locator('.ant-select-selector').click();
    await expect(options(page)).toHaveText(['http/https', 'TCP', 'UDP']);
    await options(page).nth(index).click();
    await expect(options(page)).toHaveCount(0);
    await expect(selection(page, 'proxyUpstreamId')).toContainText(msg('noUpstream'));
    await expect(selection(page, 'ssl')).toBeVisible();
    for (const key of ['serverName', 'passwordId']) await expect(field(page, key)).toHaveCount(0);
  }
  await choose(page, 'proxyType', 0);
  await expect(field(page, 'serverName')).toHaveValue('e549-keep.test');
});

test('three checkboxes in listen lines', async ({ page }) => {
  await add(page, '80');
  await field(page, 'ip').fill('0.0.0.0');
  for (const key of ['def', 'ipv6']) await field(page, key).check();
  const { id } = await submit(page);
  expect((await detail(page, id)).server).toMatchObject({ def: 1, ipv6: 1 });
  const lines = text => text.split('\n').filter(line => line.trim().startsWith('listen '));
  const original = lines(await preview(page, id));
  for (const addr of ['0.0.0.0', '[::]']) expect(original.join('\n')).toContain('listen ' + addr + ':80 default_server');
  await action(row(page, id), 'edit').click();
  for (const key of ['def', 'ipv6']) await expect(field(page, key)).toBeChecked();
  await field(page, 'proxyProtocol').check();
  await submit(page);
  expect((await detail(page, id)).server.proxyProtocol).toBe(1);
  expect(lines(await preview(page, id)).every(line => line.includes('proxy_protocol'))).toBe(true);
  await post(page, 'server/del', { id });
  cleanup.pop();

  await page.goto('/adminPage/server?legacy=1');
  await page.locator('[onclick="add()"]').click();
  await page.locator('#ip').fill('0.0.0.0');
  await page.locator('#listen').fill('80');
  for (const key of ['def', 'ipv6']) await page.locator('#' + key + ' + .layui-form-checkbox').click();
  // 舊頁成功後立即 reload，改由重載後的預覽驗證存檔結果。
  const reloaded = page.waitForEvent('load');
  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await page.locator('[onclick="addOver()"]').click();
  expect((await saved).ok()).toBe(true);
  await reloaded;
  expect(lines(await preview(page, await trackServer(page, '0.0.0.0:80')))).toEqual(original);
});

test('listen split and join', async ({ page }) => {
  await add(page, '8443');
  await field(page, 'ip').fill('::1');
  await choose(page, 'ssl', 1);
  await field(page, 'rewriteIp').fill('::1');
  const { id, server } = await submit(page);
  expect(server).toMatchObject({ listen: '[::1]:8443', rewriteListen: '[::1]:80' });
  await action(row(page, id), 'edit').click();
  await expect(field(page, 'ip')).toHaveValue('::1');
  await expect(field(page, 'port')).toHaveValue('8443');
  await field(page, 'ip').fill('');
  await field(page, 'port').fill('80 ');
  expect((await submit(page)).server.listen).toBe('80');
  const range = await seed(page, { listen: '0.0.0.0:80-90', ssl: 1, rewrite: 1, rewriteListen: '1.2.3.4:8080' });
  await page.goto(p);
  await action(row(page, range), 'edit').click();
  for (const [key, value] of Object.entries({ ip: '0.0.0.0', port: '80-90', rewriteIp: '1.2.3.4', rewritePort: '8080' }))
    await expect(field(page, key)).toHaveValue(value);
});

test('submit checks', async ({ page }) => {
  let sent = 0;
  page.on('request', req => { if (req.url().endsWith('/server/addOver')) sent++; });
  async function blocked(key) {
    await ok(form(page));
    await expect(page.locator('.ant-message-warning').last()).toContainText(msg(key));
    expect(sent).toBe(0);
  }
  await add(page);
  await blocked('noPort');
  await field(page, 'port').fill('abc');
  await blocked('listenInvalid');
  await field(page, 'port').fill('443');
  await choose(page, 'proxyType', 1);
  await blocked('noTcpUpstream');
  await choose(page, 'proxyType', 0);
  await choose(page, 'ssl', 1);
  await field(page, 'rewritePort').fill('abc');
  await blocked('listenInvalid');
  await field(page, 'rewritePort').fill('');
  expect((await submit(page)).server.rewriteListen).toBe('');
  await add(page, '8080');
  await choose(page, 'ssl', 1);
  await field(page, 'rewritePort').fill('abc');
  await choose(page, 'ssl', 0);
  expect((await submit(page)).server.ssl).toBe(0);
  expect(sent).toBe(2);
});

test('tcp submit ignores hidden rewrite port', async ({ page }) => {
  const proxyUpstreamId = await pool(page);
  await add(page, '8844');
  await choose(page, 'ssl', 1);
  await field(page, 'rewritePort').fill('abc');
  await choose(page, 'proxyType', 1);
  await expect(field(page, 'rewrite')).toHaveCount(0);
  expect((await submit(page)).server).toMatchObject({ proxyType: 1, rewrite: 1, rewriteListen: 'abc', proxyUpstreamId });
});

// 上傳用的自簽憑證在這裡現場建立；存檔用的是 fixtures/e553-pem.js 產生的那一對。兩者都不進版本庫。
function uploadFixtures() {
  const cwd = mkdtempSync(path.join(tmpdir(), 'e549-cert-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=e549.invalid',
      '-keyout', 'e549-cert.key', '-out', 'e549-cert.pem',
    ], { cwd, stdio: 'pipe' });
    return ['pem', 'key'].map(ext => {
      const name = 'e549-cert.' + ext;
      return { name, mimeType: 'application/octet-stream', buffer: readFileSync(path.join(cwd, name)) };
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('cancel ignores late certificate paths and cannot interrupt an upload', async ({ page }) => {
  const pair = copyPemPair(certDir, 'late.pem', 'late.key');
  const cert = await post(page, 'cert/addOver', { type: 1, domain: 'late-cert.test', ...pair });
  cleanup.push(['cert', cert.id]);
  await add(page, '8443');
  await choose(page, 'ssl', 1);
  await action(page, 'select-cert').click();
  const picker = page.locator('.ant-modal:visible').filter({ has: page.locator('#cert-select') });
  await picker.locator('#cert-select').fill('late-cert');
  await options(page).filter({ hasText: 'late-cert.test' }).click();
  const detailRoute = Promise.withResolvers();
  await page.route('**/adminPage/cert/detail?*', detailRoute.resolve, { times: 1 });
  await ok(picker);
  const pendingDetail = await detailRoute.promise;
  await cancel(picker);
  await expect(picker).toHaveCount(0);
  const response = page.waitForResponse(r => r.url().includes('/adminPage/cert/detail?'));
  await pendingDetail.continue();
  await (await response).finished();

  const uploadRoute = Promise.withResolvers();
  await page.route('**/adminPage/main/upload', uploadRoute.resolve, { times: 1 });
  await form(page).locator('input[type=file]').first().setInputFiles(uploadFixtures()[0]);
  const pendingUpload = await uploadRoute.promise;
  await cancel(form(page));
  await form(page).locator('.ant-modal-close').click();
  await page.keyboard.press('Escape');
  await expect(form(page).locator('.pem-path')).toBeEmpty();
  await expect(form(page).locator('.key-path')).toBeEmpty();
  await pendingUpload.fulfill({ json: { success: true, obj: '/uploaded.pem' } });
  await expect(form(page).locator('.pem-path')).toHaveText('uploaded.pem');
  await cancel(form(page));
  await expect(form(page)).toHaveCount(0);
});

test('ssl section', async ({ page }) => {
  const pair = copyPemPair(certDir, 'e549.pem', 'e549.key');
  const cert = await post(page, 'cert/addOver', { type: 1, domain: 'e549-cert.test', ...pair });
  cleanup.push(['cert', cert.id]);
  await add(page, '8443');
  await expect(action(page, 'select-cert')).toHaveCount(0);
  await choose(page, 'ssl', 1);
  await action(page, 'select-cert').click();
  const picker = page.locator('.ant-modal:visible').filter({ has: page.locator('#cert-select') });
  await picker.locator('#cert-select').fill('e549');
  await options(page).filter({ hasText: 'e549-cert.test' }).click();
  await ok(picker);
  for (const key of ['pem', 'key']) await expect(page.locator('.' + key + '-path')).toHaveText(pair[key]);
  await post(page, 'cert/del', { id: cert.id });
  cleanup.pop();
  await add(page, '8443');
  await choose(page, 'ssl', 1);
  await action(page, 'select-cert').click();
  await expect(picker.locator('.ant-select-selection-placeholder')).toHaveText(messages['commonStr.pleaseSelect']);
  await picker.locator('.ant-select-selector').click();
  await expect(page.locator('.ant-select-dropdown:visible')).toBeVisible();
  await expect(options(page)).toHaveCount(0);
  await picker.locator('.ant-modal-title').click();
  await ok(picker);
  const inputs = form(page).locator('input[type=file]');
  const files = ['pem', 'key'];
  const uploads = uploadFixtures();
  for (const [i, key] of files.entries()) {
    await inputs.nth(i).setInputFiles(uploads[i]);
    await expect(page.locator('.' + key + '-path')).toContainText('e549-cert.' + key);
  }
  await page.route('**/adminPage/main/upload', route => route.fulfill({ json: { success: false } }));
  for (const i of files.keys()) {
    await inputs.nth(i).setInputFiles(uploads[i]);
    const error = page.locator('.ant-message-error');
    await expect(error).toContainText(messages['commonStr.errorInfo']);
    await expect(error).toBeHidden();
  }
  await page.route('**/adminPage/root/getList', route => route.fulfill({ json: files.map(key => ({
    id: '/tree/' + key, name: key, isParent: 'false',
  })) }));
  for (const key of files) {
    await action(page, 'pick-' + key).click();
    const tree = page.locator('.ant-modal:visible').filter({ has: page.locator('.ant-tree') });
    await tree.getByText(key, { exact: true }).click();
    await ok(tree);
    await expect(page.locator('.' + key + '-path')).toHaveText('/tree/' + key);
  }
  await choose(page, 'proxyType', 1);
  await expect(field(page, 'rewrite')).toHaveCount(0);
  await choose(page, 'proxyType', 0);
  await choose(page, 'rewrite', 1);
  for (const key of ['rewriteIp', 'rewritePort']) await expect(field(page, key)).toHaveCount(0);
  expect((await submit(page)).server).not.toHaveProperty('rewriteListen');
});

async function template(page, name) {
  await post(page, 'template/addOver', {
    id: '', name, groupName: 'server_ext', def: '', paramJson: JSON.stringify([{ name: 'keepalive_timeout', value: '61s' }]),
  });
  const { id } = (await post(page, 'template/getTemplate')).find(t => t.name === name);
  cleanup.push(['template', id]);
  return id;
}
async function pickTemplate(page, id, index) {
  await dialog(page, 'param-list').locator('.param-toolbar button').nth(index).click();
  const picker = page.locator('.ant-modal:visible').filter({ has: page.locator('.template-picker') });
  await picker.locator('[data-id="' + id + '"]').click();
  await ok(picker);
  await expect(picker).toBeHidden();
}

test('server params tools and save', async ({ page }) => {
  const name = '<img src=x onerror=alert(1)>';
  const templateId = await template(page, name);
  const alerts = [];
  page.on('dialog', async event => { alerts.push(event.message()); await event.dismiss(); });
  await add(page, '18889');
  const params = dialog(page, 'param-list');
  const buttons = params.locator('.param-toolbar button');
  const rows = params.locator('tr.ant-table-row');
  await action(page, 'server-params').click();
  await expect(params.locator('.ant-modal-title')).toHaveText(msg('extParm'));
  await expect(buttons).toHaveText(['addParm', 'addTemplate', 'addTemplateAsParam', 'batchInput'].map(msg));
  await expect(params.locator('th')).toHaveText(['commonStr.name','commonStr.value','serverStr.paramPosition','commonStr.operation'].map(key => messages[key]));
  await buttons.first().click();
  await cancel(params);
  await action(page, 'server-params').click();
  await expect(rows).toHaveCount(0);
  await buttons.first().click();
  await rows.first().locator('textarea').first().fill('client_max_body_size');
  await rows.first().locator('textarea').last().fill('8m');
  await pickTemplate(page, templateId, 1);
  await expect(rows.nth(1).locator('strong')).toHaveText(name);
  await expect(params.locator('img')).toHaveCount(0);
  await pickTemplate(page, templateId, 2);
  await expect(rows).toHaveCount(3);
  await rows.first().locator('.ant-select-selector').click();
  await options(page).nth(1).click();
  await rows.last().locator('button').nth(1).click();
  await buttons.first().click();
  await rows.last().locator('button').first().click();
  await expect(rows).toHaveCount(3);
  await ok(params);
  const { id } = await submit(page);
  const saved = JSON.parse((await detail(page, id)).paramJson);
  expect(saved).toMatchObject([
    { name: 'client_max_body_size', value: '8m', position: 1 },
    { name: 'keepalive_timeout', value: '61s', position: 0 },
    { templateValue: templateId, templateName: name, position: 0 },
  ]);
  expect(alerts).toEqual([]);
});

async function existingServer(page) {
  const locations = ['/first', '/second', '/third'].map((path, i) => ({
    enable: 1, type: 0, path, value: 'http://127.0.0.1:1890' + i,
    websocket: i === 0 ? 1 : 0, cros: i === 1 ? 1 : 0, header: 0,
    locationParamJson: JSON.stringify([{ name: 'proxy_read_timeout', value: (60 + i) + 's' }]),
  }));
  const id = await seed(page, {
    ssl: 1, pem: '/e549.pem', key: '/e549.key', protocols: 'TLSv1.2 TLSv1.3',
    http2: 2, rewrite: 1, rewriteListen: '8080',
  }, locations, [{ name: 'client_max_body_size', value: '16m' }]);
  await post(page, 'server/editDescr', { id, descr: 'e549-server' });
  await post(page, 'server/setLocationDescr', { id: (await detail(page, id)).locationList[1].id, descr: 'e549-location' });
  return id;
}

async function openExisting(page, id, mode) {
  await page.goto(p);
  await action(row(page, id), mode).click();
  if (mode === 'clone') {
    const confirm = page.locator('.ant-modal-confirm');
    await expect(confirm).toContainText(msg('confirmClone'));
    await confirm.locator('.ant-btn-primary').click();
  }
  await expect(field(page, 'port')).toHaveValue('18888');
}

const pairs = json => JSON.parse(json).map(({ name, value }) => [name, value]);

test('edit without change keeps preview', async ({ page }) => {
  const id = await existingServer(page);
  const before = await preview(page, id);
  await openExisting(page, id, 'edit');
  await submit(page);
  expect(await preview(page, id)).toBe(before);
  const saved = await detail(page, id);
  expect(saved.server.descr).toBe('e549-server');
  expect(pairs(saved.paramJson)).toEqual([['client_max_body_size', '16m']]);
  expect(saved.locationList.map(l => l.path)).toEqual(['/first', '/second', '/third']);
  expect(saved.locationList[1].descr).toBe('e549-location');
  expect(saved.locationList[0].websocket).toBe(1);
  expect(saved.locationList[1].cros).toBe(1);
  saved.locationList.forEach((l, i) => expect(pairs(l.locationParamJson)).toEqual([['proxy_read_timeout', (60 + i) + 's']]));
});

test('edit location json carries id without serverId descr', async ({ page }) => {
  const id = await existingServer(page);
  const ids = (await detail(page, id)).locationList.map(l => l.id);
  await openExisting(page, id, 'edit');
  const { body } = await submit(page);
  const locations = JSON.parse(body.get('locationJson'));
  expect(locations).toHaveLength(3);
  locations.forEach((location, i) => {
    expect(Object.keys(location)).toHaveLength(18);
    expect(location.id).toBe(ids[i]);
    for (const key of ['serverId', 'descr']) expect(location).not.toHaveProperty(key);
    for (const param of JSON.parse(location.locationParamJson)) expect(param).not.toHaveProperty('id');
  });
});

test('clone keeps config without descr', async ({ page }) => {
  const id = await existingServer(page);
  const before = await detail(page, id);
  const original = await preview(page, id);
  const count = (await data(page)).count;
  await openExisting(page, id, 'clone');
  const { id: copy } = await submit(page);
  expect(copy).not.toBe(id);
  expect((await data(page)).count).toBe(count + 1);
  await expect(row(page, copy)).toBeVisible();
  const cloned = await detail(page, copy);
  expect(cloned.server.descr).toBeFalsy();
  for (const location of cloned.locationList) expect(location.descr).toBeFalsy();
  expect(await preview(page, copy)).toBe(original.replace(/^[ \t]*# e549-(server|location);\r?\n/gm, ''));
  expect(await detail(page, id)).toEqual(before);
});

async function batchInput(page, text) {
  await action(dialog(page, 'param-list'), 'batch-input').click();
  const batch = dialog(page, 'batch-input');
  await expect(batch.locator('.ant-modal-title')).toHaveText(msg('batchInputTitle'));
  await expect(batch.locator('p')).toHaveText(msg('batchInputHint'));
  await expect(batch.locator('pre')).toContainText('proxy_set_header X-Real-IP $remote_addr');
  const close = new RegExp('^' + [...messages['commonStr.close']].join('\\s*') + '$');
  await expect(batch.locator('.ant-modal-footer button')).toHaveText([msg('batchInputConfirm'), close]);
  await batch.locator('textarea').fill(text);
  await action(batch, 'batch-confirm').click();
  await expect(batch).toBeHidden();
}

test('batch input unbalanced appends and closes', async ({ page }) => {
  await add(page);
  await action(page, 'server-params').click();
  await batchInput(page, 'if ($a) {\nreturn 401;');
  await expect(page.locator('.ant-message-warning')).toContainText(msg('batchInputUnbalanced'));
  const rows = dialog(page, 'param-list').locator('tr.ant-table-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator('textarea').first()).toHaveValue('if');
  await expect(rows.last().locator('textarea').first()).toHaveValue('return');
});

test('batch input blank closes', async ({ page }) => {
  await add(page);
  await action(page, 'server-params').click();
  const params = dialog(page, 'param-list');
  await params.locator('.param-toolbar button').first().click();
  await batchInput(page, '  \n ');
  await expect(params.locator('tr.ant-table-row')).toHaveCount(1);
});

async function saveViaLegacy(page, input) {
  const click = fn => page.locator('[onclick="' + fn + '()"]').click();
  async function select(id, value) {
    const widget = page.locator('#' + id + ' + .layui-form-select');
    await widget.locator('input').click();
    await widget.locator('dd[lay-value="' + value + '"]').click();
  }
  await page.goto('/adminPage/server?legacy=1');
  await click('add');
  if (input.proxyType) {
    await select('proxyType', input.proxyType);
    await expect(page.locator('#proxyUpstreamId option:checked')).toHaveText(input.upstreamName);
  } else {
    await page.locator('#serverName').fill(input.serverName);
  }
  await page.locator('#ip').fill(input.ip);
  await page.locator('#listen').fill(input.port);
  for (const key of ['def', 'ipv6', 'proxyProtocol']) {
    if (input[key]) await page.locator('#' + key + ' + .layui-form-checkbox').click();
  }
  if (input.ssl) {
    await select('ssl', 1);
    await click('selectCert');
    await select('certId', input.certId);
    await click('selectCertOver');
    for (const key of ['pem', 'key']) await expect(page.locator('#' + key + 'Path')).toHaveText(input[key]);
    await select('http2', input.http2);
    for (const version of input.tls) await expect(page.locator('input[value="' + version + '"]')).toBeChecked();
    if (input.rewrite) {
      await page.locator('#rewriteIp').fill(input.rewriteIp);
      await page.locator('#rewriteListen').fill(input.rewritePort);
    }
  }
  await click('serverParam');
  for (const param of input.params) {
    if (param.template) {
      await page.locator('#paramJsonDiv [onclick^="selectTemplate("]').click();
      // 舊版模板選單被 layui 參數視窗遮住，直接派發選取與確認事件，沿用舊版的資料處理。
      await page.locator('.tp-item-name').filter({ hasText: param.template }).dispatchEvent('click');
      await page.locator('.tp-btn-primary').dispatchEvent('click');
      await expect(page.locator('#paramList input[name=templateValue]')).toHaveValue(input.templateId);
    } else {
      await click('addParam');
      const tr = page.locator('#paramList tr').last();
      await tr.locator('[name=name]').fill(param.name);
      await tr.locator('[name=value]').fill(param.value);
      await tr.locator('.layui-form-select input').click();
      await tr.locator('dd[lay-value="' + param.position + '"]').click();
    }
  }
  if (input.batch) {
    await click('showBatchInput');
    await page.locator('#batchInputText').fill(input.batch);
    await click('parseBatchInput');
  }
  await click('addParamOver');
  const reloaded = page.waitForEvent('load');
  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await click('addOver');
  expect((await saved).ok()).toBe(true);
  await reloaded;
  return trackServer(page, input.ip ? input.ip + ':' + input.port : input.port);
}

async function saveViaVue(page, input) {
  await add(page, input.port);
  await field(page, 'ip').fill(input.ip);
  if (input.proxyType) {
    await choose(page, 'proxyType', input.proxyType);
    await expect(selection(page, 'proxyUpstreamId')).toContainText(input.upstreamName);
  } else {
    await field(page, 'serverName').fill(input.serverName);
  }
  for (const key of ['def', 'ipv6', 'proxyProtocol']) if (input[key]) await field(page, key).check();
  if (input.ssl) {
    await choose(page, 'ssl', 1);
    await action(page, 'select-cert').click();
    const picker = page.locator('.ant-modal:visible').filter({ has: page.locator('#cert-select') });
    await picker.locator('#cert-select').fill('e549-compare');
    await options(page).filter({ hasText: 'e549-compare.test' }).click();
    await ok(picker);
    for (const key of ['pem', 'key']) await expect(page.locator('.' + key + '-path')).toHaveText(input[key]);
    await choose(page, 'http2', 2 - input.http2);
    for (const name of input.tls) await expect(page.getByRole('checkbox', { name })).toBeChecked();
    if (input.rewrite) {
      await field(page, 'rewriteIp').fill(input.rewriteIp);
      await field(page, 'rewritePort').fill(input.rewritePort);
    }
  }
  await action(page, 'server-params').click();
  const params = dialog(page, 'param-list');
  for (const param of input.params) {
    if (param.template) {
      await pickTemplate(page, input.templateId, 1);
    } else {
      await params.locator('.param-toolbar button').first().click();
      const tr = params.locator('tr.ant-table-row').last();
      await tr.locator('textarea').first().fill(param.name);
      await tr.locator('textarea').last().fill(param.value);
      await tr.locator('.ant-select-selector').click();
      await options(page).nth(param.position).click();
    }
  }
  if (input.batch) await batchInput(page, input.batch);
  await ok(params);
  return (await submit(page)).id;
}

async function compareSaves(page, input) {
  const old = await saveViaLegacy(page, input);
  const expected = await preview(page, old);
  const oldParams = pairs((await detail(page, old)).paramJson);
  await post(page, 'server/del', { id: old });
  cleanup.pop();
  const id = await saveViaVue(page, input);
  expect(await preview(page, id)).toBe(expected);
  expect(pairs((await detail(page, id)).paramJson)).toEqual(oldParams);
  return expected;
}

test('batch input server params match legacy', async ({ page }) => {
  const conf = await compareSaves(page, {
    proxyType: 0, ip: '', port: '18991', serverName: 'e549-batch.test', params: [],
    batch: 'client_max_body_size 200m\nproxy_read_timeout 300s\nadd_header X-E542 y;#{\nif ($a) {#}\nreturn 401;\n}',
  });
  for (const text of ['client_max_body_size 200m', 'proxy_read_timeout 300s', 'add_header X-E542', 'if ($a)', 'return 401;']) expect(conf).toContain(text);
});

for (const [proxyType, name] of ['http without locations', 'tcp', 'udp'].entries()) {
  test('saved config matches legacy ' + name, async ({ page }) => {
    const http = proxyType === 0;
    const pair = copyPemPair(certDir, 'e549.pem', 'e549.key');
    const cert = await post(page, 'cert/addOver', { type: 1, domain: 'e549-compare.test', ...pair });
    cleanup.push(['cert', cert.id]);
    const input = {
      proxyType, ip: '127.0.0.1', port: '18992', proxyProtocol: true, def: http, ipv6: http,
      ssl: true, ...pair, certId: cert.id, http2: http ? 1 : 2,
      tls: ['TLSv1.2', 'TLSv1.3'], rewrite: http, rewriteIp: '127.0.0.2', rewritePort: '18993',
      params: [{ name: http ? 'client_max_body_size' : 'proxy_timeout', value: http ? '12m' : '35s', position: 1 }],
    };
    if (http) {
      input.serverName = 'e549-compare.test';
      input.templateId = await template(page, 'e549-compare');
      input.params.push({ template: 'e549-compare' });
    } else {
      await pool(page);
      input.upstreamName = 'e549-stream-form';
    }
    const conf = await compareSaves(page, input);
    expect(conf).toContain(input.params[0].name);
    expect(conf).toContain('127.0.0.1:18992');
    if (http) expect(conf).toContain('keepalive_timeout 61s');
  });
}

test('option labels literal', async ({ page }) => {
  const label = '<img src=x onerror=window.__x=1>';
  const poolId = await pool(page);
  const pair = copyPemPair(certDir, 'e549.pem', 'e549.key');
  const cert = await post(page, 'cert/addOver', { type: 1, domain: 'e549-literal.test', ...pair });
  cleanup.push(['cert', cert.id]);
  await post(page, 'password/addOver', { name: 'e549-literal', pass: randomBytes(16).toString('hex') });
  const password = (await data(page)).passwordList.find(item => item.name === 'e549-literal');
  cleanup.push(['password', password.id]);
  // saveBlock 和 addOver 拒絕含 HTML 的名稱，PasswordController 會移除角括號和空白。
  // 只改 pageData 中的顯示文字，模擬既有資料。
  await page.route('**/adminPage/server/pageData*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.obj.certList.find(item => item.id === cert.id).domain = label;
    json.obj.passwordList.find(item => item.id === password.id).name = label;
    json.obj.upstreamTcpList.find(item => item.id === poolId).name = label;
    await route.fulfill({ response, json });
  });
  await add(page);
  async function expectLiteral(select) {
    await select.locator('.ant-select-selector').click();
    await expect(options(page).filter({ hasText: label })).toHaveText(label);
    await expect(page.locator('img[src=x]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    await page.locator('.ant-modal:visible .ant-modal-title').last().click();
    await expect(options(page)).toHaveCount(0);
  }
  await expectLiteral(selection(page, 'passwordId'));
  await choose(page, 'proxyType', 1);
  await expectLiteral(selection(page, 'proxyUpstreamId'));
  await choose(page, 'ssl', 1);
  await action(page, 'select-cert').click();
  await expectLiteral(page.locator('.ant-select').filter({ has: page.locator('#cert-select') }));
});

test('unchanged TLS order and empty redirect port with IP', async ({ page }) => {
  const protocols = 'TLSv1.3 TLSv1.2';
  const id = await seed(page, { ssl: 1, pem: '/e549.pem', key: '/e549.key', protocols, rewrite: 1, rewriteListen: '80' });
  const before = await preview(page, id);
  expect(before).toContain('ssl_protocols ' + protocols);
  await openExisting(page, id, 'edit');
  await submit(page);
  expect(await preview(page, id)).toBe(before);
  await openExisting(page, id, 'edit');
  await field(page, 'rewriteIp').fill('::1');
  await field(page, 'rewritePort').fill('');
  expect((await submit(page)).server.rewriteListen).toBe('');
});

test('failed detail never opens an edit dialog', async ({ page }) => {
  const id = await seed(page);
  await page.goto(p);
  const request = new Promise(resolve => page.route('**/adminPage/server/detail*', resolve));
  await action(row(page, id), 'edit').click();
  const route = await request;
  await expect(page.locator('.ant-modal:visible')).toHaveCount(0);
  await route.fulfill({ status: 500 });
  await expect(page.locator('.ant-message-error')).toBeVisible();
  await expect(page.locator('.ant-modal:visible')).toHaveCount(0);
});
