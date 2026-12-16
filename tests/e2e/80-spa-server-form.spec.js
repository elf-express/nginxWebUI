const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const p = '/adminPage/server?spa=1';
const action = (scope, name) => scope.locator('[data-action="' + name + '"]');
const dialog = (page, name) => page.locator('.ant-modal:visible').filter({ has: page.locator('[data-dialog="' + name + '"]') });
const form = page => dialog(page, 'server-form');
const ok = modal => modal.locator('.ant-modal-footer .ant-btn-primary').click();
const cancel = modal => modal.locator('.ant-modal-footer button').first().click();
const field = (page, id) => page.locator('#server-' + id);
const selection = (page, id) => page.locator('.ant-select').filter({ has: field(page, id) });
const row = (page, id) => page.locator('[data-row-key="' + id + '"]');
const options = page => page.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
let cleanup, messages;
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

// 每次執行都建立獨立的自簽測試憑證，不把私鑰存入版本庫。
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

test('ssl section', async ({ page }) => {
  const cert = await post(page, 'cert/addOver', { type: 1, domain: 'e549-cert.test', pem: '/e549.pem', key: '/e549.key' });
  cleanup.push(['cert', cert.id]);
  await add(page, '8443');
  await expect(action(page, 'select-cert')).toHaveCount(0);
  await choose(page, 'ssl', 1);
  await action(page, 'select-cert').click();
  const picker = page.locator('.ant-modal:visible').filter({ has: page.locator('#cert-select') });
  await picker.locator('#cert-select').fill('e549');
  await options(page).filter({ hasText: 'e549-cert.test' }).click();
  await ok(picker);
  for (const key of ['pem', 'key']) await expect(page.locator('.' + key + '-path')).toHaveText('/e549.' + key);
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
  await page.route('**/adminPage/server/upload', route => route.fulfill({ json: { success: false } }));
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
