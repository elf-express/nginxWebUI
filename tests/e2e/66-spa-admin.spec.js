const fs = require('fs');
const { createHmac } = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const {
  TEST_ADMIN, TEST_PASS, login, csrfPost, loginAs, apiPost, createLimitedAdmin, newSessionAs,
  adminIdByName, pageRecords, projectVersion, TEST_CAPTCHA,
} = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');
const { enableTotp } = require('./fixtures/e1007-totp');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

// E-613: keep failure screenshots, but mask the TOTP key and QR code (Eddie, 2026-12-17)
const SECRET_MASKS = ['.totp-qr', '.totp-secret', '#qrImg', '#qrKey', '[data-e613-mask]'];
test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  try {
    // let dialog open animations finish so the recorded boxes match the screenshot
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) if (/[A-Z2-7]{32}/.test(n.nodeValue) && n.parentElement) n.parentElement.setAttribute('data-e613-mask', '');
    });
    const mask = SECRET_MASKS.map((s) => page.locator(s));
    const boxes = [];
    for (const sel of SECRET_MASKS) for (const el of await page.locator(sel).all()) { const b = await el.boundingBox(); if (b) boxes.push({ sel, ...b }); }
    const png = testInfo.outputPath('e613-masked-failure.png');
    const json = testInfo.outputPath('e613-mask-boxes.json');
    await page.screenshot({ path: png, mask, maskColor: '#FF00FF', scale: 'css', animations: 'disabled' });
    fs.writeFileSync(json, JSON.stringify(boxes));
    await testInfo.attach('e613-masked-failure', { path: png, contentType: 'image/png' });
    await testInfo.attach('e613-mask-boxes', { path: json, contentType: 'application/json' });
  } catch (e) {
    await testInfo.attach('e613-masked-failure-error', { body: String(e && e.name), contentType: 'text/plain' });
  }
});

const url = '/adminPage/admin';
const preview = page => page.locator('#logoPreview');
const ai = page => page.locator('#aiSettingBox');
const fileInput = page => page.locator('#app input[type=file]');
const aiError = page => page.locator('.ant-modal-confirm-content');
const fixture = name => path.join(__dirname, 'fixtures', name);

let messages;

function button(scope, key) {
  const label = messages[key];
  const name = /^\p{Script=Han}{2}$/u.test(label) ? new RegExp(label.split('').join('\\s*')) : label;
  return scope.getByRole('button', { name, exact: true });
}

async function open(page) {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.admin']);
}

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});

test('loads Vue version by default', async ({ page }) => {
  await open(page);
  await expect(page.locator('script[src*="/js/spa/admin.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-table')).toHaveCount(0);
});

for (const [name, pattern, response, textOf] of [
  ['bundle 404', '**/js/spa/admin.js*', { status: 404, body: '' }, dictionaryText],
  ['bundle runtime error', '**/js/spa/admin.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }, dictionaryText],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }, builtInText],
]) {
  test('shows load failure on ' + name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(pattern, route => route.fulfill(response));
    await expectStaysOnLoadFailure(page, url, text, '.layui-body .layui-table, .page-shell-body .layui-table');
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/admin/pageData*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await open(page);
  await expect(page.locator('#app .ant-alert-error')).toBeVisible();
  await expect(preview(page)).toHaveCount(0);
  await page.unroute(pattern);
  await button(page, 'spaStr.reload').click();
  await expect(page.locator('#app .ant-alert-error')).toHaveCount(0);
  await expect(preview(page)).toBeVisible();
});

test('restricted admin cannot open admin page', async ({ browser }) => {
  const root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  const name = 'e559-restricted-page';
  const pass = fixturePass('e559-limited-pass');
  let id;
  let context;
  try {
    id = await createLimitedAdmin(root, { name, pass });
    context = await newSessionAs(browser, name, pass);
    const page = await context.newPage();
    const response = await page.goto(url);
    expect(await response.json()).toMatchObject({ status: '401' });
    await expect(page.locator('#app')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(TEST_ADMIN);
    await expect(page.locator('body')).not.toContainText(name);
    const data = await (await context.request.get(url + '/pageData')).json();
    expect(data).toMatchObject({ status: '401' });
    expect(data).not.toHaveProperty('obj');
  } finally {
    try {
      await context?.close();
      if (id) expect((await (await apiPost(root, url + '/del', { form: { id } })).json()).success).toBe(true);
    } finally {
      await root.dispose();
    }
  }
});

test('session expired redirects to login', async ({ page, context }) => {
  await open(page);
  await expect(button(ai(page), 'aiStr.test')).toBeEnabled();
  await page.waitForLoadState('networkidle');
  await context.clearCookies();
  await button(ai(page), 'aiStr.test').click();
  await expect(page).toHaveURL(/\/adminPage\/login\/?$/);
});

test('offline remote session can load and save local admin settings', async ({ page }) => {
  const original = await getAiSetting(page);
  const remote = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/adminPage/remote/version')) return res.end(JSON.stringify({ version: projectVersion(), nginx: 0 }));
    res.end(JSON.stringify({ success: true, obj: { system: 'Linux', creditKey: 'test-only' } }));
  });
  await new Promise((resolve, reject) => remote.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = remote.address().port;
  const descr = 'admin-offline-' + port;
  const change = async id => {
    expect((await (await csrfPost(page, '/adminPage/remote/change', { form: { id } })).json()).success).toBe(true);
  };
  let id;
  try {
    const form = { protocol: 'http', ip: '127.0.0.1', port, descr, name: 'stub', pass: fixturePass('stub'), code: '1234', monitor: '0' };
    expect((await (await csrfPost(page, '/adminPage/remote/addOver', { form })).json()).success).toBe(true);
    const rows = (await (await page.request.get('/adminPage/remote/allTable')).json()).data;
    id = rows.find(row => row.descr === descr).id;
    await page.goto('about:blank');
    await change(id);
    await new Promise(resolve => remote.close(resolve));
    const info = await page.request.get('/adminPage/monitor/nginxInfo', { maxRedirects: 0 });
    expect(info.headers().location).toContain('/adminPage/login/noServer');

    await open(page);
    await expect(page.locator('.shell-header').getByRole('alert')).toHaveText(Array(2).fill(new RegExp(messages['shellStr.loadError'])));
    await expect(page).toHaveURL(/\/adminPage\/admin$/);
    await expect(preview(page)).toBeVisible();
    const timeout = page.locator('#aiTimeout');
    await expect(timeout).toHaveValue(String(original.timeoutSeconds));
    const updated = original.timeoutSeconds === 41 ? 42 : 41;
    await timeout.fill(String(updated));
    await button(ai(page), 'aiStr.save').click();
    await expect(page.locator('.ant-message-success')).toContainText(messages['aiStr.saved']);
    await change('local');
    expect((await getAiSetting(page)).timeoutSeconds).toBe(updated);
  } finally {
    if (remote.listening) await new Promise(resolve => remote.close(resolve));
    if (id) {
      await change('local');
      expect((await (await csrfPost(page, '/adminPage/remote/del', { form: { id } })).json()).success).toBe(true);
    }
    const form = { baseUrl: original.baseUrl, model: original.model, timeoutSeconds: String(original.timeoutSeconds) };
    expect((await (await csrfPost(page, url + '/updateAiSetting', { form })).json()).success).toBe(true);
  }
});

function nextReload(page) {
  return page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
}

async function uploadLogo(page) {
  await fileInput(page).setInputFiles(fixture('e559-logo.png'));
  await expect(page.locator('#app')).toContainText('e559-logo.png');
  const reloaded = nextReload(page);
  await button(page.locator('#app'), 'commonStr.upload').click();
  await expect(page.locator('.ant-message-success')).toContainText(messages['commonStr.success']);
  await reloaded;
}

test.describe('brand logo', () => {
  test.afterEach(async ({ page }) => {
    expect((await (await csrfPost(page, url + '/resetLogo')).json()).success).toBe(true);
  });

  test('logo upload, preview and shell header', async ({ page }) => {
    await open(page);
    await uploadLogo(page);
    const image = preview(page).locator('img');
    await expect(image).toHaveAttribute('src', /\/adminPage\/admin\/logo\?v=\d+/);
    await expect(image).toHaveJSProperty('naturalWidth', 200);
    await expect(page.locator('.shell-brand img')).toBeVisible();
  });

  test('logo too large is rejected before upload', async ({ page }) => {
    let requests = 0;
    page.on('request', request => { if (request.url().endsWith(url + '/uploadLogo')) requests++; });
    await open(page);
    await fileInput(page).setInputFiles(fixture('e559-logo-big.png'));
    await button(page.locator('#app'), 'commonStr.upload').click();
    await expect(page.locator('.ant-message-warning')).toContainText(messages['adminStr.brandLogoTooLarge']);
    expect(requests).toBe(0);
  });

  test('logo upload without file warns', async ({ page }) => {
    await open(page);
    await button(page.locator('#app'), 'commonStr.upload').click();
    await expect(page.locator('.ant-message-warning')).toContainText(messages['adminStr.brandLogoSelectFirst']);
  });

  test('logo reset shows projectName', async ({ page }) => {
    const { obj: { projectName } } = await (await page.request.get(url + '/pageData')).json();
    await open(page);
    await uploadLogo(page);
    await expect(preview(page).locator('img')).toBeVisible();
    await button(page.locator('#app'), 'adminStr.brandLogoReset').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(messages['commonStr.confirmDel']);
    const reloaded = nextReload(page);
    await button(dialog, 'commonStr.submit').click();
    await expect(page.locator('.ant-message-success')).toContainText(messages['commonStr.success']);
    await reloaded;
    await expect(preview(page)).toHaveText(projectName);
    await expect(page.locator('.shell-brand img')).toHaveCount(0);
  });
});

async function getAiSetting(page) {
  const result = await (await csrfPost(page, url + '/getAiSetting')).json();
  expect(result.success).toBe(true);
  return result.obj;
}

test('ai timeout out of range is rejected and blank falls back to default', async ({ page }) => {
  const original = await getAiSetting(page);
  const form = { baseUrl: original.baseUrl, model: original.model, apiKey: '', timeoutSeconds: '45', clearApiKey: 'false' };
  const update = async () => {
    expect((await (await csrfPost(page, url + '/updateAiSetting', { form })).json()).success).toBe(true);
  };
  try {
    await update();
    await open(page);
    const timeout = page.locator('#aiTimeout');
    await expect(timeout).toHaveValue('45');
    for (const value of ['5', '601']) {
      await timeout.fill(value);
      await button(ai(page), 'aiStr.save').click();
      await expect(aiError(page)).toHaveText(messages['aiStr.invalidTimeout']);
      expect((await getAiSetting(page)).timeoutSeconds).toBe(45);
      await page.getByRole('dialog').getByRole('button').click();
      await expect(aiError(page)).toHaveCount(0);
    }
    await timeout.clear();
    await button(ai(page), 'aiStr.save').click();
    await expect(page.locator('.ant-message-success')).toContainText(messages['aiStr.saved']);
    await expect(timeout).toHaveValue('120');
    await page.reload();
    await expect(timeout).toHaveValue('120');
  } finally {
    form.timeoutSeconds = String(original.timeoutSeconds);
    await update();
  }
});

function totpNow(base32Key, step = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...base32Key.toUpperCase().replace(/=+$/, '')]
    .map(char => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + step));
  const hash = createHmac('sha1', key).update(counter).digest();
  const offset = hash[hash.length - 1] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

/** 前後幾個時間窗都不會對的驗證碼 */
function wrongCode(key) {
  const nearby = [-3, -2, -1, 0, 1, 2, 3].map(step => totpNow(key, step));
  return ['111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888']
    .find(code => !nearby.includes(code));
}

test.describe('administrator accounts', () => {
  const panel = page => page.locator('#account-panel');
  const accountRow = (page, name) => panel(page).getByRole('row').filter({
    has: page.getByRole('cell', { name, exact: true }),
  });
  const modal = page => page.getByRole('dialog');
  const notice = (page, type) => page.locator('.ant-message-' + type);
  const accountNames = new Set();
  const groups = new Set();
  const pass = fixturePass('e559-initial-pass');
  let root;

  test.beforeAll(async () => { root = await loginAs(TEST_ADMIN, TEST_PASS); });

  async function post(endpoint, form) {
    const result = await (await apiPost(root, endpoint, { form })).json();
    expect(result.success, result.msg).toBe(true);
    return result.obj;
  }

  async function cleanupAccounts() {
    if (!accountNames.size) return;
    const ids = (await pageRecords(root, url, 1000))
      .filter(({ name }) => accountNames.has(name)).map(({ id }) => id);
    if (ids.length) await post(url + '/del', { id: ids.join(',') });
    accountNames.clear();
  }

  test.afterEach(cleanupAccounts);

  test.afterAll(async () => {
    if (!root) return;
    try {
      await cleanupAccounts();
      for (const id of [...groups].reverse()) await post('/adminPage/remote/delGroup', { id });
    } finally {
      await root.dispose();
    }
  });

  async function create(name, { auth = false } = {}) {
    accountNames.add(name);
    const id = await createLimitedAdmin(root, { name, pass });
    const key = auth ? await enableTotp(root, id) : undefined;
    const { admin } = (await (await root.get(url + '/detail', { params: { id } })).json()).obj;
    return auth ? { ...admin, key } : admin;
  }

  async function addDialog(page) {
    await button(panel(page), 'adminStr.add').click({ timeout: 3000 });
    await expect(modal(page).locator('.ant-modal-title')).toHaveText(messages['adminStr.add']);
    return modal(page);
  }

  async function select(page, key, optionKey) {
    await modal(page).getByLabel(messages[key], { exact: true }).press('ArrowDown', { timeout: 5000 });
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option')
      .getByText(messages[optionKey], { exact: true }).click({ timeout: 5000 });
  }

  const field = (page, key) => modal(page).getByLabel(messages[key], { exact: true });
  /** 欄位下方的錯誤；沒有錯誤時是隱藏的 */
  const fieldError = (page, key) => modal(page).locator('.ant-form-item').filter({
    has: page.getByLabel(messages[key], { exact: true }),
  }).getByRole('alert');

  /** passKey：修改密碼是 adminStr.passNew，添加管理員是 adminStr.pass */
  async function fillPasswords(page, passKey, value, repeat = value) {
    await field(page, passKey).fill(value, { timeout: 5000 });
    await field(page, 'loginStr.repeatPass').fill(repeat, { timeout: 5000 });
  }

  /** 計算頁面送出某個動作的次數 */
  function countRequests(page, action) {
    const sent = { count: 0 };
    page.on('request', request => { if (new URL(request.url()).pathname === `${url}/${action}`) sent.count++; });
    return sent;
  }

  async function stateOf(name) {
    const { auth, keySet } = (await pageRecords(root, url, 1000)).find(row => row.name === name);
    return { auth, keySet };
  }

  async function canLogin(name, ...credentials) {
    const session = await loginAs(name, ...credentials);
    await session?.dispose();
    return session !== null;
  }

  async function confirm(page) {
    await expect(modal(page)).toContainText(messages['commonStr.confirmDel']);
    await button(modal(page), 'commonStr.submit').click();
  }

  async function check(page, name) {
    await accountRow(page, name).getByRole('checkbox').check();
  }

  test('blank name shows error1', async ({ page }) => {
    await open(page);
    const dialog = await addDialog(page);
    await dialog.getByLabel(messages['adminStr.name'], { exact: true }).fill('  ');
    await button(dialog, 'commonStr.submit').click();
    await expect(fieldError(page, 'adminStr.name')).toHaveText(messages['loginStr.error1']);
    await expect(field(page, 'adminStr.name')).toBeFocused();
    await expect(notice(page, 'warning')).toHaveCount(0);
  });

  test('duplicate name shows nameRepetition', async ({ page }) => {
    await open(page);
    const dialog = await addDialog(page);
    await dialog.getByLabel(messages['adminStr.name'], { exact: true }).fill(TEST_ADMIN);
    await fillPasswords(page, 'adminStr.pass', pass);
    await button(dialog, 'commonStr.submit').click();
    await expect(notice(page, 'error')).toHaveText(messages['adminStr.nameRepetition']);
    await expect(dialog).toBeVisible();
  });

  test('add limited admin with two groups and edit shows them', async ({ page }) => {
    const name = 'e559-with-groups';
    accountNames.add(name);
    const groupNames = ['E559 parent group', 'E559 child group'];
    let parentId = '';
    for (const name of groupNames) {
      await post('/adminPage/remote/addGroupOver', { name, parentId });
      const result = await (await root.get('/adminPage/remote/allTable')).json();
      parentId = result.data.find(row => row.type === 1 && row.descr === name).id;
      groups.add(parentId);
    }
    await open(page);
    const dialog = await addDialog(page);
    await dialog.getByLabel(messages['adminStr.name'], { exact: true }).fill(name);
    await fillPasswords(page, 'adminStr.pass', pass);
    await select(page, 'adminStr.api', 'commonStr.yes');
    await select(page, 'adminStr.userType', 'adminStr.limitUser');
    await dialog.getByLabel(messages['adminStr.remotePermission'], { exact: true }).press('ArrowDown', { timeout: 5000 });
    const parent = page.locator('.ant-select-tree-treenode').filter({ hasText: groupNames[0] });
    await parent.locator('.ant-select-tree-checkbox').click();
    await dialog.getByLabel(messages['adminStr.name'], { exact: true }).click();
    await button(dialog, 'commonStr.submit').click();
    await expect(dialog).toBeHidden();
    const row = accountRow(page, name);
    await expect(row.getByRole('cell', { name: messages['commonStr.yes'], exact: true })).toBeVisible();
    const id = await adminIdByName(root, name);
    const detail = (await (await root.get(url + '/detail', { params: { id } })).json()).obj;
    expect(detail.groupIds.sort()).toEqual([...groups].sort());
    await button(row, 'commonStr.edit').click();
    for (const name of groupNames) await expect(dialog.getByText(name, { exact: true })).toBeVisible();
    await select(page, 'adminStr.userType', 'adminStr.adminUser');
    await expect(dialog.getByLabel(messages['adminStr.remotePermission'], { exact: true })).toHaveCount(0);
  });

  test.describe('remote permission cascade', () => {
    const remote = '/adminPage/remote';
    const ids = {};
    const all = ['P', 'C1', 'G', 'C2'];
    const idsOf = keys => keys.map(key => ids[key]).sort();
    const sorted = parentId => parentId.split(',').sort();
    const groupTree = page => page.locator('.ant-select-dropdown:visible .ant-select-tree');
    const groupNode = (page, key) => groupTree(page).locator('.ant-select-tree-treenode').filter({
      has: page.getByText('E785 ' + key, { exact: true }),
    });
    const groupBox = (page, key) => groupNode(page, key).locator('.ant-select-tree-checkbox');
    const permission = page => modal(page).getByLabel(messages['adminStr.remotePermission'], { exact: true });

    test.beforeAll(async () => {
      for (const [key, parent] of [['P'], ['C1', 'P'], ['G', 'C1'], ['C2', 'P']]) {
        const name = 'E785 ' + key;
        await post(remote + '/addGroupOver', { name, parentId: parent ? ids[parent] : '' });
        ids[key] = (await remoteRows(root)).find(row => row.type === 1 && row.descr === name).id;
        groups.add(ids[key]);
      }
    });

    async function remoteRows(api) {
      return (await (await api.get(remote + '/allTable')).json()).data;
    }

    async function groupIds(name) {
      const id = await adminIdByName(root, name);
      return (await (await root.get(url + '/detail', { params: { id } })).json()).obj.groupIds.sort();
    }

    async function addLimited(page, name) {
      accountNames.add(name);
      await open(page);
      const dialog = await addDialog(page);
      await dialog.getByLabel(messages['adminStr.name'], { exact: true }).fill(name);
      await fillPasswords(page, 'adminStr.pass', pass);
      await select(page, 'adminStr.userType', 'adminStr.limitUser');
      await openGroups(page);
    }

    async function edit(page, name) {
      await button(accountRow(page, name), 'commonStr.edit').click();
      await expect(modal(page).locator('.ant-modal-title')).toHaveText(messages['commonStr.edit']);
      await openGroups(page);
    }

    async function openGroups(page) {
      await permission(page).press('ArrowDown', { timeout: 5000 });
      await expect(groupTree(page)).toBeVisible();
    }

    // Playwright may scroll the page behind the dialog, which moves the open dropdown over other fields, so close it by moving focus
    async function closeGroups(page) {
      await modal(page).getByLabel(messages['adminStr.name'], { exact: true }).focus();
      await expect(groupTree(page)).toBeHidden();
    }

    async function expectChecked(page, keys) {
      for (const key of all) {
        const checked = /ant-select-tree-checkbox-checked/;
        if (keys.includes(key)) await expect(groupBox(page, key), key).toHaveClass(checked);
        else await expect(groupBox(page, key), key).not.toHaveClass(checked);
      }
    }

    // Submits the open dialog and returns the parentId sent to admin/addOver
    async function save(page) {
      const dialog = modal(page);
      await closeGroups(page);
      const [request] = await Promise.all([
        page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === url + '/addOver'),
        button(dialog, 'commonStr.submit').click(),
      ]);
      await expect(dialog).toBeHidden();
      return new URLSearchParams(request.postData()).get('parentId');
    }

    test('checking a parent checks and saves all descendant groups', async ({ page }) => {
      const name = 'e785-parent';
      await addLimited(page, name);
      await groupBox(page, 'P').click();
      await expectChecked(page, all);
      expect(sorted(await save(page))).toEqual(idsOf(all));
      expect(await groupIds(name)).toEqual(idsOf(all));
    });

    test('checking a middle or leaf group leaves parents and siblings unchecked', async ({ page }) => {
      for (const [key, keys] of [['C1', ['C1', 'G']], ['C2', ['C2']]]) {
        await addLimited(page, 'e785-only-' + key);
        await groupBox(page, key).click();
        await expectChecked(page, keys);
        expect(sorted(await save(page))).toEqual(idsOf(keys));
      }
    });

    test('unchecking a child by checkbox or by tag keeps the parent', async ({ page }) => {
      const uncheck = {
        checkbox: () => groupBox(page, 'C1').click(),
        // The open dropdown is sometimes placed over the tags, so close it before clicking one
        tag: async () => {
          await closeGroups(page);
          await modal(page).locator('.ant-select-selection-item').filter({
            has: page.getByText('E785 C1', { exact: true }),
          }).locator('.ant-select-selection-item-remove').click();
          await openGroups(page);
        },
      };
      for (const [way, act] of Object.entries(uncheck)) {
        const name = 'e785-uncheck-' + way;
        await addLimited(page, name);
        await groupBox(page, 'P').click();
        await expectChecked(page, all);
        await act();
        await expectChecked(page, ['P', 'C2']);
        expect(sorted(await save(page))).toEqual(idsOf(['P', 'C2']));
        expect(await groupIds(name)).toEqual(idsOf(['P', 'C2']));
      }
    });

    test('unchecking the parent clears every group and saves an empty list', async ({ page }) => {
      const name = 'e785-clear';
      await addLimited(page, name);
      await groupBox(page, 'P').click();
      await expect(groupBox(page, 'P')).toHaveClass(/ant-select-tree-checkbox-checked/);
      await groupBox(page, 'P').click();
      await expectChecked(page, []);
      expect(await save(page)).toBe('');
      expect(await groupIds(name)).toEqual([]);
    });

    test('editing an account saved with only the parent does not add descendants', async ({ page }) => {
      const name = 'e785-legacy';
      accountNames.add(name);
      await post(url + '/addOver', { name, api: 'false', type: '1', parentId: ids.P });
      await open(page);
      await edit(page, name);
      await expectChecked(page, ['P']);
      expect(await save(page)).toBe(ids.P);
      expect(await groupIds(name)).toEqual([ids.P]);
      await edit(page, name);
      await groupBox(page, 'P').click();
      await expectChecked(page, []);
      await groupBox(page, 'P').click();
      await expectChecked(page, all);
      await save(page);
      expect(await groupIds(name)).toEqual(idsOf(all));
    });

    test('limited admin assigned through the parent reaches a node in a child group', async ({ page, browser }) => {
      const name = 'e785-node-user';
      const contexts = [];
      const stub = await startRemoteStub();
      let node;
      async function limitedPage() {
        const context = await newSessionAs(browser, name, pass);
        contexts.push(context);
        const limited = await context.newPage();
        await limited.request.get('/adminPage/monitor'); // Issue the session CSRF cookie before csrfPost.
        return limited;
      }
      try {
        await post(remote + '/addOver', { protocol: 'http', name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA,
          descr: 'e785-node', ip: stub.host, port: stub.port, parentId: ids.C2 });
        node = (await remoteRows(root)).find(row => row.ip === stub.host && row.port === stub.port).id;
        await addLimited(page, name);
        await groupBox(page, 'P').click();
        await save(page);
        await post(url + '/changePassOver', { id: await adminIdByName(root, name), pass, auth: 'false' });

        let limited = await limitedPage();
        expect((await remoteRows(limited.request)).map(({ id }) => id)).toContain(node);
        for (const id of [node, 'local']) {
          const changed = await (await csrfPost(limited, remote + '/change', { form: { id } })).json();
          expect(changed.success, changed.msg).toBe(true);
        }

        await edit(page, name);
        await groupBox(page, 'C2').click();
        await expectChecked(page, ['P', 'C1', 'G']);
        await save(page);
        expect(await groupIds(name)).toEqual(idsOf(['P', 'C1', 'G']));

        limited = await limitedPage();
        const visible = (await remoteRows(limited.request)).map(({ id }) => id);
        expect(visible).toContain(ids.C1);
        expect(visible).not.toContain(node);
      } finally {
        try {
          for (const context of contexts) await context.close();
          if (node) await post(remote + '/del', { id: node });
        } finally {
          await stub.close();
        }
      }
    });

    test('cascade uses the whole tree while the list is filtered', async ({ page }) => {
      const name = 'e785-filtered';
      expect(ids.P).not.toContain(ids.C2);
      await addLimited(page, name);
      // The tree filters by group id: C2 keeps its parent P on screen and hides C1 and G
      await permission(page).fill(ids.C2);
      for (const key of ['C1', 'G']) await expect(groupNode(page, key)).toHaveCount(0);
      for (const key of ['P', 'C2']) await expect(groupNode(page, key)).toBeVisible();
      await groupBox(page, 'P').click();
      expect(sorted(await save(page))).toEqual(idsOf(all));
      expect(await groupIds(name)).toEqual(idsOf(all));
    });
  });

  test('download App shows Android and iOS QR codes', async ({ page }) => {
    await open(page);
    await button(panel(page), 'adminStr.downApk').click({ timeout: 3000 });
    const dialog = modal(page);
    await expect(dialog.locator('img[src*="/adminPage/admin/qr?url="]')).toHaveCount(2);
    for (const [key, host] of [['adminStr.android', 'www.wandoujia.com'], ['adminStr.ios', 'apps.apple.com']]) {
      const image = dialog.getByRole('img', { name: messages[key] });
      await expect(image).toHaveJSProperty('naturalWidth', 300);
      const src = new URL(await image.getAttribute('src'), page.url());
      expect(new URL(src.searchParams.get('url')).hostname).toBe(host);
      await expect(dialog.getByText(messages[key], { exact: true })).toBeVisible();
    }
  });

  test('readme opens the PDF in a popup', async ({ page, context }) => {
    await context.route('**/img/readme.pdf', async route => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      expect(response.headers()['content-type']).toContain('application/pdf');
      expect((await response.body()).subarray(0, 5).toString()).toBe('%PDF-');
      // Headless Chromium cancels PDF navigation in favor of a download.
      await route.fulfill({ contentType: 'text/plain', body: 'PDF' });
    });
    await open(page);
    const [popup] = await Promise.all([
      page.waitForEvent('popup', { timeout: 5000 }),
      button(panel(page), 'adminStr.readme').click({ timeout: 3000 }),
    ]);
    await expect(popup).toHaveURL(/\/img\/readme\.pdf$/);
    await popup.close();
  });

  test('single delete and batch delete wait for confirmation', async ({ page }) => {
    const names = ['e559-delete-single', 'e559-delete-batch-a', 'e559-delete-batch-b'];
    for (const name of names) await create(name);
    const [single, ...batch] = names;
    await open(page);
    await button(accountRow(page, single), 'commonStr.del').click({ timeout: 3000 });
    await expect(accountRow(page, single)).toBeVisible();
    await button(modal(page), 'commonStr.close').click();
    await expect(accountRow(page, single)).toBeVisible();
    await button(accountRow(page, single), 'commonStr.del').click();
    await confirm(page);
    await expect(accountRow(page, single)).toHaveCount(0);
    for (const name of batch) await check(page, name);
    await button(panel(page), 'commonStr.delAll').click();
    for (const name of batch) await expect(accountRow(page, name)).toBeVisible();
    await confirm(page);
    for (const name of batch) await expect(accountRow(page, name)).toHaveCount(0);
  });

  test('batch delete without selection shows unselected', async ({ page }) => {
    await open(page);
    await button(panel(page), 'commonStr.delAll').click({ timeout: 3000 });
    await expect(notice(page, 'warning')).toHaveText(messages['commonStr.unselected']);
    await expect(modal(page)).toHaveCount(0);
  });

  test('deleting self shows cannotDelSelf and keeps both selected rows', async ({ page }) => {
    const { name } = await create('e559-delete-with-self');
    await open(page);
    await expect(accountRow(page, TEST_ADMIN)).toBeVisible({ timeout: 3000 });
    await check(page, TEST_ADMIN);
    await check(page, name);
    await button(panel(page), 'commonStr.delAll').click();
    await confirm(page);
    await expect(notice(page, 'error')).toHaveText(messages['adminStr.cannotDelSelf']);
    await page.reload();
    await expect(accountRow(page, TEST_ADMIN)).toBeVisible();
    await expect(accountRow(page, name)).toBeVisible();
  });

  test('stays on page 2 after edit and password change and goes back after deleting the last row', async ({ page }) => {
    const current = await pageRecords(root, url);
    expect(current.length).toBeLessThan(11);
    for (let i = current.length; i < 11; i++) {
      const name = 'e559-page-' + i;
      accountNames.add(name);
      await post(url + '/addOver', { name, api: 'false', type: '1' });
    }
    await pageRecords(page, url, 10);
    // The seeded super admin is the oldest record. Put it first in this fixture
    // so that page 2 contains a disposable account while all mutations use the real API.
    await page.route('**/adminPage/admin/pageData?*', async route => {
      const response = await route.fetch();
      const json = await response.json();
      const rows = await pageRecords(root, url);
      const first = rows.findIndex(({ name }) => name === TEST_ADMIN);
      expect(first).toBeGreaterThanOrEqual(0);
      rows.unshift(...rows.splice(first, 1));
      const { curr, limit } = json.obj;
      const reordered = rows.slice((curr - 1) * limit, curr * limit);
      expect(json.obj.count).toBe(rows.length);
      expect(json.obj.records).toHaveLength(reordered.length);
      json.obj.records = reordered;
      await route.fulfill({ response, json });
    });
    await open(page);
    const table = panel(page);
    const bodies = table.locator('tbody tr[data-row-key]');
    await expect(bodies).toHaveCount(10, { timeout: 3000 });
    await check(page, TEST_ADMIN);
    await table.locator('.ant-pagination-item-2').click();
    await expect(bodies).toHaveCount(1);
    await button(table, 'commonStr.delAll').click();
    await expect(notice(page, 'warning')).toHaveText(messages['commonStr.unselected']);
    await expect(modal(page)).toHaveCount(0);
    const name = await bodies.first().getByRole('cell').nth(1).textContent();
    expect(accountNames.has(name)).toBe(true);
    const renamed = name + '-edited';
    accountNames.add(renamed);
    await button(accountRow(page, name), 'commonStr.edit').click();
    await modal(page).getByLabel(messages['adminStr.name'], { exact: true }).fill(renamed);
    await button(modal(page), 'commonStr.submit').click();
    await expect(accountRow(page, renamed)).toBeVisible();
    await expect(table.locator('.ant-pagination-item-active')).toHaveText('2');
    const pageTwoReload = page.waitForResponse(response =>
      new URL(response.url()).pathname === url + '/pageData' && new URL(response.url()).searchParams.get('curr') === '2');
    await button(accountRow(page, renamed), 'commonStr.editPass').click();
    await fillPasswords(page, 'adminStr.passNew', fixturePass('e559-page-pass'));
    await button(modal(page), 'commonStr.submit').click();
    await pageTwoReload;
    await expect(table.locator('.ant-pagination-item-active')).toHaveText('2');
    await button(accountRow(page, renamed), 'commonStr.del').click();
    await confirm(page);
    await expect(bodies).toHaveCount(10);
    await expect(table.locator('.ant-pagination-item-active')).toHaveText('1');
  });

  test('special name renders as text', async ({ page }) => {
    const { id } = await create('e559-special-1');
    const name = 'e559 <b>&#?';
    await page.route('**/adminPage/admin/pageData*', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.obj.records.find((record) => record.id === id).name = name;
      await route.fulfill({ response, json });
    });
    await open(page);
    await expect(accountRow(page, name)).toBeVisible({ timeout: 3000 });
    await expect(page.locator('#app b')).toHaveCount(0);
  });

  test.describe('TOTP views', () => {
    const previousNoCopyPrompt = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
    test.beforeAll(() => { process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1'; });
    test.afterAll(() => {
      if (previousNoCopyPrompt === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
      else process.env.PLAYWRIGHT_NO_COPY_PROMPT = previousNoCopyPrompt;
    });

    /** key：adminStr.totpSetup 或 adminStr.totpDisable */
    const totpButton = (page, name, key) => panel(page).getByRole('button', { name: `${messages[key]} · ${name}`, exact: true });

    /** 等設定視窗拿到二維碼，回傳畫面上的金鑰；不要把它放進斷言 */
    async function shownKey(page) {
      await expect(field(page, 'loginStr.authCode')).toBeVisible();
      return (await modal(page).locator('.totp-secret').textContent()).trim();
    }

    async function openSetup(page, name) {
      await totpButton(page, name, 'adminStr.totpSetup').click({ timeout: 3000 });
      return shownKey(page);
    }

    test('list shows columns and TOTP only when auth is enabled', async ({ page }) => {
      const enabled = await create('e559-auth-enabled', { auth: true });
      const disabled = await create('e559-auth-disabled');
      await open(page);
      for (const key of ['adminStr.name', 'adminStr.twoStep', 'adminStr.api', 'adminStr.userType', 'commonStr.operation']) {
        await expect(panel(page).getByRole('columnheader', { name: messages[key], exact: true })).toBeVisible({ timeout: 3000 });
      }
      const keyHeader = panel(page).getByRole('columnheader').filter({ hasText: messages['adminStr.privateKey'] });
      await expect(keyHeader).toContainText(messages['adminStr.remember']);
      const enabledRow = accountRow(page, enabled.name);
      const disabledRow = accountRow(page, disabled.name);
      await expect(enabledRow).toContainText(messages['adminStr.totpKeyHidden']);
      expect((await enabledRow.innerText()).includes(enabled.key)).toBe(false);
      await expect(button(enabledRow, 'adminStr.qr')).toBeVisible();
      await expect(button(enabledRow, 'commonStr.test')).toBeVisible();
      await expect(totpButton(page, enabled.name, 'adminStr.totpDisable')).toHaveText(messages['adminStr.totpDisable']);
      expect((await disabledRow.innerText()).includes(enabled.key)).toBe(false);
      expect((await disabledRow.innerText()).includes(messages['adminStr.totpKeyHidden'])).toBe(false);
      await expect(button(disabledRow, 'adminStr.qr')).toHaveCount(0);
      await expect(button(disabledRow, 'commonStr.test')).toHaveCount(0);
      await expect(totpButton(page, disabled.name, 'adminStr.totpSetup')).toHaveText(messages['adminStr.totpSetup']);
      await expect(disabledRow.getByRole('cell', { name: messages['adminStr.totpNotSet'], exact: true })).toBeVisible();
      expect((await page.locator('body').textContent()).includes(enabled.key)).toBe(false);
      await expect(disabledRow.getByRole('cell', { name: messages['adminStr.limitUser'], exact: true })).toBeVisible();
    });

    test('blank password is refused', async ({ page }) => {
      const { name } = await create('e559-blank-password');
      const sent = countRequests(page, 'changePassOver');
      await open(page);
      await button(accountRow(page, name), 'commonStr.editPass').click({ timeout: 3000 });
      const dialog = modal(page);
      await expect(dialog.getByLabel(messages['adminStr.name'], { exact: true })).toHaveValue(name);
      await expect(field(page, 'adminStr.passNew')).toHaveValue('');
      await expect(field(page, 'loginStr.repeatPass')).toHaveValue('');
      await expect(dialog.getByText(messages['adminStr.twoStep'], { exact: true })).toHaveCount(0);
      await button(dialog, 'commonStr.submit').click();
      await expect(fieldError(page, 'adminStr.passNew')).toHaveText(messages['loginStr.error2']);
      await expect(dialog).toBeVisible();
      expect(await stateOf(name)).toEqual({ auth: false, keySet: false });
      // 沒帶驗證碼也能用原密碼登入
      expect(await canLogin(name, pass)).toBe(true);
      expect(sent.count).toBe(0);
    });

    test('QR dialog shows the server-rendered image and the key', async ({ page }) => {
      const { id, key } = await create('e559-special-2', { auth: true });
      const name = 'e559 <b>&#?';
      await page.route('**/adminPage/admin/pageData*', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.obj.records.find((record) => record.id === id).name = name;
        await route.fulfill({ response, json });
      });
      await open(page);
      await button(accountRow(page, name), 'adminStr.qr').click({ timeout: 3000 });
      const image = modal(page).getByRole('img', { name: messages['adminStr.qr'] });
      await expect(image).toHaveJSProperty('naturalWidth', 300);
      expect((await image.getAttribute('src')).startsWith('data:image/png;base64,')).toBe(true);
      expect((await modal(page).textContent()).includes(key)).toBe(true);
    });

    test('test code shows success and failure', async ({ page }) => {
      const { name, key } = await create('e559-test-totp', { auth: true });
      await open(page);
      const trigger = button(accountRow(page, name), 'commonStr.test');
      await trigger.click({ timeout: 3000 });
      const dialog = modal(page);
      await dialog.getByLabel(messages['loginStr.authCode'], { exact: true }).fill(totpNow(key));
      await button(dialog, 'commonStr.submit').click();
      await expect(notice(page, 'success')).toHaveText(messages['adminStr.testSuccess']);
      await expect(dialog).toBeVisible();
      await dialog.getByLabel(messages['loginStr.authCode'], { exact: true }).fill(wrongCode(key));
      await button(dialog, 'commonStr.submit').click();
      await expect(notice(page, 'warning')).toHaveText(messages['adminStr.testFail']);
    });

    for (const lang of ['zh', 'zh_TW', 'en_US']) {
      test(`${lang} labels cover the page and all nine dialogs`, async ({ page }) => {
        const { name } = await create('e559-labels', { auth: true });
        const plain = await create('e1008-labels-plain');
        const own = await create('e1008-labels-own');
        // 只看文字：把這一列當成目前登入、已開啟的帳號，就會開「關閉自己的」視窗
        await page.route('**/adminPage/admin/pageData*', async (route) => {
          const response = await route.fetch();
          const json = await response.json();
          Object.assign(json.obj.records.find((record) => record.id === own.id), { auth: true, self: true });
          await route.fulfill({ response, json });
        });
        const changeLang = async value => {
          expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: value } })).json()).success).toBe(true);
          messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
        };
        const keyName = /\b(?:adminStr|aiStr|commonStr|loginStr)\.\w/;
        try {
          await changeLang(lang);
          await open(page);
          for (const key of ['adminStr.add', 'commonStr.delAll', 'adminStr.downApk', 'adminStr.readme']) {
            await expect(button(panel(page), key)).toBeVisible({ timeout: 3000 });
          }
          for (const key of ['adminStr.name', 'adminStr.twoStep', 'adminStr.api', 'adminStr.userType', 'commonStr.operation']) {
            await expect(panel(page).getByRole('columnheader', { name: messages[key], exact: true })).toBeVisible();
          }
          for (const key of ['adminStr.brandLogo', 'aiStr.settingTitle']) {
            await expect(page.locator('#app').getByText(messages[key], { exact: true })).toBeVisible();
          }
          await expect(page.locator('#app')).not.toContainText(keyName);
          if (lang === 'en_US') await expect(page.locator('#app')).not.toContainText(/[一-鿿]/);
          const row = accountRow(page, name);
          for (const [trigger, title] of [
            [button(panel(page), 'adminStr.add'), 'adminStr.add'],
            [button(row, 'commonStr.edit'), 'commonStr.edit'],
            [button(row, 'commonStr.editPass'), 'commonStr.editPass'],
            [totpButton(page, plain.name, 'adminStr.totpSetup'), 'adminStr.totpSetup'],
            [totpButton(page, own.name, 'adminStr.totpDisable'), 'adminStr.totpDisable'],
            [totpButton(page, name, 'adminStr.totpDisable'), 'adminStr.totpDisable'],
            [button(row, 'adminStr.qr'), 'adminStr.qr'],
            [button(row, 'commonStr.test'), 'loginStr.googleAuth'],
            [button(panel(page), 'adminStr.downApk'), 'adminStr.downApk'],
          ]) {
            expect(Boolean(messages[title]), title).toBe(true);
            await trigger.click();
            await expect(modal(page).locator('.ant-modal-title')).toHaveText(messages[title]);
            // 載入中只有一行字，要等二維碼出來才看得到全部文字
            if (title === 'adminStr.totpSetup') await shownKey(page);
            const text = await modal(page).textContent();
            expect(keyName.test(text), `${title} shows a key name`).toBe(false);
            if (lang === 'en_US') expect(/[一-鿿]/.test(text)).toBe(false);
            await modal(page).press('Escape');
            await expect(modal(page)).toBeHidden();
          }
        } finally {
          await changeLang('zh');
        }
      });
    }

    // E-1008：兩步驗證的設定與關閉、密碼輸入兩次
    test.describe('two-step verification and password dialogs', () => {
      /** 三種關閉方式 */
      const closeBy = {
        X: page => modal(page).locator('.ant-modal-close').click(),
        Escape: page => page.keyboard.press('Escape'),
        mask: page => page.mouse.click(8, 8),
      };
      const off = { auth: false, keySet: false };
      const on = { auth: true, keySet: true };

      /** 開窗動畫播完；設定視窗要先等二維碼出來，載入中的轉圈不會停 */
      async function settled(page) {
        await expect(modal(page)).toBeVisible();
        await expect(page.locator('.ant-modal:visible')).not.toHaveClass(/ant-zoom/);
        await expect.poll(() => modal(page).evaluate(el =>
          el.getAnimations({ subtree: true }).every(({ playState }) => playState === 'finished'))).toBe(true);
      }

      async function submitCode(page, code) {
        await field(page, 'loginStr.authCode').fill(code);
        await button(modal(page), 'commonStr.submit').click();
      }

      async function createSuper(name) {
        accountNames.add(name);
        await post(url + '/addOver', { name, api: 'false', type: '0', pass });
        return { id: await adminIdByName(root, name), name };
      }

      test('scanning and entering the right code turns two-step verification on', async ({ page }) => {
        const { name } = await create('e1008-setup');
        await open(page);
        const key = await openSetup(page, name);
        const image = modal(page).getByRole('img', { name: messages['adminStr.qr'] });
        await expect.poll(() => image.evaluate(img => img.naturalWidth > 0)).toBe(true);
        await submitCode(page, totpNow(key));
        await expect(notice(page, 'success')).toHaveText(messages['adminStr.totpEnabled']);
        await expect(modal(page)).toHaveCount(0);
        await expect(totpButton(page, name, 'adminStr.totpDisable')).toBeFocused();
        const row = accountRow(page, name);
        await expect(button(row, 'adminStr.qr')).toBeVisible();
        await expect(button(row, 'commonStr.test')).toBeVisible();
        expect((await page.locator('body').textContent()).includes(key)).toBe(false);
        expect(await stateOf(name)).toEqual(on);
        expect(await canLogin(name, pass)).toBe(false);
        expect(await canLogin(name, pass, totpNow(key))).toBe(true);
      });

      test('a wrong setup code keeps the dialog open and can be corrected', async ({ page }) => {
        const { name } = await create('e1008-wrong');
        await open(page);
        const key = await openSetup(page, name);
        const wrong = wrongCode(key);
        await submitCode(page, wrong);
        await expect(fieldError(page, 'loginStr.authCode')).toHaveText(messages['loginStr.backError6']);
        const code = field(page, 'loginStr.authCode');
        await expect(code).toHaveValue(wrong);
        await expect(code).toBeFocused();
        expect(await stateOf(name)).toEqual(off);
        expect((await shownKey(page)) === key).toBe(true);
        await submitCode(page, totpNow(key));
        await expect(notice(page, 'success')).toHaveText(messages['adminStr.totpEnabled']);
        expect(await stateOf(name)).toEqual(on);
      });

      test('closing the setup dialog by X, Escape or mask changes nothing and returns focus', async ({ page }) => {
        const { name } = await create('e1008-close');
        await open(page);
        for (const [way, close] of Object.entries(closeBy)) {
          const key = await openSetup(page, name);
          await settled(page);
          await close(page);
          await expect(modal(page), way).toHaveCount(0);
          await expect(totpButton(page, name, 'adminStr.totpSetup'), way).toBeFocused();
          expect((await page.locator('body').textContent()).includes(key)).toBe(false);
        }
        expect(await stateOf(name)).toEqual(off);
        expect(await canLogin(name, pass)).toBe(true);
      });

      test('the setup dialog cannot be closed while submitting', async ({ page }) => {
        const { name } = await create('e1008-submitting');
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await page.route('**/adminPage/admin/totpEnable', async route => {
          await held;
          await route.continue();
        });
        await open(page);
        const key = await openSetup(page, name);
        await settled(page);
        const sent = countRequests(page, 'totpEnable');
        await submitCode(page, totpNow(key));
        await expect.poll(() => sent.count).toBe(1);
        for (const [way, close] of Object.entries(closeBy)) {
          await close(page);
          await expect(modal(page), way).toBeVisible();
        }
        await expect(button(modal(page), 'commonStr.close')).toBeDisabled();
        release();
        // 還收得到成功提示，代表剛才三次都沒有把這次送出丟掉
        await expect(notice(page, 'success')).toHaveText(messages['adminStr.totpEnabled']);
        await expect(modal(page)).toHaveCount(0);
        expect(sent.count).toBe(1);
      });

      test('a newer setup dialog makes the older one offer a retry', async ({ page }) => {
        const { name } = await create('e1008-two-dialogs');
        const newer = await page.context().newPage();
        await open(page);
        await open(newer);
        await openSetup(page, name);
        const key = await openSetup(newer, name);

        await submitCode(page, totpNow(key));
        await expect(modal(page).getByRole('alert')).toContainText(messages['adminStr.totpLoadFailed']);
        await expect(button(modal(page), 'commonStr.retry')).toBeVisible();
        await expect(button(modal(page), 'commonStr.submit')).toBeDisabled();
        await expect(modal(page).locator('.totp-secret')).toHaveCount(0);
        expect(await stateOf(name)).toEqual(off);

        await submitCode(newer, wrongCode(key));
        await expect(fieldError(newer, 'loginStr.authCode')).toHaveText(messages['loginStr.backError6']);
        await submitCode(newer, totpNow(key));
        await expect(notice(newer, 'success')).toHaveText(messages['adminStr.totpEnabled']);
        expect(await stateOf(name)).toEqual(on);
      });

      test('retry gets a new key that can be used', async ({ page }) => {
        const { id, name } = await create('e1008-retry');
        await open(page);
        const first = await openSetup(page, name);
        await post(url + '/totpSetup', { id }); // 另一個視窗開了新批次
        await submitCode(page, totpNow(first));
        await button(modal(page), 'commonStr.retry').click();
        const second = await shownKey(page);
        expect(second === first).toBe(false);
        await expect(field(page, 'loginStr.authCode')).toHaveValue('');
        await submitCode(page, totpNow(second));
        await expect(notice(page, 'success')).toHaveText(messages['adminStr.totpEnabled']);
        expect(await canLogin(name, pass, totpNow(second))).toBe(true);
      });

      /** 取金鑰失敗的畫面：紅色訊息（不含「重試」鈕）是 key 的文字，沒有金鑰，也不能提交 */
      async function expectSetupFailed(page, key) {
        const alert = modal(page).getByRole('alert');
        await expect(alert.locator('.ant-alert-message')).toHaveText(messages[key]);
        await expect(button(alert, 'commonStr.retry')).toBeVisible();
        await expect(button(modal(page), 'commonStr.submit')).toBeDisabled();
        await expect(modal(page).locator('.totp-secret')).toHaveCount(0);
      }

      test('a refused setup shows the server message and a retry', async ({ page }) => {
        const { id, name } = await create('e1008-refused');
        await open(page);
        const trigger = totpButton(page, name, 'adminStr.totpSetup');
        await expect(trigger).toBeVisible(); // 先等列表畫好，之後才開啟，按鈕就還是舊的
        await enableTotp(root, id);
        await trigger.click({ timeout: 3000 });
        await expectSetupFailed(page, 'commonStr.requestFailed');
        await expect(modal(page)).not.toContainText(messages['adminStr.totpLoadFailed']);
        expect(await stateOf(name)).toEqual(on);
      });

      test('a dropped setup connection shows the fixed message and retry loads a key', async ({ page }) => {
        const { name } = await create('e1008-dropped');
        const endpoint = '**/adminPage/admin/totpSetup';
        await page.route(endpoint, route => route.abort());
        await open(page);
        await totpButton(page, name, 'adminStr.totpSetup').click({ timeout: 3000 });
        await expectSetupFailed(page, 'adminStr.totpLoadFailed');
        await expect(modal(page)).not.toContainText('Failed to fetch');

        await page.unroute(endpoint);
        await button(modal(page), 'commonStr.retry').click();
        expect(/^[A-Z2-7]{32}$/.test(await shownKey(page))).toBe(true);
        await expect(modal(page)).not.toContainText(messages['adminStr.totpLoadFailed']);
        await expect(button(modal(page), 'commonStr.submit')).toBeEnabled();
        expect(await stateOf(name)).toEqual(off);
      });

      test('turning off your own needs the right code', async ({ browser }) => {
        const { id, name } = await createSuper('e1008-own');
        const context = await newSessionAs(browser, name, pass);
        try {
          const key = await enableTotp(root, id);
          const page = await context.newPage();
          await open(page);
          const trigger = totpButton(page, name, 'adminStr.totpDisable');
          await trigger.click({ timeout: 3000 });
          await settled(page);
          await expect(field(page, 'loginStr.authCode')).toBeFocused();
          await closeBy.Escape(page);
          await expect(modal(page)).toHaveCount(0);
          await expect(trigger).toBeFocused();

          await trigger.click();
          await submitCode(page, wrongCode(key));
          await expect(fieldError(page, 'loginStr.authCode')).toHaveText(messages['loginStr.backError6']);
          const withoutCode = await (await csrfPost(page, url + '/totpDisable', { form: { id } })).json();
          expect(withoutCode.success).toBe(false);
          expect(await stateOf(name)).toEqual(on);

          await submitCode(page, totpNow(key));
          await expect(notice(page, 'success')).toHaveText(messages['adminStr.totpDisabled']);
          await expect(modal(page)).toHaveCount(0);
          await expect(totpButton(page, name, 'adminStr.totpSetup')).toBeFocused();
          expect(await stateOf(name)).toEqual(off);
          expect(await canLogin(name, pass)).toBe(true);
        } finally {
          await context.close();
        }
      });

      test('another super admin turns it off after confirming, without a code', async ({ page }) => {
        const { id, name } = await createSuper('e1008-other');
        await enableTotp(root, id);
        await open(page);
        const trigger = totpButton(page, name, 'adminStr.totpDisable');
        await trigger.click({ timeout: 3000 });
        const dialog = modal(page);
        await settled(page);
        await expect(button(dialog, 'commonStr.cancel')).toBeFocused();
        await expect(dialog).toContainText(messages['adminStr.totpResetImpact'].replace('{0}', name));
        await expect(dialog.getByRole('textbox')).toHaveCount(0);
        await closeBy.Escape(page);
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
        expect(await stateOf(name)).toEqual(on);

        await trigger.click();
        await button(dialog, 'adminStr.totpDisable').click();
        await expect(notice(page, 'success')).toHaveText(messages['adminStr.totpResetDone'].replace('{0}', name));
        await expect(dialog).toHaveCount(0);
        await expect(totpButton(page, name, 'adminStr.totpSetup')).toBeFocused();
        expect(await stateOf(name)).toEqual(off);
        expect(await canLogin(name, pass)).toBe(true);
      });

      test('a new password must match and be strong before it is sent', async ({ page }) => {
        const { name } = await create('e1008-change-pass');
        const changed = fixturePass('e1008-changed');
        const weak = changed.toLowerCase();
        const sent = countRequests(page, 'changePassOver');
        await open(page);
        const trigger = button(accountRow(page, name), 'commonStr.editPass');
        await trigger.click({ timeout: 3000 });
        await settled(page);
        await closeBy.mask(page);
        await expect(modal(page)).toHaveCount(0);
        await expect(trigger).toBeFocused();

        await trigger.click();
        const first = field(page, 'adminStr.passNew');
        const repeat = field(page, 'loginStr.repeatPass');
        const submit = button(modal(page), 'commonStr.submit');
        await fillPasswords(page, 'adminStr.passNew', weak, changed);
        await submit.click();
        await expect(fieldError(page, 'loginStr.repeatPass')).toHaveText(messages['loginStr.error3']);
        await expect(repeat).toBeFocused();

        await repeat.fill(weak);
        await expect(fieldError(page, 'loginStr.repeatPass')).toBeHidden();
        expect((await first.inputValue()) === weak && (await repeat.inputValue()) === weak).toBe(true);
        await submit.click();
        await expect(fieldError(page, 'adminStr.passNew')).toHaveText(messages['loginStr.tips']);
        await expect(first).toBeFocused();
        expect(sent.count).toBe(0);

        await fillPasswords(page, 'adminStr.passNew', changed);
        await submit.click();
        await expect(notice(page, 'success')).toHaveText(messages['commonStr.success']);
        await expect(modal(page)).toHaveCount(0);
        await expect(trigger).toBeFocused();
        expect(sent.count).toBe(1);
        expect(await canLogin(name, pass)).toBe(false);
        expect(await canLogin(name, changed)).toBe(true);
      });

      test('a new administrator can sign in with the password entered twice', async ({ page }) => {
        const name = 'e1008-added';
        accountNames.add(name);
        const sent = countRequests(page, 'addOver');
        await open(page);
        await addDialog(page);
        await settled(page);
        await closeBy.X(page);
        await expect(modal(page)).toHaveCount(0);
        await expect(button(panel(page), 'adminStr.add')).toBeFocused();

        await addDialog(page);
        const submit = button(modal(page), 'commonStr.submit');
        await fillPasswords(page, 'adminStr.pass', pass, pass + '-typo');
        await submit.click();
        await expect(fieldError(page, 'adminStr.name')).toHaveText(messages['loginStr.error1']);
        await expect(fieldError(page, 'loginStr.repeatPass')).toBeHidden();

        await field(page, 'adminStr.name').fill(name);
        await submit.click();
        await expect(fieldError(page, 'loginStr.repeatPass')).toHaveText(messages['loginStr.error3']);
        await expect(fieldError(page, 'adminStr.name')).toBeHidden();

        await fillPasswords(page, 'adminStr.pass', pass.toLowerCase());
        await submit.click();
        await expect(fieldError(page, 'adminStr.pass')).toHaveText(messages['loginStr.tips']);
        expect(sent.count).toBe(0);

        await fillPasswords(page, 'adminStr.pass', pass);
        await submit.click();
        await expect(modal(page)).toHaveCount(0);
        await expect(accountRow(page, name)).toBeVisible();
        expect(sent.count).toBe(1);
        expect(await canLogin(name, pass)).toBe(true);
      });

      test('the setup dialog keeps focus inside and starts on the code field', async ({ page }) => {
        const { name } = await create('e1008-focus');
        await open(page);
        await openSetup(page, name);
        await settled(page);
        await expect(field(page, 'loginStr.authCode')).toBeFocused();
        for (const key of ['Tab', 'Shift+Tab']) {
          // 視窗裡可停的位置不到 8 個，兩個方向都會繞過頭尾
          for (let i = 0; i < 8; i++) {
            await page.keyboard.press(key);
            expect(await modal(page).evaluate(el => el.contains(document.activeElement)), `${key} ${i + 1}`).toBe(true);
          }
        }
      });

      test('the setup dialog fits a 360px wide screen', async ({ page }) => {
        const { name } = await create('e1008-narrow');
        await page.setViewportSize({ width: 360, height: 740 });
        await open(page);
        await openSetup(page, name);
        await settled(page);
        for (const selector of ['html', '.ant-modal-wrap', '.ant-modal', '.ant-modal-body']) {
          const extra = await page.locator(selector).evaluate(el => el.scrollWidth - el.clientWidth);
          expect(extra, selector).toBeLessThanOrEqual(0);
        }
        const box = await page.locator('.ant-modal').boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(360);
        const qr = await modal(page).getByRole('img', { name: messages['adminStr.qr'] }).boundingBox();
        expect(qr.width).toBeGreaterThan(0);
        expect(qr.width).toBeLessThanOrEqual(200);
      });
    });
  });
});
