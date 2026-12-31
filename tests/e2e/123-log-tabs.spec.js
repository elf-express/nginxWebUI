/**
 * E-842：日誌頁的分頁與裡面的檢視器。64 測分頁的基本操作，43 測檢視器放在 iframe 裡的行為，這裡補其餘情境：
 * 輪詢只跟著目前分頁、同名檔的標籤、自動日誌、缺檔與空清單，以及檢視器在外框內與整頁時的欄位、排法與控制。
 * 真實的請求順序、版面寬度、文字選取、剪貼簿與 Tab 順序，單元測試量不到。
 * 自動日誌靠攔截 log/list 給固定回應；檔案內容用暫存檔，由真的 tailData 讀。遠端節點用本機的替身。
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomBytes } = require('crypto');
const { login, csrfPost, pageRecords, TEST_CAPTCHA } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const url = '/adminPage/log';
const LIST = '**/adminPage/log/list*';
const TAIL = '**/adminPage/log/tailData';
const ACCESS_LINE = '192.168.25.23 - - [27/Dec/2026:16:07:56 +0800] "POST /register HTTP/1.1" 404 18 "-" "claude-code/2.1.358" "-" "-" "-" "-" "mcp.8591.cc.cd"';
const ERROR_LINE = '2026/12/27 10:52:16 [error] 31#31: invalid PID number "" in "/run/nginx/nginx.pid"';

// 固定寬度的欄位裡放得下的最長的值：15 字的 IPv4、OPTIONS、七位數的大小
const LONG_ACCESS_LINE = '203.104.225.148 - - [27/Dec/2026:16:07:57 +0800] "OPTIONS /api/orders/2026?expand=items HTTP/1.1" 200 1234567 "https://example.com/orders" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36" "-" "-" "-" "-" "a-rather-long-host-name.example.com"';
const COMBINED_LINE = '10.0.0.5 - - [27/Dec/2026:16:07:58 +0800] "GET /health HTTP/1.1" 200 2 "-" "curl/8.7.1"';
const RAW_LINE = 'lua entry thread aborted: runtime error: access.lua:12: attempt to index a nil value';
const ACCESS_COLUMNS = ['Time', 'Ip', 'Method', 'Path', 'Status', 'Size', 'Referer', 'UserAgent', 'Host'];
const ERROR_COLUMNS = ['Time', 'Level', 'Process', 'Message'];

const tabs = page => page.getByTestId('log-tabs').getByRole('tab');
const tab = (page, name) => page.getByTestId('log-tabs').getByRole('tab', { name, exact: true });
const viewer = page => page.getByRole('tabpanel');
const region = page => page.getByRole('region', { name: messages['logStr.logContent'], exact: true });
const table = page => page.getByTestId('log-table');
const cards = page => page.getByTestId('log-cards');
const rows = page => page.getByTestId('log-row');
const wrap = page => page.getByRole('switch', { name: messages['logStr.wrapLines'], exact: true });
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
  const body = document.querySelector('.page-shell-body');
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

const headers = columns => columns.map(name => {
  expect(messages['logStr.col' + name], name).toMatch(/\S/);
  return messages['logStr.col' + name];
});
const cellsOf = row => row.locator('td.cell').allTextContents();
const toneOf = (row, position) => row.locator('td.cell').nth(position).locator('.tone')
  .evaluate(el => ({ tone: el.dataset.tone, color: getComputedStyle(el).color }));

/** 檢視器的內容區寬度與目前的排法 */
const measure = page => page.locator('.log-tail-page').evaluate(el => ({
  width: el.clientWidth,
  layout: el.querySelector('[data-testid="log-table"]') ? 'table' : el.querySelector('[data-testid="log-cards"]') ? 'cards' : 'none',
}));

async function expectTable(page, columns) {
  await expect(table(page).getByRole('columnheader')).toHaveText(headers(columns));
  await expect(cards(page)).toHaveCount(0);
}

/** 每張卡片都有全部欄位 */
async function expectCards(page, columns) {
  await expect(table(page)).toHaveCount(0);
  const card = page.getByTestId('log-card');
  await expect(card.first()).toBeVisible();
  for (const one of await card.all()) {
    await expect(one.locator('dt')).toHaveText(headers(columns));
    await expect(one.locator('dd')).toHaveCount(columns.length);
  }
}

async function openTab(page, log) {
  await tab(page, path.basename(log.path)).click();
  await expect(viewer(page).getByText(log.path, { exact: true })).toBeVisible();
}

const fullPageUrl = id => `${url}/tail?id=${encodeURIComponent(id)}`;

async function openFullPage(page, log) {
  await page.goto(fullPageUrl(log.id));
  await expect(page.locator('#logTailApp h1')).toHaveText(messages['logStr.viewerTitle']);
  await expect(page.getByText(log.path, { exact: true })).toBeVisible();
}

async function expectControls(page) {
  for (const key of ['pauseDisplay', 'followLatest', 'copyVisible']) await expect(button(page, messages['logStr.' + key])).toBeEnabled();
  await expect(wrap(page)).toBeEnabled();
}

/** 加一行，等到畫面處理過帶著這一行的回應 */
async function appendAndPoll(page, log, line) {
  const containsLine = async response => isTail(response.request()) && (await response.json()).obj?.lines.includes(line);
  const first = page.waitForResponse(containsLine);
  fs.appendFileSync(log.path, line + '\n');
  await first;
  // 下一次輪詢在處理完上一個回應之後才送
  await page.waitForResponse(containsLine);
}

test('wrap default follows the tab', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const access = await add(page, 'access.log', LONG_ACCESS_LINE + '\n');
  const error = await add(page, 'error.log', ERROR_LINE + '\n');
  await serveList(page, [access, error]);
  await open(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(wrap(page)).not.toBeChecked();
  // 關閉時被截斷的格子靠滑鼠提示看全文
  const agent = rows(page).locator('td.cell').nth(7);
  expect(await agent.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(agent).toHaveAttribute('title', await agent.textContent());

  await openTab(page, error);
  await expect(rows(page)).toHaveCount(1);
  await expect(wrap(page)).toBeChecked();
  await expect(rows(page).locator('td.cell[title]')).toHaveCount(0);
});

test('layout follows the content width inside the shell', async ({ page }) => {
  const access = await add(page, 'access.log', [ACCESS_LINE, LONG_ACCESS_LINE, COMBINED_LINE, ''].join('\n'));
  const error = await add(page, 'error.log', ERROR_LINE + '\n');
  await serveList(page, [access, error]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await expectTable(page, ACCESS_COLUMNS);
  await expect(rows(page)).toHaveCount(3);
  const cut = await rows(page).evaluateAll(els => els.flatMap(row => [0, 1, 2, 4, 5].map(i => row.cells[i]))
    .filter(cell => cell.scrollWidth > cell.clientWidth).map(cell => cell.textContent));
  expect(cut, 'cells cut off').toEqual([]);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expectCards(page, ACCESS_COLUMNS);
  await expect(page.getByTestId('log-card')).toHaveCount(3);
  await openTab(page, error);
  await expectTable(page, ERROR_COLUMNS);

  await page.setViewportSize({ width: 400, height: 900 });
  await expectCards(page, ERROR_COLUMNS);
  expect(await sideways(page)).toEqual([]);
  await openTab(page, access);
  await expectCards(page, ACCESS_COLUMNS);
  expect(await sideways(page)).toEqual([]);
});

test('no sideways scroll in the four window and panel combinations', async ({ page }) => {
  const access = await add(page, 'access.log', [ACCESS_LINE, LONG_ACCESS_LINE, ''].join('\n'));
  const error = await add(page, 'error.log', ERROR_LINE + '\n');
  await serveList(page, [access, error]);
  for (const panel of ['expanded', 'collapsed']) {
    // 沒設就是預設的展開
    if (panel === 'collapsed') await page.evaluate(() => localStorage.setItem('nwu.shell.rightCollapsed', 'true'));
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page);
      // 確認 AI 面板真的是這個狀態：展開時內容區右邊留 300
      await expect.poll(() => page.locator('.page-shell-body').evaluate(el => innerWidth - el.getBoundingClientRect().right))
        .toBe(panel === 'expanded' ? 300 : 0);
      for (const [log, minimum] of [[access, 900], [error, 700]]) {
        await openTab(page, log);
        await expect(table(page).or(cards(page))).toBeVisible();
        const { width: content } = await measure(page);
        const layout = content >= minimum ? 'table' : 'cards';
        await expect.poll(async () => (await measure(page)).layout).toBe(layout);
        expect(await sideways(page)).toEqual([]);
        // 測試報告要列出每種組合的寬度與排法
        test.info().annotations.push({ type: 'layout', description: `${width} ${panel} ${log.role}: ${content}px ${layout}` });
      }
    }
  }
});

test('selection keeps the rows in a tab', async ({ page }) => {
  const log = await add(page, 'error.log', ERROR_LINE + '\n');
  await open(page);
  await expect(rows(page)).toHaveCount(1);
  const before = await rows(page).allTextContents();
  await rows(page).getByText(/^invalid PID/).dblclick({ position: { x: 5, y: 5 } });
  const selected = await page.evaluate(() => getSelection().toString().trim());
  expect(selected).toBe('invalid');
  await expect(button(page, messages['logStr.followLatest'])).toHaveAttribute('aria-pressed', 'false');

  const stay = page.waitForTimeout(3000);
  await appendAndPoll(page, log, ERROR_LINE.replace('31#31', '32#32'));
  await stay;
  expect(await rows(page).allTextContents()).toEqual(before);
  expect(await page.evaluate(() => getSelection().toString().trim())).toBe(selected);
});

test('pause keeps the rows until resumed', async ({ page }) => {
  const log = await add(page, 'error.log', ERROR_LINE + '\n');
  await open(page);
  await expect(rows(page)).toHaveCount(1);
  await expectControls(page);
  const before = await rows(page).allTextContents();
  await button(page, messages['logStr.pauseDisplay']).click();
  await expect(button(page, messages['logStr.resumeDisplay'])).toHaveAttribute('aria-pressed', 'true');

  const stay = page.waitForTimeout(3000);
  await appendAndPoll(page, log, ERROR_LINE.replace('31#31', '32#32'));
  await stay;
  expect(await rows(page).allTextContents()).toEqual(before);

  await button(page, messages['logStr.resumeDisplay']).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).last()).toContainText('32#32');
});

test('tailData 500 keeps the content and shows retry in a tab', async ({ page }) => {
  await add(page, 'error.log', ERROR_LINE + '\n');
  await open(page);
  await expect(rows(page)).toHaveCount(1);
  const before = await rows(page).allTextContents();
  await page.route(TAIL, route => route.fulfill({ status: 500, body: '' }));
  const alert = viewer(page).getByRole('alert');
  await expect(alert).toContainText(messages['commonStr.error']);
  await expect(button(alert, messages['logStr.retry'])).toBeVisible();
  expect(await rows(page).allTextContents()).toEqual(before);
  const alertBox = await alert.boundingBox();
  expect(alertBox.y + alertBox.height).toBeLessThanOrEqual((await region(page).boundingBox()).y);

  await page.unroute(TAIL);
  await expect(alert).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
});

test('full page viewer is the same viewer', async ({ page }) => {
  const log = await add(page, 'access.log', ACCESS_LINE + '\n');
  await openFullPage(page, log);
  await expectTable(page, ACCESS_COLUMNS);
  await expect(rows(page)).toHaveCount(1);
  await expectControls(page);
});

test('error log shows four columns with level colours', async ({ page }) => {
  const levels = ['error', 'warn', 'notice', 'trace'];
  const log = await add(page, 'error.log', levels.map(level => ERROR_LINE.replace('[error]', `[${level}]`) + '\n').join(''));
  await openFullPage(page, log);
  await expectTable(page, ERROR_COLUMNS);
  await expect(rows(page)).toHaveCount(4);
  for (const [i, level] of levels.entries()) {
    expect(await cellsOf(rows(page).nth(i))).toEqual(['2026-12-27 10:52', level, '31#31', 'invalid PID number "" in "/run/nginx/nginx.pid"']);
  }
  expect(await Promise.all(levels.map((_, i) => toneOf(rows(page).nth(i), 1)))).toEqual([
    { tone: 'error', color: 'rgb(168, 58, 58)' },
    { tone: 'warn', color: 'rgb(138, 101, 22)' },
    { tone: 'notice', color: 'rgb(62, 102, 144)' },
    { tone: 'other', color: 'rgb(82, 81, 78)' },
  ]);
});

test('access log shows nine columns with status colours and host', async ({ page }) => {
  const oneTail = COMBINED_LINE + ' "203.0.113.9"';
  const status = code => COMBINED_LINE.replace('" 200 2 ', `" ${code} - `);
  const log = await add(page, 'access.log', [ACCESS_LINE, COMBINED_LINE, status(301), status(502), oneTail, ''].join('\n'));
  await openFullPage(page, log);
  await expectTable(page, ACCESS_COLUMNS);
  await expect(rows(page)).toHaveCount(5);
  expect(await cellsOf(rows(page).nth(0))).toEqual(['2026-12-27 16:07', '192.168.25.23', 'POST', '/register', '404', '18 B', '-',
    'claude-code/2.1.358', 'mcp.8591.cc.cd']);
  expect(await cellsOf(rows(page).nth(1))).toEqual(['2026-12-27 16:07', '10.0.0.5', 'GET', '/health', '200', '2 B', '-', 'curl/8.7.1', '—']);
  expect((await cellsOf(rows(page).nth(2))).slice(4, 6)).toEqual(['301', '-']);
  expect(await Promise.all([0, 1, 2, 3].map(i => toneOf(rows(page).nth(i), 4)))).toEqual([
    { tone: '4xx', color: 'rgb(138, 101, 22)' },
    { tone: '2xx', color: 'rgb(93, 112, 68)' },
    { tone: '3xx', color: 'rgb(62, 102, 144)' },
    { tone: '5xx', color: 'rgb(168, 58, 58)' },
  ]);
  const raw = rows(page).nth(4);
  await expect(raw).toHaveAttribute('data-kind', 'raw');
  await expect(raw.locator('td')).toHaveAttribute('colspan', '9');
  await expect(raw.getByTestId('raw-text')).toHaveText(oneTail);
});

test('access log shows the country after the IP and the time to the minute', async ({ page }) => {
  const geo = ACCESS_LINE.replace('192.168.25.23', '203.0.113.7').replace('"claude-code/2.1.358" "-"', '"claude-code/2.1.358" "TW"');
  const log = await add(page, 'access.log', [geo, COMBINED_LINE, ''].join('\n'));
  await openFullPage(page, log);
  await expect(rows(page)).toHaveCount(2);
  const first = await cellsOf(rows(page).nth(0));
  const second = await cellsOf(rows(page).nth(1));
  expect(first[0]).toBe('2026-12-27 16:07');
  expect(first[1]).toBe('203.0.113.7 TW Taiwan');
  expect(second[1]).toBe('10.0.0.5');
  expect([first.length, second.length]).toEqual([9, 9]);
});

test('a long IPv6 address with its country is cut off in a narrow table and kept in the title', async ({ page }) => {
  const ip = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
  const line = ACCESS_LINE.replace('192.168.25.23', ip).replace('"claude-code/2.1.358" "-"', '"claude-code/2.1.358" "TW"');
  const log = await add(page, 'access.log', line + '\n');
  await page.setViewportSize({ width: 910, height: 800 });
  await openFullPage(page, log);
  await expectTable(page, ACCESS_COLUMNS);
  await expect(wrap(page)).not.toBeChecked();
  const cell = rows(page).nth(0).locator('td.cell').nth(1);
  await expect(cell).toHaveAttribute('title', `${ip} TW Taiwan`);
  expect(await cell.evaluate(el => el.scrollWidth > el.clientWidth), 'the address is cut off').toBe(true);
  // 檢視器是固定定位，撐不寬 document，所以連它自己一起量
  expect(await page.evaluate(() => [document.documentElement, document.querySelector('.log-tail-page')]
    .map(el => el.scrollWidth - el.clientWidth))).toEqual([0, 0]);
});

test('raw rows are counted and copied as raw lines', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const lines = Array.from({ length: 10 }, (_, i) => ERROR_LINE.replace('31#31', `${i}#${i}`));
  lines.splice(4, 0, RAW_LINE);
  const log = await add(page, 'error.log', lines.map(line => line + '\n').join(''));
  await openFullPage(page, log);
  await expectTable(page, ERROR_COLUMNS);
  await expect(rows(page)).toHaveCount(11);
  expect(await rows(page).evaluateAll(els => els.map(el => el.dataset.kind))).toEqual(lines.map(line => line === RAW_LINE ? 'raw' : 'parsed'));
  const raw = rows(page).nth(4);
  await expect(raw.locator('td')).toHaveAttribute('colspan', '4');
  await expect(raw.getByText(messages['logStr.rawLine'], { exact: true })).toBeVisible();
  await expect(raw.getByTestId('raw-text')).toHaveText(RAW_LINE);
  await expect(page.getByTestId('unparsed-notice')).toHaveText(messages['logStr.unparsedNotice'].replace('{0}', '1'));
  await expect(page.getByTestId('visible-range')).toHaveText(messages['logStr.visibleRange'].replace('{0}', '11').replace('{1}', '500'));

  await button(page, messages['logStr.copyVisible']).click();
  await expect(page.getByRole('status')).toHaveText(messages['logStr.copied']);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(lines.join('\n'));
});

test('copy button keeps the focus while polling', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const log = await add(page, 'access.log', ACCESS_LINE + '\n');
  await openFullPage(page, log);
  await expect(rows(page)).toHaveCount(1);
  // 讀取要花一點時間，輪詢期間的停用才會落在瀏覽器移走焦點的時間內
  await page.route(TAIL, async route => {
    await new Promise(resolve => setTimeout(resolve, 300));
    await route.continue();
  });

  const copy = button(page, messages['logStr.copyVisible']);
  await copy.focus();
  for (let i = 0; i < 3; i++) {
    await page.waitForResponse(response => isTail(response.request()));
    await expect(copy).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toHaveText(messages['logStr.copied']);
});

test('tab never stops on a cell with 500 access lines', async ({ page }) => {
  const log = await add(page, 'access.log', LONG_ACCESS_LINE + '\n');
  await openFullPage(page, log);
  await expect(rows(page)).toHaveCount(1);
  // 開檔時只讀最後 50 行，之後加進來的才會累積到 500
  fs.appendFileSync(log.path, (LONG_ACCESS_LINE + '\n').repeat(500));
  await expect(rows(page)).toHaveCount(500);
  await expect(wrap(page)).not.toBeChecked();

  await button(page, messages['logStr.pauseDisplay']).focus();
  for (const next of [button(page, messages['logStr.followLatest']), button(page, messages['logStr.copyVisible']), wrap(page), region(page)]) {
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
  }
  // 內容區之後就離開檢視器，不進表格
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('[data-testid="log-table"]'))).toBe(false);
  }
});

test('layout follows the width on the full page', async ({ page }) => {
  const ip = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
  const access = await add(page, 'access.log', [ACCESS_LINE, ACCESS_LINE.replace('192.168.25.23', ip), ''].join('\n'));
  const error = await add(page, 'error.log', ERROR_LINE + '\n');
  // 檢視器是固定定位，撐不寬 document，所以連它自己一起量
  const extra = () => page.evaluate(() => [document.documentElement, document.querySelector('.log-tail-page')].map(el => el.scrollWidth - el.clientWidth));
  for (const [width, accessLayout, errorLayout] of [[910, expectTable, expectTable], [750, expectCards, expectTable], [360, expectCards, expectCards]]) {
    await page.setViewportSize({ width, height: 800 });
    await openFullPage(page, access);
    await accessLayout(page, ACCESS_COLUMNS);
    expect(await extra(), `access at ${width}`).toEqual([0, 0]);
    if (width === 910) {
      const cell = rows(page).nth(1).locator('td.cell').nth(1);
      await expect(cell).toHaveAttribute('title', ip);
      expect(await cell.evaluate(el => el.scrollWidth > el.clientWidth), 'the address is cut off').toBe(true);
    }
    await openFullPage(page, error);
    await errorLayout(page, ERROR_COLUMNS);
    expect(await extra(), `error at ${width}`).toEqual([0, 0]);
  }
});

test('invalid id shows the message and stays', async ({ page }) => {
  const navigations = [];
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
  await page.goto(fullPageUrl('nope'));
  await expect(page.getByRole('alert')).toContainText(messages['logStr.invalidId']);
  // 再輪詢過一次，仍留在原頁
  await page.waitForResponse(response => isTail(response.request()));
  await page.waitForResponse(response => isTail(response.request()));
  await expect(page.getByRole('alert')).toContainText(messages['logStr.invalidId']);
  await expect(page).toHaveURL(fullPageUrl('nope'));
  expect(navigations).toHaveLength(1);
});

test('missing, unreadable and empty logs keep their messages in a tab', async ({ page }) => {
  const missing = await add(page, 'missing.log', null);
  const unreadable = await add(page, 'unreadable.log');
  // 路徑變成資料夾就讀不到；測試以 root 執行，改權限沒有用
  fs.rmSync(unreadable.path);
  fs.mkdirSync(unreadable.path);
  const empty = await add(page, 'empty.log', '');
  await serveList(page, [missing, unreadable, empty]);
  await open(page);
  for (const [log, key] of [[missing, 'missing'], [unreadable, 'unreadable'], [empty, 'emptyLog']]) {
    await openTab(page, log);
    await expect(region(page).getByText(messages['logStr.' + key], { exact: true })).toBeVisible();
    await expect(viewer(page).getByRole('alert')).toHaveCount(0);
    await expect(table(page).or(cards(page))).toHaveCount(0);
  }
});

/** 切到遠端替身節點：清單有這筆日誌，只有 tailData 是 404；替身回的頁面與字典是先從本機抓下的 */
async function withRemoteLogNode(page, log, run) {
  const html = async route => (await page.request.get(route)).text();
  const listPage = await html(url);
  const tailPage = await html(fullPageUrl(log.id));
  const dictionary = await (await page.request.get('/adminPage/i18n')).json();
  // 舊版節點的字典沒有這個鍵，畫面上的提示只可能來自主控
  delete dictionary.obj.messages['shellStr.nodeOutdated'];
  const send = (type, body) => (_, res) => { res.setHeader('Content-Type', type); res.end(body); };
  const stub = await startRemoteStub({ handlers: {
    [url]: send('text/html; charset=utf-8', listPage),
    [url + '/tail']: send('text/html; charset=utf-8', tailPage),
    '/adminPage/i18n': send('application/json', JSON.stringify(dictionary)),
    [url + '/list']: send('application/json', JSON.stringify({ success: true, obj: { logs: [log] } })),
    [url + '/tailData']: (_, res) => { res.statusCode = 404; res.end(); },
  } });
  const descr = 'e842-remote-' + stub.port;
  let id;
  const post = async (route, form) => {
    const body = await (await csrfPost(page, '/adminPage/remote/' + route, { form })).json();
    expect(body.success, JSON.stringify(body)).toBe(true);
  };
  try {
    await post('addOver', { protocol: 'http', name: 'stub-user', pass: randomBytes(16).toString('hex'),
      ip: stub.host, port: String(stub.port), code: TEST_CAPTCHA, descr });
    id = (await (await page.request.get('/adminPage/remote/allTable')).json()).data.find(node => node.descr === descr).id;
    await post('change', { id });
    await run(stub);
  } finally {
    try {
      await post('change', { id: 'local' });
      if (id) await post('del', { id });
    } finally { await stub.close(); }
  }
}

test('remote node 404 shows the upgrade message in a tab and on the full page', async ({ page }) => {
  const log = await add(page, 'access.log', ACCESS_LINE + '\n');
  await changeLang(page, 'zh_TW');
  await withRemoteLogNode(page, log, async stub => {
    for (const target of [url, fullPageUrl(log.id)]) {
      const navigations = [];
      const navigated = frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); };
      const polls = () => stub.calls.filter(call => call.path === url + '/tailData');
      const before = polls().length;
      page.on('framenavigated', navigated);
      await page.goto(target);
      if (target === url) await expect(tab(page, 'access.log')).toHaveAttribute('aria-selected', 'true');
      // 外框自己的端點替身沒有回，另有它自己的錯誤訊息，所以只看檢視器裡的
      const viewerPage = page.locator('.log-tail-page');
      const alert = viewerPage.getByRole('alert');
      await expect(alert).toContainText('節點版本過舊，請先升級');
      await expect(button(alert, '重新載入')).toBeVisible();
      await expect(button(viewerPage, messages['logStr.retry'])).toHaveCount(0);
      // 停留 5 秒：驗的是「不再請求、不轉走」，沒有可等的事件
      await page.waitForTimeout(5000);
      await expect(alert).toContainText('節點版本過舊，請先升級');
      await expect(page).toHaveURL(target);
      expect(navigations).toHaveLength(1);
      const sent = polls().slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0].form.id).toBe(log.id);
      page.off('framenavigated', navigated);
    }
  });
});
