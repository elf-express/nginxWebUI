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

/** 建一個 API 帳號（id 放進 adminIds 供清理），回傳帶 token header 的 context */
async function createApiAdmin(root, adminIds, { name, pass, type }) {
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

test.describe('cert write permissions', () => {
  const LIMITED = { name: 'e553-cert-limited', pass: 'E553-cert-limited-2026' };
  const API_LIMITED = { name: 'e553-cert-api', pass: 'E553-cert-api-2026', type: '1' };
  const API_ROOT = { name: 'e553-cert-api-root', pass: 'E553-cert-api-root-2026', type: '0' };
  let root, limited, tokenApi, limitedTokenApi;
  const adminIds = [];

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    adminIds.push(await createLimitedAdmin(root, LIMITED));
    limited = await loginAs(LIMITED.name, LIMITED.pass);
    expect(limited).not.toBeNull();
    limitedTokenApi = await createApiAdmin(root, adminIds, API_LIMITED);
    tokenApi = await createApiAdmin(root, adminIds, API_ROOT);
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

test.describe('legacy pages literal', () => {
  const X = '<img src=x onerror=window.__x=1>';
  const DOMAIN = { manual: 'e553-xss.example.com', dns: 'e553-xss-dns.example.com', empty: 'e553-xss-null.example.com' };
  const TOKEN_ROOT = { name: 'e553-cert-legacy-root', pass: 'E553-cert-legacy-root-2026', type: '0' };
  const adminIds = [];
  let root, tokenApi;

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    tokenApi = await createApiAdmin(root, adminIds, TOKEN_ROOT);
  });

  test.afterAll(async () => {
    try {
      if (adminIds.length) await apiPost(root, '/adminPage/admin/del', { form: { id: adminIds.join(',') } });
    } finally {
      for (const api of [tokenApi, root]) await api?.dispose();
    }
  });

  /** 資料裡的 HTML 沒有被執行，也沒有變成元素 */
  async function expectInert(page) {
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
  }

  /** 兩個舊頁的憑證區功能相同，只差網址、搜尋參數、分頁與 DNS 記錄的容器 */
  async function expectCertPageLiteral(page, { url, param, notice, openTab }) {
    const open = async (keywords) => {
      const target = new URL(url, BASE_URL);
      target.searchParams.set(param, keywords);
      await page.goto(target.href);
    };
    for (const keywords of [X, `">${X}`, '&quot;&lt;b&gt;']) {
      await open(keywords);
      expect(await page.locator(`input[name="${param}"]`).inputValue()).toBe(keywords);
      await expectInert(page);
    }

    const pair = copyPemPair(path.join(API_DIR, 'e553-xss'), `${X}.pem`, `${X}.key`);
    const manual = await addManual(page, DOMAIN.manual, pair);
    expect(manual.success, JSON.stringify(manual)).toBe(true);
    const dns = await (await csrfPost(page, '/adminPage/cert/addOver', { form: { type: '2', domain: DOMAIN.dns } })).json();
    expect(dns.success, JSON.stringify(dns)).toBe(true);
    certIds.push(dns.obj.id);
    const empty = await (await tokenApi.post('/api/cert/addOver', { form: { type: '0', dnsType: 'ali', domain: DOMAIN.empty } })).json();
    expect(empty.success, JSON.stringify(empty)).toBe(true);
    certIds.push(empty.obj.id);
    const stored = await (await page.request.get('/adminPage/cert/detail', { params: { id: empty.obj.id } })).json();
    expect(stored.obj.pem ?? null).toBeNull();

    await open('e553-xss');
    await openTab?.();
    const row = (domain) => page.locator('tbody tr', { hasText: domain });
    await expect(row(DOMAIN.manual).locator('td').nth(5)).toHaveText(`pem: ${pair.pem} key: ${pair.key}`);
    await expect(row(DOMAIN.empty)).toBeVisible();
    await expect(row(DOMAIN.empty).locator('td').nth(5)).toHaveText('pem: key:');
    await expectInert(page);

    // 編輯：顯示檔名
    await row(DOMAIN.manual).locator('button[onclick*="edit("]').click();
    await expect(page.locator('#pemPath')).toBeVisible();
    await expect(page.locator('#pemPath')).toHaveText(`${X}.pem`);
    await expect(page.locator('#keyPath')).toHaveText(`${X}.key`);
    await expectInert(page);

    // 上傳：檔名用不同的前綴，才看得出是這次上傳寫入的
    for (const ext of ['pem', 'key']) {
      const uploadedPath = `/tmp/t/up-${X}.${ext}`;
      await page.route('**/adminPage/main/upload', (route) => route.fulfill({ json: { success: true, obj: uploadedPath } }));
      await page.locator(`#${ext}Btn + input[type="file"]`).setInputFiles({
        name: `e553.${ext}`, mimeType: 'application/octet-stream', buffer: Buffer.from('e553'),
      });
      await expect(page.locator(`#${ext}Path`)).toHaveText(`up-${X}.${ext}`);
      await expect(page.locator(`#${ext}`)).toHaveValue(uploadedPath);
      await page.unroute('**/adminPage/main/upload');
    }
    await expectInert(page);

    // 選擇路徑：檔案選擇器是共用元件，這裡只代替它回傳路徑
    for (const [ext, action] of [['pem', 'selectPem('], ['key', 'selectKey(']]) {
      const selected = `/srv/${X}/${X}.${ext}`;
      await page.evaluate((value) => { window.rootSelect.selectOne = (callback) => callback(value); }, selected);
      await page.locator(`button[onclick*="${action}"]`).click();
      await expect(page.locator(`#${ext}Path`)).toHaveText(selected);
      await expect(page.locator(`#${ext}`)).toHaveValue(selected);
    }
    await expectInert(page);
    await page.evaluate(() => window.layer.closeAll());
    await expect(page.locator('.layui-layer-page')).toHaveCount(0);

    // DNS 記錄：第二次取得要換掉前一次的內容
    page.on('dialog', (dialog) => dialog.accept());
    for (const value of ['<i>x</i>.auth', '<i>y</i>.auth']) {
      const record = { domain: `_acme-challenge.${X}`, type: `CNAME${X}`, value };
      await page.route('**/adminPage/cert/getTxtValue', (route) => route.fulfill({ json: { success: true, obj: [record] } }));
      await row(DOMAIN.dns).locator('button[onclick*="getTxtValue("]').click();
      await expect(page.locator(notice)).toBeVisible();
      await expect(page.locator(`${notice} > tr > td`)).toHaveText([record.domain, record.type, record.value]);
      await expect(page.locator(`${notice} :is(i, img)`)).toHaveCount(0);
      await expectInert(page);
      await page.unroute('**/adminPage/cert/getTxtValue');
      await page.evaluate(() => window.layer.closeAll());
      await expect(page.locator('.layui-layer-page')).toHaveCount(0);
    }
  }

  test('legacy protection cert tab literal', async ({ page }) => {
    await expectCertPageLiteral(page, {
      url: '/adminPage/protectionCert?legacy=1',
      param: 'certKeywords',
      notice: '#certNotice',
      openTab: () => page.locator('.layui-tab-title li').nth(5).click(),
    });
  });

  test('legacy cert page literal', async ({ page }) => {
    await expectCertPageLiteral(page, { url: '/adminPage/cert', param: 'keywords', notice: '#notice' });
  });
});
