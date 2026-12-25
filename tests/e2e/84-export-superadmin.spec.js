/**
 * E-606 / E-576：資料匯出／匯入限超管；遠端模式下轉發前先檢查；原始路徑不得漏到節點。
 */
const { test, expect, request } = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  BASE_URL, TEST_PORT, TEST_CAPTCHA, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR,
  apiPost, apiCsrfHeaders, loginAs, newSessionAs, createLimitedAdmin, projectVersion,
} = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

test.describe.configure({ mode: 'serial' });

const LIMITED = { name: 'e576-export-limited', pass: fixturePass('e576-export-limited-2026') };
const GROUP_NAME = 'e576-export-group';
const NODE_DESCR = 'e576-export-node';
const CERT_DOMAIN = 'e576-export.example.com';
const ALI_SECRET = 'e576-secret-aliSecret';
// <home>/cert 存在時匯出才有 certZip，所以自己放一個檔，不靠別的測試先建目錄
const CERT_DIR = path.join(TEST_DATA_DIR, 'cert');
const CERT_FILE = path.join(CERT_DIR, 'e576-export.pem');

let root, limited, limitedId, groupId, nodeId, stub, createdCertDir;
const certIds = [];

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

async function currentMessages() {
  return (await (await root.get('/adminPage/i18n')).json()).obj.messages;
}

async function noPermissionMessage() {
  return (await currentMessages())['exportStr.noPermission'];
}

/** 未登入 context 打 login/getCredit，拿到該帳號自己的 creditKey */
async function creditKeyFor(name, pass) {
  const anon = await request.newContext({ baseURL: BASE_URL });
  try {
    await anon.get('/adminPage/login/getRemoteCode');
    const res = await anon.post('/adminPage/login/getCredit', {
      form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA), auth: '' },
    });
    const body = await res.json();
    expect(body.success, JSON.stringify(body)).toBe(true);
    return body.obj.creditKey;
  } finally {
    await anon.dispose();
  }
}

async function cookieHeader(ctx) {
  const state = await ctx.storageState();
  return state.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

/** 用底層 http.request 原樣送 path，不讓 page.request 改寫 \ 或解析 .. */
function rawPost(rawPath, cookie, { csrf, creditKey }) {
  return new Promise((resolve, reject) => {
    const headers = { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' };
    if (csrf) headers['X-CSRF-Token'] = csrf;
    const body = creditKey ? `creditKey=${encodeURIComponent(creditKey)}` : '';
    headers['Content-Length'] = Buffer.byteLength(body);
    const req = http.request({
      hostname: 'localhost', port: TEST_PORT, method: 'POST', path: rawPath, headers,
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function remoteRows() {
  return (await (await root.get('/adminPage/remote/allTable')).json()).data;
}

async function basicCount() {
  const res = await root.get('/adminPage/basic/pageData');
  return (await res.json()).obj.basicList.length;
}

test.beforeAll(async () => {
  createdCertDir = fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(CERT_FILE, 'e576 export test placeholder, not a real certificate\n');
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  limitedId = await createLimitedAdmin(root, LIMITED);
  limited = await loginAs(LIMITED.name, LIMITED.pass);
  expect(limited).not.toBeNull();
});

test.afterAll(async () => {
  try {
    if (nodeId) await apiPost(root, '/adminPage/remote/change', { form: { id: 'local' } });
    if (nodeId) await apiPost(root, '/adminPage/remote/del', { form: { id: nodeId } });
    if (groupId) await apiPost(root, '/adminPage/remote/delGroup', { form: { id: groupId } });
    for (const id of certIds) await apiPost(root, '/adminPage/cert/del', { form: { id } });
    if (limitedId) await apiPost(root, '/adminPage/admin/del', { form: { id: limitedId } });
  } finally {
    // 目錄是這裡建的就整個刪：留下空的 cert/ 會讓後面的匯入失敗；原本就在的只刪自己的檔
    fs.rmSync(createdCertDir ? CERT_DIR : CERT_FILE, { recursive: true, force: true });
    await stub?.close();
    await limited?.dispose();
    await root?.dispose();
  }
});

test('limited export is rejected', async () => {
  const res = await limited.get('/adminPage/export/dataExport');
  expect(res.headers()['content-type']).toContain('application/json');
  expect(res.headers()['content-disposition']).toBeUndefined();
  const obj = JSON.parse(await res.text());
  expect(obj.success).toBe(false);
  expect(obj.msg).toBe(await noPermissionMessage());
});

test('limited import is rejected', async () => {
  const before = await basicCount();
  const file = { name: 'basic.json', mimeType: 'application/json', buffer: Buffer.from('{"basicList":[]}') };

  const json = await apiPost(limited, '/adminPage/export/dataImport', { multipart: { format: 'json', file } });
  const jsonObj = JSON.parse(await json.text());
  expect(jsonObj.success).toBe(false);
  expect(jsonObj.msg).toBe(await noPermissionMessage());

  // 舊頁 iframe 送法（沒有 format）也必須回 JSON，而不是 <script> 成功回呼
  const legacy = await apiPost(limited, '/adminPage/export/dataImport', { multipart: { file } });
  const text = await legacy.text();
  expect(text).not.toContain('<script>');
  const legacyObj = JSON.parse(text);
  expect(legacyObj.success).toBe(false);
  expect(legacyObj.msg).toBe(await noPermissionMessage());

  expect(await basicCount()).toBe(before);
});

test('page data reports role', async () => {
  const limitedData = await (await limited.get('/adminPage/export/pageData')).json();
  expect(limitedData.obj.superAdmin).toBe(false);
  const rootData = await (await root.get('/adminPage/export/pageData')).json();
  expect(rootData.obj.superAdmin).toBe(true);
});

const dExport = /匯出配置數據|导出配置数据/;
const dImport = /匯入配置數據|导入配置数据/;
const lExport = /匯出程序日誌|导出程序日志/;

async function openPage(browser, name, pass, url) {
  const ctx = await newSessionAs(browser, name, pass);
  const page = await ctx.newPage();
  await page.goto(url);
  return { ctx, page };
}

test('vue export page by role', async ({ browser }) => {
  const msg = await noPermissionMessage();
  const lim = await openPage(browser, LIMITED.name, LIMITED.pass, '/adminPage/export');
  try {
    await expect(lim.page.locator('#app h1')).toHaveCount(1);
    await expect(lim.page.locator('[data-role="export-no-permission"]')).toContainText(msg);
    await expect(lim.page.locator('#app button').filter({ hasText: dExport })).toHaveCount(0);
    await expect(lim.page.locator('#app button').filter({ hasText: dImport })).toHaveCount(0);
    await expect(lim.page.locator('#app button').filter({ hasText: lExport })).toHaveCount(1);
  } finally {
    await lim.ctx.close();
  }

  const adm = await openPage(browser, TEST_ADMIN, TEST_PASS, '/adminPage/export');
  try {
    await expect(adm.page.locator('[data-role="export-no-permission"]')).toHaveCount(0);
    await expect(adm.page.locator('#app button').filter({ hasText: dExport })).toHaveCount(1);
    await expect(adm.page.locator('#app button').filter({ hasText: dImport })).toHaveCount(1);
    await expect(adm.page.locator('#app button').filter({ hasText: lExport })).toHaveCount(1);
  } finally {
    await adm.ctx.close();
  }
});

test('legacy export page by role', async ({ browser }) => {
  const msg = await noPermissionMessage();
  const lim = await openPage(browser, LIMITED.name, LIMITED.pass, '/adminPage/export?legacy=1');
  try {
    await expect(lim.page.locator('button#dataExport')).toHaveCount(0);
    await expect(lim.page.locator('button#dataImport')).toHaveCount(0);
    await expect(lim.page.locator('[data-role="export-no-permission"]')).toContainText(msg);
    await expect(lim.page.locator('button#logExport')).toHaveCount(1);
  } finally {
    await lim.ctx.close();
  }

  const adm = await openPage(browser, TEST_ADMIN, TEST_PASS, '/adminPage/export?legacy=1');
  try {
    await expect(adm.page.locator('[data-role="export-no-permission"]')).toHaveCount(0);
    await expect(adm.page.locator('button#dataExport')).toHaveCount(1);
    await expect(adm.page.locator('button#dataImport')).toHaveCount(1);
    await expect(adm.page.locator('button#logExport')).toHaveCount(1);
  } finally {
    await adm.ctx.close();
  }
});

test('super admin export unchanged', async () => {
  const added = await (await apiPost(root, '/adminPage/cert/addOver', {
    form: {
      domain: CERT_DOMAIN, type: '0', dnsType: 'ali', aliSecret: ALI_SECRET,
      pem: 'e576-export.pem', key: 'e576-export.key',
    },
  })).json();
  expect(added.success, JSON.stringify(added)).toBe(true);
  certIds.push(added.obj.id);

  const res = await root.get('/adminPage/export/dataExport');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-disposition']).toMatch(/attachment/);
  const pack = JSON.parse((await res.body()).toString('utf8'));
  expect(Object.keys(pack)).toContain('acmeZip');
  expect(Object.keys(pack)).toContain('certZip');
  expect(pack.certList.some((c) => c.aliSecret === ALI_SECRET)).toBe(true);
});

test('credit key decides role', async () => {
  const msg = await noPermissionMessage();
  const limitedKey = await creditKeyFor(LIMITED.name, LIMITED.pass);

  const anonLimited = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await anonLimited.get(`/adminPage/export/dataExport?creditKey=${encodeURIComponent(limitedKey)}`);
    const obj = JSON.parse(await res.text());
    expect(obj.success).toBe(false);
    expect(obj.msg).toBe(msg);
  } finally {
    await anonLimited.dispose();
  }

  const rootKey = await creditKeyFor(TEST_ADMIN, TEST_PASS);
  const anonRoot = await request.newContext({ baseURL: BASE_URL });
  try {
    const res = await anonRoot.get(`/adminPage/export/dataExport?creditKey=${encodeURIComponent(rootKey)}`);
    expect(res.headers()['content-disposition']).toMatch(/attachment/);
  } finally {
    await anonRoot.dispose();
  }
});

test('raw paths never reach the node', async () => {
  stub = await startRemoteStub({ version: projectVersion() });

  // 群組 → 節點 → 把群組指派給受限帳號（RemoteService.canAccess 要求兩者配對）
  const addedGroup = await (await apiPost(root, '/adminPage/remote/addGroupOver', {
    form: { name: GROUP_NAME, parentId: '' },
  })).json();
  expect(addedGroup.success, JSON.stringify(addedGroup)).toBe(true);
  groupId = (await remoteRows()).find((r) => r.type === 1 && r.descr === GROUP_NAME)?.id;
  expect(groupId, 'group').toBeTruthy();

  const addedNode = await (await apiPost(root, '/adminPage/remote/addOver', {
    form: {
      protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr: NODE_DESCR,
      code: TEST_CAPTCHA, ip: stub.host, port: String(stub.port), parentId: groupId,
    },
  })).json();
  expect(addedNode.success, JSON.stringify(addedNode)).toBe(true);
  nodeId = (await remoteRows()).find((r) => r.port === stub.port && r.ip === stub.host)?.id;
  expect(nodeId, 'node').toBeTruthy();

  const assigned = await (await apiPost(root, '/adminPage/admin/addOver', {
    form: { id: limitedId, name: LIMITED.name, api: 'false', type: '1', parentId: groupId },
  })).json();
  expect(assigned.success, JSON.stringify(assigned)).toBe(true);

  // 切到遠端前先備好 CSRF 與 creditKey：切換後 apiCsrfHeaders 的 monitor GET 會被轉發、弄亂 calls
  const csrf = await apiCsrfHeaders(limited);
  const creditKey = await creditKeyFor(LIMITED.name, LIMITED.pass);
  const cookie = await cookieHeader(limited);
  const msg = await noPermissionMessage();

  const switched = await (await apiPost(limited, '/adminPage/remote/change', { form: { id: nodeId } })).json();
  expect(switched.success, JSON.stringify(switched)).toBe(true);

  const paths = [
    '/adminPage/export/dataImport',
    '//adminPage/export/dataImport',
    '/adminPage//export/dataImport',
    '/adminPage/export/dataImpor%74',
    '/adminPage%2fexport%2fdataImport',
    '/adminPage/export%2FdataExport',
    '/adminPage/Export/DataImport',
    '/adminPage/export/dataImport/',
    '/adminPage/export/dataImport;x=1',
    '/adminPage/export/dataImport%3bx=1',
    '/adminPage/x/../export/dataImport',
    '/adminPage/x/%2e%2e/export/dataImport',
    '/adminPage/./export/dataExport',
    '/adminPage/export%5cdataImport',
    '/adminPage/export\\dataImport',
    '/adminPage/export/dataExport%20',
    '/adminPage/export/dataExport',
  ];

  const results = [];
  for (const rawPath of paths) {
    for (const mode of ['csrf', 'credit']) {
      const before = stub.calls.length;
      const res = await rawPost(rawPath, cookie, mode === 'csrf'
        ? { csrf: csrf['X-CSRF-Token'] }
        : { creditKey });
      const delta = stub.calls.length - before;
      let ok = [200, 404, 400, 405].includes(res.status);
      if (res.status === 200) {
        let obj;
        try { obj = JSON.parse(res.text); } catch { obj = null; }
        ok = !!obj && obj.success === false && obj.msg === msg;
      }
      results.push({ path: rawPath, mode, status: res.status, delta });
      test.info().annotations.push({
        type: 'raw-path',
        description: JSON.stringify({ path: rawPath, mode, status: res.status, delta }),
      });
      expect(delta, `${rawPath} (${mode}) 不得轉發到節點`).toBe(0);
      expect(ok, `${rawPath} (${mode}) status=${res.status} body=${res.text}`).toBe(true);
    }
  }

  // 對照組：logExport 未被排除，仍應照舊轉發（差 1 次）
  const before = stub.calls.length;
  await apiPost(limited, '/adminPage/export/logExport');
  expect(stub.calls.length - before, 'logExport 應維持轉發').toBe(1);
  test.info().annotations.push({
    type: 'raw-path-control',
    description: JSON.stringify({ path: '/adminPage/export/logExport', delta: stub.calls.length - before }),
  });
});
