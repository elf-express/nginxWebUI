const { test: base, expect } = require('@playwright/test');
const { login, csrfPost, TEST_CAPTCHA, TEST_DATA_DIR, createLimitedAdmin, newSessionAs, apiPost } = require('./helpers');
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
    const groups = [];
    async function group(name, parentId = '') {
      expect((await post(page, 'addGroupOver', { name, parentId })).success).toBe(true);
      const rows = (await (await page.request.get(endpoint + '/allTable')).json()).data;
      const { id } = rows.find(row => row.type === 1 && row.descr === name);
      groups.unshift(id);
      return id;
    }
    async function add(label, parentId = '') {
      const server = await startRemoteStub();
      servers.add(server);
      const { host: ip, port } = server;
      const descr = 'e547-' + label + '-' + port;
      const form = { protocol: 'http', name: 'stub-user', pass: 'stub-password', code: TEST_CAPTCHA, descr, ip, port, parentId };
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
      await use({ add, group });
    } finally {
      try {
        for (const id of ids) expect((await post(page, 'del', { id })).success).toBe(true);
        for (const id of groups) expect((await post(page, 'delGroup', { id })).success).toBe(true);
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

async function operations(page, action) {
  const { messages } = await dictionary(page);
  const t = (key, ...args) => messages['remoteStr.' + key].replace(/\{(\d+)\}/g, (_, n) => args[n]);
  const requests = { asyc: [], cmdOver: [], getCmdRemote: [] };
  page.on('request', req => {
    for (const key of Object.keys(requests)) {
      if (new URL(req.url()).pathname === endpoint + '/' + key) requests[key].push(req);
    }
  });
  const dialogs = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await page.goto(endpoint);
  const modal = page.locator('.ant-modal-content:visible').filter({ has: page.locator('#asyc-from, #cmd-servers') });
  const result = page.locator('.ant-modal-content:visible:has(.command-output)');
  const submit = modal.locator('.ant-modal-footer .ant-btn-primary');
  const confirm = page.locator('.ant-modal-confirm:visible');
  const ok = confirm.locator('.ant-btn-primary');
  const cancel = confirm.locator('.ant-btn-default');
  const checks = modal.locator('.ant-checkbox-group input');
  const picker = id => modal.locator('.ant-select:has(#' + id + ')');
  const dropdown = page.locator('.ant-select-dropdown:visible');
  const tree = dropdown.locator('.ant-select-tree-title');
  async function open(which) {
    const button = page.locator('.spa-toolbar [data-action=' + which + ']');
    await expect(button).toBeVisible();
    const loaded = page.waitForResponse(res => new URL(res.url()).pathname === endpoint + '/getCmdRemote');
    await button.click();
    expect((await (await loaded).json()).success).toBe(true);
    await expect(modal.locator('.ant-modal-title')).toHaveText(t(which === 'cmd' ? 'cmdOver' : 'asycSelect'));
  }
  async function close() {
    await modal.locator('.ant-modal-footer .ant-btn-default').click();
    await expect(modal).toBeHidden();
  }
  async function pick(id, ...labels) {
    // The center can hit a selected tag’s remove button when reopening a multi-select.
    await picker(id).locator('.ant-select-selector').click({ position: { x: 4, y: 4 } });
    for (const label of labels) {
      if (id === 'asyc-from') await tree.filter({ hasText: label }).click();
      else await dropdown.locator('.ant-select-tree-treenode').filter({ hasText: label })
        .locator('.ant-select-tree-checkbox').click();
    }
    if (id !== 'asyc-from') await modal.locator('.ant-modal-title').click();
    await expect(dropdown).toHaveCount(0);
  }
  async function choose(cmd) {
    await picker('cmd-select').click();
    await dropdown.getByText(t(cmd), { exact: true }).click();
    await expect(dropdown).toHaveCount(0);
  }
  async function warn(key) {
    await submit.click();
    await expect(page.locator('.ant-message-warning').last()).toHaveText(t(key));
  }
  async function setup(...targets) {
    await pick('asyc-from', t('local'));
    await pick('asyc-to', ...targets);
    await checks.first().check();
  }
  await open(action);
  return { t, messages, requests, dialogs, modal, result, submit, confirm, ok, cancel, checks, picker,
    dropdown, tree, open, close, pick, choose, warn, setup };
}

test('asyc dialog and select all', async ({ page, nodes }) => {
  const g = await nodes.group('e547-G');
  const a = await nodes.add('A', g);
  const b = await nodes.add('B', await nodes.group('e547-G2', g));
  const ui = await operations(page, 'asyc');
  expect(ui.requests.getCmdRemote).toHaveLength(1);
  const from = ui.picker('asyc-from');
  await from.click();
  await ui.dropdown.getByText('e547-G', { exact: true }).click();
  await expect(from.locator('.ant-select-selection-item')).toHaveCount(0);
  await ui.dropdown.getByText(ui.t('local'), { exact: true }).click();
  await expect(ui.dropdown).toHaveCount(0);
  await expect(from).toContainText(ui.t('local'));
  const all = ui.modal.locator('.ant-modal-footer input');
  await all.check();
  await expect(ui.modal.locator('.ant-checkbox-group input:checked')).toHaveCount(9);
  await all.uncheck();
  await expect(ui.modal.locator('.ant-checkbox-group input:checked')).toHaveCount(0);
  await ui.pick('asyc-to', /^e547-G$/);
  await ui.checks.first().check();
  await ui.checks.nth(1).check();
  await expect(ui.modal.locator('.ant-modal-footer .ant-checkbox-indeterminate')).toHaveCount(1);
  await ui.submit.click();
  const sent = page.waitForRequest('**/adminPage/remote/asyc');
  await ui.ok.click();
  expect(new URLSearchParams((await sent).postData()).getAll('remoteId').sort()).toEqual([a.id, b.id].sort());
  await expect(ui.confirm).toBeHidden();
  await ui.close();
  const c = await nodes.add('C');
  await ui.open('asyc');
  await ui.picker('asyc-to').click();
  await expect(ui.tree.filter({ hasText: c.descr })).toBeVisible();
  expect(ui.requests.getCmdRemote).toHaveLength(2);
});

test('asyc checks and confirm', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  await nodes.group('e547-E');
  const ui = await operations(page, 'asyc');
  await ui.warn('noChoice');
  await ui.pick('asyc-from', ui.t('local'));
  await ui.pick('asyc-to', 'e547-E');
  await ui.warn('noChoice');
  await ui.pick('asyc-to', ui.t('local'));
  await ui.warn('noData');
  await ui.checks.first().check();
  await ui.warn('asycSameServer');
  await ui.pick('asyc-to', ui.t('local'), a.descr);
  await ui.checks.nth(1).check();
  await ui.submit.click();
  await expect(ui.confirm).toContainText(ui.t('asycConfirm', ui.t('dataBasic') + ', ' + ui.t('dataHttp'), 1));
  await ui.cancel.click();
  await expect(ui.confirm).toBeHidden();
  expect(ui.requests.asyc).toHaveLength(0);
  await ui.submit.click();
  await ui.ok.click();
  await expect(page.locator('.ant-message-success')).toHaveText(ui.t('asycSuccess'));
  expect(ui.requests.asyc).toHaveLength(1);
});

test('asyc partial failure in vue', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  const b = await nodes.add('B');
  const c = await nodes.add('C');
  failPush(b);
  await c.stop();
  const ui = await operations(page, 'asyc');
  await ui.setup(a.descr, b.descr, c.descr);
  await ui.submit.click();
  const response = page.waitForResponse('**/adminPage/remote/asyc');
  await ui.ok.dblclick();
  expect((await (await response).json()).obj.failed.map(n => n.id).sort()).toEqual([b.id, c.id].sort());
  const alert = ui.modal.locator('.ant-alert-error');
  for (const node of [b, c]) {
    await expect(alert.locator('.ant-alert-message')).toContainText(node.address);
    await expect(alert.locator('li').filter({ hasText: node.descr })).toContainText(node.address);
  }
  await expect(alert).not.toContainText(a.address);
  expect(ui.requests.asyc).toHaveLength(1);
  expect(a.server.calls.filter(c => c.path === pushPath)).toHaveLength(1);
  await ui.pick('asyc-to', b.descr, c.descr);
  await ui.submit.click();
  await ui.ok.click();
  await expect(page.locator('.ant-message-success')).toHaveText(ui.t('asycSuccess'));
  await expect(alert).toHaveCount(0);
  await expect(ui.checks.first()).toBeChecked();
  await expect(ui.picker('asyc-to')).toContainText(a.descr);
});

test('asyc failure alias literal', async ({ page, nodes }) => {
  const c = await nodes.add('C');
  await c.rename(alias);
  await c.stop();
  const ui = await operations(page, 'asyc');
  await ui.setup(alias);
  await expect(ui.picker('asyc-to')).toContainText(alias);
  await ui.submit.click();
  await ui.ok.click();
  await expect(ui.modal.locator('.ant-alert-error li')).toContainText(alias);
  await expect(page.locator('.ant-modal img')).toHaveCount(0);
  expect(ui.dialogs).toEqual([]);
});

test('node label literal in picker', async ({ page, nodes }) => {
  const a = await nodes.add('<b>test</b>');
  const ui = await operations(page, 'cmd');
  await ui.picker('cmd-servers').click();
  await expect(ui.tree.filter({ hasText: a.descr })).toHaveText(ui.t('nodeLabel', a.server.host, a.descr));
  await expect(ui.dropdown.locator('b')).toHaveCount(0);
});

test('cmd dialog options and validation', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  await nodes.group('e547-E');
  const ui = await operations(page, 'cmd');
  expect(ui.requests.getCmdRemote).toHaveLength(1);
  const { startCmds, stopCmds } = (await (await page.request.get(endpoint + '/pageData')).json()).obj;
  await ui.picker('cmd-select').click();
  await expect(ui.dropdown.locator('.ant-select-item-group')).toHaveText([ui.t('nginxStart'), ui.t('nginxStop')]);
  await expect(ui.dropdown.locator('.ant-select-item-option-content')).toHaveText([
    ...['check', 'replace', 'reload', 'update'].map(k => ui.t(k)), ...startCmds, ...stopCmds,
  ]);
  await ui.picker('cmd-select').click();
  await expect(ui.dropdown).toHaveCount(0);
  await ui.warn('noSelect');
  await ui.pick('cmd-servers', 'e547-E');
  await ui.warn('noSelect');
  expect(ui.requests.cmdOver).toHaveLength(0);
  await ui.pick('cmd-servers', a.descr);
  await ui.close();
  await ui.open('cmd');
  expect(ui.requests.getCmdRemote).toHaveLength(2);
  await expect(ui.picker('cmd-servers').locator('.ant-select-selection-item')).toHaveCount(0);
});

test('cmd interval rules', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  const ui = await operations(page, 'cmd');
  await ui.pick('cmd-servers', a.descr);
  const input = page.locator('#cmd-interval');
  await expect(input).toHaveCount(0);
  await ui.submit.click();
  await ui.result.locator('.ant-modal-footer button').click();
  expect(new URLSearchParams(ui.requests.cmdOver[0].postData()).has('interval')).toBe(false);
  await ui.choose('reload');
  await expect(input).toHaveValue('1');
  for (const value of ['1.5', '-1', '61']) {
    await input.fill(value);
    await ui.warn('intervalRange');
  }
  expect(ui.requests.cmdOver).toHaveLength(1);
});

test('cmd update confirm', async ({ page, nodes }) => {
  const ui = await operations(page, 'cmd');
  await ui.pick('cmd-servers', ui.t('local'));
  await ui.choose('update');
  await ui.submit.click();
  await expect(ui.confirm).toContainText(ui.t('updateConfirm'));
  await ui.cancel.click();
  await expect(ui.confirm).toBeHidden();
  expect(ui.requests.cmdOver).toHaveLength(0);
  await ui.submit.click();
  await ui.ok.click();
  await expect(ui.result).toContainText(ui.t('notAllow'));
});

test('cmd result literal in separate window', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  a.server.set('/adminPage/conf/checkBase', (_, res) => res.end(JSON.stringify({ success: true, obj: alias + ' ok' })));
  const ui = await operations(page, 'cmd');
  await ui.pick('cmd-servers', a.descr);
  await ui.submit.dblclick();
  await expect(ui.result.locator('.ant-modal-title')).toHaveText(ui.t('cmdOver'));
  const buttons = ui.result.locator('.ant-modal-footer button');
  await expect(buttons).toHaveCount(1);
  expect((await buttons.innerText()).replace(/\s/g, '')).toBe(ui.messages['commonStr.ok'].replaceAll('&nbsp;', '').trim());
  const line = ui.result.locator('.command-output > div').first();
  expect(await line.locator('.command-output-em').textContent()).toBe(a.address + '> ');
  expect(await line.textContent()).toBe(a.address + '> ' + alias + ' ok');
  await expect(ui.result.locator('img')).toHaveCount(0);
  expect(ui.dialogs).toEqual([]);
  expect(ui.requests.cmdOver).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(ui.result).toBeHidden();
  await expect(ui.picker('cmd-servers')).toContainText(a.descr);
});

test('cmd check runs every node', async ({ page, nodes }) => {
  const a = await nodes.add('A');
  const ui = await operations(page, 'cmd');
  await ui.pick('cmd-servers', a.descr, ui.t('local'));
  await ui.submit.click();
  const lines = ui.result.locator('.command-output > div:has(.command-output-em)');
  await expect(lines).toHaveCount(2);
  await expect(lines.filter({ hasText: a.address })).toHaveText(a.address + '> ok');
  await expect(lines.filter({ hasText: ui.t('local') })).toHaveText(/>\s*\S+/);
  await ui.result.locator('.ant-modal-close').click();
  await expect(ui.result).toBeHidden();
  await expect(ui.picker('cmd-servers')).toContainText(a.descr);
  await expect(ui.picker('cmd-servers')).toContainText(ui.t('local'));
});

test('english sync and cmd texts', async ({ page, nodes }) => {
  const original = (await dictionary(page)).lang;
  async function setLang(lang) {
    expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
  }
  try {
    await setLang('en_US');
    const a = await nodes.add('A');
    await a.stop();
    const ui = await operations(page, 'asyc');
    async function english() {
      for (const text of await page.locator('.ant-modal:visible, .ant-message:visible').allInnerTexts()) {
        expect(text).not.toMatch(/[㐀-鿿]/);
      }
    }
    await ui.setup(ui.t('local'));
    await ui.warn('asycSameServer');
    await english();
    await ui.pick('asyc-to', ui.t('local'), a.descr);
    await ui.submit.click();
    await expect(ui.confirm).toContainText(ui.t('asycConfirm', ui.t('dataBasic'), 1));
    await english();
    await ui.ok.click();
    await expect(ui.modal.locator('.ant-alert-error')).toContainText(ui.t('asycPartialFail', a.address));
    await english();
    await ui.close();
    await ui.open('cmd');
    await ui.pick('cmd-servers', ui.t('local'));
    await ui.choose('reload');
    await page.locator('#cmd-interval').fill('-1');
    await ui.warn('intervalRange');
    await english();
    await ui.choose('update');
    await ui.submit.click();
    await expect(ui.confirm).toContainText(ui.t('updateConfirm'));
    await english();
    await ui.ok.click();
    await expect(ui.result).toContainText(ui.t('notAllow'));
    await english();
  } finally {
    await setLang(original);
  }
});

const monitorTest = test.extend({
  limited: async ({ page, browser, nodes }, use) => {
    const name = 'e547-' + Date.now();
    const pass = 'Limited1234';
    const id = await createLimitedAdmin(page.request, { name, pass });
    let context;
    try {
      context = await newSessionAs(browser, name, pass);
      await use(await context.newPage());
    } finally {
      if (context) await context.close();
      await apiPost(page.request, '/adminPage/admin/del', { form: { id } });
    }
  },
  smtpPassword: async ({ settings, page }, use) => {
    if (settings.smtp.mail_passSet) return use(undefined);
    // Only the isolated SQLite suite runs this spec. The API cannot clear a temporary password.
    const { DatabaseSync } = require('node:sqlite');
    const { randomUUID } = require('node:crypto');
    const temporary = randomUUID();
    const db = new DatabaseSync(TEST_DATA_DIR + '/sqlite.db');
    try {
      const row = db.prepare("SELECT id, value FROM setting WHERE key = 'mail_pass'").get();
      try {
        await use(temporary);
      } finally {
        if (row) db.prepare("UPDATE setting SET value = ? WHERE id = ? AND key = 'mail_pass' AND value = ?").run(row.value, row.id, temporary);
        else db.prepare("DELETE FROM setting WHERE key = 'mail_pass' AND value = ?").run(temporary);
        expect((await mailApi(page, 'getMailSetting')).mail_passSet).toBe(false);
      }
    } finally {
      db.close();
    }
  },
  settings: async ({ page, nodes }, use) => {
    const { mail, nginxMonitor } = (await post(page, 'nginxStatus', {})).obj;
    const smtp = await mailApi(page, 'getMailSetting');
    try {
      await use({ nginxMonitor, smtp });
    } finally {
      await post(page, 'nginxOver', { mail: mail ?? '', nginxMonitor });
      const form = {};
      for (const key of ['mail_host', 'mail_port', 'mail_user', 'mail_from', 'mail_ssl', 'mail_interval']) {
        form[key] = smtp[key] ?? '';
      }
      // E-561 never returns the password. An empty value preserves the current secret.
      await mailApi(page, 'updateMailSetting', { ...form, mail_pass: '' });
    }
  },
});

async function mailApi(page, path, form = {}) {
  const body = await (await csrfPost(page, '/adminPage/admin/' + path, { form })).json();
  expect(body.success).toBe(true);
  return body.obj;
}

async function monitorDialog(page) {
  const dict = await page.request.get('/adminPage/i18n', { headers: { 'X-Local-Page': 'remote' } });
  const { messages } = (await dict.json()).obj;
  await page.goto(endpoint);
  const button = page.locator('.spa-toolbar [data-action=monitor]');
  const modal = page.locator('.ant-modal-content:visible:has(#monitor-mail)');
  const mail = modal.locator('#monitor-mail');
  const select = modal.locator('.ant-select:has(#monitor-switch)');
  const state = select.locator('.ant-select-selection-item');
  const submit = modal.locator('.ant-modal-footer .ant-btn-primary');
  const smtp = page.locator('.ant-modal-content:visible:has(#mail_host)');
  async function open() {
    await expect(button).toHaveText(messages['remoteStr.nginxMonitor']);
    await button.click();
    await expect(modal.locator('.ant-modal-title')).toHaveText(messages['remoteStr.nginxMonitor']);
  }
  async function toggle(on) {
    await select.locator('.ant-select-selector').click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').nth(on ? 1 : 0).click();
    await expect(state).toHaveText(messages[on ? 'commonStr.open' : 'commonStr.close']);
  }
  const action = key => modal.getByRole('button', { name: messages['remoteStr.' + key], exact: true }).click();
  await open();
  return { button, modal, mail, state, submit, smtp, messages, open, toggle, action };
}

monitorTest('toolbar opens cmd and asyc for both roles and monitor for super admin', async ({ page, limited }) => {
  for (const p of [page, limited]) {
    const ui = await operations(p, 'cmd');
    const bar = p.locator('.spa-toolbar');
    await expect(bar.locator('[data-action=add-remote]')).toBeVisible();
    await expect(bar.locator('[data-action=add-group]')).toHaveCount(p === page ? 1 : 0);
    await ui.close();
    await ui.open('asyc');
    await ui.close();
    if (p === limited) {
      await expect(bar.locator('[data-action=monitor]')).toHaveCount(0);
      continue;
    }
    await bar.locator('[data-action=monitor]').click({ timeout: 5000 });
    await expect(p.locator('.ant-modal:visible .ant-modal-title')).toHaveText(ui.t('nginxMonitor'));
  }
});

monitorTest('monitor dialog loads saves and errors', async ({ page, settings }) => {
  expect(settings.nginxMonitor).toBe('false');
  const ui = await monitorDialog(page);
  await expect(ui.state).toHaveText(ui.messages['commonStr.close']);
  await expect(ui.mail).toHaveAttribute('placeholder', ui.messages['remoteStr.mailMany']);
  await ui.mail.fill('a@b.c');
  await ui.toggle(true);
  await ui.submit.click();
  await expect(ui.modal).toBeHidden();
  await ui.open();
  await expect(ui.mail).toHaveValue('a@b.c');
  await expect(ui.state).toHaveText(ui.messages['commonStr.open']);
  await ui.modal.locator('.ant-modal-footer .ant-btn-default').click();
  await expect(ui.modal).toBeHidden();
  await page.route('**/remote/nginxStatus', route => route.fulfill({ status: 500 }));
  await ui.button.click();
  await expect(page.locator('.ant-message-error')).toHaveText(ui.messages['commonStr.errorInfo']);
  await expect(page.locator('.ant-modal:visible')).toHaveCount(0);
});

monitorTest('monitor mail check only when on', async ({ page, settings }) => {
  const requests = [];
  page.on('request', req => { if (req.url().endsWith('/remote/nginxOver')) requests.push(req.postData()); });
  const ui = await monitorDialog(page);
  await ui.toggle(true);
  await ui.mail.fill('abc');
  await ui.submit.click();
  await expect(page.locator('.ant-message-warning')).toHaveText(ui.messages['remoteStr.emailTips']);
  expect(requests).toEqual([]);
  await ui.toggle(false);
  await ui.mail.clear();
  await ui.submit.click();
  await expect(ui.modal).toBeHidden();
  expect(requests).toEqual(['mail=&nginxMonitor=false']);
  await ui.open();
  await expect(ui.mail).toHaveValue('');
  await expect(ui.state).toHaveText(ui.messages['commonStr.close']);
});

async function expectMailDenied(limited, path, form = {}) {
  await limited.goto(endpoint);
  await expect(limited.locator('[role=switch][data-row-id=local]')).toBeDisabled();
  await expect(limited.locator('.spa-toolbar [data-action=monitor]')).toHaveCount(0);
  const { messages } = await dictionary(limited);
  const result = await (await csrfPost(limited, '/adminPage/admin/' + path, { form })).json();
  expect(result).toMatchObject({ success: false, msg: messages['loginStr.notPermission'] });
}

monitorTest('test mail flows', async ({ page, limited, settings }) => {
  await mailApi(page, 'updateMailSetting', { mail_host: '', mail_port: '', mail_from: '', mail_user: '', mail_pass: '', mail_ssl: 'false', mail_interval: '' });
  const ui = await monitorDialog(page);
  const confirm = page.locator('.ant-modal-confirm:visible');
  async function send(value) {
    await ui.mail.fill(value);
    await ui.action('testMail');
    await expect(confirm).toContainText(ui.messages['remoteStr.testSend']);
    await confirm.locator('.ant-btn-primary').click();
    await expect(confirm).toBeHidden();
  }
  let requests = 0;
  page.on('request', req => { if (req.url().endsWith('/admin/testMail')) requests++; });
  await send('abc');
  await expect(page.locator('.ant-message-warning')).toHaveText(ui.messages['remoteStr.emailTips']);
  expect(requests).toBe(0);
  const response = page.waitForResponse('**/admin/testMail');
  await send('a@b.c');
  const body = await (await response).json();
  expect(body.success).toBe(false);
  expect(body.msg).toBeTruthy();
  await expect(page.locator('.ant-message-error')).toHaveText(body.msg);
  expect(requests).toBe(1);
  await expectMailDenied(limited, 'testMail', { mail: 'a@b.c' });
});

monitorTest('smtp super admin only', async ({ page, limited, settings, nodes, smtpPassword }) => {
  const form = { mail_host: 'smtp.e547.test', mail_port: '2525', mail_from: 'a@e547.test', mail_user: 'e547-user', mail_interval: '7' };
  await mailApi(page, 'updateMailSetting', { ...form, mail_ssl: 'false', mail_pass: '' });
  async function edit(port, password) {
    const ui = await monitorDialog(page);
    await ui.action('setSmtp');
    for (const [key, value] of Object.entries(form)) await expect(ui.smtp.locator('#' + key)).toHaveValue(value);
    await expect(ui.smtp.locator('.ant-select:has(#mail_ssl) .ant-select-selection-item')).toHaveText(ui.messages['commonStr.close']);
    await expect(ui.smtp.locator('#mail_pass')).toHaveValue('');
    await expect(ui.smtp.locator('.mail-hint')).toHaveText(ui.messages[password ? 'mailStr.passUnset' : 'mailStr.passSet']);
    if (password) await ui.smtp.locator('#mail_pass').fill(password);
    await ui.smtp.locator('#mail_port').fill(port);
    await ui.smtp.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(ui.smtp).toBeHidden();
    await ui.action('setSmtp');
    await expect(ui.smtp.locator('#mail_port')).toHaveValue(port);
    form.mail_port = port;
  }
  await edit('2626', smtpPassword);
  await expectMailDenied(limited, 'getMailSetting');
  await expect(limited.locator('#mail_host')).toHaveCount(0);
  const node = await nodes.add('smtp');
  expect((await post(page, 'change', { id: node.id })).success).toBe(true);
  try {
    await edit('2727');
  } finally {
    expect((await post(page, 'change', { id: 'local' })).success).toBe(true);
  }
  expect((await mailApi(page, 'getMailSetting')).mail_port).toBe('2727');
  expect(node.server.calls.filter(call => call.path.endsWith('/updateMailSetting'))).toHaveLength(0);
});

test('english monitor and smtp texts', async ({ page, nodes }) => {
  const original = (await dictionary(page)).lang;
  const setLang = async lang => {
    expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
  };
  try {
    await setLang('en_US');
    const ui = await monitorDialog(page);
    await ui.action('setSmtp');
    await expect(ui.smtp.locator('#mail_host')).toBeVisible();
    for (const modal of [ui.modal, ui.smtp]) {
      await expect(modal).not.toContainText(/[\u3400-\u9fff]/);
      for (const placeholder of await modal.locator('[placeholder]').evaluateAll(els => els.map(el => el.placeholder))) {
        expect(placeholder).not.toMatch(/[\u3400-\u9fff]/);
      }
    }
  } finally {
    await setLang(original);
  }
});
