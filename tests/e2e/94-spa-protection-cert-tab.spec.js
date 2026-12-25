const { execFileSync } = require('node:child_process');
const { X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, login, csrfPost, apiPost, loginAs, createLimitedAdmin, adminIdByName,
  newSessionAs, selectServerFile,
} = require('./helpers');
const { fixturePass } = require('./test-env');
const { PEM_CERT, PEM_KEY, copyPemPair } = require('./fixtures/e553-pem');
const { untraced } = require('./fixtures/untraced');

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

/** 內容先比完再斷言，失敗訊息只有檔名，不帶私鑰 */
function expectEntries(entries, names) {
  expect(Object.keys(entries).sort()).toEqual([...names].sort());
  for (const name of names) {
    const same = entries[name] === (name.endsWith('.pem') ? PEM_CERT : PEM_KEY);
    expect(same, `${name} 內容不同`).toBe(true);
  }
}

async function expectZip(response, names) {
  expect(response.status()).toBe(200);
  expectEntries(unzip(await response.body()), names);
}

// 下載內容有私鑰，不走 Playwright 的 request，免得進 trace
const downloadCert = (api, id) => untraced(api, '/adminPage/cert/download', { params: { id } });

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
  const download = (id) => downloadCert(page.request, id);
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

/** 建一個 API 帳號（id 放進 adminIds 供清理），回傳帶 token header 的 context 與 token */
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
    const api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: token.obj.token } });
    return { api, token: token.obj.token };
  } finally {
    await anonymous.dispose();
  }
}

test.describe('cert write permissions', () => {
  const LIMITED = { name: 'e553-cert-limited', pass: fixturePass('e553-cert-limited-2026') };
  const API_LIMITED = { name: 'e553-cert-api', pass: fixturePass('e553-cert-api-2026'), type: '1' };
  const API_ROOT = { name: 'e553-cert-api-root', pass: fixturePass('e553-cert-api-root-2026'), type: '0' };
  let root, limited, tokenRoot, tokenLimited;
  const adminIds = [];

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    adminIds.push(await createLimitedAdmin(root, LIMITED));
    limited = await loginAs(LIMITED.name, LIMITED.pass);
    expect(limited).not.toBeNull();
    tokenLimited = await createApiAdmin(root, adminIds, API_LIMITED);
    tokenRoot = await createApiAdmin(root, adminIds, API_ROOT);
  });

  test.afterAll(async () => {
    try {
      if (adminIds.length) await apiPost(root, '/adminPage/admin/del', { form: { id: adminIds.join(',') } });
    } finally {
      for (const api of [tokenRoot?.api, tokenLimited?.api, limited, root]) await api?.dispose();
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
    await expectNotPermission(await downloadCert(limited, id), 'download');
    expect(await cert.read()).toEqual(cert.before);

    for (const url of ['/adminPage/protectionCert/certPage', `/adminPage/cert/detail?id=${id}`]) {
      expect((await (await limited.get(url)).json()).success, url).toBe(true);
    }

    const post = async (action, form) => (await apiPost(root, `/adminPage/cert/${action}`, { form })).json();
    expect(await post('addOver', cert.form)).toMatchObject({ success: true });
    expect(await post('setAutoRenew', { id, autoRenew })).toMatchObject({ success: true });
    expect(await cert.read()).toMatchObject({ domain: cert.edited, autoRenew });
    await expectZip(await downloadCert(root, id), cert.files);
    expect(await post('apply', { id: NOPE, type: 'issue' })).toMatchObject({ success: false, msg: messages['commonStr.error'] });
    expect(await post('getTxtValue', { id: NOPE })).toMatchObject({ success: false, msg: messages['commonStr.errorInfo'] });
    expect(await post('del', { id })).toMatchObject({ success: true });
    expect(await cert.read()).toBeFalsy();
  });

  test('restricted token cannot write cert api', async ({ page }) => {
    const cert = await existingCert(page, 'token');
    const { id } = cert;
    const autoRenew = cert.before.autoRenew === 1 ? 0 : 1;
    const send = ({ api, token }, action, form) => {
      const url = `/api/cert/${action}`;
      return action === 'download' ? untraced(api, url, { method: 'POST', form, headers: { token } }) : api.post(url, { form });
    };
    const writes = [
      ['addOver', cert.form], ['setAutoRenew', { id, autoRenew }], ['apply', { id: NOPE, type: 'issue' }],
      ['getTxtValue', { certId: NOPE }], ['download', { id }], ['del', { id }],
    ];
    for (const [action, form] of writes) {
      await expectNotPermission(await send(tokenLimited, action, form), action);
    }
    expect(await cert.read()).toEqual(cert.before);
    expect(await (await send(tokenLimited, 'getPage', {})).json()).toMatchObject({ success: true });

    for (const [action, form] of writes) {
      const response = await send(tokenRoot, action, form);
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
  const TOKEN_ROOT = { name: 'e553-cert-legacy-root', pass: fixturePass('e553-cert-legacy-root-2026'), type: '0' };
  const adminIds = [];
  let root, tokenApi;

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    ({ api: tokenApi } = await createApiAdmin(root, adminIds, TOKEN_ROOT));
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

// ==================== 預設網址的憑證分頁 ====================
// 申請、續簽、DNS 記錄與上傳失敗都用 page.route 造回應，不連外。

const P = '/adminPage/protectionCert#cert';
/** 本節建的憑證網域都用這個開頭，結束時依它清除 */
const VUE = 'e553-vue-';
const SHOT_DIR = path.join(__dirname, 'screenshots');

const tab = (page) => page.locator('#app .cert-tab');
const action = (scope, name) => scope.locator(`[data-action="${name}"]`);
const row = (page, domain) => tab(page).locator('tr.ant-table-row').filter({ hasText: domain });
const formModal = (page) => page.locator('.ant-modal:visible').filter({ has: page.locator('#cert-domain') });
const confirmBox = (page) => page.locator('.ant-modal-confirm:visible');
const okButton = (box) => box.locator('.ant-btn-primary');
const toast = (page, text) => page.locator('.ant-message-notice').filter({ hasText: text }).last();
const shot = (page, name) => page.screenshot({ path: path.join(SHOT_DIR, `e617-${name}.png`), animations: 'disabled' });

/** 整段文字相符；antd 會在兩個中文字的按鈕中間插空白 */
const label = (text) => new RegExp(`^\\s*${[...text.replace(/\s/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('\\s*')}\\s*$`);
const payload = (request) => {
  const params = Object.fromEntries(new URLSearchParams(request.postData() ?? ''));
  delete params._csrf;
  return params;
};

const HEADS = [
  'certStr.domain', 'certStr.getWay', 'certStr.dnsProvider', 'certStr.signTime', 'certStr.certPath', 'certStr.isAuto', 'commonStr.operation',
];
/** 下拉順序與各家欄位；certStr. 開頭的名稱要翻譯 */
const PROVIDERS = [
  ['certStr.aliDns', ['Ali_Key', 'Ali_Secret']],
  ['certStr.dnsPod', ['DP_Id', 'DP_Key']],
  ['certStr.tencent', ['Tencent_SecretId', 'Tencent_SecretKey']],
  ['Cloudflare Global', ['CF_Email', 'CF_Key']],
  ['Cloudflare Token', ['CF_Token', 'CF_Account_ID', 'CF_Zone_ID']],
  ['Godaddy', ['GD_Key', 'GD_Secret']],
  ['certStr.huawei', ['HW_Username', 'HW_Password', 'HW_DomainName']],
  ['certStr.aws', ['aws_access_key_id', 'aws_secret_access_key']],
  ['IPv64', ['IPv64_Token']],
];
const providerName = (name, texts) => (name.startsWith('certStr.') ? texts[name] : name);
const ALI = (domain) => ({ type: '0', domain, dnsType: 'ali', aliKey: 'e553-secret-aliKey', aliSecret: 'e553-secret-aliSecret' });

/** 收集送往某個路徑的請求 */
function track(page, pathname) {
  const requests = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname === pathname) requests.push(r); });
  return requests;
}

/** api 是 APIRequestContext；在 test 裡切過的語系由 'cert tab' 的 afterEach 切回簡中 */
async function changeLang(api, lang) {
  expect(await (await apiPost(api, '/adminPage/login/changeLang', { form: { lang } })).json()).toMatchObject({ success: true });
  return (await (await api.get('/adminPage/i18n')).json()).obj.messages;
}

async function addCert(page, form) {
  const added = await (await csrfPost(page, '/adminPage/cert/addOver', { form })).json();
  expect(added.success, JSON.stringify(added)).toBe(true);
  certIds.push(added.obj.id);
  return added.obj.id;
}

async function certRows(page, keywords) {
  const body = await (await page.request.get('/adminPage/protectionCert/certPage', { params: { keywords, limit: 100 } })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj.records;
}

async function openCert(page) {
  await page.goto('about:blank'); // 免得只有 hash 不同時變成同文件導覽
  await page.goto(P);
  await expect(action(tab(page), 'cert-search')).toBeVisible();
  await expect(tab(page).locator('.ant-spin-spinning')).toHaveCount(0);
}

async function openAdd(page) {
  await action(tab(page), 'cert-add').click();
  await expect(formModal(page)).toBeVisible();
}

async function closeForm(page) {
  await action(formModal(page), 'cert-close').click();
  await expect(formModal(page)).toHaveCount(0);
}

const submitForm = (page) => action(formModal(page), 'cert-submit').click();

/** 填關鍵字並按搜尋，等列表讀完 */
async function search(page, keywords) {
  await tab(page).locator('.cert-toolbar input').fill(keywords);
  const read = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.pathname === '/adminPage/protectionCert/certPage' && url.searchParams.get('keywords') === keywords;
  });
  await action(tab(page), 'cert-search').click();
  await read;
  await expect(tab(page).locator('.ant-spin-spinning')).toHaveCount(0);
}

async function detail(page, id) {
  return (await (await page.request.get('/adminPage/cert/detail', { params: { id } })).json()).obj;
}

const selectBox = (page, id) => page.locator('.ant-select').filter({ has: page.locator(`#${id}`) });
const selected = (page, id) => selectBox(page, id).locator('.ant-select-selection-item');

/** 以滑鼠打開下拉選單並選一項 */
async function choose(page, id, text) {
  await selectBox(page, id).click();
  const list = page.locator('.ant-select-dropdown:visible');
  await list.locator('.ant-select-item-option').filter({ has: page.getByText(text, { exact: true }) }).click();
  await expect(list).toHaveCount(0);
}

/** 元素中心點最上層的就是它自己（或它的子元素），沒有被別的浮層蓋住 */
async function expectOnTop(locator) {
  await expect(locator).toBeVisible();
  await locator.scrollIntoViewIfNeeded(); // 視窗外的點 elementFromPoint 一律回 null
  await expect.poll(() => locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return el.contains(top);
  })).toBe(true);
}

/** 按上傳鈕，從瀏覽器的選檔視窗選一個檔；沒給 content 時 file 是檔案路徑。私鑰一律傳路徑：記憶體內容會寫進 trace */
async function uploadIn(page, kind, file, content) {
  const choosing = page.waitForEvent('filechooser');
  await action(formModal(page), `cert-upload-${kind}`).click();
  await (await choosing).setFiles(content === undefined ? file : { name: file, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });
}

async function pickServerFile(page, kind, file) {
  await action(formModal(page), `cert-pick-${kind}`).click();
  const picker = page.locator('.ant-modal:visible').filter({ has: page.locator('.ant-tree') });
  await selectServerFile(page, file);
  await picker.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(picker).toHaveCount(0);
  await expect(formModal(page).locator(`.${kind}-path`)).toHaveText(file);
}

/** 在日期欄位打字後按面板的確定 */
async function setTime(page, name, text) {
  const input = page.locator(`#cert-${name}`);
  await input.click();
  await input.fill(text);
  const panel = page.locator('.ant-picker-dropdown:visible');
  await panel.locator('.ant-picker-ok button').click();
  await expect(panel).toHaveCount(0);
  await expect(input).toHaveValue(text);
}

test.describe('cert tab', () => {
  const LIMITED = { name: 'e553-cert-vue-limited', pass: fixturePass('e553-cert-vue-limited-2026') };
  const TOKEN_ROOT = { name: 'e553-cert-vue-root', pass: fixturePass('e553-cert-vue-root-2026'), type: '0' };
  const adminIds = [];
  let root, tokenApi;

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    adminIds.push(await createLimitedAdmin(root, LIMITED));
    ({ api: tokenApi } = await createApiAdmin(root, adminIds, TOKEN_ROOT));
  });

  test.afterAll(async () => {
    try {
      if (adminIds.length) await apiPost(root, '/adminPage/admin/del', { form: { id: adminIds.join(',') } });
    } finally {
      for (const api of [tokenApi, root]) await api?.dispose();
    }
  });

  test.afterEach(async ({ page }) => {
    // 用自己的 session：test 逾時後 page 可能已經不能用，語系沒切回來會讓後面的登入全部失敗
    await changeLang(root, 'zh');
    const left = (await certRows(page, VUE)).map((r) => r.id);
    if (left.length) expect(await (await csrfPost(page, '/adminPage/cert/del', { form: { id: left.join(',') } })).json()).toMatchObject({ success: true });
    const saved = path.join(TEST_DATA_DIR, 'cert');
    for (const name of fs.existsSync(saved) ? fs.readdirSync(saved) : []) {
      if (name.startsWith(VUE)) fs.rmSync(path.join(saved, name), { recursive: true });
    }
  });

  test('cert date picker follows locale', async ({ page }) => {
    const zhWeek = ['日', '一', '二', '三', '四', '五', '六'];
    const zhMonths = Array.from({ length: 12 }, (_, i) => `${i + 1}月`);
    const enMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    // 2026-12-01 是星期二
    const expected = {
      zh_TW: { placeholder: '請選擇日期', week: zhWeek, first: '二', header: '2026年12月', months: zhMonths, now: '此刻', ok: '確定' },
      zh: { placeholder: '请选择日期', week: zhWeek, first: '二', header: '2026年12月', months: zhMonths, now: '此刻', ok: '确定' },
      en_US: {
        placeholder: 'Select date', week: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], first: 'Tu', header: 'Dec2026', months: enMonths, now: 'Now', ok: 'Ok',
      },
    };
    const noSpaces = async (locator) => (await locator.textContent()).replace(/\s/g, '');
    const seen = {};
    for (const lang of Object.keys(expected)) {
      const texts = await changeLang(root, lang);
      await openCert(page);
      await openAdd(page);
      await choose(page, 'cert-type', texts['certStr.manualUp']);
      const input = page.locator('#cert-makeTime');
      const placeholder = await input.getAttribute('placeholder');
      await input.click();
      await input.fill('2026-12-15 08:09:10');
      const panel = page.locator('.ant-picker-dropdown:visible');
      await expect(panel.locator('.ant-picker-cell-selected')).toHaveText('15');
      const heads = panel.locator('thead th');
      await expect(heads).toHaveCount(7);
      const column = await panel.locator('td.ant-picker-cell-in-view').first().evaluate((td) => [td.textContent, td.cellIndex]);
      expect(column[0]).toBe('1');
      seen[lang] = {
        placeholder,
        week: await heads.allTextContents(),
        first: await heads.nth(column[1]).textContent(),
        header: await noSpaces(panel.locator('.ant-picker-header-view').first()),
        now: await noSpaces(panel.locator('.ant-picker-now')),
        ok: await noSpaces(panel.locator('.ant-picker-ok')),
      };
      await shot(page, `date-picker-${lang}`);
      await panel.locator('.ant-picker-month-btn').click();
      const cells = panel.locator('.ant-picker-month-panel td.ant-picker-cell');
      await expect(cells).toHaveCount(12);
      seen[lang].months = await cells.allTextContents();
      await shot(page, `date-picker-months-${lang}`);
    }
    expect(seen).toEqual(expected);
  });

  test('cert popups stay on top of the form', async ({ page }) => {
    const { key } = copyPemPair(API_DIR, 'e553-top.pem', 'e553-top.key');
    await openCert(page);
    await openAdd(page);
    await choose(page, 'cert-type', messages['certStr.manualUp']);

    await page.locator('#cert-makeTime').click();
    const panel = page.locator('.ant-picker-dropdown:visible');
    const day = panel.locator('.ant-picker-cell-in-view').filter({ hasText: /^15$/ });
    await expectOnTop(day);
    await shot(page, 'date-panel-over-form');
    await day.click();
    for (const [column, value] of [[0, '08'], [1, '09'], [2, '10']]) {
      const cell = panel.locator('.ant-picker-time-panel-column').nth(column).locator('.ant-picker-time-panel-cell').filter({ hasText: new RegExp(`^${value}$`) });
      await cell.click();
    }
    const ok = panel.locator('.ant-picker-ok button');
    await expectOnTop(ok);
    await ok.click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator('#cert-makeTime')).toHaveValue(/^\d{4}-\d{2}-15 08:09:10$/);

    await action(formModal(page), 'cert-pick-key').click();
    const picker = page.locator('.ant-modal:visible').filter({ has: page.locator('.ant-tree') });
    await expectOnTop(picker.locator('.ant-tree-treenode').filter({ has: page.locator('.ant-tree-switcher') }).filter({ visible: true }).first());
    await selectServerFile(page, key);
    await expect(picker.locator('.ant-tree-node-selected')).toHaveText(path.basename(key));
    const confirm = picker.locator('.ant-modal-footer .ant-btn-primary');
    await expectOnTop(confirm);
    await shot(page, 'server-file-over-form');
    await confirm.click();
    await expect(picker).toHaveCount(0);
    await expect(formModal(page).locator('.key-path')).toHaveText(key);
  });

  test('cert download 404 stays on page', async ({ page, context }) => {
    const domain = `${VUE}gone.example.com`;
    const pair = copyPemPair(API_DIR, 'e553-gone.pem', 'e553-gone.key');
    const id = await addCert(page, { type: '1', domain, ...pair });
    await openCert(page);
    await expect(action(row(page, domain), 'cert-download')).toBeVisible();
    fs.rmSync(pair.pem);
    // 瀏覽器的下載不發 response 事件，另以同一個 session 直接讀，確認伺服器回 404
    expect((await downloadCert(page.request, id)).status()).toBe(404);

    let loads = 0;
    page.on('load', () => { loads++; });
    const started = page.waitForEvent('download');
    await action(row(page, domain), 'cert-download').click();
    const download = await started;
    expect(new URL(download.url()).search).toBe(`?id=${id}`);
    expect(await download.failure()).not.toBeNull();
    await shot(page, 'download-404');
    expect(loads).toBe(0);
    expect(context.pages()).toHaveLength(1);
    await expect(page).toHaveURL(/\/adminPage\/protectionCert#cert$/);
    // 分頁仍可操作
    await search(page, domain);
    await expect(row(page, domain)).toBeVisible();
    await openAdd(page);
  });

  test('cert tab toolbar table and paging', async ({ page }) => {
    const domains = Array.from({ length: 12 }, (_, i) => `${VUE}page-${String(i + 1).padStart(2, '0')}.example.com`);
    for (const domain of domains) await addCert(page, { type: '2', domain });
    await openCert(page);
    for (const [name, key] of [['cert-add', 'certStr.add'], ['cert-del-many', 'commonStr.delAll'], ['cert-search', 'commonStr.search']]) {
      await expect(action(tab(page), name), name).toHaveText(label(messages[key]));
    }
    await expect(tab(page).getByRole('textbox', { name: messages['certStr.domain'], exact: true })).toBeVisible();
    await expect(tab(page).getByText(messages['certStr.tips'], { exact: true })).toBeVisible();
    const heads = tab(page).locator('thead th');
    await expect(heads).toHaveText(['', ...HEADS.map((key) => messages[key])]);
    await expect(heads.first().getByRole('checkbox')).toBeVisible();

    await search(page, `${VUE}page-`);
    const order = (await certRows(page, `${VUE}page-`)).map((r) => r.domain);
    expect([...order].sort()).toEqual(domains);
    const shown = tab(page).locator('tr.ant-table-row td:nth-child(2)');
    await expect(shown).toHaveText(order.slice(0, 10).map((d) => `${d}(RSA)`));
    await shot(page, 'table-page-1');
    await tab(page).locator('.ant-pagination-item-2').click();
    await expect(shown).toHaveText(order.slice(10).map((d) => `${d}(RSA)`));
    await shot(page, 'table-page-2');

    await search(page, domains[2]);
    await expect(shown).toHaveText([`${domains[2]}(RSA)`]);
    await expect(tab(page).locator('.ant-pagination-item-active')).toHaveText('1');
    await expect(page).toHaveURL(/\/adminPage\/protectionCert#cert$/);
    await search(page, `${VUE}nothing`);
    await expect(shown).toHaveCount(0);
    await expect(tab(page).locator('.ant-table-placeholder')).toHaveText(messages['commonStr.noData']);
  });

  test('cert row display and actions', async ({ page }) => {
    const pair = copyPemPair(API_DIR, 'e553-row.pem', 'e553-row.key');
    const makeTime = Date.UTC(2026, 0, 2, 3, 4, 5);
    const domain = (name) => `${VUE}row-${name}.example.com`;
    await addCert(page, {
      type: '0', domain: domain('apply'), dnsType: 'cf', encryption: 'RSA', autoRenew: '1', cfEmail: 'e553-secret-cfEmail', cfKey: 'e553-secret-cfKey',
    });
    await addCert(page, { type: '2', domain: domain('dns'), encryption: 'ECC', dnsType: 'ali', autoRenew: '0', ...pair });
    await addCert(page, { type: '1', domain: domain('manual'), ...pair });
    await addCert(page, {
      type: '0', domain: domain('time'), dnsType: 'ali', aliKey: 'e553-secret-aliKey', aliSecret: 'e553-secret-aliSecret', makeTime: String(makeTime),
    });
    await openCert(page);
    await search(page, `${VUE}row-`);
    const cell = (name, index) => row(page, domain(name)).locator('td').nth(index);
    const actions = (name) => row(page, domain(name)).locator('button[data-action]').evaluateAll((all) => all.map((b) => b.dataset.action));
    const text = (name, act, key) => expect(action(row(page, domain(name)), act)).toHaveText(label(messages[key]));

    await expect(cell('apply', 1)).toHaveText(`${domain('apply')}(RSA)`);
    await expect(cell('apply', 2)).toHaveText(messages['certStr.byApply']);
    await expect(cell('apply', 3)).toHaveText('Cloudflare Global');
    await expect(cell('apply', 4)).toHaveText('');
    await expect(cell('apply', 5).locator('div')).toHaveText(['pem:', 'key:']);
    await expect(cell('apply', 6).getByRole('switch')).toBeChecked();
    expect(await actions('apply')).toEqual(['cert-apply', 'cert-edit', 'cert-clone', 'cert-del']);
    for (const [act, key] of [['cert-apply', 'commonStr.apply'], ['cert-edit', 'commonStr.edit'], ['cert-clone', 'commonStr.clone'], ['cert-del', 'commonStr.del']]) {
      await text('apply', act, key);
    }

    await expect(cell('dns', 1)).toHaveText(`${domain('dns')}(ECC)`);
    await expect(cell('dns', 2)).toHaveText(messages['certStr.byDns']);
    await expect(cell('dns', 3)).toHaveText('');
    await expect(cell('dns', 5).locator('div')).toHaveText([`pem: ${pair.pem}`, `key: ${pair.key}`]);
    await expect(cell('dns', 6).getByRole('switch')).not.toBeChecked();
    expect(await actions('dns')).toEqual(['cert-records', 'cert-renew', 'cert-edit', 'cert-download', 'cert-clone', 'cert-del']);
    for (const [act, key] of [['cert-records', 'certStr.hostRecords'], ['cert-renew', 'certStr.renew'], ['cert-download', 'certStr.download']]) {
      await text('dns', act, key);
    }

    await expect(cell('manual', 1)).toHaveText(domain('manual'));
    await expect(cell('manual', 2)).toHaveText(messages['certStr.manualUp']);
    await expect(cell('manual', 6).getByRole('switch')).toHaveCount(0);
    expect(await actions('manual')).toEqual(['cert-edit', 'cert-download', 'cert-clone', 'cert-del']);

    const times = await page.evaluate((all) => all.map((ms) => {
      const d = new Date(ms);
      const two = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
    }), [makeTime, makeTime + 90 * 24 * 60 * 60 * 1000]);
    await expect(cell('time', 4).locator('div')).toHaveText([`${messages['certStr.signTime']} : ${times[0]}`, `${messages['certStr.endTime']} : ${times[1]}`]);
    await shot(page, 'rows');
    await row(page, domain('dns')).locator('td').last().scrollIntoViewIfNeeded();
    await shot(page, 'rows-actions');
  });

  test('cert form three ways and nine providers', async ({ page }) => {
    await openCert(page);
    await openAdd(page);
    const form = formModal(page);
    const labels = form.locator('.cert-label');
    const base = [messages['certStr.domain'], messages['certStr.getWay']];
    await expect(form.locator('.ant-modal-title')).toHaveText(messages['certStr.add']);
    await expect(page.locator('#cert-domain')).toHaveAttribute('placeholder', messages['certStr.support']);
    await expect(selected(page, 'cert-type')).toHaveText(`${messages['certStr.byDns']} (${messages['certStr.recommend']})`);
    await expect(labels).toHaveText([...base, messages['certStr.encryption']]);
    await expect(selected(page, 'cert-encryption')).toHaveText('RSA');
    await shot(page, 'form-dns');

    await choose(page, 'cert-type', messages['certStr.byApply']);
    const applied = [...base, messages['certStr.encryption'], messages['certStr.dnsProvider']];
    await expect(labels).toHaveText([...applied, 'Ali_Key', 'Ali_Secret']);
    await shot(page, 'form-apply');
    await selectBox(page, 'cert-dnsType').click();
    await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option-content')).toHaveText(PROVIDERS.map(([name]) => providerName(name, messages)));
    await selectBox(page, 'cert-dnsType').click(); // 再按一次收起；Esc 會連對話框一起關
    await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
    for (const [name, fields] of PROVIDERS) {
      await choose(page, 'cert-dnsType', providerName(name, messages));
      await expect(labels, name).toHaveText([...applied, ...fields]);
    }

    await choose(page, 'cert-type', messages['certStr.manualUp']);
    const file = messages['commonStr.file'];
    await expect(labels).toHaveText([...base, `pem ${file}`, `key ${file}`, messages['certStr.signTime'], messages['certStr.endTime']]);
    for (const kind of ['pem', 'key']) {
      await expect(action(form, `cert-upload-${kind}`)).toHaveText(`${messages['commonStr.upload']} ${kind}`);
      await expect(action(form, `cert-pick-${kind}`)).toHaveText(messages['commonStr.selectPath']);
    }
    await expect(page.locator('#cert-encryption')).toHaveCount(0);
    await shot(page, 'form-manual');
  });

  test('cert secrets masked', async ({ page }) => {
    const domain = `${VUE}masked.example.com`;
    await addCert(page, ALI(domain));
    const bodies = [];
    page.on('response', (res) => bodies.push(res.text().then((text) => [new URL(res.url()).pathname, text], () => ['', ''])));
    await openCert(page);
    await action(row(page, domain), 'cert-edit').click();
    const secret = page.locator('#cert-aliSecret');
    await expect(secret).toHaveAttribute('type', 'password');
    await expect(secret).toHaveAttribute('autocomplete', 'new-password');
    for (const name of ['aliKey', 'aliSecret']) {
      await expect(page.locator(`#cert-${name}`)).toHaveValue('');
      await expect(page.locator(`#cert-${name}`)).toHaveAttribute('placeholder', messages['certStr.secretSet']);
    }
    await shot(page, 'form-secret-set');
    await closeForm(page);

    await openAdd(page);
    await choose(page, 'cert-type', messages['certStr.byApply']);
    for (const name of ['aliKey', 'aliSecret']) expect(await page.locator(`#cert-${name}`).getAttribute('placeholder') ?? '').toBe('');
    await choose(page, 'cert-dnsType', messages['certStr.huawei']);
    for (const name of ['hwUsername', 'hwDomainName']) {
      await expect(page.locator(`#cert-${name}`)).toHaveAttribute('placeholder', 'hw_xxxxxxxxxxxxxxx_xx');
    }
    const texts = await Promise.all(bodies);
    for (const url of ['/adminPage/protectionCert/certPage', '/adminPage/cert/detail']) {
      expect(texts.find(([pathname]) => pathname === url)?.[1], url).toContain(domain);
    }
    expect(texts.filter(([, text]) => text.includes('e553-secret-')).map(([url]) => url)).toEqual([]);
  });

  test('cert required uses flags', async ({ page }) => {
    const domain = `${VUE}flags.example.com`;
    const id = await addCert(page, ALI(domain));
    await openCert(page);
    const posts = track(page, '/adminPage/cert/addOver');
    await action(row(page, domain), 'cert-edit').click();
    const saved = page.waitForResponse('**/adminPage/cert/addOver');
    await submitForm(page);
    expect(await (await saved).json()).toMatchObject({ success: true });
    await expect(formModal(page)).toHaveCount(0);
    await expect(toast(page, messages['commonStr.IncompleteEntry'])).toHaveCount(0);
    expect(posts).toHaveLength(1);
    expect(await detail(page, id)).toMatchObject({ aliKeySet: true, aliSecretSet: true });

    await action(row(page, domain), 'cert-edit').click();
    await choose(page, 'cert-dnsType', 'Godaddy');
    await submitForm(page);
    await expect(toast(page, messages['commonStr.IncompleteEntry'])).toBeVisible();
    await shot(page, 'toast-incomplete');
    await closeForm(page);

    await openAdd(page);
    await submitForm(page);
    await expect(toast(page, messages['certStr.error1'])).toBeVisible();
    await expect(formModal(page)).toBeVisible();
    expect(posts).toHaveLength(1);
  });

  test('cert tencent required', async ({ page }) => {
    await openCert(page);
    const posts = track(page, '/adminPage/cert/addOver');
    await openAdd(page);
    await page.locator('#cert-domain').fill(`${VUE}tencent.example.com`);
    await choose(page, 'cert-type', messages['certStr.byApply']);
    await choose(page, 'cert-dnsType', messages['certStr.tencent']);
    await submitForm(page);
    await expect(toast(page, messages['commonStr.IncompleteEntry'])).toBeVisible();
    await expect(formModal(page)).toBeVisible();
    expect(posts).toHaveLength(0);
  });

  test('cert clone', async ({ page }) => {
    const source = `${VUE}clone-src.example.com`;
    const clone = `${VUE}clone-new.example.com`;
    const id = await addCert(page, ALI(source));
    const texts = [];
    page.on('response', (res) => {
      if (/\/(cert|protectionCert)\//.test(new URL(res.url()).pathname)) texts.push(res.text());
    });
    await openCert(page);
    await action(row(page, source), 'cert-clone').click();
    await expect(confirmBox(page)).toContainText(messages['serverStr.confirmClone']);
    await okButton(confirmBox(page)).click();
    const form = formModal(page);
    await expect(form.locator('.ant-modal-title')).toHaveText(messages['certStr.edit']);
    for (const name of ['aliKey', 'aliSecret']) await expect(page.locator(`#cert-${name}`)).toHaveValue('');
    await expect(page.locator('#cert-domain')).toBeEditable();
    await page.locator('#cert-domain').fill(clone);
    const sent = page.waitForRequest('**/adminPage/cert/addOver');
    await submitForm(page);
    const request = await sent;
    expect(payload(request)).toMatchObject({ cloneFrom: id, id: '', domain: clone });
    expect(request.postData()).not.toContain('e553-secret-');
    await expect(row(page, clone)).toBeVisible();
    const [created] = await certRows(page, clone);
    expect(created.id).not.toBe(id);
    expect(await detail(page, created.id)).toMatchObject({ domain: clone, dnsType: 'ali', aliKeySet: true, aliSecretSet: true });
    const bodies = await Promise.all(texts);
    expect(bodies.some((text) => text.includes(clone))).toBe(true);
    expect(bodies.filter((text) => text.includes('e553-secret-'))).toEqual([]);
  });

  test('cert manual upload and pick', async ({ page }) => {
    const { key } = copyPemPair(API_DIR, 'e553-pick.pem', 'e553-pick.key');
    const ticket = '/tmp/e553-ticket/up.pem';
    const name = '<img src=x onerror=alert(1)>.pem';
    await openCert(page);
    await openAdd(page);
    const form = formModal(page);
    await page.locator('#cert-domain').fill(`${VUE}pick.example.com`);
    await choose(page, 'cert-type', messages['certStr.manualUp']);

    await page.route('**/adminPage/main/upload', (route) => route.fulfill({ json: { success: true, obj: ticket } }));
    await uploadIn(page, 'pem', name, PEM_CERT);
    await expect(form.locator('.pem-path')).toHaveText(name);
    await expect(form.locator('img')).toHaveCount(0);
    await pickServerFile(page, 'key', key);
    await expect(form.locator('.key-path')).toHaveText(key);
    await shot(page, 'form-manual-filled');

    // 失敗：顯示 errorInfo，原本的檔名不變
    for (const response of [{ json: { success: false } }, { status: 500, body: '' }]) {
      await expect(page.locator('.ant-message-notice')).toHaveCount(0);
      await page.unroute('**/adminPage/main/upload');
      await page.route('**/adminPage/main/upload', (route) => route.fulfill(response));
      await uploadIn(page, 'pem', 'e553-failed.pem', PEM_CERT);
      await expect(toast(page, messages['commonStr.errorInfo'])).toBeVisible();
      await expect(form.locator('.pem-path')).toHaveText(name);
    }
    await shot(page, 'toast-upload-failed');

    // 票證是假的，存檔也攔下
    await page.route('**/adminPage/cert/addOver', (route) => route.fulfill({ json: { success: true, obj: {} } }));
    const sent = page.waitForRequest('**/adminPage/cert/addOver');
    await submitForm(page);
    expect(payload(await sent)).toMatchObject({ type: '1', pem: ticket, key });
    await expect(form).toHaveCount(0);
  });

  test('cert manual pair required', async ({ page }) => {
    const { key } = copyPemPair(API_DIR, 'same.pem', 'same.key');
    await openCert(page);
    const posts = track(page, '/adminPage/cert/addOver');
    await page.route('**/adminPage/main/upload', (route) => route.fulfill({ json: { success: true, obj: '/tmp/e553-ticket/same.pem' } }));
    await openAdd(page);
    await page.locator('#cert-domain').fill(`${VUE}pair.example.com`);
    await choose(page, 'cert-type', messages['certStr.manualUp']);
    await submitForm(page);
    await expect(toast(page, messages['commonStr.IncompleteEntry'])).toBeVisible();
    await expect(page.locator('.ant-message-notice')).toHaveCount(0);
    await uploadIn(page, 'pem', 'same.pem', PEM_CERT);
    await expect(formModal(page).locator('.pem-path')).toHaveText('same.pem');
    await submitForm(page);
    await expect(toast(page, messages['commonStr.IncompleteEntry'])).toBeVisible();
    await uploadIn(page, 'key', key);
    await expect(formModal(page).locator('.key-path')).toHaveText('same.key');
    await submitForm(page);
    await expect(toast(page, messages['certStr.error5'])).toBeVisible();
    await expect(formModal(page)).toBeVisible();
    expect(posts).toHaveLength(0);
  });

  test('cert pem change rereads end time', async ({ page }) => {
    const domain = `${VUE}reread.example.com`;
    const id = await addCert(page, { type: '1', domain, ...copyPemPair(API_DIR, 'e553-old.pem', 'e553-old.key') });
    const oldEnd = (await detail(page, id)).endTime;
    expect(oldEnd).toBe(Date.parse(new X509Certificate(PEM_CERT).validTo));
    const files = { pem: path.join(API_DIR, 'e553-second.pem'), key: path.join(API_DIR, 'e553-second.key') };
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=e553.invalid', '-keyout', files.key, '-out', files.pem,
    ], { stdio: 'pipe' });
    const second = fs.readFileSync(files.pem, 'utf8');
    const newEnd = Date.parse(new X509Certificate(second).validTo);
    expect(newEnd).not.toBe(oldEnd);

    await openCert(page);
    await action(row(page, domain), 'cert-edit').click();
    const times = ['makeTime', 'endTime'].map((name) => page.locator(`#cert-${name}`));
    for (const time of times) await expect(time).toHaveValue(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    await uploadIn(page, 'pem', 'e553-second.pem', second);
    await expect(formModal(page).locator('.pem-path')).toHaveText('e553-second.pem');
    for (const time of times) await expect(time).toHaveValue('');
    await uploadIn(page, 'key', files.key);
    await expect(formModal(page).locator('.key-path')).toHaveText('e553-second.key');
    await submitForm(page);
    await expect(formModal(page)).toHaveCount(0);
    expect((await detail(page, id)).endTime).toBe(newEnd);
  });

  test('cert resubmit time not NaN', async ({ page }) => {
    const pair = copyPemPair(API_DIR, 'e553-again.pem', 'e553-again.key');
    const used = `${VUE}again-used.example.com`;
    const fresh = `${VUE}again-new.example.com`;
    await addCert(page, { type: '2', domain: used });
    await openCert(page);
    await openAdd(page);
    await page.locator('#cert-domain').fill(used);
    await choose(page, 'cert-type', messages['certStr.manualUp']);
    for (const kind of ['pem', 'key']) await pickServerFile(page, kind, pair[kind]);
    const times = { makeTime: '2026-01-02 03:04:05', endTime: '2026-03-04 05:06:07' };
    for (const [name, text] of Object.entries(times)) await setTime(page, name, text);
    const millis = await page.evaluate((all) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, String(new Date(v).getTime())])), times);
    for (const value of Object.values(millis)) expect(value).toMatch(/^\d{13}$/);

    const submitted = async () => {
      const sent = page.waitForRequest('**/adminPage/cert/addOver');
      await submitForm(page);
      return payload(await sent);
    };
    expect(await submitted()).toMatchObject({ domain: used, ...millis });
    await expect(toast(page, messages['certStr.nameRepetition'])).toBeVisible();
    await page.locator('#cert-domain').fill(fresh);
    expect(await submitted()).toMatchObject({ domain: fresh, ...millis });
    await expect(formModal(page)).toHaveCount(0);
    const [created] = await certRows(page, fresh);
    expect([created.makeTime, created.endTime].map(String)).toEqual(Object.values(millis));

    // 資料庫的時間帶毫秒：表單顯示到秒，送出值等於舊頁 new Date(<顯示字串>).getTime()
    const ms = `${VUE}again-ms.example.com`;
    await addCert(page, { type: '1', domain: ms, ...pair, makeTime: String(Number(millis.makeTime) + 123), endTime: String(Number(millis.endTime) + 456) });
    await search(page, ms);
    await action(row(page, ms), 'cert-edit').click();
    await expect(page.locator('#cert-makeTime')).toHaveValue(times.makeTime);
    expect(await submitted()).toMatchObject(millis);
  });

  test('cert edit without pem', async ({ page }) => {
    const domain = `${VUE}nopem.example.com`;
    const added = await (await tokenApi.post('/api/cert/addOver', { form: { type: '0', dnsType: 'ali', domain } })).json();
    expect(added.success, JSON.stringify(added)).toBe(true);
    expect((await detail(page, added.obj.id)).pem ?? null).toBeNull();
    await openCert(page);
    await action(row(page, domain), 'cert-edit').click();
    await expect(page.locator('#cert-domain')).toHaveValue(domain);
    await choose(page, 'cert-type', messages['certStr.manualUp']);
    await expect(action(formModal(page), 'cert-upload-pem')).toBeVisible();
    await expect(formModal(page).locator('.pem-path')).toHaveText('');
    await expect(formModal(page).locator('.key-path')).toHaveText('');
    await closeForm(page);

    await page.route('**/adminPage/cert/detail*', (route) => route.fulfill({ json: { success: true, obj: null } }));
    await action(row(page, domain), 'cert-edit').click();
    await expect(toast(page, messages['commonStr.errorInfo'])).toBeVisible();
    await expect(formModal(page)).toHaveCount(0);
  });

  test('cert apply and renew', async ({ page }) => {
    const pair = copyPemPair(API_DIR, 'e553-apply.pem', 'e553-apply.key');
    const fresh = `${VUE}apply-new.example.com`;
    const issued = `${VUE}apply-old.example.com`;
    const ids = { [fresh]: await addCert(page, { type: '2', domain: fresh }), [issued]: await addCert(page, { type: '2', domain: issued, ...pair }) };
    let answer = { success: true };
    await page.route('**/adminPage/cert/apply', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await route.fulfill({ json: answer });
    });
    await openCert(page);
    const reads = track(page, '/adminPage/protectionCert/certPage');
    const allApply = tab(page).locator('[data-action="cert-apply"], [data-action="cert-renew"]');

    for (const [domain, act, type, ask, done] of [
      [fresh, 'cert-apply', 'issue', 'certStr.confirm1', 'certStr.applySuccess'],
      [issued, 'cert-renew', 'renew', 'certStr.confirm2', 'certStr.renewSuccess'],
    ]) {
      const button = action(row(page, domain), act);
      await button.click();
      await expect(confirmBox(page)).toContainText(messages[ask]);
      const sent = page.waitForRequest('**/adminPage/cert/apply');
      await okButton(confirmBox(page)).click();
      expect(payload(await sent)).toEqual({ id: ids[domain], type });
      await expect(button).toHaveClass(/ant-btn-loading/);
      expect(await allApply.count()).toBeGreaterThanOrEqual(2);
      for (const one of await allApply.all()) await expect(one).toBeDisabled();
      await shot(page, `${type}-waiting`);
      const modal = page.locator('.ant-modal:visible').filter({ hasText: messages[done] });
      await expect(modal).toBeVisible();
      await shot(page, `${type}-done`);
      const before = reads.length;
      await modal.locator('.ant-modal-footer .ant-btn-primary').click();
      await expect(modal).toHaveCount(0);
      await expect.poll(() => reads.length).toBe(before + 1);
      await expect(button).toBeEnabled();
      await expect(page).toHaveURL(/\/adminPage\/protectionCert#cert$/);
    }

    answer = { success: false, msg: '<b>fail</b>' };
    await action(row(page, fresh), 'cert-apply').click();
    await okButton(confirmBox(page)).click();
    const error = page.locator('.ant-modal-confirm-error:visible');
    await expect(error.locator('.ant-modal-confirm-content')).toHaveText('<b>fail</b>');
    await expect(error.locator('b')).toHaveCount(0);
    await shot(page, 'issue-failed');
  });

  test('cert dns records', async ({ page }) => {
    const domain = `${VUE}records.example.com`;
    const id = await addCert(page, { type: '2', domain });
    const record = { domain: '_acme-challenge.a.com', type: 'CNAME', value: '<i>x</i>.auth' };
    await page.route('**/adminPage/cert/getTxtValue', (route) => route.fulfill({ json: { success: true, obj: [record] } }));
    await openCert(page);
    await action(row(page, domain), 'cert-records').click();
    await expect(confirmBox(page)).toContainText(messages['certStr.hostRecords']);
    const sent = page.waitForRequest('**/adminPage/cert/getTxtValue');
    await okButton(confirmBox(page)).click();
    expect(payload(await sent)).toEqual({ id });
    const modal = page.locator('.ant-modal:visible').filter({ has: page.locator('.cert-txt-table') });
    await expect(modal.locator('.ant-modal-title')).toHaveText(messages['certStr.hostRecords']);
    await expect(modal.getByText(messages['certStr.dnsDescr'], { exact: true })).toBeVisible();
    await expect(modal.locator('thead th')).toHaveText(['certStr.records', 'certStr.recordsType', 'certStr.recordsValue'].map((key) => messages[key]));
    await expect(modal.locator('tbody tr.ant-table-row')).toHaveCount(1);
    await expect(modal.locator('tbody tr.ant-table-row td')).toHaveText(Object.values(record));
    await expect(modal.locator('i')).toHaveCount(0);
    await shot(page, 'dns-records');
  });

  test('cert download autorenew and delete', async ({ page }) => {
    const pair = copyPemPair(API_DIR, 'e553-ops.pem', 'e553-ops.key');
    const domains = ['a', 'b', 'c'].map((name) => `${VUE}ops-${name}.example.com`);
    const id = await addCert(page, { type: '2', domain: domains[0], autoRenew: '1', ...pair });
    for (const domain of domains.slice(1)) await addCert(page, { type: '2', domain });
    await openCert(page);
    const started = page.waitForEvent('download');
    await action(row(page, domains[0]), 'cert-download').click();
    const download = await started;
    const url = new URL(download.url());
    expect(url.pathname + url.search).toBe(`/adminPage/cert/download?id=${id}`);
    expectEntries(unzip(fs.readFileSync(await download.path())), ['e553-ops.pem', 'e553-ops.key']);

    const renew = row(page, domains[0]).getByRole('switch');
    await expect(renew).toBeChecked();
    const sent = page.waitForRequest('**/adminPage/cert/setAutoRenew');
    await renew.click();
    expect(payload(await sent)).toEqual({ id, autoRenew: '0' });
    await expect(renew).not.toBeChecked();
    await expect(renew).toBeEnabled();
    expect((await detail(page, id)).autoRenew).toBe(0);
    await page.route('**/adminPage/cert/setAutoRenew', (route) => route.fulfill({ json: { success: false, msg: 'e553-renew-failed' } }));
    await renew.click();
    await expect(toast(page, 'e553-renew-failed')).toBeVisible();
    await shot(page, 'toast-renew-failed');
    await expect(renew).not.toBeChecked();

    await action(tab(page), 'cert-del-many').click();
    await expect(toast(page, messages['commonStr.unselected'])).toBeVisible();
    await expect(confirmBox(page)).toHaveCount(0);
    await shot(page, 'toast-unselected');

    await action(row(page, domains[0]), 'cert-del').click();
    await expect(confirmBox(page)).toContainText(messages['commonStr.confirmDel']);
    await okButton(confirmBox(page)).click();
    await expect(row(page, domains[0])).toHaveCount(0);
    await expect(row(page, domains[1])).toBeVisible();
    await expect(page).toHaveURL(/\/adminPage\/protectionCert#cert$/);

    // 批量刪除勾選的兩筆
    for (const domain of domains.slice(1)) await row(page, domain).getByRole('checkbox').check();
    await action(tab(page), 'cert-del-many').click();
    await okButton(confirmBox(page)).click();
    for (const domain of domains) await expect(row(page, domain)).toHaveCount(0);
    expect(await certRows(page, `${VUE}ops-`)).toEqual([]);
  });

  test('cert stays on tab after operations', async ({ page }) => {
    const [first, second] = ['a', 'b'].map((name) => `${VUE}stay-${name}.example.com`);
    await addCert(page, { type: '2', domain: first });
    await page.goto('about:blank');
    let loads = 0;
    page.on('load', () => { loads++; });
    await page.goto(P);
    await expect(row(page, first)).toBeVisible();
    const stays = async () => {
      await expect(page).toHaveURL(/\/adminPage\/protectionCert#cert$/);
      await expect(page.locator('#app .ant-tabs-tab-active')).toHaveText(messages['menuStr.cert']);
      expect(loads).toBe(1);
    };
    await openAdd(page);
    await page.locator('#cert-domain').fill(second);
    await submitForm(page);
    await expect(row(page, second)).toBeVisible();
    await stays();
    await action(row(page, first), 'cert-del').click();
    await okButton(confirmBox(page)).click();
    await expect(row(page, first)).toHaveCount(0);
    await expect(row(page, second)).toBeVisible();
    await stays();
    await search(page, second);
    await expect(tab(page).locator('tr.ant-table-row')).toHaveCount(1);
    await stays();
  });

  test('cert literal display', async ({ page }) => {
    const X = '<img src=x onerror=window.__x=1>';
    // 檔名不能有斜線：<i>x</i> 用一層目錄組成
    const italic = copyPemPair(path.join(API_DIR, 'e553-<i>x<'), 'i>.pem', 'i>.key');
    const image = copyPemPair(API_DIR, `e553-${X}.pem`, `e553-${X}.key`);
    expect(italic.pem).toContain('<i>x</i>');
    await addCert(page, { type: '1', domain: `${VUE}literal-i.example.com`, ...italic });
    await addCert(page, { type: '1', domain: `${VUE}literal-x.example.com`, ...image });
    await openCert(page);
    await search(page, `${VUE}literal-`);
    const inert = async () => {
      expect(await page.evaluate(() => window.__x)).toBeUndefined();
      await expect(page.locator(':is(#app, .ant-modal-root, .ant-message) :is(img, b, i)')).toHaveCount(0);
    };
    for (const [name, pair] of [['i', italic], ['x', image]]) {
      await expect(row(page, `${VUE}literal-${name}`).locator('td').nth(5).locator('div')).toHaveText([`pem: ${pair.pem}`, `key: ${pair.key}`]);
    }
    await inert();
    await shot(page, 'literal-rows');
    await action(row(page, `${VUE}literal-x`), 'cert-edit').click();
    await expect(formModal(page).locator('.pem-path')).toHaveText(`e553-${X}.pem`);
    await expect(formModal(page).locator('.key-path')).toHaveText(`e553-${X}.key`);
    await inert();
    await page.route('**/adminPage/cert/addOver', (route) => route.fulfill({ json: { success: false, msg: X } }));
    await submitForm(page);
    await expect(toast(page, X)).toBeVisible();
    await inert();
    await shot(page, 'literal-message');
  });

  test('cert checkbox and switch names', async ({ page }) => {
    const domain = `${VUE}names.example.com`;
    await addCert(page, { type: '2', domain });
    await openCert(page);
    await search(page, domain);
    const one = row(page, domain);
    await expect(one.getByRole('checkbox')).toHaveAccessibleName(`${messages['certStr.domain']} ${domain}`);
    await expect(one.getByRole('switch')).toHaveAccessibleName(`${messages['certStr.isAuto']} ${domain}`);
    await expect(tab(page).locator('thead').getByRole('checkbox')).toHaveAccessibleName(messages['remoteStr.selectAll']);
    /** 範圍內每個控制項都有名稱；回傳數量 */
    const named = async (scope) => {
      let count = 0;
      for (const role of ['button', 'checkbox', 'switch', 'textbox', 'combobox']) {
        for (const control of await scope.getByRole(role).all()) {
          await expect(control).toHaveAccessibleName(/\S/);
          count++;
        }
      }
      return count;
    };
    expect(await named(tab(page).locator('.cert-toolbar'))).toBe(4);
    expect(await named(one)).toBeGreaterThanOrEqual(7);
    await openAdd(page);
    await choose(page, 'cert-type', messages['certStr.manualUp']);
    expect(await named(formModal(page))).toBeGreaterThanOrEqual(10);
  });

  test('cert certPage 404 falls back', async ({ page }) => {
    await page.goto('about:blank');
    let calls = 0;
    await page.route('**/adminPage/protectionCert/certPage*', (route) => {
      calls++;
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(P);
    await expect(page).toHaveURL(/[?&]legacy=1/);
    await expect(page.locator('.layui-tab').first()).toBeVisible();
    await expect(page.locator('#app')).toHaveCount(0);
    expect(calls).toBe(1);
  });

  test('cert english no cjk', async ({ page }) => {
    const domain = `${VUE}english.example.com`;
    await addCert(page, { type: '2', domain, ...copyPemPair(API_DIR, 'e553-en.pem', 'e553-en.key') });
    const en = await changeLang(root, 'en_US');
    const noCjk = async (where, expected) => {
      const text = await page.evaluate(() => [...document.querySelectorAll('#app, .ant-modal-root, .ant-select-dropdown, .ant-picker-dropdown, .ant-message')]
        .flatMap((root) => [root.textContent, ...[root, ...root.querySelectorAll('*')].flatMap((el) =>
          ['placeholder', 'aria-label', 'title'].map((name) => el.getAttribute(name) ?? ''))]).join('\n'));
      expect(text, where).toContain(expected);
      expect(text.split('\n').filter((line) => /[㐀-鿿]/.test(line)), where).toEqual([]);
    };
    await openCert(page);
    await search(page, domain);
    await expect(row(page, domain)).toBeVisible();
    await expect(tab(page).locator('tr.ant-table-row')).toHaveCount(1);
    await noCjk('list', en['certStr.tips']);
    await shot(page, 'english-list');
    await action(row(page, domain), 'cert-records').click();
    await noCjk('confirm', en['certStr.hostRecords']);
    await confirmBox(page).locator('.ant-btn-default').click();
    await expect(confirmBox(page)).toHaveCount(0);

    await openAdd(page);
    await noCjk('byDns', en['certStr.support']);
    await choose(page, 'cert-type', en['certStr.byApply']);
    for (const [name, fields] of PROVIDERS) {
      await choose(page, 'cert-dnsType', providerName(name, en));
      await noCjk(name, fields.at(-1));
    }
    await choose(page, 'cert-type', en['certStr.manualUp']);
    await page.locator('#cert-makeTime').click();
    await expect(page.locator('.ant-picker-dropdown:visible')).toBeVisible();
    await noCjk('manualUp', 'Select date');
    await shot(page, 'english-manual');
  });

  test('cert zh_CN support typo', async ({ page }) => {
    await changeLang(root, 'zh');
    await openCert(page);
    await openAdd(page);
    const placeholder = await page.locator('#cert-domain').getAttribute('placeholder');
    expect(placeholder).toContain('支持*.domain.com泛域名');
    expect(placeholder).not.toContain('*.domain.con');
  });

  test('cert restricted read only', async ({ page, browser }) => {
    const pair = copyPemPair(API_DIR, 'e553-ro.pem', 'e553-ro.key');
    const ali = `${VUE}ro-ali.example.com`;
    const manual = `${VUE}ro-manual.example.com`;
    await addCert(page, { ...ALI(ali), autoRenew: '1' });
    await addCert(page, { type: '1', domain: manual, ...pair });
    await addCert(page, { type: '2', domain: `${VUE}ro-dns.example.com`, ...pair });
    for (let i = 0; i < 9; i++) await addCert(page, { type: '2', domain: `${VUE}ro-more-${i}.example.com` });
    const writeActions = ['cert-add', 'cert-del-many', 'cert-apply', 'cert-renew', 'cert-records', 'cert-download', 'cert-clone', 'cert-del'];
    const rows = (p) => tab(p).locator('tr.ant-table-row');

    const context = await newSessionAs(browser, LIMITED.name, LIMITED.pass);
    try {
      const limited = await context.newPage();
      const posts = [];
      limited.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/adminPage/cert/')) posts.push(r.url()); });
      await openCert(limited);
      await expect(limited.locator('#app .pc-readonly')).toHaveText(messages['spaStr.readOnly']);
      await search(limited, `${VUE}ro-`);
      await expect(rows(limited)).toHaveCount(10);
      await tab(limited).locator('.ant-pagination-item-2').click();
      await expect(rows(limited)).toHaveCount(2);
      for (const domain of [ali, manual, `${VUE}ro-dns.example.com`]) {
        await search(limited, domain);
        await expect(rows(limited)).toHaveCount(1);
        expect(await rows(limited).locator('button[data-action]').evaluateAll((all) => all.map((b) => b.dataset.action))).toEqual(['cert-edit']);
        for (const name of writeActions) await expect(action(tab(limited), name), name).toHaveCount(0);
        await expect(tab(limited).getByRole('checkbox')).toHaveCount(0);
      }
      await expect(rows(limited).getByRole('switch')).toBeDisabled();
      await search(limited, ali);
      await expect(row(limited, ali).getByRole('switch')).toBeDisabled();
      await expect(row(limited, ali).getByRole('switch')).toBeChecked();
      await shot(limited, 'limited-list');

      for (const [domain, count] of [[ali, 6], [manual, 4]]) {
        await search(limited, domain);
        await action(row(limited, domain), 'cert-edit').click();
        const form = formModal(limited);
        await expect(limited.locator('#cert-domain')).toHaveValue(domain);
        await expect(form.locator('input')).toHaveCount(count);
        await expect(form.locator('input:disabled')).toHaveCount(count);
        await expect(form.locator('.ant-modal-footer button')).toHaveText([label(messages['commonStr.close'])]);
        await expect(form.locator('[data-action^="cert-upload-"], [data-action^="cert-pick-"], input[type="file"]')).toHaveCount(0);
        if (domain === ali) {
          for (const name of ['aliKey', 'aliSecret']) await expect(limited.locator(`#cert-${name}`)).toHaveValue('');
        } else {
          await expect(form.locator('.pem-path')).toHaveText('e553-ro.pem');
        }
        await shot(limited, `limited-form-${domain === ali ? 'ali' : 'manual'}`);
        await closeForm(limited);
      }
      expect(posts).toEqual([]);
    } finally {
      await context.close();
    }

    // 對照：超管沒有提示，控制項都在
    await openCert(page);
    await expect(page.locator('#app .pc-readonly')).toHaveCount(0);
    await search(page, `${VUE}ro-`);
    await expect(rows(page)).toHaveCount(10);
    const found = new Set();
    for (const n of [1, 2]) {
      await tab(page).locator(`.ant-pagination-item-${n}`).click();
      await expect(rows(page)).toHaveCount(n === 1 ? 10 : 2);
      for (const name of await tab(page).locator('button[data-action]').evaluateAll((all) => all.map((b) => b.dataset.action))) found.add(name);
    }
    expect([...found]).toEqual(expect.arrayContaining(writeActions));
    await expect(tab(page).locator('thead').getByRole('checkbox')).toBeEnabled();
    await expect(tab(page).getByRole('switch').first()).toBeEnabled();
  });

  test('cert addOver params match legacy', async ({ page }) => {
    test.setTimeout(180000);
    const pair = copyPemPair(API_DIR, 'e553-cmp.pem', 'e553-cmp.key');
    const name = (text) => `${VUE}cmp-${text}.example.com`;
    const ids = {
      // 兩頁存檔時都送空字串的 pem、key；沒送過（null）的憑證，舊頁的編輯打不開
      ali: await addCert(page, { ...ALI(name('ali')), pem: '', key: '' }),
      manual: await addCert(page, { type: '1', domain: name('manual'), ...pair }),
    };
    const times = { makeTime: '2026-01-02 03:04:05', endTime: '2026-03-04 05:06:07' };
    await page.route('**/adminPage/cert/addOver', (route) => route.fulfill({ json: { success: true, obj: {} } }));
    page.on('dialog', (dialog) => dialog.accept());

    /** 兩邊做同樣的七件事；ui 只負責怎麼操作。回傳每次送出的 [名稱, 值]（含重複的名稱） */
    const run = async (ui) => {
      const sent = {};
      const capture = async (step, body) => {
        await ui.open();
        await body();
        const request = page.waitForRequest('**/adminPage/cert/addOver');
        await ui.submit();
        sent[step] = [...new URLSearchParams((await request).postData())].filter(([key]) => key !== '_csrf').sort(([a], [b]) => a.localeCompare(b));
        await ui.closed();
      };
      const adding = (step, body) => capture(step, async () => {
        await ui.add();
        await ui.domain(name(step));
        await body();
      });
      await adding('byDns', async () => {});
      await adding('byApplyAli', async () => {
        await ui.choose('type', '0');
        await ui.fill('aliKey', 'e553-key');
        await ui.fill('aliSecret', 'e553-value');
      });
      await adding('byApplyCfToken', async () => {
        await ui.choose('type', '0');
        await ui.choose('dnsType', 'cfToken');
        await ui.fill('cfToken', 'e553-value');
        await ui.fill('cfAccountId', 'e553-account');
        await ui.fill('cfZoneId', 'e553-zone');
      });
      await adding('manualUp', async () => {
        await ui.choose('type', '1');
        for (const kind of ['pem', 'key']) await ui.pick(kind, pair[kind]);
        for (const [key, text] of Object.entries(times)) await ui.time(key, text);
      });
      await capture('editAli', () => ui.edit(ids.ali, name('ali')));
      await capture('editManual', () => ui.edit(ids.manual, name('manual')));
      await capture('cloneAli', async () => {
        await ui.clone(ids.ali, name('ali'));
        await ui.domain(name('cloned'));
      });
      return sent;
    };

    const form = page.locator('#certAddForm');
    const legacyField = (field) => form.locator(`[name="${field}"]`);
    const opened = () => expect(page.locator('#certWindowDiv')).toBeVisible();
    let reloaded;
    const legacy = await run({
      open: async () => {
        await page.goto(`/adminPage/protectionCert?legacy=1&certKeywords=${VUE}cmp-`);
        await page.locator('.layui-tab-title li').nth(5).click();
      },
      add: async () => {
        await page.locator('button[onclick="certNS.add()"]').click();
        await opened();
      },
      edit: async (id, domain) => {
        await page.locator(`button[onclick="certNS.edit('${id}')"]`).click();
        await opened();
        await expect(legacyField('domain')).toHaveValue(domain);
      },
      clone: async (id, domain) => {
        await page.locator(`button[onclick="certNS.clone('${id}')"]`).click();
        await opened();
        await expect(legacyField('domain')).toHaveValue(domain);
      },
      domain: (text) => legacyField('domain').fill(text),
      fill: (field, text) => legacyField(field).fill(text),
      choose: async (field, value) => {
        const box = form.locator(`#${field} + .layui-form-select`);
        await box.locator('.layui-select-title').click();
        await box.locator(`dd[lay-value="${value}"]`).click();
        await expect(legacyField(field)).toHaveValue(value);
      },
      pick: async (kind, file) => {
        await page.locator(`button[onclick="certNS.select${kind === 'pem' ? 'Pem' : 'Key'}()"]`).click();
        const parts = file.split('/').filter(Boolean);
        let item = 'xpath=//ul[@id="rootSelect"]';
        for (const [i, part] of parts.entries()) {
          item += `${i ? '/ul' : ''}/li[a[@title="${part}"]]`;
          if (i < parts.length - 1) await page.locator(`${item}/span[contains(@class,"switch")]`).click();
          else await page.locator(`${item}/a`).click();
        }
        await page.locator('button[onclick="rootSelect.selectOver()"]').click();
        await expect(page.locator(`#${kind}Path`)).toHaveText(file);
      },
      time: async (field, text) => {
        await legacyField(field).fill(text);
        await page.locator('.layui-layer-title').last().click(); // 收起 laydate 面板
        await expect(legacyField(field)).toHaveValue(text);
      },
      submit: async () => {
        reloaded = page.waitForEvent('load'); // 舊頁存檔成功會整頁重新載入
        await page.locator('button[onclick="certNS.addOver()"]').click();
      },
      closed: () => reloaded,
    });

    const options = {
      type: { 0: messages['certStr.byApply'], 1: messages['certStr.manualUp'] },
      dnsType: { cfToken: 'Cloudflare Token' },
    };
    const vue = await run({
      open: async () => {
        await openCert(page);
        await search(page, `${VUE}cmp-`);
      },
      add: () => openAdd(page),
      edit: async (id, domain) => {
        await action(row(page, domain), 'cert-edit').click();
        await expect(page.locator('#cert-domain')).toHaveValue(domain);
      },
      clone: async (id, domain) => {
        await action(row(page, domain), 'cert-clone').click();
        await okButton(confirmBox(page)).click();
        await expect(page.locator('#cert-domain')).toHaveValue(domain);
      },
      domain: (text) => page.locator('#cert-domain').fill(text),
      fill: (field, text) => page.locator(`#cert-${field}`).fill(text),
      choose: (field, value) => choose(page, `cert-${field}`, options[field][value]),
      pick: (kind, file) => pickServerFile(page, kind, file),
      time: (field, text) => setTime(page, field, text),
      submit: () => submitForm(page),
      closed: () => expect(formModal(page)).toHaveCount(0),
    });

    // 先確認舊頁真的送了該送的：全部 29 欄；編輯時停用的欄位不送
    const keys = (step) => legacy[step].map(([key]) => key);
    for (const step of ['byDns', 'byApplyAli', 'byApplyCfToken', 'manualUp', 'cloneAli']) expect(new Set(keys(step)).size, step).toBe(29);
    expect(keys('editAli')).toHaveLength(28);
    expect(keys('editManual')).toHaveLength(26);
    const value = (step) => Object.fromEntries(legacy[step]);
    expect(value('byApplyCfToken')).toMatchObject({ type: '0', dnsType: 'cfToken', cfToken: 'e553-value', cfAccountId: 'e553-account', cfZoneId: 'e553-zone' });
    expect(value('manualUp')).toMatchObject({ type: '1', ...pair, makeTime: expect.stringMatching(/^\d{13}$/), endTime: expect.stringMatching(/^\d{13}$/) });
    expect(value('editAli')).toMatchObject({ id: ids.ali, aliKey: '', aliSecret: '' });
    expect(value('editManual')).toMatchObject({ id: ids.manual, ...pair, endTime: expect.stringMatching(/^\d{13}$/) });
    expect(value('cloneAli')).toMatchObject({ id: '', cloneFrom: ids.ali, domain: name('cloned') });
    expect(vue).toEqual(legacy);
  });
});

test.describe('cert blank times', () => {
  /** 本節建的憑證網域與手動檔都用這個開頭，afterAll 依它清除 */
  const E618 = 'e618-';

  test.afterAll(async () => {
    const root = await loginAs(TEST_ADMIN, TEST_PASS);
    try {
      const body = await (await root.get('/adminPage/protectionCert/certPage', { params: { keywords: E618, limit: 100 } })).json();
      expect(body.success, JSON.stringify(body)).toBe(true);
      const ids = body.obj.records.filter((r) => r.domain.startsWith(E618)).map((r) => r.id);
      if (ids.length) expect(await (await apiPost(root, '/adminPage/cert/del', { form: { id: ids.join(',') } })).json()).toMatchObject({ success: true });
    } finally {
      await root?.dispose();
      const saved = path.join(TEST_DATA_DIR, 'cert');
      for (const name of fs.existsSync(saved) ? fs.readdirSync(saved) : []) {
        if (name.startsWith(E618)) fs.rmSync(path.join(saved, name), { recursive: true });
      }
    }
  });

  // 私鑰只以伺服器上的檔案路徑選取，內容不進 trace
  test('cert blank times stay empty on resubmit', async ({ page }) => {
    const pair = copyPemPair(API_DIR, `${E618}blank.pem`, `${E618}blank.key`);
    const used = `${E618}blank-used.example.com`;
    const fresh = `${E618}blank-new.example.com`;
    const added = await (await csrfPost(page, '/adminPage/cert/addOver', { form: { type: '2', domain: used } })).json();
    expect(added.success, JSON.stringify(added)).toBe(true);

    await openCert(page);
    await openAdd(page);
    await page.locator('#cert-domain').fill(used);
    await choose(page, 'cert-type', messages['certStr.manualUp']);
    for (const kind of ['pem', 'key']) await pickServerFile(page, kind, pair[kind]);
    const times = ['makeTime', 'endTime'].map((name) => page.locator(`#cert-${name}`));
    for (const time of times) await expect(time).toHaveValue('');
    const submitted = async () => {
      const sent = page.waitForRequest('**/adminPage/cert/addOver');
      await submitForm(page);
      return payload(await sent);
    };

    expect(await submitted()).toMatchObject({ domain: used, type: '1', makeTime: '', endTime: '' });
    await expect(toast(page, messages['certStr.nameRepetition'])).toBeVisible();
    await expect(formModal(page)).toBeVisible();
    for (const time of times) await expect(time).toHaveValue('');
    await page.locator('#cert-domain').fill(fresh);
    expect(await submitted()).toMatchObject({ domain: fresh, type: '1', makeTime: '', endTime: '' });
    await expect(formModal(page)).toHaveCount(0);
    expect((await certRows(page, fresh)).map((r) => r.domain)).toEqual([fresh]);
  });
});
