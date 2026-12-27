const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, login, csrfPost, loginAs, apiPost, createLimitedAdmin } = require('./helpers');
const { fixturePass } = require('./test-env');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const url = '/adminPage/siteResource';
// 本 spec 建立的 www 目錄名稱都含這個標記，清理時只刪這些列
const MARK = 'e546-sr-';
const WWW_BASE = path.join(TEST_DATA_DIR, MARK + 'www').replace(/\\/g, '/');
const PW_PREFIX = 'e546-pw-';
const PW_EXTRA = ['alice'];
let messages;

const fixture = name => path.join(__dirname, 'fixtures', name);
const wwwDir = name => `${WWW_BASE}/${MARK}${name}`;

/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function label(key) {
  const text = messages[key];
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}
/** 舊頁「確定」按鈕文字（英文字典含 &nbsp;），兩個中文字時容許中間的空白 */
function okName() {
  const text = messages['commonStr.ok'].replaceAll('&nbsp;', '').trim();
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}
const button = (scope, key) => scope.getByRole('button', { name: label(key), exact: true });
const okButton = scope => scope.getByRole('button', { name: okName(), exact: true });
const footer = modal => modal.locator('.ant-modal-footer');
const tab = (page, key) => page.getByRole('tab', { name: messages[key], exact: true });
const activeTab = page => page.locator('#app .ant-tabs-tab-active');
const wwwPane = page => page.locator('#app .ant-tabs-tabpane-active .www-tab');
const pwdPane = page => page.locator('#app .ant-tabs-tabpane-active .password-tab');
const wwwRows = page => wwwPane(page).locator('tbody tr.ant-table-row');
const pwdRows = page => pwdPane(page).locator('tbody tr.ant-table-row');
const wwwRow = (page, dir) => wwwRows(page).filter({ has: page.locator('td .www-dir', { hasText: dir }) });
const pwdRow = (page, name) => pwdRows(page).filter({ has: page.locator(`td:text-is("${name}")`) });
const wwwModal = page => page.locator('.ant-modal-wrap:visible .ant-modal').filter({ has: page.locator('#www-dir') });
const pwdModal = page => page.locator('.ant-modal-wrap:visible .ant-modal').filter({ has: page.locator('#password-name') });
const confirmBox = page => page.locator('.ant-modal-confirm:visible');
const toast = (page, key) => page.locator('.ant-message-notice').filter({ hasText: messages[key] }).last();

async function open(page, suffix = '') {
  // 只差 hash 的 goto 不會重新載入頁面
  if (suffix.startsWith('#')) await page.goto('about:blank');
  await page.goto(url + suffix);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.siteResource']);
}

async function legacy(page) {
  await expect(page).toHaveURL(/legacy=1/);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('.layui-body .layui-tab')).toBeVisible();
}

async function json(res) {
  const body = await res.json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

async function pageData(page, query = '?curr=1&limit=100') {
  return json(await page.request.get(url + '/pageData' + query));
}

async function uploadFixture(page, name) {
  const buffer = fs.readFileSync(fixture(name));
  const res = await csrfPost(page, '/adminPage/main/upload', { multipart: { file: { name, mimeType: 'application/octet-stream', buffer } } });
  return json(res);
}

async function addOver(page, form) {
  return (await csrfPost(page, '/adminPage/www/addOver', { form: { id: '', ...form } })).json();
}

async function createWww(page, name, descr) {
  const dir = wwwDir(name);
  const dirTemp = await uploadFixture(page, 'e546-site.zip');
  const result = await addOver(page, { dir, dirTemp });
  expect(result.success, JSON.stringify(result)).toBe(true);
  const row = (await pageData(page)).www.find(item => item.dir === dir);
  expect(row).toBeTruthy();
  if (descr !== undefined) await json(await csrfPost(page, '/adminPage/www/editDescr', { form: { id: row.id, descr } }));
  return row;
}

async function createPassword(page, name, pass = fixturePass('e546-pass'), descr = 'e546') {
  await json(await csrfPost(page, '/adminPage/password/addOver', { form: { id: '', name, pass, descr } }));
  return (await pageData(page, '?curr=1&limit=1000')).authFiles.records.find(row => row.name === name);
}

async function cleanup(page) {
  const data = await pageData(page, '?curr=1&limit=1000');
  const www = data.www.filter(row => row.dir.includes('/' + MARK)).map(row => row.id);
  if (www.length) await json(await csrfPost(page, '/adminPage/www/del', { form: { id: www.join(',') } }));
  const pwd = data.authFiles.records.filter(row => row.name.startsWith(PW_PREFIX) || PW_EXTRA.includes(row.name)).map(row => row.id);
  if (pwd.length) await json(await csrfPost(page, '/adminPage/password/del', { form: { id: pwd.join(',') } }));
  // 恢復每頁筆數
  await page.request.get(url + '/pageData?curr=1&limit=10');
  fs.rmSync(WWW_BASE, { recursive: true, force: true });
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (name.startsWith(MARK) || name === 'e546-other.zip') fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
  }
}

async function openWwwAdd(page) {
  await button(wwwPane(page), 'wwwStr.add').click();
  await expect(wwwModal(page).locator('.ant-modal-title')).toHaveText(messages['wwwStr.add']);
}

async function pickZip(page, name) {
  await wwwModal(page).locator('input[type=file]').setInputFiles(fixture(name));
}

async function submit(modal) {
  await button(footer(modal), 'commonStr.submit').click();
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
  await expect(page.locator('script[src*="/js/spa/siteResource.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-tab')).toHaveCount(0);
  await expect(page.locator('#app h1')).toHaveCount(1);
  await expect(page.locator('#app .spa-breadcrumb .ant-breadcrumb-link')).toHaveText([messages['commonStr.home'], messages['menuStr.siteResource']]);
  await expect(page.locator('#app .ant-tabs-tab')).toHaveText([messages['menuStr.www'], messages['menuStr.password']]);
  await expect(activeTab(page)).toHaveText(messages['menuStr.www']);
});

test('legacy=1 shows old page', async ({ page }) => {
  await page.goto(url + '?legacy=1');
  await legacy(page);
});

for (const [name, pattern, response, textOf] of [
  ['bundle 404', '**/js/spa/siteResource.js*', { status: 404, body: '' }, dictionaryText],
  ['bundle runtime error', '**/js/spa/siteResource.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }, dictionaryText],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }, builtInText],
]) {
  test('shows load failure on ' + name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(pattern, route => route.fulfill(response));
    await expectStaysOnLoadFailure(page, url, text, '.layui-body .layui-tab');
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/siteResource/pageData*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await open(page);
  await expect(page.locator('#app .ant-alert-error')).toContainText(messages['spaStr.loadFailed']);
  await expect(page.locator('#app .ant-tabs')).toHaveCount(0);
  await page.unroute(pattern);
  await button(page, 'spaStr.reload').click();
  await expect(page.locator('#app .ant-alert-error')).toHaveCount(0);
  await expect(page.locator('#app .ant-tabs')).toBeVisible();
});

test('session expired redirects to login', async ({ page, context }) => {
  const row = await createWww(page, 'session');
  await open(page);
  await expect(wwwRow(page, row.dir)).toBeVisible();
  await page.waitForLoadState('networkidle');
  await context.clearCookies();
  await button(wwwRow(page, row.dir), 'wwwStr.editOrUpdate').click();
  await expect(page).toHaveURL(/adminPage\/login/);
  // afterEach 的清理要用登入中的 session
  await login(page);
});

test('english labels', async ({ page }) => {
  try {
    await json(await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } }));
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
    await open(page);
    await expect(page.locator('#app h1')).toHaveText('Site Resources');
    await expect(page.locator('#app .ant-tabs-tab')).toHaveText(['Static web page', 'Password files']);
    await expect(button(wwwPane(page), 'wwwStr.add')).toBeVisible();
    expect(await page.locator('#app').textContent()).not.toMatch(/[一-鿿]/);
    await openWwwAdd(page);
    await expect(wwwModal(page)).toContainText(messages['wwwStr.tips']);
    await expect(wwwModal(page)).not.toContainText(/[一-鿿]/);
    await submit(wwwModal(page));
    await expect(toast(page, 'wwwStr.noFill')).toBeVisible();
    await button(footer(wwwModal(page)), 'commonStr.close').click();
    await tab(page, 'menuStr.password').click();
    await expect(button(pwdPane(page), 'commonStr.add')).toBeVisible();
    expect(await page.locator('#app').textContent()).not.toMatch(/[一-鿿]/);
    await button(pwdPane(page), 'commonStr.add').click();
    await expect(pwdModal(page)).not.toContainText(/[一-鿿]/);
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});

test('restricted admin can read pageData', async () => {
  const root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  const user = { name: 'e546-sr-limited', pass: fixturePass('e546-limited-pass') };
  let id;
  let api;
  try {
    id = await createLimitedAdmin(root, user);
    api = await loginAs(user.name, user.pass);
    expect(api).not.toBeNull();
    // GET 不帶 CSRF header
    const data = await (await api.get(url + '/pageData')).json();
    expect(data.success).toBe(true);
    expect(Array.isArray(data.obj.www)).toBe(true);
    expect(typeof data.obj.authFiles.count).toBe('number');
  } finally {
    await api?.dispose();
    if (id) await apiPost(root, '/adminPage/admin/del', { form: { id } });
    await root.dispose();
  }
});

test('tabs stay after paging and deleting and survive reload', async ({ page }) => {
  for (let i = 1; i <= 12; i++) await createPassword(page, PW_PREFIX + String(i).padStart(2, '0'));
  await page.request.get(url + '/pageData?curr=1&limit=10');
  await open(page);
  await tab(page, 'menuStr.password').click();
  await expect(activeTab(page)).toHaveText(messages['menuStr.password']);
  await expect(page).toHaveURL(/#password$/);
  await expect(pwdRows(page)).toHaveCount(10);
  await pwdPane(page).locator('.ant-pagination-item-2').click();
  await expect(pwdRows(page)).toHaveCount(2);
  await button(pwdRows(page).first(), 'commonStr.del').click();
  await button(confirmBox(page), 'commonStr.submit').click();
  await expect(pwdRows(page)).toHaveCount(1);
  await expect(activeTab(page)).toHaveText(messages['menuStr.password']);
  await page.reload();
  await expect(activeTab(page)).toHaveText(messages['menuStr.password']);
  await expect(pwdRows(page).first()).toBeVisible();
  // 不存在的分頁籤 hash 回到 www
  await open(page, '#foo');
  await expect(activeTab(page)).toHaveText(messages['menuStr.www']);
});

test('www list sorted with literal text', async ({ page }) => {
  await createWww(page, 'sort-c');
  await createWww(page, "sort-b'q", '<b>x</b>');
  await createWww(page, 'sort-a');
  await open(page);
  const dirs = await wwwRows(page).locator('td .www-dir').allTextContents();
  expect(dirs.map(dir => dir.trim()).filter(dir => dir.includes(MARK + 'sort-')))
    .toEqual([wwwDir('sort-a'), wwwDir("sort-b'q"), wwwDir('sort-c')]);
  await expect(wwwRow(page, wwwDir("sort-b'q")).locator('.www-descr')).toHaveText('<b>x</b>');
  await expect(page.locator('#app b')).toHaveCount(0);

  // 空清單只攔截回應，不刪其他 spec 的資料列
  await page.route('**/adminPage/siteResource/pageData*', async route => {
    const res = await route.fetch();
    const body = await res.json();
    body.obj.www = [];
    await route.fulfill({ response: res, json: body });
  });
  await open(page);
  await expect(wwwPane(page).locator('.ant-table-placeholder')).toContainText(messages['commonStr.noData']);
});

test('www add with dir picker and zip', async ({ page }) => {
  const picked = MARK + 'pick-' + Date.now();
  fs.mkdirSync(path.join(os.tmpdir(), picked));
  const tmpSegments = os.tmpdir().split('/').filter(Boolean);
  await open(page);
  await openWwwAdd(page);
  await expect(wwwModal(page).locator('#www-dir')).toHaveValue('');
  await expect(wwwModal(page).locator('.www-file-name')).toHaveText('');
  await wwwModal(page).getByRole('button', { name: messages['commonStr.selectFile'] }).click();
  const picker = page.getByRole('dialog', { name: messages['commonStr.selectFile'] });
  await expect(button(picker, 'commonStr.addDir')).toBeVisible();
  for (const segment of tmpSegments) {
    const node = picker.locator('.ant-tree-treenode').filter({ has: page.getByText(segment, { exact: true }) });
    await node.locator('.ant-tree-switcher').click();
  }
  await picker.getByText(picked, { exact: true }).click();
  await okButton(picker).click();
  await expect(picker).toBeHidden();
  const dir = `/${[...tmpSegments, picked].join('/')}/`;
  await expect(wwwModal(page).locator('#www-dir')).toHaveValue(dir);
  await pickZip(page, 'e546-site.zip');
  await expect(wwwModal(page).locator('.www-file-name')).toHaveText('e546-site.zip');
  await submit(wwwModal(page));
  await expect(wwwModal(page)).toHaveCount(0);
  await expect(wwwRow(page, dir)).toHaveCount(1);
  expect(fs.existsSync(path.join(os.tmpdir(), picked, 'index.html'))).toBe(true);
});

test('www validations', async ({ page }) => {
  const existing = await createWww(page, 'valid-existing');
  await open(page);
  await openWwwAdd(page);
  const modal = wwwModal(page);
  await submit(modal);
  await expect(toast(page, 'wwwStr.noFill')).toBeVisible();
  await modal.locator('#www-dir').fill(wwwDir('valid-new'));
  await submit(modal);
  await expect(toast(page, 'wwwStr.noUpload')).toBeVisible();
  await pickZip(page, 'e546-not-zip.txt');
  await expect(toast(page, 'wwwStr.onlyZip')).toBeVisible();
  await expect(modal.locator('.www-file-name')).toHaveText('');

  await modal.locator('#www-dir').fill(existing.dir);
  await pickZip(page, 'e546-site.zip');
  await expect(modal.locator('.www-file-name')).toHaveText('e546-site.zip');
  await submit(modal);
  await expect(toast(page, 'wwwStr.sameDir')).toBeVisible();

  const unsafeDir = wwwDir('valid-unsafe');
  await modal.locator('#www-dir').fill(unsafeDir);
  await pickZip(page, 'e546-unsafe.zip');
  await expect(modal.locator('.www-file-name')).toHaveText('e546-unsafe.zip');
  await submit(modal);
  await expect(toast(page, 'wwwStr.zipNotSafe')).toBeVisible();
  expect(fs.existsSync(path.join(WWW_BASE, 'evil.txt'))).toBe(false);
  expect(fs.existsSync(path.join(unsafeDir, 'evil.txt'))).toBe(false);

  await modal.locator('#www-dir').fill(wwwDir('valid-broken'));
  await pickZip(page, 'e546-broken.zip');
  await expect(modal.locator('.www-file-name')).toHaveText('e546-broken.zip');
  await submit(modal);
  await expect(toast(page, 'wwwStr.zipError')).toBeVisible();
  await expect(modal).toBeVisible();
  const dirs = (await pageData(page)).www.map(row => row.dir);
  expect(dirs).not.toContain(unsafeDir);
  expect(dirs).not.toContain(wwwDir('valid-broken'));
});

test('edit or update clears previous upload', async ({ page }) => {
  const first = await createWww(page, 'edit-a');
  const second = await createWww(page, 'edit-b');
  fs.writeFileSync(path.join(second.dir, 'keep.txt'), 'keep');
  const before = fs.readdirSync(second.dir).sort();
  await open(page);
  await openWwwAdd(page);
  await wwwModal(page).locator('#www-dir').fill(first.dir);
  await pickZip(page, 'e546-site.zip');
  await expect(wwwModal(page).locator('.www-file-name')).toHaveText('e546-site.zip');
  await submit(wwwModal(page));
  await expect(toast(page, 'wwwStr.sameDir')).toBeVisible();
  await button(footer(wwwModal(page)), 'commonStr.close').click();
  await expect(wwwModal(page)).toHaveCount(0);

  await button(wwwRow(page, second.dir), 'wwwStr.editOrUpdate').click();
  await expect(wwwModal(page).locator('.ant-modal-title')).toHaveText(messages['wwwStr.editOrUpdate']);
  await expect(wwwModal(page).locator('#www-dir')).toHaveValue(second.dir);
  await expect(wwwModal(page).locator('.www-file-name')).toHaveText('');
  await submit(wwwModal(page));
  await expect(toast(page, 'wwwStr.noUpload')).toBeVisible();
  expect(fs.readdirSync(second.dir).sort()).toEqual(before);
});

test('addOver rejects server path not issued', async ({ page }) => {
  const other = path.join(os.tmpdir(), 'e546-other.zip');
  fs.copyFileSync(fixture('e546-site.zip'), other);
  const dir = wwwDir('not-issued');
  const result = await addOver(page, { dir, dirTemp: other.replace(/\\/g, '/') });
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['wwwStr.uploadExpired']);
  expect(fs.existsSync(path.join(dir, 'index.html'))).toBe(false);
  expect(fs.existsSync(other)).toBe(true);
});

test('same ticket rejected after success', async ({ page }) => {
  const dirTemp = await uploadFixture(page, 'e546-site.zip');
  const ok = await addOver(page, { dir: wwwDir('ticket-1'), dirTemp });
  expect(ok.success, JSON.stringify(ok)).toBe(true);
  const again = await addOver(page, { dir: wwwDir('ticket-2'), dirTemp });
  expect(again.success).toBe(false);
  expect(again.msg).toBe(messages['wwwStr.uploadExpired']);
  expect(fs.existsSync(path.join(wwwDir('ticket-2'), 'index.html'))).toBe(false);
});

test('same ticket accepted after sameDir fix', async ({ page }) => {
  const existing = await createWww(page, 'fix-existing');
  const dirTemp = await uploadFixture(page, 'e546-site.zip');
  const same = await addOver(page, { dir: existing.dir, dirTemp });
  expect(same.success).toBe(false);
  expect(same.msg).toBe(messages['wwwStr.sameDir']);
  const fixed = await addOver(page, { dir: wwwDir('fix-new'), dirTemp });
  expect(fixed.success, JSON.stringify(fixed)).toBe(true);
  expect(fs.existsSync(path.join(wwwDir('fix-new'), 'index.html'))).toBe(true);
});

test('legacy page upload still works', async ({ page }) => {
  const dir = wwwDir('legacy');
  await page.goto(url + '?legacy=1');
  await legacy(page);
  await page.locator('.layui-tab-item.layui-show button', { hasText: messages['wwwStr.add'] }).click();
  const win = page.locator('#wwwWindowDiv');
  await expect(win).toBeVisible();
  await win.locator('#wwwDir').fill(dir);
  await win.locator('input[type=file]').setInputFiles(fixture('e546-site.zip'));
  await expect(win.locator('#wwwFileName')).toHaveText('e546-site.zip');
  await Promise.all([
    page.waitForEvent('load'),
    win.locator('button', { hasText: messages['commonStr.submit'] }).click(),
  ]);
  expect(fs.existsSync(path.join(dir, 'index.html'))).toBe(true);
  expect((await pageData(page)).www.map(row => row.dir)).toContain(dir);
});

test('copy path in http', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const row = await createWww(page, "copy-it's");
  await open(page);
  const copy = button(wwwRow(page, row.dir), 'commonStr.copy');
  await expect(copy).toHaveJSProperty('tagName', 'BUTTON');
  await expect(copy).toHaveAttribute('type', 'button');
  await copy.click();
  await expect(toast(page, 'wwwStr.cpoySuccess')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(row.dir);
});

test('www description edit multiline', async ({ page }) => {
  const row = await createWww(page, 'descr');
  await open(page);
  await button(wwwRow(page, row.dir), 'commonStr.edit').click();
  const dialog = page.getByRole('dialog', { name: messages['commonStr.descr'] });
  await expect(okButton(footer(dialog))).toBeVisible();
  await expect(button(footer(dialog), 'commonStr.close')).toBeVisible();
  await dialog.locator('textarea').fill('line one\nline two');
  await okButton(footer(dialog)).click();
  await expect(dialog).toBeHidden();
  const descr = wwwRow(page, row.dir).locator('.www-descr');
  await expect(descr).toHaveText('line one\nline two');
  expect(await descr.evaluate(el => el.innerText)).toBe('line one\nline two');
  await expect(activeTab(page)).toHaveText(messages['menuStr.www']);
  expect((await pageData(page)).www.find(item => item.id === row.id).descr).toBe('line one\nline two');
});

test('www clean confirms and empties dir', async ({ page }) => {
  const row = await createWww(page, 'clean');
  await open(page);
  await button(wwwRow(page, row.dir), 'wwwStr.clean').click();
  await expect(confirmBox(page)).toContainText(messages['wwwStr.clean']);
  await button(confirmBox(page), 'commonStr.close').click();
  await expect(confirmBox(page)).toHaveCount(0);
  expect(fs.existsSync(path.join(row.dir, 'index.html'))).toBe(true);
  await button(wwwRow(page, row.dir), 'wwwStr.clean').click();
  await button(confirmBox(page), 'commonStr.submit').click();
  await expect(toast(page, 'wwwStr.cleanSuccess')).toBeVisible();
  expect(fs.readdirSync(row.dir)).toEqual([]);
  await expect(wwwRow(page, row.dir)).toHaveCount(1);
});

test('www delete keeps files', async ({ page }) => {
  const a = await createWww(page, 'del-a');
  const b = await createWww(page, 'del-b');
  const c = await createWww(page, 'del-c');
  await open(page);
  await button(wwwPane(page), 'commonStr.delAll').click();
  await expect(toast(page, 'commonStr.unselected')).toBeVisible();
  await expect(confirmBox(page)).toHaveCount(0);

  await wwwPane(page).locator('thead input[type=checkbox]').check();
  const boxes = wwwRows(page).locator('input[type=checkbox]');
  const total = await boxes.count();
  for (let i = 0; i < total; i++) await expect(boxes.nth(i)).toBeChecked();
  await wwwPane(page).locator('thead input[type=checkbox]').uncheck();

  await wwwRow(page, a.dir).locator('input[type=checkbox]').check();
  await wwwRow(page, b.dir).locator('input[type=checkbox]').check();
  await button(wwwPane(page), 'commonStr.delAll').click();
  await button(confirmBox(page), 'commonStr.submit').click();
  await expect(wwwRow(page, a.dir)).toHaveCount(0);
  await expect(wwwRow(page, b.dir)).toHaveCount(0);
  await expect(wwwRow(page, c.dir)).toHaveCount(1);
  expect(fs.existsSync(path.join(a.dir, 'index.html'))).toBe(true);
  expect(fs.existsSync(path.join(b.dir, 'index.html'))).toBe(true);

  await button(wwwRow(page, c.dir), 'commonStr.del').click();
  await button(confirmBox(page), 'commonStr.submit').click();
  await expect(wwwRow(page, c.dir)).toHaveCount(0);
  expect(fs.existsSync(path.join(c.dir, 'index.html'))).toBe(true);
});

test('password paging', async ({ page }) => {
  for (let i = 1; i <= 12; i++) await createPassword(page, PW_PREFIX + 'page-' + String(i).padStart(2, '0'));
  await page.request.get(url + '/pageData?curr=1&limit=10');
  await open(page, '#password');
  await expect(activeTab(page)).toHaveText(messages['menuStr.password']);
  await expect(pwdRows(page)).toHaveCount(10);
  await expect(pwdPane(page).locator('.ant-pagination-total-text')).toHaveText(messages['pageStr.countTextStart'] + 12 + messages['pageStr.countTextEnd']);
  await pwdPane(page).locator('.ant-pagination-item-2').click();
  await expect(pwdRows(page)).toHaveCount(2);

  await page.route('**/adminPage/siteResource/pageData*', async route => {
    const res = await route.fetch();
    const body = await res.json();
    body.obj.authFiles.records = [];
    body.obj.authFiles.count = 0;
    await route.fulfill({ response: res, json: body });
  });
  await open(page, '#password');
  await expect(pwdPane(page).locator('.ant-table-placeholder')).toContainText(messages['commonStr.noData']);
});

test('password add edit validations', async ({ page }) => {
  await open(page, '#password');
  await button(pwdPane(page), 'commonStr.add').click();
  const modal = pwdModal(page);
  await expect(modal.locator('.ant-modal-title')).toHaveText(messages['commonStr.add']);
  await expect(modal.locator('#password-pass')).toHaveAttribute('type', 'password');
  await expect(modal.locator('#password-pass')).toHaveAttribute('autocomplete', 'new-password');
  await submit(modal);
  await expect(toast(page, 'passwordStr.notFill')).toBeVisible();
  await modal.locator('#password-name').fill('e546-pw-a/b');
  await modal.locator('#password-pass').fill('pw1');
  await submit(modal);
  await expect(toast(page, 'confStr.error2')).toBeVisible();
  await modal.locator('#password-name').fill('alice');
  await modal.locator('#password-descr').fill('first');
  await submit(modal);
  await expect(modal).toHaveCount(0);
  await expect(pwdRow(page, 'alice')).toHaveCount(1);
  await expect(activeTab(page)).toHaveText(messages['menuStr.password']);
  const created = (await pageData(page, '?curr=1&limit=1000')).authFiles.records.find(row => row.name === 'alice');
  expect(created.path.replace(/\\/g, '/')).toBe(TEST_DATA_DIR + '/password/alice');
  expect(fs.existsSync(created.path)).toBe(true);
  await expect(pwdRow(page, 'alice')).toContainText(created.path);

  await button(pwdPane(page), 'commonStr.add').click();
  await pwdModal(page).locator('#password-name').fill('alice');
  await pwdModal(page).locator('#password-pass').fill('pw2');
  await submit(pwdModal(page));
  await expect(toast(page, 'adminStr.nameRepetition')).toBeVisible();
  await button(footer(pwdModal(page)), 'commonStr.close').click();

  await button(pwdRow(page, 'alice'), 'commonStr.edit').click();
  await expect(pwdModal(page).locator('.ant-modal-title')).toHaveText(messages['commonStr.edit']);
  await expect(pwdModal(page).locator('#password-name')).toHaveValue('alice');
  await expect(pwdModal(page).locator('#password-pass')).toHaveValue('pw1');
  await expect(pwdModal(page).locator('#password-descr')).toHaveValue('first');
  await pwdModal(page).locator('#password-descr').fill('second');
  await submit(pwdModal(page));
  await expect(pwdModal(page)).toHaveCount(0);
  await expect(pwdRow(page, 'alice')).toContainText('second');
  expect(fs.existsSync(created.path)).toBe(true);
});

test('password delete and batch delete remove files', async ({ page }) => {
  const a = await createPassword(page, PW_PREFIX + 'del-a');
  const b = await createPassword(page, PW_PREFIX + 'del-b');
  const c = await createPassword(page, PW_PREFIX + 'del-c');
  for (const row of [a, b, c]) expect(fs.existsSync(row.path)).toBe(true);
  await open(page, '#password');
  await button(pwdPane(page), 'commonStr.delAll').click();
  await expect(toast(page, 'commonStr.unselected')).toBeVisible();

  await button(pwdRow(page, a.name), 'commonStr.del').click();
  await button(confirmBox(page), 'commonStr.submit').click();
  await expect(pwdRow(page, a.name)).toHaveCount(0);
  expect(fs.existsSync(a.path)).toBe(false);

  await pwdRow(page, b.name).locator('input[type=checkbox]').check();
  await pwdRow(page, c.name).locator('input[type=checkbox]').check();
  await button(pwdPane(page), 'commonStr.delAll').click();
  await button(confirmBox(page), 'commonStr.submit').click();
  await expect(pwdRow(page, b.name)).toHaveCount(0);
  await expect(pwdRow(page, c.name)).toHaveCount(0);
  expect(fs.existsSync(b.path)).toBe(false);
  expect(fs.existsSync(c.path)).toBe(false);
  await expect(activeTab(page)).toHaveText(messages['menuStr.password']);
});

test('orphan legacy pages still open', async ({ page }) => {
  for (const orphan of ['/adminPage/www', '/adminPage/password']) {
    const res = await page.goto(orphan);
    expect(res.status()).toBe(200);
  }
});
