const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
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

const remoteUrl = '/adminPage/remote';
async function remotePost(page, action, form) {
  const response = await csrfPost(page, `${remoteUrl}/${action}`, { form });
  expect(response.status()).toBe(200);
  return response.json();
}

async function authFileCount(page) {
  const result = await (await page.request.get('/adminPage/siteResource/pageData?curr=1&limit=1000')).json();
  expect(result.success).toBe(true);
  return result.obj.authFiles.count;
}

const badPassword = { name: '../x', pathStr: 'e602-secret' };

// A pack whose extra site stores its certificate outside the fixed directories.
function packWithOutsideServer(base, pemPath, pemStr) {
  const server = {
    id: 'e602srv1', proxyType: 0, listen: '18999', serverName: 'e602.example.test', enable: false,
    pem: pemPath, pemStr,
  };
  return { ...base, serverList: [...(base.serverList || []), server], locationList: base.locationList || [] };
}

async function serverDetail(page, id) {
  const result = await (await page.request.get('/adminPage/server/detail?id=' + id)).json();
  expect(result.success).toBe(true);
  return result.obj;
}

test('stores outside certificates under importCert', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  const outside = path.join(os.tmpdir(), 'e602-' + crypto.randomBytes(6).toString('hex') + '.pem');
  const content = 'e602-pem-content';
  const pack = packWithOutsideServer(before, outside, content);
  try {
    const result = await importJson(page, pack);
    expect(result.success).toBe(true);
    const detail = await serverDetail(page, 'e602srv1');
    const stored = String(detail.server.pem).replace(/\\/g, '/');
    expect(stored).toBe(`${TEST_DATA_DIR}/importCert/e602srv1.pem`);
    expect(fs.readFileSync(`${TEST_DATA_DIR}/importCert/e602srv1.pem`, 'utf8')).toBe(content);
    expect(fs.existsSync(outside)).toBe(false);
  } finally {
    await restore(page, before);
    fs.rmSync(`${TEST_DATA_DIR}/importCert/e602srv1.pem`, { force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('rejects password names that leave the password folder', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  const pack = { ...before, passwordList: [badPassword, ...(before.passwordList || [])] };
  const countBefore = await authFileCount(page);
  const escaped = path.posix.join(TEST_DATA_DIR, 'x');
  try {
    const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
    const expected = messages['exportStr.packFileInvalid'].replace('{0}', 'passwordList').replace('{1}', '1').replace('{2}', 'name');
    await page.goto(exportUrl);
    await page.locator('#app input[type=file]').setInputFiles(fileFor(pack));
    await page.getByRole('dialog').getByRole('button', { name: /提\s*交|Submit/ }).click();
    await expect(page.locator('.ant-message-error')).toContainText(expected);
    expect(await authFileCount(page)).toBe(countBefore);
    expect(fs.existsSync(escaped)).toBe(false);
  } finally {
    await restore(page, before);
    fs.rmSync(escaped, { force: true });
  }
});

test('sync receiver rejects the same password package', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  const countBefore = await authFileCount(page);
  const escaped = path.posix.join(TEST_DATA_DIR, 'x');
  try {
    const json = JSON.stringify({ ...before, passwordList: [badPassword, ...(before.passwordList || [])] });
    const result = await remotePost(page, 'setAsycPack', { json, adminName: TEST_ADMIN });
    expect(result.success).toBe(false);
    expect(result.msg).toContain('passwordList');
    expect(result.msg).toContain('name');
    expect(await authFileCount(page)).toBe(countBefore);
    expect(fs.existsSync(escaped)).toBe(false);
  } finally {
    await restore(page, before);
    fs.rmSync(escaped, { force: true });
  }
});

test('renaming the password lets the import through', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  const stored = `${TEST_DATA_DIR}/password/e602x`;
  try {
    const pack = { ...before, passwordList: [{ ...badPassword, name: 'e602x' }, ...(before.passwordList || [])] };
    expect((await importJson(page, pack)).success).toBe(true);
    expect(fs.existsSync(stored)).toBe(true);
    expect(fs.readFileSync(stored, 'utf8')).toBe(badPassword.pathStr);
  } finally {
    await restore(page, before);
    fs.rmSync(stored, { force: true });
  }
});

test('sync receiver stores outside certificates under importCert', async ({ page }) => {
  await login(page);
  const before = await backup(page);
  expectSeedNeedsNoRelocation(before);
  const outside = path.join(os.tmpdir(), 'e602-' + crypto.randomBytes(6).toString('hex') + '.pem');
  const content = 'e602-pem-content';
  const pack = packWithOutsideServer(before, outside, content);
  try {
    const result = await remotePost(page, 'setAsycPack', { json: JSON.stringify(pack), adminName: TEST_ADMIN });
    expect(result.success).toBe(true);
    expect(fs.readFileSync(`${TEST_DATA_DIR}/importCert/e602srv1.pem`, 'utf8')).toBe(content);
    expect(fs.existsSync(outside)).toBe(false);
  } finally {
    await restore(page, before);
    fs.rmSync(`${TEST_DATA_DIR}/importCert/e602srv1.pem`, { force: true });
    fs.rmSync(outside, { force: true });
  }
});
