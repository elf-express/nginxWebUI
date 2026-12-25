const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_DATA_DIR, TEST_CAPTCHA } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

// E-630：新舊頁的憑證上傳改走 main/upload，存檔後安裝到 <home>/cert/，server/upload 已移除。
const url = '/adminPage/server';
const CERT_DIR = TEST_DATA_DIR + '/cert';
const action = (scope, name) => scope.locator('[data-action="' + name + '"]');
const dialog = (page, name) => page.locator('.ant-modal:visible').filter({ has: page.locator('[data-dialog="' + name + '"]') });
const form = page => dialog(page, 'server-form');
const field = (page, id) => page.locator('#server-' + id);
const options = page => page.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
const certDirs = [];
let cleanup, stem, extraFiles;

async function json(response) {
  const result = await response.json();
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.obj;
}
const post = async (page, endpoint, body = {}) => json(await csrfPost(page, '/adminPage/' + endpoint, { form: body }));
const data = async page => json(await page.request.get(url + '/pageData?limit=100'));
const detail = async (page, id) => (await json(await page.request.get(url + '/detail', { params: { id } }))).server;
const preview = (page, id) => post(page, 'main/preview', { id, type: 'server' });
const certFiles = () => (existsSync(CERT_DIR) ? readdirSync(CERT_DIR) : []);

// 每次執行都現場產生自簽憑證與私鑰，不把私鑰存入版本庫。
// 選檔一律傳 path：以 buffer 選檔會把私鑰寫進 trace。瀏覽器送出時才讀檔，所以資料夾留到 afterAll 才刪。
function makeCert(name) {
  const cwd = mkdtempSync(path.join(TEST_DATA_DIR, 'e596-cert-'));
  certDirs.push(cwd);
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=e596.invalid',
    '-keyout', name + '.key', '-out', name + '.pem',
  ], { cwd, stdio: 'pipe' });
  return ['pem', 'key'].map(ext => {
    const file = path.join(cwd, name + '.' + ext);
    return { name: name + '.' + ext, mimeType: 'application/octet-stream', buffer: readFileSync(file), path: file };
  });
}

test.beforeEach(async ({ page }) => {
  cleanup = [];
  extraFiles = [];
  stem = 'e596-' + randomBytes(4).toString('hex');
  await login(page);
});
test.afterEach(async ({ page }) => {
  for (const id of cleanup.reverse()) await csrfPost(page, '/adminPage/server/del', { form: { id } });
  for (const file of extraFiles) rmSync(file, { force: true });
  for (const name of certFiles()) if (name.startsWith(stem)) rmSync(path.join(CERT_DIR, name), { force: true });
});

test.afterAll(() => {
  for (const dir of certDirs) rmSync(dir, { recursive: true, force: true });
});

async function trackServer(page, listen) {
  const saved = (await data(page)).records.find(r => r.listen === listen);
  expect(saved).toBeDefined();
  cleanup.push(saved.id);
  return saved.id;
}
async function choose(page, id, index) {
  await page.locator('.ant-select').filter({ has: field(page, id) }).locator('.ant-select-selector').click();
  await options(page).nth(index).click();
  await expect(options(page)).toHaveCount(0);
}
async function openVueForm(page, port, serverName) {
  await page.goto(url);
  await action(page, 'add-server').click();
  await field(page, 'port').fill(port);
  await field(page, 'serverName').fill(serverName);
  await choose(page, 'ssl', 1);
}

async function expectInstalled(page, id, [pem, key]) {
  const saved = await detail(page, id);
  for (const [value, file] of [[saved.pem, pem], [saved.key, key]]) {
    expect(value).toBe(CERT_DIR + '/' + file.name);
    expect(existsSync(value)).toBe(true);
    expect(readFileSync(value).equals(file.buffer)).toBe(true);
  }
  const conf = await preview(page, id);
  expect(conf).toContain('ssl_certificate ' + saved.pem);
  expect(conf).toContain('ssl_certificate_key ' + saved.key);
}

test('vue upload installs under home cert', async ({ page }) => {
  const files = makeCert(stem);
  await openVueForm(page, '18941', stem + '.test');
  const inputs = form(page).locator('input[type=file]');
  // 上傳中再選檔會被依設計忽略，所以每個檔都等檔名顯示後才傳下一個
  for (const [i, file] of files.entries()) {
    await inputs.nth(i).setInputFiles(file.path);
    await expect(page.locator(i === 0 ? '.pem-path' : '.key-path')).toHaveText(file.name);
  }

  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await form(page).locator('.ant-modal-footer .ant-btn-primary').click();
  const response = await saved;
  await json(response);
  const sent = JSON.parse(new URLSearchParams(response.request().postData()).get('serverJson'));
  expect(sent.pem).toContain('/');
  expect(sent.key).toContain('/');
  const id = await trackServer(page, '18941');

  await expectInstalled(page, id, files);
});

test('legacy upload shows file name and installs', async ({ page }) => {
  const files = makeCert(stem);
  const select = async (id, value) => {
    const widget = page.locator('#' + id + ' + .layui-form-select');
    await widget.locator('input').click();
    await widget.locator('dd[lay-value="' + value + '"]').click();
  };
  await page.goto(url + '?legacy=1');
  await page.locator('[onclick="add()"]').click();
  await page.locator('#serverName').fill(stem + '.test');
  await page.locator('#listen').fill('18942');
  await select('ssl', 1);
  for (const [i, ext] of ['pem', 'key'].entries()) {
    await page.locator('#' + ext + 'Btn + input.layui-upload-file').setInputFiles(files[i].path);
    await expect(page.locator('#' + ext + 'Path')).toHaveText(files[i].name);
    expect(await page.locator('#' + ext).inputValue()).toContain('/');
  }
  const reloaded = page.waitForEvent('load');
  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await page.locator('[onclick="addOver()"]').click();
  expect((await saved).ok()).toBe(true);
  await reloaded;
  const id = await trackServer(page, '18942');

  await expectInstalled(page, id, files);
});

test('remote node receives forwarded upload and ticket', async ({ page }) => {
  const files = makeCert(stem);
  const shell = await (await page.request.get(url)).text();
  const dictionary = await (await page.request.get('/adminPage/i18n')).text();
  const pageData = await (await page.request.get(url + '/pageData')).text();
  const respond = (res, body, type = 'application/json') => { res.setHeader('Content-Type', type); res.end(body); };
  const ticket = '/stub-tmp/8f14e45f-ceea-467f-a9f8-1c9d0b6a3e21/' + files[0].name;
  const stub = await startRemoteStub({ handlers: {
    '/adminPage/server': (_, res) => respond(res, shell, 'text/html; charset=utf-8'),
    '/adminPage/i18n': (_, res) => respond(res, dictionary),
    '/adminPage/server/pageData': (_, res) => respond(res, pageData),
    '/adminPage/main/upload': (_, res) => respond(res, JSON.stringify({ success: true, obj: ticket })),
    '/adminPage/server/addOver': (_, res) => respond(res, JSON.stringify({ success: true })),
  } });
  const descr = 'e596-remote-' + stub.port;
  let id;
  try {
    await post(page, 'remote/addOver', { protocol: 'http', name: 'stub-user', pass: randomBytes(16).toString('hex'),
      ip: stub.host, port: String(stub.port), code: TEST_CAPTCHA, descr });
    const nodes = (await (await page.request.get('/adminPage/remote/allTable')).json()).data;
    id = nodes.find(node => node.descr === descr).id;
    await post(page, 'remote/change', { id });
    const before = certFiles();

    await openVueForm(page, '18943', stem + '.test');
    await form(page).locator('input[type=file]').first().setInputFiles(files[0].path);
    await expect(page.locator('.pem-path')).toHaveText(files[0].name);
    const saved = page.waitForResponse('**/adminPage/server/addOver');
    await form(page).locator('.ant-modal-footer .ant-btn-primary').click();
    await saved;

    const upload = stub.calls.find(call => call.path === '/adminPage/main/upload');
    expect(upload).toBeDefined();
    expect(upload.body).toContain('name="creditKey"');
    expect(upload.body).toContain('filename="');
    const add = stub.calls.filter(call => call.path === '/adminPage/server/addOver').at(-1);
    expect(add).toBeDefined();
    expect(stub.calls.indexOf(add)).toBeGreaterThan(stub.calls.indexOf(upload));
    expect(JSON.parse(add.form.serverJson).pem).toBe(ticket);
    expect(certFiles()).toEqual(before);
  } finally {
    try {
      await post(page, 'remote/change', { id: 'local' });
      if (id) await post(page, 'remote/del', { id });
    } finally { await stub.close(); }
  }
});

test('removed upload endpoint returns 404', async ({ page }) => {
  const name = stem + '.pem';
  const response = await csrfPost(page, '/adminPage/server/upload', {
    multipart: { file: { name, mimeType: 'application/octet-stream', buffer: Buffer.from('x') } },
  });
  expect(response.status()).toBe(404);
  expect(certFiles().filter(file => file.startsWith(stem))).toEqual([]);
});

test('export and sync pack omit non-PEM cert content', async ({ page }) => {
  const nonPem = TEST_DATA_DIR + '/' + stem + '-nonpem.txt';
  const serverName = stem + '.test';
  extraFiles.push(nonPem);
  const serverJson = JSON.stringify({ proxyType: 0, serverName, listen: '18944', enable: true, def: 0, pem: nonPem });
  await post(page, 'server/addOver', { serverJson, serverParamJson: '[]', locationJson: '[]' });
  await trackServer(page, '18944');
  writeFileSync(nonPem, 'root:x:0:0\n');

  const exported = await (await page.request.get('/adminPage/export/dataExport')).text();
  expect(exported).toContain(serverName);
  expect(exported).not.toContain('root:x:0:0');

  const synced = await (await csrfPost(page, '/adminPage/remote/getAsycPack', { form: { asycData: 'all' } })).text();
  expect(synced).toContain(serverName);
  expect(synced).not.toContain('root:x:0:0');
});

test('legacy test port shows message as text', async ({ page }) => {
  const markup = '<img src=x onerror=window.__x=1>';
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  // 回應由攔截提供：這支案例驗的是舊頁怎麼顯示 msg，不是伺服器怎麼組 msg。
  await page.route('**/adminPage/server/testPort', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ success: false, msg: messages['serverStr.portUnparsable'] + ': ' + markup }),
  }));
  await page.goto(url + '?legacy=1');
  // testPort() 先用原生 confirm，Playwright 預設會按取消。
  page.once('dialog', d => d.accept());
  await page.locator('[onclick="testPort()"]').click();

  const content = page.locator('.layui-layer-dialog .layui-layer-content');
  await expect(content).toContainText(markup);
  await expect(content.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
});
