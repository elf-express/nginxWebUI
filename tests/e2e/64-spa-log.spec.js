const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { login, csrfPost, pageRecords } = require('./helpers');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const url = '/adminPage/log';
const tabs = page => page.getByTestId('log-tabs').getByRole('tab');
const tab = (page, name) => page.getByTestId('log-tabs').getByRole('tab', { name, exact: true });
const viewer = page => page.getByRole('tabpanel');
const button = (container, name) => container.getByRole('button', { name, exact: true });
const submit = page => button(page.getByRole('dialog'), 'Submit').click();
let dir;

function file(name = 'test.log', content = 'fixture\n') {
  const filename = path.join(dir, name).replace(/\\/g, '/');
  fs.writeFileSync(filename, content);
  return filename;
}

async function add(page, name, content) {
  const filename = file(name, content);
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
  await expect(page.getByRole('dialog')).toHaveCount(0);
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

for (const [name, pattern, response, textOf] of [
  ['bundle 404', '**/js/spa/log.js*', { status: 404, body: '' }, dictionaryText],
  ['bundle runtime error', '**/js/spa/log.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }, dictionaryText],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }, builtInText],
]) {
  test('shows load failure on ' + name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(pattern, route => route.fulfill(response));
    await expectStaysOnLoadFailure(page, url, text, '.layui-body .layui-table, .page-shell-body .layui-table');
  });
}

test('log list 500 shows error and reload recovers', async ({ page }) => {
  await add(page);
  const pattern = '**/adminPage/log/list*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await open(page);
  await expect(page.locator('#app .ant-alert-error')).toBeVisible();
  await expect(page.locator('#app').getByRole('tab')).toHaveCount(0);
  await expect(page.getByTestId('log-empty')).toHaveCount(0);
  await page.unroute(pattern);
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(tabs(page)).toHaveText(['test.log']);
  await expect(page.locator('#app .ant-alert-error')).toHaveCount(0);
});

test('lists added paths', async ({ page }) => {
  const files = [await add(page, 'one.log'), await add(page, 'two.log')];
  const result = await (await page.request.get(url + '/list')).json();
  expect(result.success).toBe(true);
  const listed = result.obj.logs.map(log => log.path);
  expect([...listed].sort()).toEqual([...files].sort());
  await open(page);
  await expect(tabs(page)).toHaveText(listed.map(value => path.basename(value)));
  for (const value of files) await expect(tab(page, path.basename(value)).getByTitle(value, { exact: true })).toBeVisible();
  await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
  await expect(viewer(page).getByText(listed[0], { exact: true })).toBeVisible();
  await tabs(page).first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs(page).nth(1)).toBeFocused();
  await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'false');
  await expect(viewer(page).getByText(listed[1], { exact: true })).toBeVisible();
});

test('english labels and blank path shows noDir without saving', async ({ page }) => {
  await add(page);
  await newLog(page);
  const dialog = page.getByRole('dialog');
  await expect(page.locator('#app')).not.toContainText(/[\u4e00-\u9fff]/);
  await expect(dialog).toContainText('Adding log files');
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
  await expect(tabs(page)).toHaveCount(1);
  await expect(tab(page, 'test.log')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'test.log').getByTitle(filename, { exact: true })).toBeVisible();
});

test('edit keeps and updates path', async ({ page }) => {
  await add(page, 'one.log');
  await add(page, 'two.log');
  const after = file('after.log', 'after edit\n');
  await open(page);
  // The second tab: falling back to the first one after saving would show.
  await tabs(page).nth(1).click();
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  const [kept, edited] = await tabs(page).allTextContents();
  await page.getByTestId('tab-edit').click();
  await expect(page.locator('#log-path')).toHaveValue(dir + '/' + edited);
  await page.locator('#log-path').fill(after);
  await submit(page);
  await expect(tab(page, 'after.log')).toHaveAttribute('aria-selected', 'true');
  await expect(tabs(page)).toHaveCount(2);
  await expect(tab(page, kept)).toHaveAttribute('aria-selected', 'false');
  await expect(tab(page, 'after.log').getByTitle(after, { exact: true })).toBeVisible();
  await expect(viewer(page).getByText(after, { exact: true })).toBeVisible();
  await expect(viewer(page).getByTestId('raw-text')).toHaveText('after edit');
});

test('delete selects the next tab, then the previous, then shows the empty hint', async ({ page }) => {
  for (const name of ['one.log', 'two.log', 'three.log']) await add(page, name);
  await open(page);
  await expect(tabs(page)).toHaveCount(3);
  const [first, middle, last] = await tabs(page).allTextContents();
  await tab(page, middle).click();
  await expect(tab(page, middle)).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('tab-delete').click();
  await confirm(page);
  await expect(tabs(page)).toHaveText([first, last]);
  await expect(tab(page, last)).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('tab-delete').click();
  await confirm(page);
  await expect(tabs(page)).toHaveText([first]);
  await expect(tab(page, first)).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('tab-delete').click();
  await confirm(page);
  await expect(page.getByTestId('log-empty')).toBeVisible();
  await expect(page.getByTestId('log-tabs')).toHaveCount(0);
  await expect(page.locator('#app .ant-btn-primary')).toHaveCount(1);
  expect(await pageRecords(page, url)).toEqual([]);
});

test('download and tail work for path with spaces and symbols', async ({ page }) => {
  const filename = await add(page, 'e544 日誌 #&.log');
  const [{ id }] = await pageRecords(page, url);
  await open(page);
  await expect(tab(page, path.basename(filename)).getByTitle(filename, { exact: true })).toBeVisible();
  const pending = page.waitForEvent('download');
  await page.getByTestId('tab-download').click();
  const download = await pending;
  expect(new URL(download.url()).searchParams.get('id')).toBe(id);
  expect(download.suggestedFilename()).toBe(path.basename(filename));
  expect(fs.readFileSync(await download.path())).toEqual(fs.readFileSync(filename));
  await expect(viewer(page).getByRole('heading', { name: 'Log viewer' })).toBeVisible();
  await expect(viewer(page).getByText(filename, { exact: true })).toBeVisible();
  await expect(viewer(page).getByTestId('raw-text')).toHaveText('fixture');
});

test('embedded viewer scrolls inside the tab and freezes when scrolled up', async ({ page }) => {
  await add(page, 'short.log', 'only line\n');
  const long = await add(page, 'long.log', Array.from({ length: 300 }, (_, i) => `line-${i + 1}\n`).join(''));
  const region = page.getByRole('region', { name: 'Log content', exact: true });
  const lines = viewer(page).getByTestId('raw-text');
  const follow = button(page, 'Follow latest');
  const heights = () => region.evaluate(el => ({
    panel: el.closest('[role="tabpanel"]').getBoundingClientRect().height,
    region: el.getBoundingClientRect().height,
  }));
  const fromBottom = () => region.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
  await open(page);
  await tab(page, 'short.log').click();
  await expect(lines).toHaveText(['only line']);
  const oneLine = await heights();

  await tab(page, 'long.log').click();
  await expect(lines.last()).toHaveText('line-300');
  expect(await lines.count()).toBeGreaterThan(1);
  expect(await region.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await heights()).toEqual(oneLine);
  await expect.poll(fromBottom).toBeLessThanOrEqual(4);
  await expect(follow).toHaveAttribute('aria-pressed', 'true');

  fs.appendFileSync(long, 'while-following\n');
  await expect(lines.last()).toHaveText('while-following');
  await expect.poll(fromBottom).toBeLessThanOrEqual(4);
  await expect(lines.last()).toBeInViewport();
  expect(await heights()).toEqual(oneLine);

  // A real wheel: assigning scrollTop from a script fires its scroll event a frame later, and a poll landing in between
  // scrolls back to the bottom first. Reader input moves the content and fires the event in the same frame.
  await region.hover();
  await page.mouse.wheel(0, -300);
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  // The wheel has come to rest; 1px for rounding.
  await expect.poll(fromBottom).toBeGreaterThanOrEqual(299);
  // First row that reaches below the top edge, or below the sticky header when the viewer is wide enough for the table.
  const position = () => region.evaluate(el => {
    const edge = el.querySelector('thead')?.getBoundingClientRect().bottom ?? el.getBoundingClientRect().top;
    const row = [...el.querySelectorAll('[data-testid="raw-text"]')].find(item => item.getBoundingClientRect().bottom > edge);
    return { scrollTop: el.scrollTop, text: row.textContent, top: row.getBoundingClientRect().top };
  });
  const before = await position();
  expect(before.scrollTop).toBeGreaterThan(0);
  const containsNewLine = async res => res.url().endsWith('/log/tailData') && (await res.json()).obj?.lines.includes('while-scrolled-up');
  let response = page.waitForResponse(containsNewLine);
  fs.appendFileSync(long, 'while-scrolled-up\n');
  // The next poll starts only after the page has handled the previous response.
  for (let polls = 1; polls < 3; polls++) {
    await response;
    response = page.waitForResponse(containsNewLine);
  }
  await response;
  expect(await position()).toEqual(before);
  await expect(lines.last()).toHaveText('while-following');
  await expect(viewer(page).getByText('while-scrolled-up', { exact: true })).toHaveCount(0);
  await expect(follow).toHaveAttribute('aria-pressed', 'false');

  const wider = await page.evaluate(() => [document.documentElement, document.querySelector('.page-shell-body')]
    .filter(el => el.scrollWidth > el.clientWidth).map(el => el.className || el.tagName));
  expect(wider).toEqual([]);
});

test('download preserves a literal plus and a space', async ({ page }) => {
  const filename = await add(page, 'a+b c.log');
  await open(page);
  const pending = page.waitForEvent('download');
  await page.getByTestId('tab-download').click();
  expect((await pending).suggestedFilename()).toBe(path.basename(filename));
});

test('session expired redirects to login', async ({ page, context }) => {
  const inFlight = new Set();
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/adminPage/')) inFlight.add(request); });
  for (const ended of ['requestfinished', 'requestfailed']) page.on(ended, request => inFlight.delete(request));
  await add(page);
  await open(page);
  await expect(tabs(page)).toHaveCount(1);
  await expect(viewer(page).getByTestId('raw-text')).toHaveText('fixture');
  await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  // A poll left without an answer stops the polling, so only Edit can find out that the session is gone.
  const polling = '**/adminPage/log/tailData';
  let held = 0;
  await page.route(polling, () => { held++; });
  await expect.poll(() => held).toBe(1);
  // Every response sets the session cookie again, so all the others have to be in before the cookies go.
  await expect.poll(() => [...inFlight].map(request => new URL(request.url()).pathname)).toEqual(['/adminPage/log/tailData']);
  await context.clearCookies();
  const detail = page.waitForRequest(request => new URL(request.url()).pathname === url + '/detail');
  await page.getByTestId('tab-edit').click();
  await detail;
  await expect(page).toHaveURL(/adminPage\/login/);
  expect(held).toBe(1);
  // afterEach waits for every route to be answered, and this one never is.
  await page.unroute(polling);
  await login(page);
});
