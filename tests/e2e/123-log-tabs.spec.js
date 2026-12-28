/**
 * E-842：日誌頁的分頁。64 測分頁的基本操作，這裡補其餘情境：輪詢只跟著目前分頁、同名檔的標籤、自動日誌、
 * 缺檔與空清單、分頁很多時的版面。真實的請求順序、分頁列溢出與版面寬度，單元測試量不到。
 * 自動日誌靠攔截 log/list 給固定回應；檔案內容用暫存檔，由真的 tailData 讀。
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { login, csrfPost, pageRecords } = require('./helpers');

const url = '/adminPage/log';
const LIST = '**/adminPage/log/list*';
const TAIL = '**/adminPage/log/tailData';
const ACCESS_LINE = '192.168.25.23 - - [27/Dec/2026:16:07:56 +0800] "POST /register HTTP/1.1" 404 18 "-" "claude-code/2.1.358" "-" "-" "-" "-" "mcp.8591.cc.cd"';
const ERROR_LINE = '2026/12/27 10:52:16 [error] 31#31: invalid PID number "" in "/run/nginx/nginx.pid"';

const tabs = page => page.getByTestId('log-tabs').getByRole('tab');
const tab = (page, name) => page.getByTestId('log-tabs').getByRole('tab', { name, exact: true });
const viewer = page => page.getByRole('tabpanel');
const button = (container, name) => container.getByRole('button', { name, exact: true });
const isTail = request => new URL(request.url()).pathname === url + '/tailData';
let dir, messages;

test.beforeEach(async ({ page }) => {
  await login(page);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e842-')).replace(/\\/g, '/');
  await changeLang(page, 'en_US');
});

test.afterEach(async ({ page }) => {
  try {
    await page.unrouteAll({ behavior: 'wait' });
    await changeLang(page, 'zh');
    const ids = (await pageRecords(page, url)).filter(row => row.path.startsWith(dir + '/')).map(row => row.id);
    if (ids.length) expect((await (await csrfPost(page, url + '/del', { form: { id: ids.join(',') } })).json()).success).toBe(true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function changeLang(page, lang) {
  expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

/** 在暫存資料夾寫一個檔；content 是 null 就只回路徑，不建檔 */
function file(name, content) {
  const filename = `${dir}/${name}`;
  if (content === null) return filename;
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, content);
  return filename;
}

/** 手動加入一個日誌，回傳清單裡的那一筆 */
async function add(page, name, content = 'fixture\n') {
  const filename = file(name, content);
  expect((await (await csrfPost(page, url + '/addOver', { form: { path: filename } })).json()).success).toBe(true);
  const log = (await (await page.request.get(url + '/list')).json()).obj.logs.find(row => row.path === filename);
  expect(log).toBeTruthy();
  return log;
}

/** 固定 log/list 的回應；回傳讀了幾次 */
async function serveList(page, logs) {
  const served = { count: 0 };
  await page.route(LIST, route => {
    served.count++;
    return route.fulfill({ json: { success: true, obj: { logs } } });
  });
  return served;
}

/** 只存在於固定清單裡的日誌，後端不認得它的 id：這幾筆的 tailData 也給固定回應，其他照常送出 */
async function serveTail(page, logs, lines = [ACCESS_LINE]) {
  await page.route(TAIL, route => {
    const log = logs.find(row => row.id === new URLSearchParams(route.request().postData()).get('id'));
    if (!log) return route.continue();
    return route.fulfill({ json: { success: true, obj: { state: 'ready', path: log.path, lines, limit: 500, role: log.role } } });
  });
}

/** 之後送出的每個 tailData 帶的 id 與 guid */
function recordTails(page) {
  const tails = [];
  page.on('request', request => {
    if (!isTail(request)) return;
    const form = new URLSearchParams(request.postData());
    tails.push({ id: form.get('id'), guid: form.get('guid') });
  });
  return tails;
}

async function open(page) {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText('Nginx Log');
}

/** 外框內容區與它的直接子元素，內容比自己寬多少；固定定位的外框不會撐寬 document，要量內容區 */
const sideways = page => page.evaluate(() => {
  const body = document.querySelector('.layui-body');
  return [document.documentElement, body, ...body.children]
    .map(el => ({ el: el.id || el.className || el.tagName, extra: el.scrollWidth - el.clientWidth }))
    .filter(({ extra }) => extra !== 0);
});

async function addThroughDialog(page, filename) {
  await page.getByTestId('log-add').click();
  const dialog = page.getByRole('dialog', { name: messages['logStr.add'], exact: true });
  await expect(dialog).toBeVisible();
  await page.locator('#log-path').fill(filename);
  await button(dialog, 'Submit').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('two tabs, the first selected, nine columns, no dialog or iframe', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const access = await add(page, 'access.log', ACCESS_LINE + '\n');
  const error = await add(page, 'error.log', ERROR_LINE + '\n');
  await serveList(page, [{ ...access, source: 'auto' }, { ...error, source: 'auto' }]);
  await open(page);
  await expect(tabs(page)).toHaveText(['access.log', 'error.log']);
  await expect(tab(page, 'access.log')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'error.log')).toHaveAttribute('aria-selected', 'false');
  await expect(viewer(page).getByTestId('log-table').getByRole('columnheader')).toHaveCount(9);
  await expect(viewer(page).getByTestId('log-row')).toHaveCount(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('switching tabs polls only that log with a new guid', async ({ page }) => {
  const access = await add(page, 'access.log', ACCESS_LINE + '\n');
  const error = await add(page, 'error.log', ERROR_LINE + '\n');
  const tails = recordTails(page);
  await serveList(page, [access, error]);
  await open(page);
  await expect(viewer(page).getByText(access.path, { exact: true })).toBeVisible();
  await tab(page, 'error.log').click();
  await expect(viewer(page).getByText(error.path, { exact: true })).toBeVisible();
  // 停留 5 秒：驗的是「沒有別的請求」，沒有可等的事件
  await page.waitForTimeout(5000);

  const switched = tails.findIndex(({ id }) => id === error.id);
  const before = tails.slice(0, switched);
  const after = tails.slice(switched);
  expect(new Set(before.map(({ id }) => id))).toEqual(new Set([access.id]));
  expect(new Set(after.map(({ id }) => id))).toEqual(new Set([error.id]));
  expect(after.length, 'keeps polling').toBeGreaterThanOrEqual(3);
  const guids = [...new Set(tails.map(({ guid }) => guid))];
  expect(guids).toEqual([before[0].guid, after[0].guid]);
  expect(guids).toEqual([expect.stringMatching(/\S/), expect.stringMatching(/\S/)]);
});

test('same file names get the shortest distinguishing folder', async ({ page }) => {
  const logs = ['var/log/nginx/error.log', 'home/nginxWebUI/log/error.log', 'var/log/nginx/access.log'];
  const added = [];
  for (const name of logs) added.push(await add(page, name));
  await serveList(page, added);
  await open(page);
  await expect(tabs(page)).toHaveText(['nginx/error.log', 'log/error.log', 'access.log']);
  // 標籤縮短，完整路徑仍看得到
  await expect(viewer(page).getByText(added[0].path, { exact: true })).toBeVisible();
});

test('auto tab has the source tag and only download', async ({ page }) => {
  const auto = await add(page, 'access.log', ACCESS_LINE + '\n');
  const manual = await add(page, 'manual.log', ACCESS_LINE + '\n');
  await serveList(page, [{ ...auto, source: 'auto' }, manual]);
  await open(page);
  await expect(viewer(page).getByText(auto.path, { exact: true })).toBeVisible();
  await expect(page.getByTestId('tab-source')).toHaveText(messages['logStr.sourceAuto']);
  await expect(page.getByTestId('tab-download')).toBeEnabled();
  await expect(page.getByTestId('tab-edit')).toHaveCount(0);
  await expect(page.getByTestId('tab-delete')).toHaveCount(0);

  await tab(page, 'manual.log').click();
  await expect(viewer(page).getByText(manual.path, { exact: true })).toBeVisible();
  await expect(page.getByTestId('tab-source')).toHaveText(messages['logStr.sourceManual']);
  for (const action of ['tab-download', 'tab-edit', 'tab-delete']) await expect(page.getByTestId(action)).toBeEnabled();
});

test('add dialog title and the new tab is selected', async ({ page }) => {
  await add(page, 'first.log');
  const second = file('second.log', 'second fixture\n');
  await open(page);
  await expect(tabs(page)).toHaveText(['first.log']);
  await page.getByTestId('log-add').click();
  await expect(page.getByRole('dialog').locator('.ant-modal-title')).toHaveText('Adding log files');
  await page.locator('#log-path').fill(second);
  await button(page.getByRole('dialog'), 'Submit').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(tabs(page)).toHaveCount(2);
  await expect(tab(page, 'second.log')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'first.log')).toHaveAttribute('aria-selected', 'false');
  await expect(viewer(page).getByTestId('raw-text')).toHaveText('second fixture');
});

test('adding a path of an auto tab selects it and adds no tab', async ({ page }) => {
  const manual = await add(page, 'manual.log');
  // 後端把相同路徑併成自動的那一筆，所以加入前後的清單一樣
  const auto = { id: 'auto-e842', path: file('access.log', ACCESS_LINE + '\n'), source: 'auto', role: 'access' };
  const served = await serveList(page, [auto, manual]);
  await serveTail(page, [auto]);
  await open(page);
  await tab(page, 'manual.log').click();
  await expect(tab(page, 'manual.log')).toHaveAttribute('aria-selected', 'true');
  expect(served.count).toBe(1);

  await addThroughDialog(page, auto.path);
  await expect(tab(page, 'access.log')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('tab-source')).toHaveText(messages['logStr.sourceAuto']);
  await expect(viewer(page).getByText(auto.path, { exact: true })).toBeVisible();
  await expect(tabs(page)).toHaveText(['access.log', 'manual.log']);
  expect(served.count, 'the list is read again after saving').toBe(2);
  expect((await pageRecords(page, url)).filter(row => row.path === auto.path), 'the path is really saved').toHaveLength(1);
});

test('missing file tab shows the message and disables download', async ({ page }) => {
  const present = await add(page, 'present.log');
  const missing = await add(page, 'missing.log', null);
  await serveList(page, [present, missing]);
  await open(page);
  await expect(viewer(page).getByTestId('raw-text')).toHaveText('fixture');
  await expect(page.getByTestId('tab-download')).toBeEnabled();
  await tab(page, 'missing.log').click();
  await expect(viewer(page).getByRole('status')).toHaveText(messages['logStr.missing']);
  await expect(page.getByTestId('tab-download')).toBeDisabled();
});

test('empty list shows the hint and one add button', async ({ page }) => {
  await serveList(page, []);
  await open(page);
  const empty = page.getByTestId('log-empty');
  await expect(empty).toContainText(messages['logStr.noLogs']);
  await expect(empty).toContainText(messages['logStr.noLogsHint']);
  await expect(button(empty, messages['logStr.add'])).toBeEnabled();
  await expect(page.getByTestId('log-add')).toHaveCount(1);
  await expect(page.locator('#app').getByRole('tab')).toHaveCount(0);
  await expect(page.locator('#app table')).toHaveCount(0);
});

test('no checkboxes, batch delete, tail button or iframe', async ({ page }) => {
  await add(page, 'one.log');
  await add(page, 'two.log');
  await open(page);
  await expect(tabs(page)).toHaveCount(2);
  await expect(viewer(page).getByTestId('raw-text')).toHaveText('fixture');
  await expect(page.locator('#app').getByRole('checkbox')).toHaveCount(0);
  for (const key of ['commonStr.delAll', 'logStr.tail']) {
    expect(messages[key]).toMatch(/\S/);
    await expect(button(page.locator('#app'), messages[key])).toHaveCount(0);
  }
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('thirty tabs do not make the page scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const logs = Array.from({ length: 30 }, (_, i) => (
    { id: `auto-e842-${i}`, path: `/e842/site-${i}/access-${i}.log`, source: 'auto', role: 'access' }));
  await serveList(page, logs);
  await serveTail(page, logs);
  await open(page);
  await expect(tabs(page)).toHaveCount(30);
  await expect(viewer(page).getByText(logs[0].path, { exact: true })).toBeVisible();
  // 分頁真的排不下，溢出要留在分頁列裡
  const strip = await page.getByTestId('log-tabs').evaluate(el => ({
    list: el.querySelector('.ant-tabs-nav-list').getBoundingClientRect().width,
    wrap: el.querySelector('.ant-tabs-nav-wrap').getBoundingClientRect().width,
  }));
  expect(strip.list).toBeGreaterThan(strip.wrap);
  expect(await sideways(page)).toEqual([]);
});
