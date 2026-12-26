/**
 * E-554 / E-553：「防護與憑證」Vue 頁框的後端讀取端點（pageData、certPage）、
 * geo／geoip 寫入端點限超管、protectionCert/role 只看本機 session。
 * fixture 前綴 e553-；每個 test 刪掉自己建的資料，改過的全域國家規則在 afterEach 還原。
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, apiPost, loginAs, createLimitedAdmin, newSessionAs,
} = require('./helpers');
const { fixturePass } = require('./test-env');

test.describe.configure({ mode: 'serial' });

const SECRET_FIELDS = [
  'aliKey', 'aliSecret', 'dpId', 'dpKey', 'tencentSecretId', 'tencentSecretKey',
  'cfEmail', 'cfKey', 'cfToken', 'gdKey', 'gdSecret', 'hwUsername', 'hwPassword',
  'hwDomainName', 'awsAccessKeyId', 'awsSecretAccessKey', 'ipv64Token',
];
const secretValue = (field) => `e576-secret-${field}`;
const NINETY_DAYS = 7776000000;

const LIMITED = { name: 'e553-limited', pass: fixturePass('e553-limited-2026') };
const GEOIP_DIR = path.join(TEST_DATA_DIR, 'geoip');

let root, limited, limitedId;
/** 改過全域國家規則的 test 開始前的 geo/detail obj；undefined＝這個 test 沒動到 */
let geoBefore;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  limitedId = await createLimitedAdmin(root, LIMITED);
  limited = await loginAs(LIMITED.name, LIMITED.pass);
  expect(limited).not.toBeNull();
});

test.afterEach(async () => {
  if (geoBefore === undefined) return;
  try {
    if (geoBefore === null) {
      // 原本沒有全域規則：刪掉測試期間建立的
      for (let i = 0; i < 5; i++) {
        const now = await geoDetail(root);
        if (!now) break;
        await apiPost(root, '/adminPage/geo/del', { form: { id: now.id } });
      }
    } else {
      await apiPost(root, '/adminPage/geo/addOver', { form: geoForm(geoBefore) });
    }
  } finally {
    geoBefore = undefined;
  }
});

test.afterAll(async () => {
  try {
    if (limitedId) await apiPost(root, '/adminPage/admin/del', { form: { id: limitedId } });
  } finally {
    await limited?.dispose();
    await root?.dispose();
  }
});

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

/** 未登入 context 打 login/getCredit，拿到該帳號自己的 creditKey（同 84 的 creditKeyFor） */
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

async function messages() {
  return (await (await root.get('/adminPage/i18n')).json()).obj.messages;
}

async function geoDetail(ctx) {
  const body = await (await ctx.get('/adminPage/geo/detail')).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj ?? null;
}

/** 以原規則的值組 geo/addOver 表單；沒有規則時 id 送 ''，enable 送 'false' 免得生效 */
function geoForm(rule) {
  if (!rule) return { id: '', mode: '0', countries: '', enable: 'false' };
  return {
    id: rule.id,
    mode: String(rule.mode ?? 0),
    countries: rule.countries ?? '',
    enable: String(rule.enable ?? true),
  };
}

function geoipFiles() {
  if (!fs.existsSync(GEOIP_DIR)) return [];
  return fs.readdirSync(GEOIP_DIR).filter((n) => n.endsWith('.mmdb') || n.endsWith('.tmp')).sort();
}

async function addList(form) {
  const added = await (await apiPost(root, '/adminPage/denyAllow/addOver', { form })).json();
  expect(added.success, JSON.stringify(added)).toBe(true);
}

async function removeListsNamed(...names) {
  const data = await (await root.get('/adminPage/protectionCert/pageData')).json();
  const rows = [...data.obj.blackList, ...data.obj.whiteList].filter((r) => names.includes(r.name));
  for (const row of rows) {
    await apiPost(root, '/adminPage/denyAllow/del', { form: { id: row.id } });
  }
}

test('api pageData shape', async () => {
  const lastFetchAt = String(Date.now() - 3600 * 1000);
  try {
    await addList({ name: 'e553-bl', type: 'deny', ip: '1.1.1.1\n2.2.2.2\n3.3.3.3', lastFetchAt });
    await addList({ name: 'e553-wl', type: 'allow', ip: '9.9.9.9' });

    const res = await root.get('/adminPage/protectionCert/pageData');
    expect(res.status()).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.success).toBe(true);
    expect(Object.keys(body.obj).sort()).toEqual(['asnSourceUrls', 'blackList', 'geoipDbInfos', 'whiteList']);
    expect(body.obj.geoipDbInfos.map((i) => i.key)).toEqual(['country', 'city', 'asn', 'cloudflare']);

    const bl = body.obj.blackList.find((r) => r.name === 'e553-bl');
    expect(Object.keys(bl).sort()).toEqual(['id', 'ipCount', 'lastFetchAtStr', 'name']);
    expect(bl.ipCount).toBe(3);
    expect(bl.lastFetchAtStr).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(text).not.toContain('1.1.1.1');
    expect(text).not.toContain('9.9.9.9');

    const wl = body.obj.whiteList.find((r) => r.name === 'e553-wl');
    expect(wl).not.toHaveProperty('lastFetchAtStr');
    expect(Object.keys(body.obj.asnSourceUrls).sort()).toEqual(['blocks', 'lens', 'meta', 'tools']);
  } finally {
    await removeListsNamed('e553-bl', 'e553-wl');
  }
});

test('api certPage paging and secrets', async () => {
  const makeTime = 1700000000000;
  const ids = [];
  try {
    for (const n of [1, 2, 3]) {
      const form = { domain: `e553-cp-${n}.example.com`, type: '0' };
      if (n === 1) {
        Object.assign(form, { dnsType: 'ali', encryption: 'ECC', makeTime: String(makeTime) });
        for (const field of SECRET_FIELDS) form[field] = secretValue(field);
      }
      const added = await (await apiPost(root, '/adminPage/cert/addOver', { form })).json();
      expect(added.success, JSON.stringify(added)).toBe(true);
      ids.push(added.obj.id);
    }

    const paged = await (await root.get('/adminPage/protectionCert/certPage?curr=2&limit=2&keywords=e553-cp-')).json();
    expect(paged.success).toBe(true);
    expect(paged.obj.count).toBe(3);
    expect(paged.obj.records).toHaveLength(1);

    const res = await root.get('/adminPage/protectionCert/certPage?keywords=e553-cp-1');
    const text = await res.text();
    expect(text).not.toContain('e576-secret');
    const one = JSON.parse(text).obj.records;
    expect(one).toHaveLength(1);
    expect(one[0].aliSecretSet).toBe(true);
    expect(one[0].domain).not.toContain('(ECC)');
    expect(one[0].endTime).toBe(one[0].makeTime + NINETY_DAYS);
    expect(one[0].makeTime).toBe(makeTime);

    const two = (await (await root.get('/adminPage/protectionCert/certPage?keywords=e553-cp-2')).json()).obj.records;
    expect(two.map((r) => r.domain)).toEqual(['e553-cp-2.example.com']);
  } finally {
    for (const id of ids) await apiPost(root, '/adminPage/cert/del', { form: { id } });
  }
});

test('role reports local account', async () => {
  const rootRole = await (await root.get('/adminPage/protectionCert/role')).json();
  expect(rootRole).toMatchObject({ success: true, obj: { superAdmin: true } });
  expect(Object.keys(rootRole.obj)).toEqual(['superAdmin']);

  const limitedRole = await (await limited.get('/adminPage/protectionCert/role')).json();
  expect(limitedRole).toMatchObject({ success: true, obj: { superAdmin: false } });
});

test('restricted session cannot write geo endpoints', async () => {
  const denied = (await messages())['loginStr.notPermission'];
  const before = await geoDetail(root);
  geoBefore = before; // 萬一沒擋住，afterEach 把規則還原
  const filesBefore = geoipFiles();

  const calls = [
    ['/adminPage/geo/addOver', { id: before?.id ?? '', mode: '1', countries: 'JP', enable: 'true' }],
    ['/adminPage/geoip/download', { db: 'city' }],
    ['/adminPage/geoip/downloadCloudflare', {}],
    ['/adminPage/geo/del', { id: 'e553-none' }],
  ];
  for (const [url, form] of calls) {
    const body = await (await apiPost(limited, url, { form })).json();
    expect(body.success, url).toBe(false);
    expect(body.msg, url).toBe(denied);
  }

  expect(await geoDetail(root)).toEqual(before);
  expect(geoipFiles()).toEqual(filesBefore);
});

test('super admin passes the filter', async () => {
  const msgs = await messages();
  geoBefore = await geoDetail(root);

  const saved = await (await apiPost(root, '/adminPage/geo/addOver', { form: geoForm(geoBefore) })).json();
  expect(saved.success, JSON.stringify(saved)).toBe(true);
  const del = await (await apiPost(root, '/adminPage/geo/del', { form: { id: 'e553-none' } })).json();
  expect(del.success, JSON.stringify(del)).toBe(true);

  const dl = await (await apiPost(root, '/adminPage/geoip/download', { form: { db: 'e553-x' } })).json();
  expect(dl.success).toBe(false);
  expect(dl.msg).toBe(msgs['geoipStr.downloadFail']);
  expect(dl.msg).not.toBe(msgs['loginStr.notPermission']);
});

test('credit key without session', async () => {
  const denied = (await messages())['loginStr.notPermission'];
  geoBefore = await geoDetail(root);
  const limitedKey = await creditKeyFor(LIMITED.name, LIMITED.pass);
  const rootKey = await creditKeyFor(TEST_ADMIN, TEST_PASS);

  const anon = await request.newContext({ baseURL: BASE_URL });
  try {
    const rejected = await (await anon.post('/adminPage/geo/addOver', {
      form: { ...geoForm(geoBefore), creditKey: limitedKey },
    })).json();
    expect(rejected.success).toBe(false);
    expect(rejected.msg).toBe(denied);
    expect(await geoDetail(root)).toEqual(geoBefore);

    const passed = await (await anon.post('/adminPage/geo/addOver', {
      form: { ...geoForm(geoBefore), creditKey: rootKey },
    })).json();
    expect(passed.success, JSON.stringify(passed)).toBe(true);
  } finally {
    await anon.dispose();
  }
});

test('restricted can still read', async () => {
  for (const url of [
    '/adminPage/protectionCert/pageData',
    '/adminPage/protectionCert/certPage',
    '/adminPage/geo/detail',
    '/adminPage/geo/countries',
    '/adminPage/geo/hasGeoIp2',
    '/adminPage/geoip/versions',
  ]) {
    const body = await (await limited.get(url)).json();
    expect(body.success, url).toBe(true);
  }
});

/** 套用 fillArgs 的 {0}（照字面，不吃 $ 等特殊字元） */
const fill0 = (pattern, value) => pattern.split('{0}').join(value);

test('addOver validates countries and mode', async () => {
  const msgs = await messages();
  geoBefore = await geoDetail(root);
  const base = geoForm(geoBefore);

  const rejected = await (await apiPost(root, '/adminPage/geo/addOver', {
    form: { ...base, countries: 'TW,xx,A;}' },
  })).json();
  expect(rejected.success).toBe(false);
  expect(rejected.msg).toBe(fill0(msgs['geoStr.invalidCountries'], 'xx,A;}'));
  expect(await geoDetail(root)).toEqual(geoBefore);

  const saved = await (await apiPost(root, '/adminPage/geo/addOver', { form: { ...base, countries: 'TW,JP' } })).json();
  expect(saved.success, JSON.stringify(saved)).toBe(true);
  const afterSave = await geoDetail(root);
  expect(afterSave.countries).toBe('TW,JP');
  // 原本沒有全域規則時，上面那次是新增：之後的請求改用新那筆的 id
  const id = afterSave.id;

  const cleared = await (await apiPost(root, '/adminPage/geo/addOver', { form: { ...base, id, countries: '' } })).json();
  expect(cleared.success, JSON.stringify(cleared)).toBe(true);
  const afterClear = await geoDetail(root);
  expect(afterClear.countries ?? '').toBe('');

  const badMode = await (await apiPost(root, '/adminPage/geo/addOver', {
    form: { ...base, id, mode: '2', countries: 'JP' },
  })).json();
  expect(badMode.success).toBe(false);
  expect(badMode.msg).toBe(msgs['commonStr.errorInfo']);
  expect(await geoDetail(root)).toEqual(afterClear);
});

test('addOver binds four fields only', async () => {
  const listIds = async () => (await (await root.get('/adminPage/geo/list')).json()).obj.map((r) => r.id);
  const before = await listIds();
  let createdId;
  try {
    const saved = await (await apiPost(root, '/adminPage/geo/addOver', {
      form: { mode: '0', countries: 'TW', enable: 'true', serverId: 'abc' },
    })).json();
    expect(saved.success, JSON.stringify(saved)).toBe(true);

    const rows = (await (await root.get('/adminPage/geo/list')).json()).obj;
    const created = rows.filter((r) => !before.includes(r.id));
    expect(created).toHaveLength(1);
    createdId = created[0].id;
    expect(created[0].serverId ?? null).toBeNull();
    expect(created[0].countries).toBe('TW');
  } finally {
    // 萬一 serverId 被綁進去，也一併清掉
    const leftovers = (await (await root.get('/adminPage/geo/list')).json()).obj
      .filter((r) => !before.includes(r.id)).map((r) => r.id);
    for (const id of new Set([createdId, ...leftovers].filter(Boolean))) {
      await apiPost(root, '/adminPage/geo/del', { form: { id } });
    }
    expect(await listIds()).toEqual(before);
  }
});

test('legacy geo badges are literal', async ({ browser }) => {
  const HOSTILE = "<img src=x onerror=window.__x=1>,x');window.__x=2;('";
  geoBefore = await geoDetail(root);
  if (geoBefore === null) {
    // 沒有全域規則時先建一筆不生效的；afterEach 依 geoBefore === null 刪掉
    const made = await (await apiPost(root, '/adminPage/geo/addOver', { form: geoForm(null) })).json();
    expect(made.success, JSON.stringify(made)).toBe(true);
  }

  const dbFile = path.join(TEST_DATA_DIR, 'sqlite.db');
  const db = new DatabaseSync(dbFile, { timeout: 5000 });
  let originals;
  try {
    originals = db.prepare('SELECT id, countries FROM geo_rule WHERE server_id IS NULL').all();
    expect(originals.length).toBeGreaterThan(0);
    db.prepare('UPDATE geo_rule SET countries = ? WHERE server_id IS NULL').run(HOSTILE);
  } finally {
    db.close();
  }

  const context = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  try {
    for (const [url, tabIndex] of [['/adminPage/protectionCert?legacy=1', 3], ['/adminPage/denyAllow', 1]]) {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(url);
      await page.locator('.layui-tab-title').first().locator('li').nth(tabIndex).click();

      const badges = page.locator('#selectedCountries .layui-badge');
      await expect(badges).toHaveCount(2);
      await expect(badges.nth(0)).toHaveText('<img src=x onerror=window.__x=1> \u00d7');
      await expect(badges.nth(1)).toHaveText("x');window.__x=2;(' \u00d7");
      await expect(page.locator('#selectedCountries img')).toHaveCount(0);

      // E2E 的 nginx 沒有 geoip2 模組，舊頁會把 #geoForm 藏起來，徽章不可見：直接送 click 事件給綁定的處理函式
      await badges.nth(1).dispatchEvent('click');
      await expect(badges).toHaveCount(1);

      expect(await page.evaluate(() => window.__x)).toBeUndefined();
      expect(errors, url).toEqual([]);
      await page.close();
    }
  } finally {
    await context.close();
    const restore = new DatabaseSync(dbFile, { timeout: 5000 });
    try {
      const stmt = restore.prepare('UPDATE geo_rule SET countries = ? WHERE id = ?');
      for (const row of originals ?? []) stmt.run(row.countries, row.id);
    } finally {
      restore.close();
    }
  }
});

/** geo_http.conf 裡某個國家 map 大括號內的每一行（含縮排）；同名 map 必須剛好一個 */
function countryMap(conf, variable) {
  const header = `map $geoip2_data_country_code ${variable} {`;
  const lines = conf.split('\n');
  expect(lines.filter((line) => line === header), conf).toHaveLength(1);
  const body = lines.slice(lines.indexOf(header) + 1);
  expect(body, conf).toContain('}');
  return body.slice(0, body.indexOf('}'));
}

test('stored geo codes normalized in conf', async () => {
  const GLOBAL_CODES = 'tw, PR ,TW,tw,<img>,A;},TWN';
  const SITE_CODES = 'jp,JP,tw';
  // 查無此站台也會輸出 map；變數名取去掉「-」後的前 12 字
  const SITE_ID = 'e554-stored-geo';
  const SITE_VAR = '$geo_block_e554storedge';
  const GLOBAL_MAPS = {
    deny: ['    default 0;', '    TW 1;', '    PR 1;'],
    allow: ['    default 1;', '    TW 0;', '    PR 0;'],
  };
  // geo/addOver 會擋下不合格的代碼，既有資料只能直接寫測試資料庫
  const withDb = (body) => {
    const db = new DatabaseSync(path.join(TEST_DATA_DIR, 'sqlite.db'), { timeout: 5000 });
    try {
      return body(db);
    } finally {
      db.close();
    }
  };
  const allRules = (db) => db.prepare('SELECT * FROM geo_rule ORDER BY rowid').all();
  const insertRule = (db, row) => {
    const columns = Object.keys(row);
    db.prepare(`INSERT INTO geo_rule (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
      .run(...Object.values(row));
  };
  // 清空與寫入放同一個交易：中途失敗時 close 會回復，不會只剩一半
  const replaceRules = (rows) => withDb((db) => {
    db.exec('BEGIN IMMEDIATE');
    db.exec('DELETE FROM geo_rule');
    for (const row of rows) insertRule(db, row);
    db.exec('COMMIT');
  });
  const loadFiles = async () => {
    const loaded = await (await apiPost(root, '/adminPage/conf/loadConf')).json();
    expect(loaded.success, JSON.stringify(loaded)).toBe(true);
    return Object.fromEntries(loaded.obj.fileList.map((f) => [f.name, f.conf]));
  };
  const globalRule = (mode) => ({ id: '554001', mode, countries: GLOBAL_CODES, server_id: null, enable: '1' });
  const siteRule = { id: '554002', mode: '1', countries: SITE_CODES, server_id: SITE_ID, enable: '1' };

  const originals = withDb(allRules);
  const failures = [];
  try {
    for (const [name, mode] of [['deny', '1'], ['allow', '0']]) {
      replaceRules([globalRule(mode)]);
      const files = await loadFiles();
      const geo = files['geo_http.conf'];
      expect(countryMap(geo, '$geo_block_global')).toEqual(GLOBAL_MAPS[name]);
      expect(geo).not.toContain('<img>');
      expect(geo).not.toContain(';}');
      expect(files['allowlist_http.conf']).toContain('geo $nwu_allowlist {');
      expect(files['allowlist_http.conf']).not.toContain('127.0.0.1');
      // 步驟 3.15 拿這三個檔給真 nginx 驗證
      fs.writeFileSync(test.info().outputPath(`geo_http-${name}.conf`), geo);
      fs.writeFileSync(test.info().outputPath('allowlist_http.conf'), files['allowlist_http.conf']);
    }

    withDb((db) => insertRule(db, siteRule));
    const geo = (await loadFiles())['geo_http.conf'];
    expect(countryMap(geo, SITE_VAR)).toEqual(['    default 0;', '    JP 1;', '    TW 1;']);
    expect(countryMap(geo, '$geo_block_global')).toEqual(GLOBAL_MAPS.allow);
    expect(geo).not.toContain('<img>');
    expect(geo).not.toContain(';}');
    expect(withDb((db) => db.prepare('SELECT id, countries FROM geo_rule ORDER BY id').all())).toEqual([
      { id: '554001', countries: GLOBAL_CODES },
      { id: '554002', countries: SITE_CODES },
    ]);
  } catch (error) {
    failures.push(error);
  } finally {
    // 還原失敗也要回報，但不能蓋掉上面的測試錯誤
    try {
      replaceRules(originals);
      expect(withDb(allRules)).toEqual(originals);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 1) throw new AggregateError(failures, failures.map((e) => e.stack ?? String(e)).join('\n\n'));
  if (failures.length === 1) throw failures[0];
});

// ==================== E-554 Task 5：預設網址的 Vue 頁 ====================

const P = '/adminPage/protectionCert';
const LEGACY_HREF = '/adminPage/protectionCert?legacy=1';
const TAB_TITLE_KEYS = ['geoipStr.title', 'denyAllowStr.blackTab', 'denyAllowStr.whiteTab', 'geoStr.title', 'asnStr.title', 'menuStr.cert'];
const TAB_KEYS = ['geoip', 'deny', 'allow', 'geo', 'asn', 'cert'];
const CONTINENT_KEYS = ['asia', 'europe', 'northAmerica', 'southAmerica', 'oceania', 'africa'];
const GEOIP_ROWS = ['Country', 'City', 'ASN', 'Cloudflare IP'];
const GEOIP_HEADS = ['geoipStr.database', 'geoipStr.buildDate', 'geoipStr.filePath', 'geoipStr.fileSize',
  'geoipStr.lastModified', 'geoipStr.updateWay', 'geoipStr.status', 'commonStr.operation'];
const COUNTRY_MMDB = path.join(GEOIP_DIR, 'GeoLite2-Country.mmdb');
const SHOT_DIR = path.join(__dirname, 'screenshots');
const CJK = /[一-鿿]/;

const noSpaces = (text) => text.replace(/\s/g, '');
const pathIs = (suffix) => (req) => new URL(req.url()).pathname === suffix;
const payload = (req) => {
  const params = Object.fromEntries(new URLSearchParams(req.postData() ?? ''));
  delete params._csrf;
  return params;
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = (page, name) => page.screenshot({ path: path.join(SHOT_DIR, `e554-${name}.png`), fullPage: true });

/** 以帳號開瀏覽器 context 與頁面；errors 收 pageerror，load 記主框架 load 次數 */
async function openAs(browser, name = TEST_ADMIN, pass = TEST_PASS) {
  const context = await newSessionAs(browser, name, pass);
  const page = await context.newPage();
  const errors = [];
  const loads = { count: 0 };
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('load', () => { loads.count++; });
  return { context, page, errors, loads };
}

/** 跑完 body 後檢查沒有 pageerror，最後一定關 context */
async function withPage(browser, body, account = [TEST_ADMIN, TEST_PASS]) {
  const session = await openAs(browser, ...account);
  try {
    await body(session);
    expect(session.errors).toEqual([]);
  } finally {
    await session.context.close();
  }
}

/** E2E 的 nginx 沒有 geoip2 模組：要看國家表單時把 hasGeoIp2 攔成 true */
const fakeGeoIp2 = (page, has = true) =>
  page.route('**/adminPage/geo/hasGeoIp2*', (route) => route.fulfill({ json: { success: true, obj: has } }));

const tabs = (page) => page.locator('#app .ant-tabs-tab');
const activeTab = (page) => page.locator('#app .ant-tabs-tab-active');
const activePane = (page) => page.locator('#app .ant-tabs-tabpane-active');
const tabByKey = (page, key) => tabs(page).nth(TAB_KEYS.indexOf(key));
const toast = (page, text) => page.locator('.ant-message-notice').filter({ hasText: text }).last();
const geoipRow = (page, name) => page.locator('#app .geoip-tab tr.ant-table-row').filter({
  has: page.locator('td').first().getByText(name, { exact: true }),
});
const confirmBox = (page) => page.locator('.ant-modal-confirm:visible');
const panels = (page) => page.locator('#app .geo-tab .ant-collapse-item');
const panelOf = (page, key) => panels(page).filter({
  has: page.locator('.ant-collapse-header-text').getByText(msgs[`geoStr.${key}`], { exact: true }),
});
const selectedBadges = (page) => page.locator('#app .geo-selected-box .geo-selected');
const countryBox = (page, code) => page.locator('#app label.geo-country').filter({ has: page.locator(`input[value="${code}"]`) });

let msgs;
test.beforeAll(async () => {
  msgs = await messages();
});

async function openPage(page, hash = '') {
  await page.goto(P + hash);
  await expect(tabs(page)).toHaveCount(6);
}

/** 外框自己也打一次 GET geoip/versions：等它完成並顯示後才回來，之後的請求都是頁面發的 */
async function openAfterShellGeoip(page, hash = '') {
  const isVersions = (req) => pathIs('/adminPage/geoip/versions')(req) && req.method() === 'GET';
  const requests = [];
  const record = (req) => { if (isVersions(req)) requests.push(req); };
  page.on('request', record);
  const [response] = await Promise.all([page.waitForResponse((res) => isVersions(res.request())), openPage(page, hash)]);
  await response.finished();
  await expect(page.locator('[data-testid=shell-geoip] .shell-geoip-badge').first()).toBeVisible();
  expect(requests).toHaveLength(1);
  page.off('request', record);
}

async function openGeo(page) {
  await openPage(page, '#geo');
  await expect(panels(page)).toHaveCount(6);
}

async function expand(page, key) {
  await panelOf(page, key).locator('.ant-collapse-header').click();
  await expect(panelOf(page, key)).toHaveClass(/ant-collapse-item-active/);
}

/** 把全域國家規則設成指定值（第一次呼叫記下原規則給 afterEach 還原），回傳規則 id */
async function setRule(mode, countries) {
  if (geoBefore === undefined) geoBefore = await geoDetail(root);
  const now = await geoDetail(root);
  const saved = await (await apiPost(root, '/adminPage/geo/addOver', {
    form: { id: now?.id ?? '', mode, countries, enable: 'true' },
  })).json();
  expect(saved.success, JSON.stringify(saved)).toBe(true);
  const after = await geoDetail(root);
  expect(after.countries ?? '').toBe(countries);
  return after.id;
}

async function changeLang(lang) {
  const body = await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang } })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
}

/** 同 86 的單節點 IPv4 mmdb；build_epoch 用目前秒數，狀態才會是正常 */
function writeReadableNow(code) {
  const str = (s) => [0x40 | s.length, ...Buffer.from(s)];
  const epoch = Buffer.alloc(4);
  epoch.writeUInt32BE(Math.floor(Date.now() / 1000));
  const db = Buffer.from([
    0, 0, 17, 0, 0, 17, ...Buffer.alloc(16),
    0xe1, ...str('country'), 0xe1, ...str('iso_code'), ...str(code),
    0xab, 0xcd, 0xef, ...Buffer.from('MaxMind.com'), 0xe8,
    ...str('node_count'), 0xc1, 1,
    ...str('record_size'), 0xa1, 24,
    ...str('ip_version'), 0xa1, 4,
    ...str('database_type'), ...str('Test'),
    ...str('languages'), 0, 4,
    ...str('binary_format_major_version'), 0xa1, 2,
    ...str('binary_format_minor_version'), 0xa0,
    ...str('build_epoch'), 4, 2, ...epoch,
  ]);
  fs.mkdirSync(GEOIP_DIR, { recursive: true });
  fs.writeFileSync(COUNTRY_MMDB, db);
}

/** 同 86 的 writeUnreadable：3 個位元組的壞檔，mtime 設在 60 秒前 */
function writeUnreadable() {
  fs.mkdirSync(GEOIP_DIR, { recursive: true });
  fs.writeFileSync(COUNTRY_MMDB, Buffer.from([1, 2, 3]));
  const sec = Math.floor(Date.now() / 1000) - 60;
  fs.utimesSync(COUNTRY_MMDB, sec, sec);
}

function removeMmdb() {
  if (!fs.existsSync(GEOIP_DIR)) return;
  for (const name of fs.readdirSync(GEOIP_DIR)) {
    if (/^GeoLite2-.*\.mmdb$/.test(name)) fs.rmSync(path.join(GEOIP_DIR, name), { force: true });
  }
}

// ---------- 入口與回落 ----------

test('spa param has no special effect', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    for (const url of ['/adminPage/protectionCert', '/adminPage/protectionCert?spa=1']) {
      await page.goto(url);
      await expect(page.locator('script[src*="/js/spa/protectionCert.js"]'), url).toHaveCount(1);
      await expect(page.locator('#app h1'), url).toHaveText(msgs['menuStr.protectionCert']);
      await expect(page.locator('#app .spa-breadcrumb .ant-breadcrumb-link'), url).toHaveText(
        [msgs['commonStr.home'], msgs['menuStr.protectionCert']]);
      await expect(tabs(page), url).toHaveCount(6);
      await expect(page.locator('.layui-tab, #daWindowDiv, #certWindowDiv'), url).toHaveCount(0);
    }
    for (const url of ['/adminPage/protectionCert?spa=1&legacy=1', '/adminPage/protectionCert?spa=1&certKeywords=']) {
      await page.goto(url);
      await expect(page.locator('.layui-tab').first(), url).toBeVisible();
      await expect(page.locator('#app'), url).toHaveCount(0);
    }
  });
});

for (const [name, url, status] of [
  ['bundle 404 falls back once', '**/js/spa/protectionCert.js*', 404],
  ['i18n 500 falls back once', '**/adminPage/i18n*', 500],
  ['pageData 404 falls back to legacy', '**/adminPage/protectionCert/pageData*', 404],
]) {
  test(name, async ({ browser }) => {
    await withPage(browser, async ({ page }) => {
      const navigations = [];
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) navigations.push(frame.url());
      });
      await page.route(url, (route) => route.fulfill({ status }));
      await page.goto(P, { waitUntil: 'commit' });
      await expect(page).toHaveURL(/legacy=1/);
      await expect(page.locator('.layui-tab').first()).toBeVisible();
      expect(navigations).toHaveLength(2); // 初次進入及一次回落
    });
  });
}

test('pageData 500 shows error and reload recovers', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const url = '**/adminPage/protectionCert/pageData*';
    await page.route(url, (route) => route.fulfill({ status: 500 }));
    await page.goto(P);
    const alert = page.locator('#app .ant-alert-error');
    await expect(alert).toContainText(msgs['spaStr.loadFailed']);
    const reload = alert.getByRole('button');
    expect(noSpaces(await reload.innerText())).toBe(noSpaces(msgs['spaStr.reload']));
    await page.unroute(url);
    await reload.click();
    await expect(tabs(page)).toHaveCount(6);
  });
});

test('role 500 shows load error', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await page.route('**/adminPage/protectionCert/role*', (route) => route.fulfill({ status: 500 }));
    await page.goto(P);
    await expect(page.locator('#app .ant-alert-error')).toContainText(msgs['spaStr.loadFailed']);
    await expect(page).not.toHaveURL(/legacy=1/);
    await expect(tabs(page)).toHaveCount(0);
  });
});

// ---------- 分頁 ----------

test('six tabs and hash', async ({ browser }) => {
  await withPage(browser, async ({ page, loads }) => {
    await openPage(page);
    await expect(tabs(page)).toHaveText(TAB_TITLE_KEYS.map((k) => msgs[k]));
    await expect(activeTab(page)).toHaveText(msgs['geoipStr.title']);
    await expect(page).toHaveURL(/\/adminPage\/protectionCert$/);

    await tabs(page).nth(5).click();
    await expect(page).toHaveURL(/#cert$/);
    await expect(activeTab(page)).toHaveText(msgs['menuStr.cert']);
    await page.reload();
    await expect(activeTab(page)).toHaveText(msgs['menuStr.cert']);

    // 先離開再開，免得只有 hash 不同時變成同文件導覽
    await page.goto('about:blank');
    await openPage(page, '#asn');
    await expect(activeTab(page)).toHaveText(msgs['asnStr.title']);

    await page.goto('about:blank');
    await openPage(page, '#foo');
    await expect(activeTab(page)).toHaveText(msgs['geoipStr.title']);
    await expect(page).toHaveURL(/#foo$/);

    const before = loads.count;
    await page.evaluate(() => { location.hash = '#deny'; });
    await expect(activeTab(page)).toHaveText(msgs['denyAllowStr.blackTab']);
    await expect(page).toHaveURL(/#deny$/);
    expect(loads.count).toBe(before);
  });
});

test('no tab links to legacy page', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await openPage(page);
    // E-617 起 6 個分頁都是 Vue 分頁，不再有回舊頁的連結
    for (const [key, content] of [['deny', '.deny-allow-tab'], ['allow', '.deny-allow-tab'], ['asn', '.asn-tab'], ['cert', '.cert-tab']]) {
      await tabByKey(page, key).click();
      await expect(page).toHaveURL(new RegExp(`#${key}$`));
      await expect(activePane(page).locator(content), key).toBeVisible();
      await expect(activePane(page).locator(`a[href="${LEGACY_HREF}"]`), key).toHaveCount(0);
    }
    const cert = activePane(page);
    await expect(cert.getByRole('button', { name: msgs['certStr.add'], exact: true })).toBeVisible();
    await expect(cert.locator('thead th:not(.ant-table-selection-column)')).toHaveText([
      'certStr.domain', 'certStr.getWay', 'certStr.dnsProvider', 'certStr.signTime', 'certStr.certPath', 'certStr.isAuto', 'commonStr.operation',
    ].map((key) => msgs[key]));
  });
});

test('tabs load data on first show', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    const requests = [];
    page.on('request', (req) => { if (pathIs('/adminPage/geo/countries')(req)) requests.push(req.url()); });
    await openPage(page);
    await expect(geoipRow(page, 'Country')).toBeVisible();
    expect(requests).toHaveLength(0);

    await tabByKey(page, 'geo').click();
    await expect(panels(page)).toHaveCount(6);
    expect(requests).toHaveLength(1);

    await tabByKey(page, 'geoip').click();
    await tabByKey(page, 'geo').click();
    await expect(panels(page)).toHaveCount(6);
    await page.waitForTimeout(300);
    expect(requests).toHaveLength(1);
  });
});

// ---------- IP 資料庫 ----------

test.describe('geoip tab', () => {
  test.beforeEach(removeMmdb);
  test.afterAll(removeMmdb);

  test('geoip table', async ({ browser }) => {
    await withPage(browser, async ({ page }) => {
      await openPage(page);
      const rows = page.locator('#app .geoip-tab tr.ant-table-row');
      await expect(rows).toHaveCount(4);
      for (let i = 0; i < 4; i++) {
        await expect(rows.nth(i).locator('td').first()).toHaveText(GEOIP_ROWS[i]);
      }
      await expect(page.locator('#app .geoip-tab thead th')).toHaveText(GEOIP_HEADS.map((k) => msgs[k]));

      const cf = geoipRow(page, 'Cloudflare IP');
      await expect(cf.locator('td').nth(1)).toHaveText('--');
      await expect(cf.locator('td').nth(5)).toHaveText(msgs['geoipStr.scheduleValue'].replace('{time}', '03:00'));

      for (let i = 0; i < 4; i++) {
        await expect(rows.nth(i).getByRole('button')).toHaveText(msgs['geoipStr.download']);
      }
      await expect(page.locator('#app .geoip-tab [data-action="reverify"]')).toHaveText(msgs['geoipStr.reverifyAll']);
      await shot(page, 'geoip-table');
    });
  });

  /** 徽章的背景色、文字色、邊框色各自 R=G=B 才算灰色（忽略透明度） */
  async function isGrey(badge) {
    const colors = await badge.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.backgroundColor, style.color, style.borderTopColor];
    });
    return colors.every((color) => {
      const [r, g, b] = color.match(/^rgba?\((\d+), (\d+), (\d+)/).slice(1);
      return r === g && g === b;
    });
  }

  test('geoip status badges', async ({ browser }) => {
    await withPage(browser, async ({ page }) => {
      const country = geoipRow(page, 'Country');
      await openPage(page);
      await expect(country.locator('.geoip-status')).toHaveText(msgs['geoipStr.notDownloaded']);
      expect(await isGrey(country.locator('.geoip-status'))).toBe(true);

      writeUnreadable();
      await page.reload();
      await expect(country.locator('.geoip-status')).toHaveText(msgs['geoipStr.statusWarn']);
      expect(await isGrey(country.locator('.geoip-status'))).toBe(false);
      await expect(country.locator('.geoip-reason')).toHaveText(['· ' + msgs['geoipStr.reasonCorrupt']]);

      writeReadableNow('TW');
      await page.reload();
      await expect(country.locator('.geoip-status')).toHaveText(msgs['geoipStr.statusOk']);
      await expect(country.locator('.geoip-reason')).toHaveCount(0);
    });
  });

  test('geoip download confirm and outcomes', async ({ browser }) => {
    await withPage(browser, async ({ page, loads }) => {
      const downloads = [];
      let reply = async (route) => route.fulfill({ json: { success: true } });
      await page.route('**/adminPage/geoip/download', (route) => {
        downloads.push(route.request());
        return reply(route);
      });
      const cfCalls = [];
      await page.route('**/adminPage/geoip/downloadCloudflare', (route) => {
        cfCalls.push(route.request());
        return route.fulfill({ json: { success: false, msg: 'e553-cf' } });
      });
      await openPage(page);
      const country = geoipRow(page, 'Country');
      const buttons = page.locator('#app .geoip-tab button');
      await expect(buttons).toHaveCount(5);

      // 取消：沒有請求
      await country.getByRole('button').click();
      await expect(confirmBox(page)).toContainText(msgs['geoipStr.downloadConfirm'].replace('{0}', 'country'));
      const cancel = confirmBox(page).locator('.ant-btn-default');
      expect(noSpaces(await cancel.innerText())).toBe(noSpaces(msgs['commonStr.close']));
      await cancel.click();
      await expect(confirmBox(page)).toHaveCount(0);
      expect(downloads).toHaveLength(0);

      // 成功：等待中按鈕停用，約 1 秒後重新載入到 #geoip
      reply = async (route) => { await delay(1000); return route.fulfill({ json: { success: true } }); };
      await country.getByRole('button').click();
      await confirmBox(page).locator('.ant-btn-primary').click();
      await expect(toast(page, msgs['geoipStr.downloading'])).toBeVisible();
      for (let i = 0; i < 5; i++) await expect(buttons.nth(i)).toBeDisabled();
      expect(downloads).toHaveLength(1);
      expect(downloads[0].postData()).toBe('db=country');
      expect(payload(downloads[0])).toEqual({ db: 'country' });
      const loadsBefore = loads.count;
      await expect(toast(page, msgs['geoipStr.downloadSuccess'])).toBeVisible();
      await expect.poll(() => loads.count, { timeout: 5000 }).toBe(loadsBefore + 1);
      await expect(page).toHaveURL(/\/adminPage\/protectionCert#geoip$/);
      await expect(tabs(page)).toHaveCount(6);

      // 後端失敗：訊息照字面、不重新載入
      reply = async (route) => route.fulfill({ json: { success: false, msg: 'X<b>1</b>' } });
      const loadsNow = loads.count;
      await country.getByRole('button').click();
      await confirmBox(page).locator('.ant-btn-primary').click();
      await expect(toast(page, 'X<b>1</b>')).toBeVisible();
      await expect(page.locator('.ant-message b')).toHaveCount(0);
      await expect(buttons.first()).toBeEnabled();
      await page.waitForTimeout(1500);
      expect(loads.count).toBe(loadsNow);

      // 連線中斷
      reply = async (route) => route.abort();
      await country.getByRole('button').click();
      await confirmBox(page).locator('.ant-btn-primary').click();
      await expect(toast(page, msgs['geoipStr.downloadFail'])).toBeVisible();

      // Cloudflare 列
      await geoipRow(page, 'Cloudflare IP').getByRole('button').click();
      await expect(confirmBox(page)).toContainText(msgs['geoipStr.downloadConfirm'].replace('{0}', 'Cloudflare'));
      await confirmBox(page).locator('.ant-btn-primary').click();
      await expect(toast(page, 'e553-cf')).toBeVisible();
      expect(cfCalls).toHaveLength(1);
      expect(cfCalls[0].method()).toBe('POST');
      expect(loads.count).toBe(loadsNow);
    });
  });

  test('geoip reverify updates table', async ({ browser }) => {
    await withPage(browser, async ({ page, loads }) => {
      await openAfterShellGeoip(page);
      const calls = [];
      await page.route('**/adminPage/geoip/versions*', async (route) => {
        calls.push(route.request());
        const res = await route.fetch();
        const body = await res.json();
        body.obj.find((i) => i.key === 'country').sizeStr = 'e553-size';
        await delay(500);
        await route.fulfill({ response: res, json: body });
      });
      const country = geoipRow(page, 'Country');
      const reverify = page.locator('#app .geoip-tab [data-action="reverify"]');
      await reverify.click();
      await expect(toast(page, msgs['geoipStr.reverifying'])).toBeVisible();
      await expect(country.locator('td').nth(3)).toHaveText('e553-size');
      expect(calls).toHaveLength(1);
      expect(calls[0].method()).toBe('GET');
      expect(loads.count).toBe(1);

      await page.unroute('**/adminPage/geoip/versions*');
      await page.route('**/adminPage/geoip/versions*', (route) => route.fulfill({ status: 500 }));
      await reverify.click();
      await expect(toast(page, msgs['commonStr.errorInfo'])).toBeVisible();
      await expect(country.locator('td').nth(3)).toHaveText('e553-size');
    });
  });
});

// ---------- 國家存取控制 ----------

test('geo missing module', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page, false);
    await openPage(page, '#geo');
    const tab = page.locator('#app .geo-tab');
    await expect(tab.locator('.ant-alert')).toHaveText(msgs['geoStr.noGeoip']);
    await expect(tab.locator('input[type="radio"], #geo-search, .ant-collapse, button')).toHaveCount(0);

    await page.unroute('**/adminPage/geo/hasGeoIp2*');
    await page.route('**/adminPage/geo/hasGeoIp2*', (route) => route.fulfill({ status: 500 }));
    await page.reload();
    await expect(panels(page)).toHaveCount(6);
    await expect(tab.getByRole('radio')).toHaveCount(2);
    await expect(tab.locator('#geo-search')).toBeVisible();
  });
});

test('geo list mode and badges', async ({ browser }) => {
  await setRule('0', 'TW,JP');
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    await openGeo(page);
    await expect(page.getByRole('radio', { name: msgs['geoStr.allow'] })).toBeChecked();
    await expect(page.locator('#app .geo-tab .ant-collapse-header-text')).toHaveText(CONTINENT_KEYS.map((k) => msgs[`geoStr.${k}`]));
    await expect(page.locator('#app .geo-tab .ant-collapse-item-active')).toHaveCount(0);

    await expand(page, 'asia');
    await expand(page, 'europe');
    await expect(page.locator('#app .geo-tab .ant-collapse-item-active')).toHaveCount(1);
    await expect(panelOf(page, 'asia')).not.toHaveClass(/ant-collapse-item-active/);

    await expect(selectedBadges(page)).toHaveText(['TW ×', 'JP ×']);
    await shot(page, 'geo-list-mode-and-badges');
    await expand(page, 'asia');
    await expect(countryBox(page, 'JP').getByRole('checkbox')).toBeChecked();
    await selectedBadges(page).filter({ hasText: 'JP ×' }).click();
    await expect(selectedBadges(page)).toHaveText(['TW ×']);
    await expect(countryBox(page, 'JP').getByRole('checkbox')).not.toBeChecked();
    await expect(countryBox(page, 'TW').getByRole('checkbox')).toBeChecked();

    await page.route('**/adminPage/geo/detail*', (route) => route.fulfill({ json: { success: true } }));
    await page.reload();
    await expect(panels(page)).toHaveCount(6);
    await expect(page.getByRole('radio', { name: msgs['geoStr.allow'] })).toBeChecked();
    await expect(page.locator('#app .geo-selected-box')).toHaveText('--');
  });
});

test('geo select all', async ({ browser }) => {
  await setRule('0', 'US');
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    await openGeo(page);
    const selectAll = panelOf(page, 'asia').locator('[data-action="select-all"]');
    expect(noSpaces(await selectAll.innerText())).toBe(noSpaces(msgs['geoStr.selectAll']));
    await selectAll.click();
    await expect(selectedBadges(page)).toHaveCount(52);
    await expect(selectedBadges(page).first()).toHaveText('US ×');
    await expect(panelOf(page, 'asia')).not.toHaveClass(/ant-collapse-item-active/);
  });
});

test('geo search expands', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    await openGeo(page);
    const search = page.locator('#geo-search');
    await search.fill('japan');
    await expect(panels(page)).toHaveCount(1);
    await expect(panelOf(page, 'asia')).toHaveClass(/ant-collapse-item-active/);
    await expect(page.locator('#app label.geo-country')).toHaveCount(1);
    await expect(page.locator('#app label.geo-country input')).toHaveAttribute('value', 'JP');

    await search.fill('a');
    const count = await panels(page).count();
    expect(count).toBeGreaterThan(1);
    await expect(page.locator('#app .geo-tab .ant-collapse-item-active')).toHaveCount(count);

    await search.fill('');
    await expect(panels(page)).toHaveCount(6);
    await expect(page.locator('#app .geo-tab .ant-collapse-item-active')).toHaveCount(0);
    await expand(page, 'asia');
    await expand(page, 'africa');
    await expect(page.locator('#app .geo-tab .ant-collapse-item-active')).toHaveCount(1);
  });
});

test('geo submit and clear', async ({ browser }) => {
  const id = await setRule('0', 'US');
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    const posts = [];
    let reply = async (route) => { await delay(500); return route.continue(); };
    await page.route('**/adminPage/geo/addOver', (route) => reply(route));
    page.on('request', (req) => { if (pathIs('/adminPage/geo/addOver')(req)) posts.push(req); });
    await openGeo(page);
    await expect(selectedBadges(page)).toHaveText(['US ×']);

    await page.locator('#app [data-action="geo-clear"]').click();
    await expect(page.locator('#app .geo-selected-box')).toHaveText('--');
    expect(posts).toHaveLength(0);

    await expand(page, 'asia');
    await countryBox(page, 'TW').click();
    await countryBox(page, 'JP').click();
    await page.getByRole('radio', { name: msgs['geoStr.deny'] }).check();
    const submit = page.locator('#app [data-action="geo-submit"]');
    await submit.click();
    await expect(submit).toBeDisabled();
    await expect(toast(page, msgs['geoStr.saved'])).toBeVisible();
    await expect(submit).toBeEnabled();
    expect(posts).toHaveLength(1);
    expect(payload(posts[0])).toEqual({ id, mode: '1', countries: 'TW,JP', enable: 'true' });
    expect(await geoDetail(root)).toMatchObject({ id, mode: 1, countries: 'TW,JP' });

    await page.locator('#app [data-action="geo-clear"]').click();
    await submit.click();
    await expect.poll(() => posts.length).toBe(2);
    expect(payload(posts[1])).toEqual({ id, mode: '1', countries: '', enable: 'true' });
    await expect(submit).toBeEnabled();

    reply = (route) => route.fulfill({ status: 500 });
    await submit.click();
    await expect(toast(page, msgs['commonStr.errorInfo'])).toBeVisible();
  });
});

test('geo load errors', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    for (const fulfill of [{ json: { success: true, obj: null } }, { status: 500 }]) {
      await page.route('**/adminPage/geo/countries*', (route) => route.fulfill(fulfill));
      await openPage(page, '#geo');
      const alert = page.locator('#app .geo-tab .ant-alert-error');
      await expect(alert).toContainText(msgs['commonStr.errorInfo']);
      const reload = alert.locator('[data-action="geo-reload"]');
      expect(noSpaces(await reload.innerText())).toBe(noSpaces(msgs['spaStr.reload']));
      await page.unroute('**/adminPage/geo/countries*');
      await reload.click();
      await expect(panels(page)).toHaveCount(6);
      await page.goto('about:blank');
    }
  });
});

test('country labels follow language', async ({ browser }) => {
  try {
    for (const [lang, expected] of [['en_US', 'TW Taiwan'], ['zh_TW', 'TW 台灣'], ['zh', null]]) {
      await changeLang(lang);
      await withPage(browser, async ({ page }) => {
        await fakeGeoIp2(page);
        await openGeo(page);
        await panels(page).first().locator('.ant-collapse-header').click();
        const text = expected ?? await page.evaluate(
          () => `TW ${new Intl.DisplayNames('zh-CN', { type: 'region' }).of('TW')}`);
        await expect(countryBox(page, 'TW'), lang).toHaveText(text);
      });
    }
  } finally {
    await changeLang('zh');
  }
});

test('geo request matches legacy', async ({ browser }) => {
  await setRule('0', 'US');
  const before = await geoDetail(root);
  const sent = [];
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    const asia = msgs['geoStr.asia'];

    await page.goto(LEGACY_HREF);
    await page.locator('.layui-tab-title li').nth(3).click();
    await expect(page.locator('#geoCountries .layui-colla-item')).toHaveCount(6);
    await page.locator('#geoForm button[onclick="clearGeoRule()"]').click();
    await page.locator('#geoCountries .layui-colla-title').filter({ hasText: asia }).click({ position: { x: 5, y: 5 } });
    await page.locator('input[value="TW"] + .layui-form-checkbox').click();
    await page.locator('input[value="JP"] + .layui-form-checkbox').click();
    await page.locator('input[name="geoMode"][value="1"] + .layui-form-radio').click();
    const legacyReq = page.waitForRequest((r) => pathIs('/adminPage/geo/addOver')(r) && r.method() === 'POST');
    await page.locator('#geoForm button[onclick="saveGeoRule()"]').click();
    sent.push(payload(await legacyReq));

    // 還原規則後在 Vue 版做同樣的操作
    const restored = await (await apiPost(root, '/adminPage/geo/addOver', { form: geoForm(before) })).json();
    expect(restored.success, JSON.stringify(restored)).toBe(true);
    expect(await geoDetail(root)).toMatchObject({ id: before.id, mode: 0, countries: 'US' });

    await openGeo(page);
    await page.locator('#app [data-action="geo-clear"]').click();
    await expand(page, 'asia');
    await countryBox(page, 'TW').click();
    await countryBox(page, 'JP').click();
    await page.getByRole('radio', { name: msgs['geoStr.deny'] }).check();
    const vueReq = page.waitForRequest((r) => pathIs('/adminPage/geo/addOver')(r) && r.method() === 'POST');
    await page.locator('#app [data-action="geo-submit"]').click();
    sent.push(payload(await vueReq));
    await expect(toast(page, msgs['geoStr.saved'])).toBeVisible();
  });
  expect(sent[0]).toEqual({ id: before.id, mode: '1', countries: 'TW,JP', enable: 'true' });
  expect(Object.keys(sent[1]).sort()).toEqual(Object.keys(sent[0]).sort());
  expect(sent[1]).toEqual(sent[0]);
});

// ---------- 帳號、語系與 a11y ----------

test('restricted account is read only', async ({ browser }) => {
  await setRule('0', 'TW,JP');
  const checkControls = async (page, superAdmin) => {
    const tab = page.locator('#app .geo-tab');
    const count = superAdmin ? 1 : 0;
    // ant 的 Button 會在兩個中文字之間插空白：用 data-action 找，再比對去空白後的文字
    const named = (key) => tab.locator('button').filter({ hasText: new RegExp(`^${noSpaces(msgs[key]).split('').join('\\s*')}$`) });
    await expect(named('commonStr.submit')).toHaveCount(count);
    await expect(named('geoStr.clearAll')).toHaveCount(count);
    await expect(named('geoStr.selectAll')).toHaveCount(superAdmin ? 6 : 0);
    await expect(tab.locator('[data-action="geo-submit"], [data-action="geo-clear"], [data-action="select-all"]'))
      .toHaveCount(superAdmin ? 8 : 0);
  };

  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    await openAfterShellGeoip(page);
    await expect(page.locator('#app .pc-readonly')).toHaveText(msgs['spaStr.readOnly']);
    await expect(page.locator('#app .geoip-tab [data-action="download"]')).toHaveCount(0);
    const versions = page.waitForRequest(pathIs('/adminPage/geoip/versions'));
    await page.locator('#app .geoip-tab [data-action="reverify"]').click();
    await versions;
    await shot(page, 'restricted-account-is-read-only');

    await tabByKey(page, 'geo').click();
    await expect(panels(page)).toHaveCount(6);
    const tab = page.locator('#app .geo-tab');
    for (const radio of await tab.getByRole('radio').all()) await expect(radio).toBeDisabled();
    await checkControls(page, false);
    const box = page.locator('#app .geo-selected-box');
    await expect(box.locator('.ant-tag')).toHaveText(['TW', 'JP']);
    await expect(box.locator('button')).toHaveCount(0);
    await expect(box).not.toContainText('×');
    await expand(page, 'asia');
    const boxes = tab.getByRole('checkbox');
    expect(await boxes.count()).toBe(51);
    for (const cb of (await boxes.all()).slice(0, 5)) await expect(cb).toBeDisabled();
    await expect(tab.locator('label.geo-country input:not([disabled])')).toHaveCount(0);
    await page.locator('#geo-search').fill('japan');
    await expect(panelOf(page, 'asia')).toHaveClass(/ant-collapse-item-active/);

    for (const key of TAB_KEYS) {
      await tabByKey(page, key).click();
      await expect(activeTab(page)).toHaveText(msgs[TAB_TITLE_KEYS[TAB_KEYS.indexOf(key)]]);
      await expect(page).toHaveURL(new RegExp(`#${key}$`));
    }
  }, [LIMITED.name, LIMITED.pass]);

  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    await openPage(page);
    await expect(page.locator('#app .geoip-tab [data-action="download"]')).toHaveCount(4);
    await expect(page.locator('#app .pc-readonly')).toHaveCount(0);
    await tabByKey(page, 'geo').click();
    await expect(panels(page)).toHaveCount(6);
    for (const radio of await page.locator('#app .geo-tab').getByRole('radio').all()) await expect(radio).toBeEnabled();
    await checkControls(page, true);
    await expect(selectedBadges(page)).toHaveText(['TW ×', 'JP ×']);
  });
});

/** 收集畫面上所有 placeholder、aria-label、title；不可含中文。呼叫前先等畫面渲染，空集合會讓斷言空過 */
async function collectAttributeTexts(page) {
  const texts = await page.locator('body *').evaluateAll((elements) => elements.flatMap(
    (el) => ['placeholder', 'aria-label', 'title'].map((name) => el.getAttribute(name)).filter((v) => v !== null)));
  expect(texts.length).toBeGreaterThan(0);
  expect(texts.filter((v) => CJK.test(v))).toEqual([]);
  return texts;
}

test('english has no CJK', async ({ browser }) => {
  try {
    await changeLang('en_US');
    const english = await messages();
    await withPage(browser, async ({ page }) => {
      await fakeGeoIp2(page);
      await openPage(page);
      await expect(geoipRow(page, 'Country')).toBeVisible();
      await collectAttributeTexts(page);
      await geoipRow(page, 'Country').getByRole('button').click();
      await expect(confirmBox(page)).toBeVisible();
      const confirmText = await confirmBox(page).innerText();
      expect(confirmText).toContain('country');
      expect(confirmText).not.toMatch(CJK);
      await collectAttributeTexts(page);
      await confirmBox(page).locator('.ant-btn-default').click();
      await expect(confirmBox(page)).toHaveCount(0);

      await tabByKey(page, 'geo').click();
      await expect(panels(page)).toHaveCount(6);
      for (const header of await page.locator('#app .geo-tab .ant-collapse-header').all()) {
        await header.click();
      }
      // 手風琴模式一次只開一個；每個大洲都點開過，內容都已渲染
      await expect(page.locator('#app label.geo-country')).toHaveCount(51 + 45 + 23 + 12 + 14 + 54);
      const text = await page.locator('#app').innerText();
      expect(text).not.toMatch(CJK);
      expect(await page.locator('#app').textContent()).not.toMatch(CJK);
      const attributes = await collectAttributeTexts(page);
      expect(attributes).toContain(`${english['geoStr.search']}...`);
      await shot(page, 'english-has-no-cjk');
    });
  } finally {
    await changeLang('zh');
  }
});

test('checkboxes have accessible names', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await fakeGeoIp2(page);
    await openGeo(page);
    await expand(page, 'asia');
    const tab = page.locator('#app .geo-tab');
    const boxes = await tab.getByRole('checkbox').all();
    expect(boxes.length).toBe(51);
    for (const cb of boxes) await expect(cb).toHaveAccessibleName(/\S/);
    const radios = await tab.getByRole('radio').all();
    expect(radios.length).toBe(2);
    for (const radio of radios) await expect(radio).toHaveAccessibleName(/\S/);
  });
});
