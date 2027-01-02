const { test: base, expect, request } = require('@playwright/test');
const { projectVersion, login, csrfPost, adminIdByName, newSessionAs, pageRecords,
  TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, BASE_URL } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const remote = '/adminPage/remote';
const upstream = '/adminPage/upstream';

async function post(page, path, form = {}) {
  const response = await csrfPost(page, path, { form });
  expect(response.status()).toBe(200);
  return response.json();
}

const test = base.extend({
  roles: async ({ page, browser }, use) => {
    await login(page);
    const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
    const rows = async () => (await (await page.request.get(remote + '/allTable')).json()).data;
    const servers = [];
    const nodes = [];
    const groups = [];
    async function group(label, parentId = '') {
      const name = 'e566-' + label + '-' + Date.now();
      expect((await post(page, remote + '/addGroupOver', { name, parentId })).success).toBe(true);
      const { id } = (await rows()).find(row => row.type === 1 && row.descr === name);
      groups.unshift(id);
      return id;
    }
    async function node(label, parentId, options) {
      const server = await startRemoteStub(options);
      servers.push(server);
      const form = { protocol: 'http', name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA,
        descr: 'e566-' + label, ip: server.host, port: server.port, parentId };
      expect((await post(page, remote + '/addOver', form)).success).toBe(true);
      const { id } = (await rows()).find(row => row.ip === server.host && row.port === server.port);
      nodes.push(id);
      return { id, server };
    }
    const name = 'e566-' + Date.now();
    const pass = fixturePass('limited1234');
    let id, context;
    try {
      const own = await group('own');
      expect((await post(page, '/adminPage/admin/addOver', { name, type: '1', api: 'false', parentId: own })).success).toBe(true);
      id = await adminIdByName(page, name);
      expect(id).toBeTruthy();
      expect((await post(page, '/adminPage/admin/changePassOver', { id, pass, auth: 'false' })).success).toBe(true);
      context = await newSessionAs(browser, name, pass);
      const limited = await context.newPage();
      await limited.request.get('/adminPage/monitor'); // Issue the session CSRF cookie before csrfPost.
      await use({ limited, own, node, group, name, pass, messages,
        denied: { success: false, msg: messages['remoteStr.noPermission'] } });
    } finally {
      try {
        if (context) await context.close();
        if (id) expect((await post(page, '/adminPage/admin/del', { id })).success).toBe(true);
        for (const id of nodes) expect((await post(page, remote + '/del', { id })).success).toBe(true);
        for (const id of groups) expect((await post(page, remote + '/delGroup', { id })).success).toBe(true);
      } finally {
        await Promise.all(servers.map(server => server.close()));
      }
    }
  },
});

test('api limited getAsycPack and setAsycPack rejected', async ({ page, roles }) => {
  const { limited, denied } = roles;
  const pack = await post(limited, remote + '/getAsycPack', { asycData: 'cert,password' });
  expect(pack).toMatchObject(denied);
  expect(JSON.stringify(pack)).not.toMatch(/pemStr|keyStr|pathStr/);

  const name = 'e566-sync-' + Date.now();
  const records = async () => (await pageRecords(page, upstream, 1000)).filter(row => row.name === name);
  expect((await post(page, upstream + '/addOver', {
    upstreamJson: JSON.stringify({ name, proxyType: 0 }),
    upstreamParamJson: '[]',
    upstreamServerJson: JSON.stringify([{ server: '127.0.0.1', port: 8089, enable: 1, status: 'none' }]),
  })).success).toBe(true);
  const before = await records();
  try {
    expect(before).toHaveLength(1);
    const json = JSON.stringify({ upstreamList: [], upstreamServerList: [] });
    expect(await post(limited, remote + '/setAsycPack', { json })).toMatchObject(denied);
    expect(await records()).toEqual(before);
  } finally {
    for (const { id } of before) expect((await post(page, upstream + '/del', { id })).success).toBe(true);
  }
});

async function packWithCredit(name, pass) {
  const encode = value => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
  const loginApi = await request.newContext({ baseURL: BASE_URL });
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    await loginApi.get('/adminPage/login/getRemoteCode');
    const credit = await (await loginApi.post('/adminPage/login/getCredit', {
      form: { name: encode(name), pass: encode(pass), code: encode(TEST_CAPTCHA) },
    })).json();
    expect(credit.success).toBe(true);
    return await (await anonymous.post(remote + '/getAsycPack', {
      form: { creditKey: credit.obj.creditKey, asycData: 'basic' },
    })).json();
  } finally {
    await loginApi.dispose();
    await anonymous.dispose();
  }
}

test('api credit key role decides', async ({ roles }) => {
  expect(await packWithCredit(roles.name, roles.pass)).toMatchObject(roles.denied);
  const pack = await packWithCredit(TEST_ADMIN, TEST_PASS);
  expect(pack).not.toHaveProperty('success');
  expect(pack.basicList).toEqual(expect.any(Array));
});

test('api limited local sync rejected', async ({ page, roles }) => {
  const { limited, own, node, denied, messages } = roles;
  const a = await node('A', own);
  const b = await node('B', own);
  const get = remote + '/getAsycPack';
  const sync = (actor, fromId, remoteId) => post(actor, remote + '/asyc', { fromId, remoteId, asycData: 'basic' });
  const before = await post(page, get, { asycData: 'basic' });
  a.server.set(get, (_, res) => res.end('{"basicList":[]}'));
  a.server.calls.length = 0;
  expect(await sync(limited, 'local', a.id)).toMatchObject(denied);
  expect(a.server.calls).toHaveLength(0);
  for (const target of ['local', '本地']) {
    expect(await sync(limited, a.id, target)).toMatchObject(denied);
  }
  expect(a.server.calls).toHaveLength(0);
  expect(await post(page, get, { asycData: 'basic' })).toEqual(before);
  expect((await sync(limited, a.id, b.id)).success).toBe(true);
  expect(b.server.calls.filter(call => call.path === remote + '/setAsycPack')).toHaveLength(1);
  a.server.set(get, (_, res) => res.end('{"success":false,"msg":"x"}'));
  expect(await sync(page, a.id, 'local')).toMatchObject({ success: false, msg: messages['remoteStr.asycFail'] });
  expect(await post(page, get, { asycData: 'basic' })).toEqual(before);
  expect((await sync(page, 'local', 'local')).success).toBe(true);
});

test.describe('monitor permissions', () => {
  const endpoints = [
    { path: remote + '/nginx', key: 'nginxMonitor', denied: 'remoteStr.noPermission' },
    { path: upstream + '/upstream', key: 'upstreamMonitor', denied: 'loginStr.notPermission' },
  ];
  const localPath = remote + '/setMonitor';
  let root, original, messages;

  async function readSettings(endpoint) {
    const result = await post(root, endpoint.path + 'Status');
    expect(result.success).toBe(true);
    return result.obj;
  }

  async function readLocal() {
    const rows = (await (await root.request.get(remote + '/allTable')).json()).data;
    return rows.find(row => row.id === 'local').monitor;
  }

  async function save(endpoint, mail, monitor) {
    const result = await post(root, endpoint.path + 'Over', { mail, [endpoint.key]: monitor });
    expect(result.success).toBe(true);
  }

  async function setLocal(monitor) {
    expect((await post(root, localPath, { id: 'local', monitor })).success).toBe(true);
  }

  test.beforeAll(async ({ browser }) => {
    root = await browser.newPage();
    await login(root);
    messages = (await (await root.request.get('/adminPage/i18n')).json()).obj.messages;
    original = { local: await readLocal(), settings: await Promise.all(endpoints.map(readSettings)) };
  });

  test.afterAll(async () => {
    try {
      if (!original) return;
      for (const [index, endpoint] of endpoints.entries()) {
        const settings = original.settings[index];
        await save(endpoint, settings.mail ?? '', settings[endpoint.key]);
      }
      await setLocal(original.local);
    } finally {
      await root?.close();
    }
  });

  test('remote page controls by role', async ({ page, roles }) => {
    const { limited } = roles;
    const localSwitch = p => p.locator('[role=switch][data-row-id=local]');
    await limited.goto(remote);
    await expect(localSwitch(limited)).toBeDisabled();
    await expect(limited.locator('[data-action=monitor]')).toHaveCount(0);

    await page.goto(remote);
    const toggle = localSwitch(page);
    await expect(toggle).toBeEnabled();
    await expect(page.locator('[data-action=monitor]')).toHaveCount(0);
    const before = await readLocal();
    for (const value of [1 - before, before]) {
      const saved = page.waitForResponse('**' + localPath);
      await toggle.click();
      expect((await (await saved).json()).success).toBe(true);
      await expect(toggle).toBeChecked({ checked: value === 1 });
      expect(await readLocal()).toBe(value);
    }
  });

  test('upstream page monitor button by role', async ({ page, roles }) => {
    await save(endpoints[1], 'upstream@example.com', 'false');
    for (const p of [roles.limited, page]) {
      const loaded = p.waitForResponse('**/adminPage/upstream/pageData*');
      await p.goto(upstream);
      const data = await (await loaded).json();
      expect(data.obj.superAdmin).toBe(p === page);
      await expect(p.locator('#upstream-keywords')).toBeVisible();
      await expect(p.locator('.spa-toolbar [data-action=monitor]')).toHaveCount(p === page ? 1 : 0);
    }
    await page.locator('[data-action=monitor]').click();
    await expect(page.locator('#monitor-mail')).toHaveValue('upstream@example.com');
  });

  test('api limited monitor settings rejected', async ({ roles }) => {
    const { limited } = roles;
    await setLocal(0);
    for (const endpoint of endpoints) {
      const { path, key, denied } = endpoint;
      await save(endpoint, 'a@b.c', 'false');
      const status = await post(limited, path + 'Status');
      expect(status).toMatchObject({ success: false, msg: messages[denied] });
      expect(JSON.stringify(status)).not.toContain('a@b.c');
      const write = await post(limited, path + 'Over', { mail: 'x@y.z', [key]: 'true' });
      expect(write).toMatchObject({ success: false, msg: messages[denied] });
      expect(await readSettings(endpoint)).toMatchObject({ mail: 'a@b.c', [key]: 'false' });
    }
    const result = await post(limited, localPath, { id: 'local', monitor: 1 });
    expect(result).toMatchObject({ success: false, msg: messages['remoteStr.noPermission'] });
    expect(await readLocal()).toBe(0);
  });

  test('api monitor mail validation', async ({}) => {
    for (const endpoint of endpoints) {
      const { path, key } = endpoint;
      await save(endpoint, 'a@b.c', 'false');
      for (const [mail, monitor, error] of [
        ['abc', 'true', 'remoteStr.emailTips'],
        ['a@b.c,,d@e.f', 'true', 'remoteStr.emailTips'],
        ['', 'true', 'remoteStr.emailTips'],
        ['a@b.c', 'yes', 'remoteStr.notFill'],
        ['a@b.c', 'on', 'remoteStr.notFill'],
        ['a@b.c', null, 'remoteStr.notFill'],
      ]) {
        const form = monitor === null ? { mail } : { mail, [key]: monitor };
        const result = await post(root, path + 'Over', form);
        expect(result).toMatchObject({ success: false, msg: messages[error] });
        expect(await readSettings(endpoint)).toMatchObject({ mail: 'a@b.c', [key]: 'false' });
      }
      for (const mail of ['a@b.c, d@e.f', 'a@b.c;d@e.f', '']) {
        const monitor = mail ? 'true' : 'false';
        await save(endpoint, mail, monitor);
        expect(await readSettings(endpoint)).toMatchObject({ mail, [key]: monitor });
      }
    }
  });
});

test('api getAuth needs group permission', async ({ page, roles }) => {
  const { limited, own, node, group, denied } = roles;
  const other = await group('other');
  const { id, server } = await node('other', other);
  const query = (actor, parentId, nodeId = '') => post(actor, remote + '/getAuth', {
    protocol: 'http', ip: server.host, port: server.port, name: TEST_ADMIN, pass: TEST_PASS,
    code: TEST_CAPTCHA, parentId, id: nodeId,
  });
  const calls = () => server.calls.filter(call => call.path === '/adminPage/login/getAuth');
  server.calls.length = 0;
  expect(await query(limited, '')).toMatchObject(denied);
  expect(await query(limited, other)).toMatchObject(denied);
  expect(await query(limited, own, id)).toMatchObject(denied);
  expect(server.calls).toHaveLength(0);
  expect((await query(limited, own)).success).toBe(true);
  expect(calls()).toHaveLength(1);
  expect((await query(page, '')).success).toBe(true);
  expect(calls()).toHaveLength(2);
});

test('api group tree hides unassigned children', async ({ page, roles }) => {
  const { limited, own, node, group, name } = roles;
  const c1 = await group('C1', own);
  const c2 = await group('C2', own);
  const hidden = await node('N', c2);
  const data = new URLSearchParams({ id: await adminIdByName(page, name), name, type: '1', api: 'false', parentId: own });
  data.append('parentId', c1);
  const response = await csrfPost(page, '/adminPage/admin/addOver', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, data: data.toString(),
  });
  expect((await response.json()).success).toBe(true);

  for (const action of ['/getGroupTree', '/getCmdRemote']) {
    const children = result => result.obj.find(entry => entry.value === own).children;
    const all = children(await post(page, remote + action));
    expect(all.map(child => child.value).sort()).toEqual([c1, c2].sort());
    const other = all.find(child => child.value === c2);
    if (action === '/getCmdRemote') expect(other.children.map(entry => entry.value)).toContain(hidden.id);
    const result = await post(limited, remote + action);
    expect(children(result).map(child => child.value)).toEqual([c1]);
    expect(JSON.stringify(result)).not.toContain(other.name);
    expect(JSON.stringify(result)).not.toContain(hidden.id);
  }
});

test('api change checks online and version', async ({ page, roles }) => {
  const { node, own, messages } = roles;
  const offline = await node('offline', own);
  const different = await node('different', own, { version: '0.0.1' });
  const same = await node('same', own);
  const change = id => post(page, remote + '/change', { id });
  const localType = async () => (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj.node;
  await offline.server.close();
  expect(await change(offline.id)).toMatchObject({ success: false, msg: messages['remoteStr.changeOffline'] });
  expect((await localType()).label).toBe(messages['remoteStr.local']);
  expect((await localType()).kind).toBe('local');
  const result = await change(different.id);
  expect(result.success).toBe(false);
  expect(result.msg).toContain('0.0.1');
  expect(result.msg).toContain(projectVersion());
  expect((await localType()).label).toBe(messages['remoteStr.local']);
  expect((await change(same.id)).success).toBe(true);
  try {
    expect((await localType()).label).toBe('e566-same');
    expect((await localType()).kind).toBe('remote');
    await same.server.close();
  } finally {
    expect((await change('local')).success).toBe(true);
  }
  expect((await localType()).label).toBe(messages['remoteStr.local']);
});

test('english change messages', async ({ page, roles }) => {
  const { node, own } = roles;
  const offline = await node('offline', own);
  const different = await node('different', own, { version: '0.0.1' });
  await offline.server.close();
  const original = (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
  const setLang = async lang => expect((await post(page, '/adminPage/login/changeLang', { lang })).success).toBe(true);
  try {
    await setLang('en_US');
    const change = id => post(page, remote + '/change', { id });
    expect(await change(offline.id)).toMatchObject({ success: false, msg: 'The node is offline and cannot be switched to.' });
    expect(await change(different.id)).toMatchObject({
      success: false, msg: `Node version (0.0.1) differs from local (${projectVersion()}); cannot switch.`,
    });
  } finally {
    await setLang(original);
  }
});
