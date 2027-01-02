const { test: base, expect } = require('@playwright/test');
const { login, csrfPost, TEST_CAPTCHA, TEST_DATA_DIR, createLimitedAdmin, newSessionAs, apiPost } = require('./helpers');
const { fixturePass } = require('./test-env');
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
      const form = { protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA, descr, ip, port, parentId: '' };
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
      // 每一筆都試著刪，失敗的最後一起報；本體的錯誤由 Playwright 另外記錄，不會被蓋掉
      const errors = [];
      const remove = async (path, id) => {
        try {
          expect((await post(page, path, { id })).success).toBe(true);
        } catch (error) {
          errors.push(new Error(path + ' ' + id + ': ' + error.message, { cause: error }));
        }
      };
      try {
        for (const id of ids) await remove('del', id);
        if (errors.length) throw new AggregateError(errors, 'cleanup failed: ' + errors.map(error => error.message).join(' | '));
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

test('cmd update rejected by api', async ({ page, nodes }) => {
  const a = await nodes.add('update');
  const { messages } = await dictionary(page);
  const result = await post(page, 'cmdOver', { remoteId: a.id, cmd: 'update' });
  expect(result).toMatchObject({ success: false, msg: messages['remoteStr.cmdInvalid'] });
  expect(a.server.calls.filter(call => call.path === '/adminPage/conf/update')).toHaveLength(0);
});

test('english sync and cmd errors', async ({ page, nodes }) => {
  const original = (await dictionary(page)).lang;
  async function setLang(lang) {
    expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
  }
  try {
    await setLang('en_US');
    const { messages } = await dictionary(page);
    const a = await nodes.add('A');
    await a.stop();
    const failed = await sync(page, a);
    expect(failed.success).toBe(false);
    expect(failed.msg).toContain(messages['remoteStr.asycPartialFail'].replace('{0}', a.address));
    const rejected = await post(page, 'cmdOver', { remoteId: 'local', cmd: 'update' });
    expect(rejected).toMatchObject({ success: false, msg: messages['remoteStr.cmdInvalid'] });
    for (const { msg } of [failed, rejected]) expect(msg).not.toMatch(/[㐀-鿿]/);
  } finally {
    await setLang(original);
  }
});

const monitorTest = test.extend({
  limited: async ({ page, browser, nodes }, use) => {
    const name = 'e547-' + Date.now();
    const pass = fixturePass('limited1234');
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
    const db = new DatabaseSync(TEST_DATA_DIR + '/sqlite.db', { timeout: 5000 });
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

const SMTP_FORM = { mail_host: 'smtp.e547.test', mail_port: '2525', mail_from: 'a@e547.test', mail_user: 'e547-user', mail_interval: '7' };

/** 「管理員管理」頁的 SMTP 設定卡片：SMTP、收件人與「Nginx 停止時寄信」的開關 */
async function smtpCard(page) {
  const dict = await page.request.get('/adminPage/i18n', { headers: { 'X-Local-Page': 'remote' } });
  const { messages } = (await dict.json()).obj;
  const card = page.locator('#smtp-card');
  const mail = card.locator('#mail_recipient');
  const master = card.locator('#mail_master');
  const save = card.locator('#smtp-save');
  const alert = card.locator('#smtp-alert');
  async function open() {
    await page.goto('/adminPage/admin');
    await expect(card.locator('#smtp-title')).toHaveText(messages['mailStr.settingTitle']);
    await expect(mail).toBeVisible();
  }
  async function toggle(on) {
    await master.click();
    await expect(master).toBeChecked({ checked: on });
  }
  await open();
  return { card, mail, master, save, alert, messages, open, toggle };
}

monitorTest('recipients and the switch load save and error', async ({ page, settings, smtpPassword }) => {
  expect(settings.nginxMonitor).toBe('false');
  await mailApi(page, 'updateMailSetting', { ...SMTP_FORM, mail_ssl: 'false', mail_pass: smtpPassword ?? '' });
  const ui = await smtpCard(page);
  await expect(ui.master).not.toBeChecked();
  await expect(ui.mail).toHaveAttribute('placeholder', ui.messages['remoteStr.mailMany']);
  await ui.mail.fill('a@b.c');
  await ui.toggle(true);
  await ui.save.click();
  await expect(ui.alert).toContainText(ui.messages['mailStr.saved']);
  await ui.open();
  await expect(ui.mail).toHaveValue('a@b.c');
  await expect(ui.master).toBeChecked();
  await page.route('**/remote/nginxStatus', route => route.fulfill({ status: 500 }));
  await page.reload();
  await expect(ui.card.locator('#smtp-error')).toContainText(ui.messages['mailStr.loadFailed']);
  await expect(ui.mail).toHaveCount(0);
});

monitorTest('malformed recipients are not sent and blank ones only when off', async ({ page, settings, smtpPassword }) => {
  await mailApi(page, 'updateMailSetting', { ...SMTP_FORM, mail_ssl: 'false', mail_pass: smtpPassword ?? '' });
  const requests = [];
  page.on('request', req => { if (req.url().endsWith('/remote/nginxOver')) requests.push(req.postData()); });
  const ui = await smtpCard(page);
  const help = ui.card.locator('#mail_recipient-help');
  await ui.toggle(true);
  await ui.mail.fill('abc');
  await ui.save.click();
  await expect(help).toHaveText(ui.messages['remoteStr.emailTips']);
  expect(requests).toEqual([]);
  await ui.mail.clear();
  await expect(help).toHaveCount(0);
  await ui.save.click();
  await expect(help).toHaveText(ui.messages['mailStr.needRecipient']);
  expect(requests).toEqual([]);
  await ui.toggle(false);
  await ui.save.click();
  await expect(ui.alert).toContainText(ui.messages['mailStr.saved']);
  expect(requests).toEqual(['mail=&nginxMonitor=false']);
  await ui.open();
  await expect(ui.mail).toHaveValue('');
  await expect(ui.master).not.toBeChecked();
});

async function expectMailDenied(limited, path, form = {}) {
  await limited.goto(endpoint);
  const { messages } = await dictionary(limited);
  const result = await (await csrfPost(limited, '/adminPage/admin/' + path, { form })).json();
  expect(result).toMatchObject({ success: false, msg: messages['loginStr.notPermission'] });
}

monitorTest('test mail flows', async ({ page, limited, settings }) => {
  await mailApi(page, 'updateMailSetting', { mail_host: '', mail_port: '', mail_from: '', mail_user: '', mail_pass: '', mail_ssl: 'false', mail_interval: '' });
  const ui = await smtpCard(page);
  const confirm = page.locator('.ant-modal-confirm:visible');
  async function send(value) {
    await ui.mail.fill(value);
    await ui.card.getByRole('button', { name: ui.messages['remoteStr.testMail'], exact: true }).click();
    await expect(confirm).toContainText(ui.messages['remoteStr.testSend']);
    await confirm.locator('.ant-btn-primary').click();
    await expect(confirm).toBeHidden();
  }
  let requests = 0;
  page.on('request', req => { if (req.url().endsWith('/admin/testMail')) requests++; });
  await send('abc');
  await expect(ui.card.locator('#mail_recipient-help')).toHaveText(ui.messages['remoteStr.emailTips']);
  expect(requests).toBe(0);
  const response = page.waitForResponse('**/admin/testMail');
  await send('a@b.c');
  const body = await (await response).json();
  expect(body.success).toBe(false);
  expect(body.msg).toBeTruthy();
  // 卡片已寫明測試失敗，後端訊息開頭的「錯誤:」不重複顯示
  const reason = body.msg.replace(ui.messages['commonStr.error'] + ':', '').trim();
  await expect(ui.alert).toHaveText(ui.messages['mailStr.testFailed'].replace('{0}', () => reason));
  expect(requests).toBe(1);
  await expectMailDenied(limited, 'testMail', { mail: 'a@b.c' });
});

monitorTest('smtp super admin only', async ({ page, limited, settings, nodes, smtpPassword }) => {
  const form = { ...SMTP_FORM };
  await mailApi(page, 'updateMailSetting', { ...form, mail_ssl: 'false', mail_pass: '' });
  async function edit(port, password) {
    const ui = await smtpCard(page);
    for (const [key, value] of Object.entries(form)) await expect(ui.card.locator('#' + key)).toHaveValue(value);
    await expect(ui.card.locator('.ant-select:has(#mail_ssl) .ant-select-selection-item')).toHaveText(ui.messages['commonStr.close']);
    await expect(ui.card.locator('#mail_pass')).toHaveValue('');
    await expect(ui.card.locator('#mail_pass-hint')).toHaveText(ui.messages[password ? 'mailStr.passUnset' : 'mailStr.passSet']);
    if (password) await ui.card.locator('#mail_pass').fill(password);
    await ui.card.locator('#mail_port').fill(port);
    await ui.save.click();
    await expect(ui.alert).toContainText(ui.messages['mailStr.saved']);
    await ui.open();
    await expect(ui.card.locator('#mail_port')).toHaveValue(port);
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
  // 卡片一次存兩個端點，都只寫本機
  expect(node.server.calls.filter(call => /\/(updateMailSetting|nginxOver)$/.test(call.path))).toHaveLength(0);
});

test('english smtp card texts', async ({ page, nodes }) => {
  const original = (await dictionary(page)).lang;
  const setLang = async lang => {
    expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
  };
  try {
    await setLang('en_US');
    const { card } = await smtpCard(page);
    await expect(card).not.toContainText(/[\u3400-\u9fff]/);
    const placeholders = await card.locator('[placeholder]').evaluateAll(els => els.map(el => el.placeholder));
    expect(placeholders.filter(Boolean)).not.toEqual([]);
    for (const placeholder of placeholders) expect(placeholder).not.toMatch(/[\u3400-\u9fff]/);
  } finally {
    await setLang(original);
  }
});
