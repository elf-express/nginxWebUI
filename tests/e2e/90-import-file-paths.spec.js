const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { login, csrfPost, TEST_DATA_DIR } = require('./helpers');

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
  const server = {
    id: 'e602srv1', proxyType: 0, listen: '18999', serverName: 'e602.example.test', enable: false,
    pem: outside, pemStr: content,
  };
  const pack = { ...before, serverList: [...(before.serverList || []), server], locationList: before.locationList || [] };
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
