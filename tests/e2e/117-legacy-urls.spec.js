/**
 * E-825：五個舊頁網址（cert、denyAllow、bak、www、password）在本機與遠端模式都由主控回 302 到 Vue 頁。
 * 遠端節點用本機 loopback stub；fixture 前綴 e825-，每則測試自己清理。
 * E-826：舊頁專用的匯入送法（不帶 format=json）一律被拒；fixture 前綴 e826-。
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { test, expect } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_CAPTCHA, TEST_DATA_DIR, TEST_PASS,
  apiCsrfHeaders, apiPost, createLimitedAdmin, fixturePass, login, loginAs, newSessionAs,
} = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');
const LEGACY_PAGES = {
  '/adminPage/cert': '/adminPage/protectionCert',
  '/adminPage/denyAllow': '/adminPage/protectionCert',
  '/adminPage/bak': '/adminPage/conf',
  '/adminPage/www': '/adminPage/siteResource',
  '/adminPage/password': '/adminPage/siteResource',
};
const PATHS = Object.keys(LEGACY_PAGES);

/** 超管的 API session，只給種資料與清理用；切換節點的測試另開一個，不影響其他測試 */
let root;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
});

test.afterAll(async () => {
  await root?.dispose();
});

function withDb(fn) {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 必須成功，回傳 obj */
async function post(api, url, form) {
  const body = await (await apiPost(api, url, { form })).json();
  expect(body.success, `${url}: ${body.msg}`).toBe(true);
  return body.obj;
}

const get = (api, url) => api.get(url, { maxRedirects: 0 });

/** 狀態碼與轉址目標；Location 拆開比，才看得到有沒有多帶 query 或 hash */
function redirectOf(response) {
  const { location } = response.headers();
  if (location === undefined) return { status: response.status(), location };
  const { origin, pathname, search, hash } = new URL(location, BASE_URL);
  return { status: response.status(), origin, pathname, search, hash };
}

const redirectTo = (pathname) => ({ status: 302, origin: BASE_URL, pathname, search: '', hash: '' });

function landedOn(page) {
  const { pathname, hash } = new URL(page.url());
  return { pathname, hash };
}

async function messagesOf(api) {
  return (await (await api.get('/adminPage/i18n')).json()).obj.messages;
}

function collectPageErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

test('old page urls answer 302', async () => {
  const secrets = { aliKey: 'e825-fixture-ali-key', aliSecret: 'e825-fixture-ali-secret' };
  const cert = await post(root, '/adminPage/cert/addOver', {
    domain: 'e825-a.example.com', type: '0', dnsType: 'ali', pem: 'e825-fixture.pem', key: 'e825-fixture.key', ...secrets,
  });
  try {
    // 兩個金鑰真的存進去了，下面的「不在回應裡」才算數
    const detail = (await (await root.get(`/adminPage/cert/detail?id=${cert.id}`)).json()).obj;
    expect([detail.aliKeySet, detail.aliSecretSet]).toEqual([true, true]);

    const _csrf = (await apiCsrfHeaders(root))['X-CSRF-Token'];
    for (const [url, target] of Object.entries(LEGACY_PAGES)) {
      expect.soft(redirectOf(await get(root, url)), `GET ${url}`).toEqual(redirectTo(target));
      expect.soft(redirectOf(await get(root, `${url}?keywords=x&legacy=1`)), `GET ${url}?keywords=x&legacy=1`).toEqual(redirectTo(target));
      const withToken = await root.post(url, { maxRedirects: 0, form: { curr: '2', limit: '10', _csrf } });
      expect.soft(redirectOf(withToken), `POST ${url}`).toEqual(redirectTo(target));
      const withoutToken = await root.post(url, { maxRedirects: 0, form: { curr: '2', limit: '10' } });
      expect.soft(redirectOf(withoutToken), `POST ${url} without token`).toEqual({ status: 403, location: undefined });
    }

    // 只比布林值，失敗訊息才不會印出頁面內容
    const body = await (await get(root, '/adminPage/cert')).text();
    expect.soft(body.includes('windowDiv'), 'legacy form in body').toBe(false);
    for (const [field, secret] of Object.entries(secrets)) {
      expect.soft(body.includes(secret), `${field} in body`).toBe(false);
    }
  } finally {
    await post(root, '/adminPage/cert/del', { id: cert.id });
  }
});

test('old urls redirect on the master in remote mode', async () => {
  const api = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(api).not.toBeNull();
  // stub 預設回報和主控同版，不會被版本比對（E-820）擋下
  const stub = await startRemoteStub();
  let nodeId;
  try {
    await post(api, '/adminPage/remote/addOver', {
      protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), descr: 'e825-node',
      code: TEST_CAPTCHA, ip: stub.host, port: String(stub.port), parentId: '',
    });
    const rows = (await (await api.get('/adminPage/remote/allTable')).json()).data;
    nodeId = rows.find((row) => row.ip === stub.host && row.port === stub.port)?.id;
    expect(nodeId).toBeTruthy();
    await post(api, '/adminPage/remote/change', { id: nodeId });

    for (const [url, target] of Object.entries(LEGACY_PAGES)) {
      expect.soft(redirectOf(await get(api, url)), `GET ${url}`).toEqual(redirectTo(target));
    }
    expect.soft(stub.calls.map((call) => call.path).filter((called) => PATHS.includes(called)), 'forwarded to node').toEqual([]);

    // 對照：這個 session 真的在遠端模式，其他頁仍會轉發
    await get(api, '/adminPage/basic');
    expect(stub.calls.map((call) => call.path)).toContain('/adminPage/basic');
  } finally {
    try {
      await post(api, '/adminPage/remote/change', { id: 'local' });
      if (nodeId) await post(api, '/adminPage/remote/del', { id: nodeId });
    } finally {
      await stub.close();
      await api.dispose();
    }
  }
});

test('data endpoints under old prefixes are not redirected', async () => {
  const pageData = await get(root, '/adminPage/bak/pageData');
  expect(pageData.status()).toBe(200);
  expect((await pageData.json()).success).toBe(true);
  for (const name of ['cert', 'denyAllow', 'password', 'www']) {
    const response = await get(root, `/adminPage/${name}/detail?id=e825-none`);
    expect(response.status(), name).not.toBe(302);
    expect(response.headers().location, name).toBeUndefined();
  }
});

test('redirect lands on the vue page', async ({ page }) => {
  const errors = collectPageErrors(page);
  // 目標檔要存在，否則生成設定頁載入時會跳錯誤視窗，和備份對話框分不開
  const dir = path.join(TEST_DATA_DIR, 'e825-conf');
  const confFile = path.join(dir, 'nginx.conf');
  const saved = withDb((db) => db.prepare("SELECT id, value FROM setting WHERE key = 'nginxPath'").get());
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  const messages = await messagesOf(page.request);
  try {
    await page.goto('/adminPage/cert');
    await expect(page.locator('#app h1')).toHaveText(messages['menuStr.protectionCert']);
    expect(landedOn(page)).toEqual({ pathname: '/adminPage/protectionCert', hash: '' });
    const openTitle = page.locator('#adminShellApp nav .ant-menu-submenu-title[aria-expanded="true"]');
    await expect(openTitle).toHaveCount(1);
    await expect(openTitle).toHaveText(messages['menuStr.groupSecurity']);
    const current = page.locator('#adminShellApp nav [aria-current="page"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText(messages['menuStr.protectionCert']);

    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(confFile, 'events {}\n');
    withDb((db) => {
      if (saved) {
        db.prepare('UPDATE setting SET value = ? WHERE id = ?').run(confFile, saved.id);
      } else {
        const now = String(Date.now());
        db.prepare("INSERT INTO setting(id,key,value,create_time,update_time) VALUES('e825-nginxPath','nginxPath',?,?,?)").run(confFile, now, now);
      }
    });
    await page.goto('/adminPage/bak');
    await expect(page.locator('#app h1')).toHaveText(messages['menuStr.conf']);
    expect(landedOn(page)).toEqual({ pathname: '/adminPage/conf', hash: '' });
    // 兩側內容都載入完，「沒有對話框」才算數
    await expect(page.locator('.generated-main .CodeMirror').first()).toBeVisible();
    await expect(page.locator('.target-main .CodeMirror').first()).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    withDb((db) => {
      if (saved) db.prepare('UPDATE setting SET value = ? WHERE id = ?').run(saved.value, saved.id);
      else db.prepare("DELETE FROM setting WHERE key = 'nginxPath'").run();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('limited account is redirected too', async ({ browser }) => {
  const account = { name: 'e825-limited', pass: fixturePass('e825-limited') };
  const messages = await messagesOf(root);
  const id = await createLimitedAdmin(root, account);
  let context;
  try {
    context = await newSessionAs(browser, account.name, account.pass);
    const page = await context.newPage();
    const response = await page.goto('/adminPage/conf?legacy=1');
    expect(response.status()).toBe(200);
    await expect(page.locator('#app .conf-readonly')).toHaveText(messages['spaStr.readOnlyConf']);
    // http 不是舊頁網址：受限帳號帶 legacy=1 仍直接拿到 Vue 頁
    const http = await get(context.request, '/adminPage/http?legacy=1');
    expect(redirectOf(http)).toEqual({ status: 200, location: undefined });
    expect((await http.text()).includes('id="app"'), 'vue mount point').toBe(true);
    expect(redirectOf(await get(context.request, '/adminPage/bak'))).toEqual(redirectTo('/adminPage/conf'));
  } finally {
    try {
      await context?.close();
    } finally {
      await post(root, '/adminPage/admin/del', { id });
    }
  }
});

test('http page shows a hostile name as text', async ({ page }) => {
  const errors = collectPageErrors(page);
  const id = 'e825-http';
  const name = '<img src=x onerror=window.__x=1>';
  await login(page);
  try {
    // 直接寫資料表，不受新增端點的檢查影響
    withDb((db) => {
      const now = String(Date.now());
      db.prepare('INSERT INTO http(id,name,value,seq,group_name,enable,config_mode,create_time,update_time)'
        + " VALUES(?,?,'1',925000,NULL,'0','legacy',?,?)").run(id, name, now, now);
    });
    await page.goto('/adminPage/http?legacy=1');
    const row = page.locator(`#app tr[data-http-id="${id}"]`);
    await expect(row.getByText(name, { exact: true })).toBeVisible();
    // .ant-collapse 包住所有分組標題與參數列
    await expect(page.locator('#app .ant-collapse')).toHaveCount(1);
    await expect(page.locator('#app .ant-collapse input[type="checkbox"]')).toHaveCount(0);
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => typeof window.__x)).toBe('undefined');
    expect(redirectOf(await get(page.request, '/adminPage/bak'))).toEqual(redirectTo('/adminPage/conf'));
    expect(errors).toEqual([]);
  } finally {
    withDb((db) => db.prepare('DELETE FROM http WHERE id = ?').run(id));
  }
});

test('bootstrap menu has 18 items', async () => {
  const api = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(api).not.toBeNull();
  try {
    const res = await api.get('/adminPage/shell/bootstrap');
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);

    const { home, groups } = body.obj.menu;
    expect(home.key).toBe('monitor');
    expect(groups.map((g) => g.items.length)).toEqual([7, 3, 3, 4]);
    const items = [home, ...groups.flatMap((g) => g.items)];
    expect(items).toHaveLength(18);
    expect(items.find((i) => i.key === 'doc')).toMatchObject({ path: '/doc/api.html', target: '_blank' });

    // 每一項都要是陣列，再確認只有 log 不是空的
    for (const item of items) expect(Array.isArray(item.activePaths), item.key).toBe(true);
    expect(items.filter((i) => i.activePaths.length > 0).map((i) => [i.key, i.activePaths]))
      .toEqual([['log', ['/adminPage/log/tail']]]);
  } finally {
    await api.dispose();
  }
});

test('import without format answers json failure', async () => {
  const basicCount = async () => (await (await root.get('/adminPage/basic/pageData')).json()).obj.basicList.length;
  const fileFor = (text) => ({ name: 'e826-backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  const dataImport = (multipart) => apiPost(root, '/adminPage/export/dataImport', { multipart });
  // 這包以 format=json 送會被接受並清空 basic，所以筆數不變才算數
  const emptyBasic = '{"basicList":[]}';
  const badNode = JSON.stringify({
    basicList: [],
    upstreamList: [{ id: 'e826-up', name: 'e826_api', proxyType: 0 }],
    upstreamServerList: [{ id: 'e826-node', upstreamId: 'e826-up', server: '10.0.0.1', port: '80abc' }],
  });
  const msg = (await messagesOf(root))['commonStr.errorInfo'];
  expect(msg).toBeTruthy();
  const before = await basicCount();
  expect(before).toBeGreaterThan(0);
  const backup = await (await root.get('/adminPage/export/dataExport')).text();
  try {
    for (const [name, multipart] of [
      ['no format', { file: fileFor(emptyBasic) }],
      ['no format, bad node', { file: fileFor(badNode) }],
      ['format=xml', { format: 'xml', file: fileFor(emptyBasic) }],
      ['format=JSON', { format: 'JSON', file: fileFor(emptyBasic) }],
    ]) {
      const response = await dataImport(multipart);
      const type = response.headers()['content-type'];
      const text = await response.text();
      expect.soft(type, name).toContain('application/json');
      expect.soft(type, name).not.toContain('text/html');
      expect.soft(text, name).not.toContain('<script>');
      expect.soft(text, name).not.toContain('finisheUpload');
      expect.soft(text.startsWith('{') ? JSON.parse(text) : null, name).toMatchObject({ success: false, msg });
      expect.soft(await basicCount(), `${name}: basic rows`).toBe(before);
    }
  } finally {
    // 被接受時 basic 已清空，匯回備份才不會影響後面的測試
    if ((await basicCount()) !== before) {
      const restored = await (await dataImport({ format: 'json', file: fileFor(backup) })).json();
      expect(restored.success, restored.msg).toBe(true);
    }
  }
});

/** 解 zip 的中央目錄：回原始項目數 total 與逐項的名稱、位元組（同名項目不會互相覆蓋） */
function zipEntries(bytes) {
  const end = bytes.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('not a zip (length ' + bytes.length + ')');
  const total = bytes.readUInt16LE(end + 10);
  const entries = [];
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < total; i++) {
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    const local = bytes.readUInt32LE(at + 42);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + bytes.readUInt32LE(at + 20));
    entries.push({ name, bytes: Buffer.from(bytes.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(data) : data) });
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return { total, entries };
}

/** zip 欄位每次匯出都重新壓縮，位元組可能不同：比項目名稱與內容（內容取 SHA-256，失敗訊息才不會印出金鑰） */
function zipContent(base64) {
  if (base64 == null) return null;
  return zipEntries(Buffer.from(base64, 'base64')).entries
    .map(({ name, bytes }) => ({ name, sha256: createHash('sha256').update(bytes).digest('hex') }))
    .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
}

/** 匯出一次：text 是原文（匯回用），data 是可以比對的內容 */
async function exportAll() {
  const response = await root.get('/adminPage/export/dataExport');
  expect(response.status()).toBe(200);
  const text = await response.text();
  const { acmeZip, certZip, ...rest } = JSON.parse(text);
  return { text, data: { ...rest, acmeZip: zipContent(acmeZip), certZip: zipContent(certZip) } };
}

// E-906（E-828 條件 119）：上一則只看 basic 的筆數，這則比整份匯出
test('failed imports keep the whole export', async () => {
  const fileFor = (text) => ({ name: 'e897-backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  const dataImport = (multipart) => apiPost(root, '/adminPage/export/dataImport', { multipart });
  // 和上一則相同的 4 種失敗匯入；emptyBasic 以 format=json 送會被接受並清空 basic
  const emptyBasic = '{"basicList":[]}';
  const badNode = JSON.stringify({
    basicList: [],
    upstreamList: [{ id: 'e897-up', name: 'e897_api', proxyType: 0 }],
    upstreamServerList: [{ id: 'e897-node', upstreamId: 'e897-up', server: '10.0.0.1', port: '80abc' }],
  });
  const before = await exportAll();
  // 真的匯出了資料，「沒有變」才算數
  expect(before.data.basicList.length).toBeGreaterThan(0);
  try {
    for (const [name, multipart] of [
      ['no format', { file: fileFor(emptyBasic) }],
      ['no format, bad node', { file: fileFor(badNode) }],
      ['format=xml', { format: 'xml', file: fileFor(emptyBasic) }],
      ['format=JSON', { format: 'JSON', file: fileFor(emptyBasic) }],
    ]) {
      const result = await (await dataImport(multipart)).json();
      expect(result.success, name).toBe(false);
    }
    expect((await exportAll()).data).toEqual(before.data);
  } finally {
    // 資料變了就匯回第一次的匯出，才不會影響後面的測試
    if (!isDeepStrictEqual((await exportAll()).data, before.data)) {
      const restored = await (await dataImport({ format: 'json', file: fileFor(before.text) })).json();
      expect(restored.success, restored.msg).toBe(true);
    }
  }
});

test('limited export page with legacy flag is the vue page', async ({ browser }) => {
  const account = { name: 'e826-limited', pass: fixturePass('e826-limited') };
  const messages = await messagesOf(root);
  const id = await createLimitedAdmin(root, account);
  let context;
  try {
    context = await newSessionAs(browser, account.name, account.pass);
    const page = await context.newPage();
    await page.goto('/adminPage/export?legacy=1');
    await expect(page.locator('#app')).toHaveCount(1);
    // 說明文字要等角色載入後才出現，先等它，下面的「沒有按鈕」才算數
    await expect(page.locator('#app').getByText(messages['exportStr.noPermission'], { exact: true })).toBeVisible();
    await expect(page.locator('#app').getByRole('button', { name: messages['exportStr.lExport'] })).toBeVisible();
    for (const legacyId of ['dataExport', 'dataImport', 'logExport']) {
      await expect(page.locator(`button#${legacyId}`), legacyId).toHaveCount(0);
    }
  } finally {
    try {
      await context?.close();
    } finally {
      await post(root, '/adminPage/admin/del', { id });
    }
  }
});

test('tailCmd is gone', async () => {
  const url = '/adminPage/log/tailCmd';
  const form = { id: 'e826-none', guid: 'e826-viewer' };
  const { 'X-CSRF-Token': _csrf } = await apiCsrfHeaders(root);
  const withToken = await root.post(url, { maxRedirects: 0, form: { ...form, _csrf } });
  expect.soft(withToken.status(), 'with token').toBe(404);
  const withoutToken = await root.post(url, { maxRedirects: 0, form });
  expect.soft(withoutToken.status(), 'without token').toBe(403);
});
