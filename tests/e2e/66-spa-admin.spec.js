const http = require('node:http');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const {
  TEST_ADMIN, TEST_PASS, login, csrfPost, loginAs, apiPost, createLimitedAdmin, newSessionAs,
} = require('./helpers');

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

async function legacy(page) {
  await expect(page).toHaveURL(/legacy=1/);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(ai(page)).toBeVisible();
  const rows = page.locator('.layui-body .layui-table');
  await expect(rows).toBeVisible();
  await expect(rows.locator('input[name=ids] + .layui-form-checkbox').first()).toBeVisible();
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

test('legacy=1 shows old page', async ({ page }) => {
  await page.goto(url + '?legacy=1');
  await legacy(page);
});

for (const [name, pattern, response] of [
  ['bundle 404', '**/js/spa/admin.js*', { status: 404, body: '' }],
  ['bundle runtime error', '**/js/spa/admin.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }],
]) {
  test('falls back on ' + name, async ({ page }) => {
    await page.route(pattern, route => route.fulfill(response));
    await page.goto(url);
    await legacy(page);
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
  const pass = 'E559-limited-pass';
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
  await context.clearCookies();
  await button(ai(page), 'aiStr.test').click();
  await expect(page).toHaveURL(/\/adminPage\/login\/?$/);
});

test('offline remote session can load and save local admin settings', async ({ page }) => {
  const original = await getAiSetting(page);
  const remote = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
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
    const form = { protocol: 'http', ip: '127.0.0.1', port, descr, name: 'stub', pass: 'stub', code: '1234', monitor: '0' };
    expect((await (await csrfPost(page, '/adminPage/remote/addOver', { form })).json()).success).toBe(true);
    const rows = (await (await page.request.get('/adminPage/remote/allTable')).json()).data;
    id = rows.find(row => row.descr === descr).id;
    await change(id);
    await new Promise(resolve => remote.close(resolve));
    const info = await page.request.get('/adminPage/monitor/nginxInfo', { maxRedirects: 0 });
    expect(info.headers().location).toContain('/adminPage/login/noServer');

    await open(page);
    await expect(page.locator('.shell-header').getByRole('alert')).toContainText(messages['shellStr.loadError']);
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
