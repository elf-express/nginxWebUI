const { test, expect } = require('@playwright/test');
const { DatabaseSync } = require('node:sqlite');
const { login, csrfPost, TEST_DATA_DIR, TEST_CAPTCHA } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const exportUrl = '/adminPage/export';
const fileFor = pack => ({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(pack)) });

async function backup(page) {
  const response = await page.request.get(exportUrl + '/dataExport');
  expect(response.ok()).toBe(true);
  return response.json();
}

async function importJson(page, pack) {
  return (await csrfPost(page, exportUrl + '/dataImport', { multipart: { format: 'json', file: fileFor(pack) } })).json();
}

async function expectUnchanged(page, before) {
  const after = await backup(page);
  for (const key of ['basicList', 'upstreamList', 'upstreamServerList']) {
    expect(after[key], key).toEqual(before[key]);
  }
}

async function detail(page, id) {
  const result = await (await page.request.get('/adminPage/upstream/detail?id=' + id)).json();
  expect(result.success).toBe(true);
  return result.obj;
}

const upstream = { id: 'u1', name: 'old_api', proxyType: 0, tactics: null, descr: null };
const node = { id: 's1', upstreamId: 'u1', server: '10.0.0.1', port: 80, status: '', weight: '', param: null };

test('bad port rejects the entire backup in JSON, iframe, Vue and legacy imports', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expect(before.basicList.length).toBeGreaterThan(0);
  const pack = {
    ...before, basicList: [], upstreamList: [...before.upstreamList, upstream],
    upstreamServerList: [...before.upstreamServerList, { ...node, port: '80abc' }],
  };
  const file = fileFor(pack);
  try {
    const result = await importJson(page, pack);
    expect(result.success).toBe(false);
    expect(result.msg).toMatch(/upstreamServerList.*port/);
    await expectUnchanged(page, before);

    const iframe = await csrfPost(page, exportUrl + '/dataImport', { multipart: { file } });
    expect(iframe.headers()['content-type']).toMatch(/^text\/html;\s*charset=utf-8$/i);
    expect(await iframe.text()).toMatch(/^<script>window\.parent\.finisheUpload\(".*upstreamServerList.*port.*"\);<\/script>$/);
    await expectUnchanged(page, before);

    await page.goto(exportUrl);
    await page.locator('#app input[type=file]').setInputFiles(file);
    await page.getByRole('dialog').getByRole('button', { name: /提\s*交|Submit/ }).click();
    await expect(page.locator('.ant-message-error')).toContainText(result.msg);
    await test.info().attach('vue-import', { body: await page.screenshot(), contentType: 'image/png' });
    await expectUnchanged(page, before);

    await page.goto(exportUrl + '?legacy=1');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#file').setInputFiles(file);
    await expect(page.locator('.layui-layer-dialog')).toContainText(result.msg);
    await test.info().attach('legacy-import', { body: await page.screenshot(), contentType: 'image/png' });
    await expectUnchanged(page, before);
  } finally {
    expect((await importJson(page, before)).success).toBe(true);
  }
});

test('import normalizes old backups and block rows, rejecting malformed lists and rows without changes', async ({ page }) => {
  await login(page);
  const original = await backup(page);
  const block = { id: 'b1', name: ' api ', proxyType: 0, configMode: 'block', rawContent: null };
  const legacy = {
    upstreamList: [upstream, { id: 'u2', name: 'missing_proxy_type' }],
    upstreamServerList: [node, { id: 's2', upstreamId: 'u1', server: '10.0.0.2', port: 81, status: null }],
  };
  try {
    expect((await importJson(page, legacy)).success).toBe(true);
    const actual = await detail(page, 'u1');
    expect((await detail(page, 'u2')).upstream.proxyType).toBe(0);
    // SqlHelper stores TEXT columns, while detail returns numbers and omits nulls.
    const db = new DatabaseSync(TEST_DATA_DIR + '/sqlite.db', { readOnly: true, timeout: 5000 });
    try {
      expect(db.prepare('SELECT tactics FROM upstream WHERE id = ?').get('u1').tactics).toBeNull();
      expect(db.prepare('SELECT proxy_type FROM upstream WHERE id = ?').get('u2').proxy_type).toBe('0');
    } finally {
      db.close();
    }
    expect(actual.upstreamServerList.map(row => [row.id, row.status]).sort()).toEqual([['s1', 'none'], ['s2', 'none']]);
    const before = await backup(page);
    for (const [pack, field] of [
      [{ upstreamList: [{ ...block, rawContent: '}\nserver {' }], upstreamServerList: [] }, 'rawContent'],
      [{ upstreamList: [] }, 'upstreamServerList'],
      [{ upstreamList: '', upstreamServerList: [] }, 'upstreamList'],
      [{ upstream_list: [], upstreamServerList: [] }, 'upstreamList'],
      [{ ...legacy, upstreamServerList: [{ ...node, server: '' }] }, 'server'],
    ]) {
      const result = await importJson(page, pack);
      expect(result.success).toBe(false);
      expect(result.msg).toContain(field);
      await expectUnchanged(page, before);
    }
    expect((await importJson(page, { upstreamList: [block], upstreamServerList: [] })).success).toBe(true);
    expect((await detail(page, 'b1')).upstream).toMatchObject({ name: 'api', rawContent: '' });
    const rawContent = '\n    hash $remote_addr;\n    server backend:8080;\n';
    const populated = { ...block, rawContent, tactics: 'not-a-tactic' };
    expect((await importJson(page, { upstreamList: [populated], upstreamServerList: [] })).success).toBe(true);
    expect((await detail(page, 'b1')).upstream).toMatchObject({ configMode: 'block', rawContent });
  } finally {
    expect((await importJson(page, original)).success).toBe(true);
  }
});

const remoteUrl = '/adminPage/remote';
async function remotePost(page, action, form) {
  const response = await csrfPost(page, `${remoteUrl}/${action}`, { form });
  expect(response.status()).toBe(200);
  return response.json();
}

test('sync rejects an invalid package and blank input without writing', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  const json = JSON.stringify({ basicList: [], upstreamList: [upstream], upstreamServerList: [{ ...node, port: '80abc' }] });
  try {
    const result = await remotePost(page, 'setAsycPack', { json, adminName: 'admin' });
    expect(result.success).toBe(false);
    expect(result.msg).toContain('port');
    expect((await remotePost(page, 'setAsycPack', { json: '  ', adminName: 'admin' })).success).toBe(false);
    await expectUnchanged(page, before);
  } finally {
    expect((await importJson(page, before)).success).toBe(true);
  }
});

test('sync shows the receiver reason in API, Vue and legacy alerts', async ({ page }) => {
  await login(page);
  const server = await startRemoteStub();
  const { host: ip, port } = server;
  const descr = `e610-${port}`;
  const expected = `${ip}:${port} (stub-reason)`;
  server.set('/adminPage/remote/setAsycPack', (_, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ success: false, msg: 'stub-reason' }));
  });
  let id;
  try {
    expect((await remotePost(page, 'addOver', {
      protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA, descr, ip, port, parentId: '',
    })).success).toBe(true);
    const rows = (await (await page.request.get(remoteUrl + '/allTable')).json()).data;
    id = rows.find(row => row.ip === ip && row.port === port).id;
    const result = await remotePost(page, 'asyc', { fromId: 'local', remoteId: id, asycData: 'basic' });
    expect(result.success).toBe(false);
    expect(result.msg).toContain(expected);

    const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
    await page.goto(remoteUrl);
    await page.locator('.spa-toolbar [data-action=asyc]').click();
    const modal = page.locator('.ant-modal-content:visible:has(#asyc-from)');
    const dropdown = page.locator('.ant-select-dropdown:visible');
    await modal.locator('.ant-select:has(#asyc-from) .ant-select-selector').click();
    await dropdown.locator('.ant-select-tree-title').filter({ hasText: messages['remoteStr.local'] }).click();
    await modal.locator('.ant-select:has(#asyc-to) .ant-select-selector').click();
    await dropdown.locator('.ant-select-tree-treenode').filter({ hasText: descr }).locator('.ant-select-tree-checkbox').click();
    await modal.locator('.ant-modal-title').click();
    await modal.locator('.ant-checkbox-group input').first().check();
    await modal.locator('.ant-modal-footer .ant-btn-primary').click();
    await page.locator('.ant-modal-confirm:visible .ant-btn-primary').click();
    await expect(modal.locator('.ant-alert-error .ant-alert-message')).toContainText(expected);
    await test.info().attach('vue-sync', { body: await page.screenshot(), contentType: 'image/png' });

    await page.goto(remoteUrl + '?legacy=1');
    await page.locator('[onclick="asycSelect()"]').click();
    const form = page.locator('#asycForm');
    await form.locator('#remoteFromId xm-select').click();
    await form.locator('#remoteFromId .xm-option[value="local"]').click();
    await form.locator('#remoteSelectId xm-select').click();
    await form.locator(`#remoteSelectId .xm-option[value="${id}"]`).click();
    await page.locator('.layui-layer-title:visible').first().click();
    await form.locator('#basic + .layui-form-checkbox').click();
    await page.locator('[onclick="asycOver()"]').click();
    await expect(page.locator('.layui-layer-dialog')).toContainText(expected);
    await test.info().attach('legacy-sync', { body: await page.screenshot(), contentType: 'image/png' });
  } finally {
    try {
      if (id) expect((await remotePost(page, 'del', { id })).success).toBe(true);
    } finally {
      await server.close();
    }
  }
});
