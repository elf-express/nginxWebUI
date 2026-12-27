const fs = require('node:fs/promises');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_DATA_DIR } = require('./helpers');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const url = '/adminPage/export';
const dataButton = /匯出配置數據|导出配置数据/;
const importButton = /匯入配置數據|导入配置数据/;
const fixture = (name) => path.join(__dirname, 'fixtures', 'e544-import-' + name + '.json');

async function open(page) {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText(/資料匯入匯出|数据导入导出/);
}

async function legacy(page) {
  await expect(page).toHaveURL(/legacy=1/);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.getByRole('button', { name: importButton })).toBeVisible();
  await expect(page.locator('iframe[name=uploadTarget]')).toHaveCount(1);
}

async function download(page, name) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name }).click();
  return pending;
}

async function choose(page, file) {
  const pending = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: importButton }).click();
  await (await pending).setFiles(file);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(/匯入數據將覆蓋已有數據|导入数据将覆盖已有数据/);
  await dialog.getByRole('button', { name: /提\s*交/ }).click();
}

async function basics(page) {
  const response = await page.request.get('/adminPage/basic/pageData');
  return (await response.json()).obj.basicList;
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('loads Vue version by default', async ({ page }) => {
  await open(page);
  await expect(page.locator('script[src*="/js/spa/export.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-table')).toHaveCount(0);
});

test('legacy=1 shows old page', async ({ page }) => {
  await page.goto(url + '?legacy=1');
  await legacy(page);
});

test('legacy multipart import keeps the HTML iframe callback', async ({ page }) => {
  const file = { name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from('{}') };
  const response = await csrfPost(page, url + '/dataImport', { multipart: { file } });
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toMatch(/^text\/html;\s*charset=utf-8$/i);
  expect((await response.text()).trim()).toBe('<script>window.parent.finisheUpload();</script>');
});

test('JSON import without a file returns selectFile', async ({ page }) => {
  const response = await csrfPost(page, url + '/dataImport', { multipart: { format: 'json' } });
  expect(await response.json()).toMatchObject({ success: false, msg: expect.stringMatching(/請選擇文件|请选择文件/) });
});

for (const [name, pattern, response, textOf] of [
  ['bundle 404', '**/js/spa/export.js*', { status: 404, body: '' }, dictionaryText],
  ['bundle runtime error', '**/js/spa/export.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }, dictionaryText],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }, builtInText],
]) {
  test('shows load failure on ' + name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(pattern, (route) => route.fulfill(response));
    await expectStaysOnLoadFailure(page, url, text, 'iframe[name=uploadTarget]');
  });
}

test('export data downloads json', async ({ page }) => {
  await open(page);
  const file = await download(page, dataButton);
  expect(file.suggestedFilename()).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.json$/);
  const actual = JSON.parse(await fs.readFile(await file.path(), 'utf8'));
  const expected = await (await page.request.get(url + '/dataExport')).json();
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
});

test('import valid file restores data', async ({ page }) => {
  await open(page);
  const [first] = await basics(page);
  const backup = await download(page, dataButton);
  const file = { name: backup.suggestedFilename(), mimeType: 'application/json', buffer: await fs.readFile(await backup.path()) };
  const deletion = await csrfPost(page, '/adminPage/basic/del', { form: { id: first.id } });
  expect((await deletion.json()).success).toBe(true);
  try {
    expect((await basics(page)).map(row => row.name)).not.toContain(first.name);
    await choose(page, file);
    await expect(page.locator('.ant-message')).toContainText(/匯入成功|导入成功/);
    expect((await basics(page)).map(row => row.name)).toContain(first.name);
  } finally {
    if (!(await basics(page)).some(row => row.name === first.name)) {
      await csrfPost(page, url + '/dataImport', { multipart: { format: 'json', file } });
    }
  }
});

for (const name of ['bad', 'empty', 'bom']) {
  test(name === 'bom' ? 'import BOM file succeeds' : 'import ' + name + ' file shows errorInfo and writes nothing', async ({ page }) => {
    await open(page);
    const before = await basics(page);
    await choose(page, fixture(name));
    await expect(page.locator('.ant-message')).toContainText(name === 'bom' ? /匯入成功|导入成功/ : /出錯了，請聯系開發者|出错了，请联系开发者/);
    expect(await basics(page)).toEqual(before);
  });
}

test('import without file shows selectFile', async ({ page }) => {
  await open(page);
  await page.locator('#app input[type=file]').dispatchEvent('cancel');
  await expect(page.locator('.ant-message')).toContainText(/請選擇文件|请选择文件/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('export log downloads nginxWebUI.log', async ({ page }) => {
  await open(page);
  // app.yml 的預設檔名為 Nginx Web UI.log，舊下載端點讀取 nginxWebUI.log。
  const source = path.join(TEST_DATA_DIR, 'log', 'nginxWebUI.log');
  await fs.mkdir(path.dirname(source), { recursive: true });
  const content = Buffer.from('E-544 export log\n');
  await fs.writeFile(source, content, { flag: 'wx' });
  try {
    const file = await download(page, /匯出程序日誌|导出程序日志/);
    expect(file.suggestedFilename()).toBe('nginxWebUI.log');
    const expected = await page.request.get(url + '/logExport');
    expect(await expected.body()).toEqual(content);
    expect(await fs.readFile(await file.path())).toEqual(await expected.body());
  } finally {
    await fs.unlink(source);
  }
});

test('session expired redirects to login', async ({ page, context }) => {
  await open(page);
  await page.waitForLoadState('networkidle');
  await context.clearCookies();
  await choose(page, fixture('bom'));
  await expect(page).toHaveURL(/adminPage\/login/);
});

test('english labels', async ({ page }) => {
  try {
    const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } });
    expect((await res.json()).success).toBe(true);
    await page.goto(url);
    await expect(page.locator('#app h1')).toHaveText('Import Export');
    await expect(page.locator('#app button')).toHaveText(['Export configuration data', 'Import configuration data', 'Export program log']);
    await expect(page.locator('#app')).not.toContainText(/[\u4e00-\u9fff]/);
    await page.locator('#app input[type=file]').setInputFiles(fixture('bad'));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Import data will overwrites existing data. Do you want to continue?');
    await expect(dialog).not.toContainText(/[\u4e00-\u9fff]/);
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Submit' }).click();
    const error = page.locator('.ant-message-error');
    await expect(error).toContainText('There is an error. Please contact the developer.');
    await expect(error).not.toContainText(/[\u4e00-\u9fff]/);
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});
