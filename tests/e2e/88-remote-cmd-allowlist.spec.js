const { test: base, expect } = require('@playwright/test');
const { login, csrfPost, TEST_CAPTCHA } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const endpoint = '/adminPage/remote';
const dictionary = async page => (await (await page.request.get('/adminPage/i18n')).json()).obj;

async function post(page, path, form) {
  const response = await csrfPost(page, endpoint + '/' + path, { form });
  expect(response.status()).toBe(200);
  return response.json();
}

const test = base.extend({
  node: async ({ page }, use) => {
    await login(page);
    const server = await startRemoteStub();
    const { host: ip, port, calls } = server;
    const descr = 'e575-' + port;
    let id;
    try {
      const form = { protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA, descr, ip, port, parentId: '' };
      expect((await post(page, 'addOver', form)).success).toBe(true);
      const rows = (await (await page.request.get(endpoint + '/allTable')).json()).data;
      id = rows.find(row => row.ip === ip && row.port === port).id;
      await use({ id, calls });
    } finally {
      try {
        if (id) expect((await post(page, 'del', { id })).success).toBe(true);
      } finally {
        await server.close();
      }
    }
  },
});

test('update rejected before interval', async ({ page, node }) => {
  const { messages } = await dictionary(page);
  const requests = () => node.calls.filter(call => call.path.startsWith('/adminPage/conf/'));
  expect(requests()).toHaveLength(0);
  const result = await post(page, 'cmdOver', { remoteId: 'local,' + node.id, cmd: 'update', interval: '99' });
  expect(result).toMatchObject({ success: false, msg: messages['remoteStr.cmdInvalid'] });
  expect(requests()).toHaveLength(0);
});

test('arbitrary commands rejected', async ({ page, node }) => {
  const { messages } = await dictionary(page);
  const count = node.calls.length;
  for (const cmd of ['../main/autoUpdate', 'startNginx rm -rf /', ' check']) {
    const result = await post(page, 'cmdOver', { remoteId: node.id, cmd });
    expect(result).toMatchObject({ success: false, msg: messages['remoteStr.cmdInvalid'] });
    expect(node.calls).toHaveLength(count);
  }
});

test('menu commands still run', async ({ page, node }) => {
  const { startCmds } = (await (await page.request.get(endpoint + '/pageData')).json()).obj;
  expect(startCmds[1]).toBe('systemctl start nginx');
  const run = cmd => post(page, 'cmdOver', { remoteId: node.id, cmd });
  expect((await run('startNginx ' + startCmds[1])).success).toBe(true);
  expect((await run('check')).success).toBe(true);
  expect(node.calls.filter(call => call.path.startsWith('/adminPage/conf/'))).toMatchObject([
    { method: 'POST', path: '/adminPage/conf/runCmd', form: { cmd: startCmds[1] } },
    { method: 'POST', path: '/adminPage/conf/checkBase' },
  ]);
});

test('english cmdInvalid has no CJK', async ({ page, node }) => {
  const original = (await dictionary(page)).lang;
  async function setLang(lang) {
    const response = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
    expect((await response.json()).success).toBe(true);
  }
  try {
    await setLang('en_US');
    const { messages } = await dictionary(page);
    const result = await post(page, 'cmdOver', { remoteId: node.id, cmd: 'update' });
    expect(result).toMatchObject({ success: false, msg: messages['remoteStr.cmdInvalid'] });
    expect(result.msg).not.toMatch(/[㐀-鿿]/);
  } finally {
    await setLang(original);
  }
});

test('legacy menu has no update', async ({ page }) => {
  await login(page);
  const { startCmds, stopCmds } = (await (await page.request.get(endpoint + '/pageData')).json()).obj;
  await page.goto(endpoint + '?legacy=1');
  const options = page.locator('#cmdForm select[name="cmd"] option');
  expect(await options.evaluateAll(items => items.map(item => item.value))).toEqual([
    'check', 'replace', 'reload',
    ...startCmds.map(cmd => 'startNginx ' + cmd),
    ...stopCmds.map(cmd => 'stopNginx ' + cmd),
  ]);
});
