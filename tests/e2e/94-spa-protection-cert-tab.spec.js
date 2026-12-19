const { X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, login, csrfPost, apiPost, loginAs, createLimitedAdmin, adminIdByName,
} = require('./helpers');
const { PEM_CERT, PEM_KEY, copyPemPair } = require('./fixtures/e553-pem');

// 手動檔不能放在系統暫存目錄：那是後端的上傳暫存區，未發票證的路徑會先回 certStr.uploadInvalid。
const API_DIR = path.join(TEST_DATA_DIR, 'e553-api');
let messages;
let certIds;
let uploaded;

test.beforeEach(async ({ page }) => {
  certIds = [];
  uploaded = [];
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterEach(async ({ page }) => {
  for (const file of uploaded) fs.rmSync(path.dirname(file), { recursive: true, force: true });
  if (certIds.length) await csrfPost(page, '/adminPage/cert/del', { form: { id: certIds.join(',') } });
});

test.afterAll(() => {
  fs.rmSync(API_DIR, { recursive: true, force: true });
});

async function addManual(page, domain, files) {
  const result = await (await csrfPost(page, '/adminPage/cert/addOver', { form: { type: '1', domain, ...files } })).json();
  if (result.success) certIds.push(result.obj.id);
  return result;
}

async function expectNotSaved(page, domain) {
  const result = await (await page.request.get('/adminPage/protectionCert/certPage', { params: { keywords: domain } })).json();
  expect(result.success).toBe(true);
  expect(result.obj.count).toBe(0);
}

async function upload(page, name, content) {
  const result = await (await csrfPost(page, '/adminPage/main/upload', {
    multipart: { file: { name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) } },
  })).json();
  expect(result.success).toBe(true);
  uploaded.push(result.obj);
  return result.obj;
}

test('api manual cert requires both files', async ({ page }) => {
  const domain = 'e553-manual-one.example.com';
  const { pem } = copyPemPair(API_DIR, 'one.pem', 'one.key');
  const result = await addManual(page, domain, { pem });
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['commonStr.IncompleteEntry']);
  await expectNotSaved(page, domain);
});

test('api manual cert rejects non pem and oversize', async ({ page }) => {
  const domain = 'e553-manual-bad.example.com';
  const { pem, key } = copyPemPair(API_DIR, 'good.pem', 'good.key');
  const text = path.join(API_DIR, 'text.key');
  fs.writeFileSync(text, 'e553 plain text');
  const big = path.join(API_DIR, 'big.pem');
  fs.writeFileSync(big, PEM_CERT.padEnd(1024 * 1024 + 1, '\n'));
  expect(fs.statSync(big).size).toBe(1024 * 1024 + 1);
  const issued = await upload(page, 'e553-text.pem', 'e553 plain text');
  for (const files of [{ pem: '/etc/passwd', key }, { pem, key: text }, { pem: big, key }, { pem: issued, key }]) {
    const result = await addManual(page, domain, files);
    expect(result.success, JSON.stringify(files)).toBe(false);
    expect(messages['certStr.invalidPemKey']).toBeTruthy();
    expect(result.msg).toBe(messages['certStr.invalidPemKey']);
  }
  expect(fs.existsSync(path.join(TEST_DATA_DIR, 'cert', domain))).toBe(false);
  expect(fs.existsSync(issued)).toBe(true);
  await expectNotSaved(page, domain);
});

test('api manual cert valid pair saves notAfter', async ({ page }) => {
  const pair = copyPemPair(API_DIR, 'valid.pem', 'valid.key');
  const result = await addManual(page, 'e553-manual-ok.example.com', pair);
  expect(result.success, JSON.stringify(result)).toBe(true);
  const detail = await (await page.request.get('/adminPage/cert/detail', { params: { id: result.obj.id } })).json();
  expect(detail.obj).toMatchObject(pair);
  expect(detail.obj.endTime).toBe(Date.parse(new X509Certificate(PEM_CERT).validTo));
});

/** 依 zip 的中央目錄讀出 { 檔名: 內容 }；不是 zip 就失敗 */
function unzip(body) {
  const end = body.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  expect(end, 'not a zip').toBeGreaterThanOrEqual(0);
  const entries = {};
  let at = body.readUInt32LE(end + 16);
  for (let i = body.readUInt16LE(end + 10); i > 0; i--) {
    const nameLength = body.readUInt16LE(at + 28);
    const name = body.toString('utf8', at + 46, at + 46 + nameLength);
    const local = body.readUInt32LE(at + 42);
    const start = local + 30 + body.readUInt16LE(local + 26) + body.readUInt16LE(local + 28);
    const data = body.subarray(start, start + body.readUInt32LE(at + 20));
    entries[name] = (body.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    at += 46 + nameLength + body.readUInt16LE(at + 30) + body.readUInt16LE(at + 32);
  }
  return entries;
}

async function expectZip(response, names) {
  expect(response.status()).toBe(200);
  const entries = unzip(await response.body());
  expect(Object.keys(entries).sort()).toEqual([...names].sort());
  for (const name of names) expect(entries[name]).toBe(name.endsWith('.pem') ? PEM_CERT : PEM_KEY);
}

const tempCertFiles = () => {
  const temp = path.join(TEST_DATA_DIR, 'temp');
  return fs.existsSync(temp) ? fs.readdirSync(temp).filter((name) => name.startsWith('cert')) : [];
};

test('api download isolated and 404', async ({ page }) => {
  // 舊版 jar 跑過的資料夾會留下 cert.zip，先清掉，後面才看得出是不是這次留下的
  for (const name of tempCertFiles()) fs.rmSync(path.join(TEST_DATA_DIR, 'temp', name), { recursive: true });

  const pairs = [copyPemPair(API_DIR, 'dl-a.pem', 'dl-a.key'), copyPemPair(API_DIR, 'dl-b.pem', 'dl-b.key')];
  const ids = [];
  for (const [i, pair] of pairs.entries()) {
    const added = await addManual(page, `e553-dl-${i}.example.com`, pair);
    expect(added.success, JSON.stringify(added)).toBe(true);
    ids.push(added.obj.id);
  }
  const download = (id) => page.request.get('/adminPage/cert/download', { params: { id } });
  const [a, b] = await Promise.all(ids.map(download));
  await expectZip(a, ['dl-a.pem', 'dl-a.key']);
  await expectZip(b, ['dl-b.pem', 'dl-b.key']);

  expect((await download('e553-nope')).status()).toBe(404);
  fs.writeFileSync(pairs[0].pem, 'e553 plain text');
  expect((await download(ids[0])).status()).toBe(404);
  await expectZip(await download(ids[1]), ['dl-b.pem', 'dl-b.key']);
  expect(tempCertFiles()).toEqual([]);
});

// getTxtValue 與 apply 只用不存在的 id：真的憑證會去註冊 ACME-DNS 帳號或執行 acme.sh
const NOPE = 'e553-nope';

test('api getTxtValue missing id', async ({ page }) => {
  const response = await csrfPost(page, '/adminPage/cert/getTxtValue', { form: { id: NOPE } });
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ success: false, msg: messages['commonStr.errorInfo'] });
});

test.describe('cert write permissions', () => {
  const LIMITED = { name: 'e553-cert-limited', pass: 'E553-cert-limited-2026' };
  const API_LIMITED = { name: 'e553-cert-api', pass: 'E553-cert-api-2026', type: '1' };
  const API_ROOT = { name: 'e553-cert-api-root', pass: 'E553-cert-api-root-2026', type: '0' };
  let root, limited, tokenApi, limitedTokenApi;
  const adminIds = [];

  async function createApiAdmin({ name, pass, type }) {
    const added = await (await apiPost(root, '/adminPage/admin/addOver', { form: { name, api: 'true', type } })).json();
    expect(added.success, JSON.stringify(added)).toBe(true);
    const id = await adminIdByName(root, name);
    expect(id).toBeTruthy();
    adminIds.push(id);
    const changed = await (await apiPost(root, '/adminPage/admin/changePassOver', { form: { id, pass, auth: 'false' } })).json();
    expect(changed.success).toBe(true);
    const anonymous = await request.newContext({ baseURL: BASE_URL });
    try {
      const token = await (await anonymous.post('/token/getToken', { form: { name, pass } })).json();
      expect(token.success, JSON.stringify(token)).toBe(true);
      return await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: token.obj.token } });
    } finally {
      await anonymous.dispose();
    }
  }

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    adminIds.push(await createLimitedAdmin(root, LIMITED));
    limited = await loginAs(LIMITED.name, LIMITED.pass);
    expect(limited).not.toBeNull();
    limitedTokenApi = await createApiAdmin(API_LIMITED);
    tokenApi = await createApiAdmin(API_ROOT);
  });

  test.afterAll(async () => {
    try {
      if (adminIds.length) await apiPost(root, '/adminPage/admin/del', { form: { id: adminIds.join(',') } });
    } finally {
      for (const api of [tokenApi, limitedTokenApi, limited, root]) await api?.dispose();
    }
  });

  async function expectNotPermission(response, action) {
    const body = await response.body();
    expect(body.subarray(0, 2).toString('latin1'), `${action} returned a zip`).not.toBe('PK');
    expect(JSON.parse(body.toString('utf8')), action).toMatchObject({
      success: false, status: '401', msg: messages['loginStr.notPermission'],
    });
  }

  /** 超管先建一筆手動憑證，回傳 id、目前內容與「改掉它」的表單 */
  async function existingCert(page, name) {
    const pair = copyPemPair(API_DIR, `${name}.pem`, `${name}.key`);
    const domain = `e553-${name}.example.com`;
    const added = await addManual(page, domain, pair);
    expect(added.success, JSON.stringify(added)).toBe(true);
    const id = added.obj.id;
    const read = async () => (await (await page.request.get('/adminPage/cert/detail', { params: { id } })).json()).obj;
    const before = await read();
    expect(before).toMatchObject({ id, domain, ...pair });
    const edited = `e553-${name}-edited.example.com`;
    return { id, read, before, edited, form: { id, type: '1', domain: edited, ...pair }, files: [`${name}.pem`, `${name}.key`] };
  }

  test('restricted session cannot write cert', async ({ page }) => {
    const cert = await existingCert(page, 'session');
    const { id } = cert;
    const autoRenew = cert.before.autoRenew === 1 ? 0 : 1;
    const writes = [
      ['addOver', cert.form], ['setAutoRenew', { id, autoRenew }], ['apply', { id: NOPE, type: 'issue' }],
      ['getTxtValue', { id: NOPE }], ['del', { id }],
    ];
    for (const [action, form] of writes) {
      await expectNotPermission(await apiPost(limited, `/adminPage/cert/${action}`, { form }), action);
    }
    await expectNotPermission(await limited.get('/adminPage/cert/download', { params: { id } }), 'download');
    expect(await cert.read()).toEqual(cert.before);

    for (const url of ['/adminPage/protectionCert/certPage', `/adminPage/cert/detail?id=${id}`]) {
      expect((await (await limited.get(url)).json()).success, url).toBe(true);
    }

    const post = async (action, form) => (await apiPost(root, `/adminPage/cert/${action}`, { form })).json();
    expect(await post('addOver', cert.form)).toMatchObject({ success: true });
    expect(await post('setAutoRenew', { id, autoRenew })).toMatchObject({ success: true });
    expect(await cert.read()).toMatchObject({ domain: cert.edited, autoRenew });
    await expectZip(await root.get('/adminPage/cert/download', { params: { id } }), cert.files);
    expect(await post('apply', { id: NOPE, type: 'issue' })).toMatchObject({ success: false, msg: messages['commonStr.error'] });
    expect(await post('getTxtValue', { id: NOPE })).toMatchObject({ success: false, msg: messages['commonStr.errorInfo'] });
    expect(await post('del', { id })).toMatchObject({ success: true });
    expect(await cert.read()).toBeFalsy();
  });

  test('restricted token cannot write cert api', async ({ page }) => {
    const cert = await existingCert(page, 'token');
    const { id } = cert;
    const autoRenew = cert.before.autoRenew === 1 ? 0 : 1;
    const send = (api, action, form) => api.post(`/api/cert/${action}`, { form });
    const writes = [
      ['addOver', cert.form], ['setAutoRenew', { id, autoRenew }], ['apply', { id: NOPE, type: 'issue' }],
      ['getTxtValue', { certId: NOPE }], ['download', { id }], ['del', { id }],
    ];
    for (const [action, form] of writes) {
      await expectNotPermission(await send(limitedTokenApi, action, form), action);
    }
    expect(await cert.read()).toEqual(cert.before);
    expect(await (await send(limitedTokenApi, 'getPage', {})).json()).toMatchObject({ success: true });

    for (const [action, form] of writes) {
      const response = await send(tokenApi, action, form);
      if (action === 'download') await expectZip(response, cert.files);
      else expect((await response.json()).msg, action).not.toBe(messages['loginStr.notPermission']);
      if (action === 'setAutoRenew') expect(await cert.read()).toMatchObject({ domain: cert.edited, autoRenew });
    }
    expect(await cert.read()).toBeFalsy();
  });
});
