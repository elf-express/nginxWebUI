const { test: base, expect } = require('@playwright/test');
const { login, csrfPost, TEST_CAPTCHA } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const endpoint = '/adminPage/remote';
const pushPath = endpoint + '/setAsycPack';
const alias = '<img src=x onerror=alert(1)>';
const dictionary = async page => (await (await page.request.get('/adminPage/i18n')).json()).obj;

async function post(page, path, form) {
  const res = await csrfPost(page, endpoint + '/' + path, { form });
  expect(res.status()).toBe(200);
  return res.json();
}

const test = base.extend({
  nodes: async ({ page }, use) => {
    await login(page);
    const servers = new Set();
    const ids = [];
    async function add(label) {
      const server = await startRemoteStub();
      servers.add(server);
      const { host: ip, port } = server;
      const descr = 'e547-' + label + '-' + port;
      const form = { protocol: 'http', name: 'stub-user', pass: 'stub-password', code: TEST_CAPTCHA, descr, ip, port };
      expect((await post(page, 'addOver', form)).success).toBe(true);
      const rows = (await (await page.request.get(endpoint + '/allTable')).json()).data;
      const { id } = rows.find(row => row.ip === ip && row.port === port);
      ids.push(id);
      return { server, id, descr, address: ip + ':' + port,
        async rename(value) {
          expect((await post(page, 'addOver', { ...form, id, descr: value })).success).toBe(true);
        },
        async stop() {
          await server.close();
          servers.delete(server);
        },
      };
    }
    try {
      await use({ add });
    } finally {
      try {
        for (const id of ids) expect((await post(page, 'del', { id })).success).toBe(true);
      } finally {
        await Promise.all([...servers].map(server => server.close()));
      }
    }
  },
});

function failPush(node) {
  node.server.set(pushPath, (_, res) => {
    res.statusCode = 500;
    res.end('{"success":true}');
  });
}

function sync(page, ...targets) {
  return post(page, 'asyc', { fromId: 'local', remoteId: targets.map(t => t.id).join(','), asycData: 'basic' });
}

test('api asyc reports failed nodes', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  const b = await nodes.add('B');
  const c = await nodes.add('C');
  failPush(b);
  await c.stop();
  const result = await sync(page, a, b, c);
  expect(result.success).toBe(false);
  expect(result.msg).toContain(b.address + ', ' + c.address);
  expect(result.msg).not.toContain(a.address);
  expect(result.obj.failed.map(item => item.id)).toEqual([b.id, c.id]);
  expect(a.server.calls.filter(call => call.path === pushPath)).toHaveLength(1);
});

test('api asyc alias not in msg', async ({ page, nodes }) => {
  const c = await nodes.add('C');
  await c.rename(alias);
  await c.stop();
  const result = await sync(page, c);
  expect(result.success).toBe(false);
  expect(result.msg).toContain(c.address);
  expect(result.msg).not.toContain(alias);
  expect(result.obj.failed[0].descr).toBe(alias);
});

async function selectLegacy(page, from, ...targets) {
  await page.goto(endpoint + '?legacy=1');
  await page.locator('[onclick="asycSelect()"]').click();
  const form = page.locator('#asycForm');
  const source = form.locator('#remoteFromId');
  const dest = form.locator('#remoteSelectId');
  await source.locator('xm-select').click();
  await source.locator('.xm-option[value="' + from + '"]').click();
  await dest.locator('xm-select').click();
  for (const id of targets) await dest.locator('.xm-option[value="' + id + '"]').click();
  await page.locator('.layui-layer-title:visible').first().click();
  await form.locator('#basic + .layui-form-checkbox').click();
}

test('legacy asyc failure stays as alert', async ({ page, nodes }) => {
  const b = await nodes.add('B');
  const c = await nodes.add('C');
  failPush(b);
  const dialogs = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await selectLegacy(page, 'local', b.id, c.id);
  // Change the alias after the legacy picker loads to isolate the sync response from its HTML renderer.
  await c.rename(alias);
  await c.stop();
  await page.locator('[onclick="asycOver()"]').click();
  const alert = page.locator('.layui-layer-dialog');
  await expect(alert).toContainText(b.address + ', ' + c.address);
  await page.waitForTimeout(3500);
  await expect(alert).toBeVisible();
  await expect(alert.locator('img')).toHaveCount(0);
  expect(dialogs).toEqual([]);
  await alert.locator('.layui-layer-btn0').click();
  await expect(alert).toBeHidden();
});

test('legacy asyc source failure is asycFail', async ({ page, nodes }) => {
  const c = await nodes.add('C');
  await c.stop();
  await selectLegacy(page, c.id, 'local');
  await page.locator('[onclick="asycOver()"]').click();
  await expect(page.locator('.layui-layer-dialog')).toContainText((await dictionary(page)).messages['remoteStr.asycFail']);
});

test('api getCmdRemote node label', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  const original = (await dictionary(page)).lang;
  async function setLanguage(lang) {
    const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
    expect((await res.json()).success).toBe(true);
  }
  try {
    await setLanguage('en_US');
    expect((await dictionary(page)).lang).toBe('en_US');
    const tree = (await (await page.request.get(endpoint + '/getCmdRemote')).json()).obj;
    const label = tree.find(node => node.value === a.id).name;
    expect(label).toContain(a.server.host);
    expect(label).toContain(a.descr);
    expect(label).not.toMatch(/[【】]/);
  } finally {
    await setLanguage(original);
  }
});

test('legacy check runs local after remote', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  const local = (await dictionary(page)).messages['remoteStr.local'];
  await page.goto(endpoint + '?legacy=1');
  await page.locator('[onclick="cmdGroup()"]').click();
  const picker = page.locator('#remoteCmdSelectId');
  await picker.locator('xm-select').click();
  for (const id of [a.id, 'local']) await picker.locator('.xm-option[value="' + id + '"]').click();
  await page.locator('.layui-layer-title:visible').first().click();
  await expect(page.locator('#cmdForm select[name="cmd"]')).toHaveValue('check');
  await page.locator('[onclick="cmdOver()"]').click();
  const result = page.locator('.layui-layer-dialog .layui-layer-content');
  await expect(result).toContainText(a.address + '> ok');
  const output = await result.innerText();
  expect(output.indexOf(local + '>')).toBeGreaterThan(output.indexOf(a.address + '>'));
  expect(output.split(local + '>')[1].trim(), output).not.toBe('');
});

test('api cmdOver without remoteId fails', async ({ page }) => {
  await login(page);
  const messages = (await dictionary(page)).messages;
  expect(await post(page, 'cmdOver', { cmd: 'check' })).toMatchObject({
    success: false, msg: messages['remoteStr.noSelect'],
  });
});

test('api cmdOver interval out of range', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  const messages = (await dictionary(page)).messages;
  for (const interval of ['-1', '61', 'abc']) {
    expect(await post(page, 'cmdOver', { remoteId: a.id, cmd: 'reload', interval })).toMatchObject({
      success: false, msg: messages['remoteStr.intervalRange'],
    });
  }
  expect(a.server.calls.filter(call => call.path === '/adminPage/conf/reload')).toEqual([]);
});
