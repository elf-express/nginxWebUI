const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { login, csrfPost, pageRecords } = require('./helpers');

const url = '/adminPage/log';
const rows = page => page.locator('#app .ant-table-row');
const button = (container, name) => container.getByRole('button', { name, exact: true });
const submit = page => button(page.getByRole('dialog'), 'Submit').click();
let dir;

function file(name = 'test.log') {
  const filename = path.join(dir, name).replace(/\\/g, '/');
  fs.writeFileSync(filename, 'fixture\n');
  return filename;
}

async function add(page, name) {
  const filename = file(name);
  const res = await csrfPost(page, url + '/addOver', { form: { path: filename } });
  expect((await res.json()).success).toBe(true);
  return filename;
}

test.beforeEach(async ({ page }) => {
  await login(page);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e544-log-')).replace(/\\/g, '/');
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } });
  expect((await res.json()).success).toBe(true);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'wait' });
  await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  const ids = (await pageRecords(page, url)).filter(row => row.path.startsWith(dir + '/')).map(row => row.id);
  if (ids.length) expect((await (await csrfPost(page, url + '/del', { form: { id: ids.join(',') } })).json()).success).toBe(true);
  fs.rmSync(dir, { recursive: true, force: true });
});

async function open(page) {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText('Nginx Log');
}

async function newLog(page) {
  await open(page);
  await button(page, 'Adding log files').click();
  await expect(page.locator('#log-path')).toHaveValue('');
}

async function confirm(page) {
  await expect(page.getByRole('dialog')).toContainText('Confirm delete?');
  await submit(page);
}

async function legacy(page) {
  await expect(page).toHaveURL(/legacy=1/);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('.layui-body .layui-table')).toBeVisible();
}
test('loads Vue version by default', async ({ page }) => {
  await open(page);
  await expect(page.locator('script[src*="/js/spa/log.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-table')).toHaveCount(0);
});

test('POST with forwarded paging parameters and no legacy form field still returns Vue', async ({ page }) => {
  // 遠端節點收到的 GET 會轉成 POST；以 header 驗證，保留與轉發相同的分頁欄位。
  const response = await csrfPost(page, url, { form: { curr: '2', limit: '10' } });
  expect(response.ok()).toBe(true);
  expect(await response.text()).toContain('/js/spa/log.js');
});

test('legacy=1 shows old page', async ({ page }) => {
  await page.goto(url + '?legacy=1');
  await legacy(page);
});

for (const [name, pattern, response] of [
  ['bundle 404', '**/js/spa/log.js*', { status: 404, body: '' }],
  ['bundle runtime error', '**/js/spa/log.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }],
]) {
  test('falls back on ' + name, async ({ page }) => {
    await page.route(pattern, route => route.fulfill(response));
    await page.goto(url);
    await legacy(page);
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/log/pageData*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await open(page);
  await expect(page.locator('#app .ant-alert-error')).toBeVisible();
  await page.unroute(pattern);
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(page.locator('#app .ant-table')).toBeVisible();
});

test('lists added paths', async ({ page }) => {
  const files = [await add(page, 'one.log'), await add(page, 'two.log')];
  const result = await (await page.request.get(url + '/pageData')).json();
  expect(result.success).toBe(true);
  expect(result.obj.count).toBe(2);
  await open(page);
  await expect(rows(page)).toHaveCount(2);
  for (const value of files) await expect(page.getByRole('cell', { name: value, exact: true })).toBeVisible();
});

test('english labels and blank path shows noDir without saving', async ({ page }) => {
  await add(page);
  await newLog(page);
  const dialog = page.getByRole('dialog');
  await expect(page.locator('#app')).not.toContainText(/[\u4e00-\u9fff]/);
  await expect(dialog).toContainText('Add administrator');
  await expect(dialog).not.toContainText(/[\u4e00-\u9fff]/);
  let saves = 0;
  page.on('request', request => { if (request.url().endsWith('/log/addOver')) saves++; });
  await page.locator('#log-path').fill('  ');
  await submit(page);
  await expect(page.locator('.ant-message-warning')).toHaveText('Unselected path');
  expect(saves).toBe(0);
});

test('duplicate path shows sameDir', async ({ page }) => {
  const filename = await add(page);
  await newLog(page);
  await page.locator('#log-path').fill(filename);
  await submit(page);
  await expect(page.locator('.ant-message-error')).toHaveText('The path already exists');
});

test('directory shows notFile', async ({ page }) => {
  await newLog(page);
  await page.locator('#log-path').fill(dir);
  await submit(page);
  await expect(page.locator('.ant-message-error')).toHaveText('Path not file');
});

test('file picker fills path', async ({ page }) => {
  const filename = file();
  await newLog(page);
  await button(page, 'Select file').click();
  const picker = page.getByRole('dialog', { name: 'Select file' });
  await expect(button(picker, 'Add directory')).toBeVisible();
  for (const segment of dir.split('/').filter(Boolean)) {
    const node = picker.locator('.ant-tree-treenode').filter({ has: page.getByText(segment, { exact: true }) });
    await node.locator('.ant-tree-switcher').click();
  }
  await picker.getByText('test.log', { exact: true }).click();
  await button(picker, 'OK').click();
  await expect(picker).toBeHidden();
  await expect(page.locator('#log-path')).toHaveValue(filename);
  await submit(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(filename);
});

test('edit keeps and updates path', async ({ page }) => {
  const before = await add(page);
  const after = file('after.log');
  await open(page);
  await button(rows(page), 'Edit').click();
  await expect(page.locator('#log-path')).toHaveValue(before);
  await page.locator('#log-path').fill(after);
  await submit(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(after);
});

test('batch delete removes checked rows', async ({ page }) => {
  await add(page, 'one.log');
  await add(page, 'two.log');
  const remaining = await add(page, 'keep.log');
  await open(page);
  for (const name of ['one.log', 'two.log']) await rows(page).filter({ hasText: name }).getByRole('checkbox').check();
  await button(page, 'Delete batches').click();
  await confirm(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(remaining);
});

test('batch delete without selection shows unselected', async ({ page }) => {
  await open(page);
  await button(page, 'Delete batches').click();
  await expect(page.locator('.ant-message-warning')).toHaveText('Unselected');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('single delete', async ({ page }) => {
  await add(page);
  await open(page);
  await button(rows(page), 'Delete').click();
  await confirm(page);
  await expect(rows(page)).toHaveCount(0);
  expect(await pageRecords(page, url)).toEqual([]);
});

test('deleting last row of page 2 goes back to page 1', async ({ page }) => {
  for (let i = 0; i < 11; i++) await add(page, i + '.log');
  await page.goto(url + '?legacy=1&limit=10');
  await page.locator('#pageInfo .layui-laypage-next').click();
  await expect(page.locator('#searchForm input[name=curr]')).toHaveValue('2');
  await expect(page.locator('#app')).toHaveCount(0);
  await open(page);
  await expect(rows(page)).toHaveCount(10);
  await page.locator('#app .ant-pagination-item-2').click();
  await expect(rows(page)).toHaveCount(1);
  await button(rows(page), 'Delete').click();
  await confirm(page);
  await expect(rows(page)).toHaveCount(10);
  await expect(page.locator('#app .ant-pagination-item-active')).toHaveText('1');
});

test('download and tail work for path with spaces and symbols', async ({ page }) => {
  const filename = await add(page, 'e544 日誌 #&.log');
  const [{ id }] = await pageRecords(page, url);
  await open(page);
  await expect(page.getByRole('cell', { name: filename, exact: true })).toBeVisible();
  const pending = page.waitForEvent('download');
  await button(rows(page), 'Download').click();
  const download = await pending;
  expect(new URL(download.url()).searchParams.get('id')).toBe(id);
  expect(download.suggestedFilename()).toBe(path.basename(filename));
  expect(fs.readFileSync(await download.path())).toEqual(fs.readFileSync(filename));
  await button(rows(page), 'Tail').click();
  const iframe = page.locator('.ant-modal iframe[src*="/adminPage/log/tail?"]');
  await expect(iframe).toHaveAttribute('src', url + '/tail?id=' + encodeURIComponent(id));
  await expect(iframe.contentFrame().getByRole('heading', { name: 'Log viewer' })).toBeVisible();
  await expect(iframe.contentFrame().locator('pre code')).toHaveText('fixture');
  await page.locator('.ant-modal-close').click();
  await expect(page.locator('.ant-modal')).toHaveCount(0);
  await expect(rows(page)).toContainText(filename);
});

test('download preserves a literal plus and a space', async ({ page }) => {
  const filename = await add(page, 'a+b c.log');
  await open(page);
  const pending = page.waitForEvent('download');
  await button(rows(page), 'Download').click();
  expect((await pending).suggestedFilename()).toBe(path.basename(filename));
});

test('session expired redirects to login', async ({ page, context }) => {
  await add(page);
  await open(page);
  await expect(rows(page)).toHaveCount(1);
  await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  await page.waitForLoadState('networkidle');
  await context.clearCookies();
  await button(rows(page), 'Edit').click();
  await expect(page).toHaveURL(/adminPage\/login/);
  await login(page);
});
