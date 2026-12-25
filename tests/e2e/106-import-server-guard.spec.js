// E-644：匯入與節點同步寫入前檢查 serverList／locationList；埠不合規的站台產生設定時只略過它自己。
// 匯入會換掉整張表，所以每一例都在 finally 匯回原本的備份。
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { login, csrfPost, TEST_DATA_DIR, TEST_ADMIN } = require('./helpers');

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

async function restore(page, before) {
  expect((await importJson(page, before)).success).toBe(true);
}

// The restore at the end of each case re-imports the backup, so seed sites must not need relocation.
function expectSeedNeedsNoRelocation(before) {
  const fixed = ['cert/', '.acme.sh/', 'importCert/'].map(dir => path.posix.normalize(TEST_DATA_DIR + '/' + dir));
  for (const server of before.serverList || []) {
    for (const field of ['pem', 'key']) {
      const value = server[field];
      if (!value) continue;
      const normalized = path.posix.normalize(String(value).replace(/\\/g, '/'));
      expect(fixed.some(dir => normalized.startsWith(dir) && normalized !== dir), `seed ${field} of server ${server.id}`).toBe(true);
    }
  }
}

async function remotePost(page, action, form) {
  const response = await csrfPost(page, `/adminPage/remote/${action}`, { form });
  expect(response.status()).toBe(200);
  return response.json();
}

async function expectUnchanged(page, before) {
  const after = await backup(page);
  for (const key of ['basicList', 'serverList', 'locationList']) {
    expect(after[key], key).toEqual(before[key]);
  }
}

async function rejection(page, key, ...values) {
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  return values.reduce((text, value, i) => text.replace(`{${i}}`, String(value)), messages['exportStr.' + key]);
}

/** Generated main file and split files, as the config page shows them. */
async function loadConf(page) {
  const result = await (await csrfPost(page, '/adminPage/conf/loadConf')).json();
  expect(result.success).toBe(true);
  const { conf, fileList } = result.obj;
  return { conf, fileList, all: [conf, ...fileList.map(file => file.conf)].join('\n') };
}

// Set E644_CONF_DIR to keep the generated files for a real `nginx -t -c <file> -p <dir>`.
// Without it they go to a private temp dir that is removed at the end.
const keptConfDir = process.env.E644_CONF_DIR;
let confDir;

test.beforeAll(() => {
  confDir = keptConfDir || fs.mkdtempSync(path.join(os.tmpdir(), 'e644-import-server-guard-'));
});

test.afterAll(() => {
  if (confDir && !keptConfDir) fs.rmSync(confDir, { recursive: true, force: true });
});

function saveConf(name, { conf, fileList }) {
  fs.mkdirSync(path.join(confDir, 'conf.d'), { recursive: true });
  fs.writeFileSync(path.join(confDir, name), conf);
  for (const file of fileList) {
    fs.writeFileSync(path.join(confDir, 'conf.d', file.name), file.conf);
  }
}

const skipped = id => `# nginxWebUI: skipped reverse proxy id ${id} - its listen port cannot be generated, edit and save it again`;

const site = (id, listen, extra = {}) => ({
  id, proxyType: 0, listen, serverName: `${id}.example.test`, enable: true,
  def: 0, ipv6: 0, ssl: 0, http2: 0, rewrite: 0, proxyProtocol: 0, ...extra,
});
const place = (id, serverId, extra = {}) => ({
  id, serverId, type: 0, path: '/', value: 'http://10.0.0.1:80', ...extra,
});

/** The seed plus the given rows. */
const withRows = (before, servers, locations = []) => ({
  ...before,
  serverList: [...(before.serverList || []), ...servers],
  locationList: [...(before.locationList || []), ...locations],
});

test('an injected serverName is rejected by all three entry points', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  const pack = {
    ...withRows(before, [site('e644a', '18643', { serverName: 'e644.example.test; error_log /tmp/x' })], [place('e644l', 'e644a')]),
    basicList: [],
  };
  const expected = await rejection(page, 'packServerInvalid', 'serverList', pack.serverList.length, 'serverName');
  try {
    const json = await importJson(page, pack);
    expect(json).toMatchObject({ success: false, msg: expected });
    await expectUnchanged(page, before);

    const iframe = await (await csrfPost(page, exportUrl + '/dataImport', { multipart: { file: fileFor(pack) } })).text();
    expect(iframe).toBe(`<script>window.parent.finisheUpload(${JSON.stringify(expected)});</script>`);
    await expectUnchanged(page, before);

    const sync = await remotePost(page, 'setAsycPack', { json: JSON.stringify(pack), adminName: TEST_ADMIN });
    expect(sync).toMatchObject({ success: false, msg: expected });
    expect(expected).not.toContain('error_log');
    await expectUnchanged(page, before);
  } finally {
    await restore(page, before);
  }
});

test('a package without locationList is rejected before anything is cleared', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  try {
    const result = await importJson(page, { basicList: [], serverList: [site('e644a', '18643')] });
    expect(result).toMatchObject({ success: false, msg: await rejection(page, 'packServerListInvalid', 'locationList') });
    await expectUnchanged(page, before);
  } finally {
    await restore(page, before);
  }
});

test('outer blanks and trailing semicolons are tidied before writing', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  try {
    const pack = withRows(before,
      [site('e644a', ' 18643', { serverName: ' e644a.example.test\ne644b.example.test ; ', descr: 'a\r\nb' })],
      [place('e644l', 'e644a', { path: '/api ', value: 'http://10.0.0.1:80;', descr: '   ' })]);
    expect((await importJson(page, pack)).success).toBe(true);
    const after = await backup(page);
    expect(after.serverList.find(row => row.id === 'e644a')).toMatchObject({
      listen: '18643', serverName: 'e644a.example.test e644b.example.test', descr: 'a\nb',
    });
    const location = after.locationList.find(row => row.id === 'e644l');
    expect(location).toMatchObject({ path: '/api', value: 'http://10.0.0.1:80' });
    expect(location.descr || '').toBe('');
    expect((await loadConf(page)).all).toMatch(/^\s*proxy_pass http:\/\/10\.0\.0\.1:80;$/m);
  } finally {
    await restore(page, before);
  }
});

test('an invalid redirect port skips only its own site', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  const a = site('e644a', '18643', { ssl: 1, rewrite: 1, rewriteListen: '65536' });
  const b = site('e644b', '18644');
  try {
    expect((await importJson(page, { ...before, serverList: [a, b], locationList: [] })).success).toBe(true);
    const broken = await loadConf(page);
    saveConf('e644-rewrite.conf', broken);
    expect(broken.all).toContain(skipped('e644a'));
    expect(broken.all).toContain('listen 18644;');
    expect(broken.all).not.toContain('listen 18643');
    expect(broken.all).not.toContain('65536');

    const saved = await (await csrfPost(page, '/adminPage/server/addOver', { form: {
      serverJson: JSON.stringify({ ...a, rewriteListen: '18647' }), serverParamJson: '[]', locationJson: '[]',
    } })).json();
    expect(saved.success).toBe(true);
    const fixed = await loadConf(page);
    expect(fixed.all).toContain('listen 18643 ssl;');
    expect(fixed.all).toContain('listen 18647;');
    expect(fixed.all).toContain('listen 18644;');
    expect(fixed.all).not.toContain('# nginxWebUI: skipped reverse proxy');
  } finally {
    await restore(page, before);
  }
});

test('a listen range that includes port 0 skips only its own site', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  try {
    const servers = [site('e644z', '0-10'), site('e644b', '18644')];
    expect((await importJson(page, { ...before, serverList: servers, locationList: [] })).success).toBe(true);
    const loaded = await loadConf(page);
    saveConf('e644-zero.conf', loaded);
    expect(loaded.all).toContain(skipped('e644z'));
    expect(loaded.all).toContain('listen 18644;');
    expect(loaded.all).not.toMatch(/listen (0|10);/);
  } finally {
    await restore(page, before);
  }
});

test('clean rows survive a round trip', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  try {
    const { id: serverId, ...server } = site('e644r', '18645', { descr: 'line 1\nline 2' });
    const { id: locationId, serverId: owner, ...location } = place('e644l', serverId, { path: '= /api', descr: '' });
    const saved = await (await csrfPost(page, '/adminPage/server/addOver', { form: {
      serverJson: JSON.stringify(server), serverParamJson: '[]', locationJson: JSON.stringify([location]),
    } })).json();
    expect(saved.success).toBe(true);
    const first = await backup(page);
    const added = first.serverList.find(row => row.serverName === 'e644r.example.test');
    expect(added).toBeTruthy();
    // Only the rows of this case: other seed rows may hold values that tidying or column defaults change.
    const rows = pack => [
      ...pack.serverList.filter(row => row.id === added.id), ...pack.locationList.filter(row => row.serverId === added.id),
    ].map(({ createTime, updateTime, ...row }) => row);
    expect(rows(first)).toHaveLength(2);

    expect((await importJson(page, first)).success).toBe(true);
    const second = await backup(page);
    expect(rows(second)).toEqual(rows(first));
  } finally {
    await restore(page, before);
  }
});
