/**
 * E-616 / E-553：「防護與憑證」的黑名單、白名單、ASN。
 * 這裡先放後端端點的情境：名單類型與錯誤回應、來源 URL 檢查、API 衝突回傳、名單與 ASN 寫入限超管、
 * ASN 意圖與舊版規則的檢查；以及舊頁（?legacy=1 與 /adminPage/denyAllow）的跳脫；最後是預設網址的三個 Vue 分頁的情境。
 * fixture 前綴 e616-；來源 URL 一律用 spec 內的 node:http 假伺服器（127.0.0.1）。
 */
const http = require('node:http');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, apiPost, loginAs, newSessionAs, createLimitedAdmin, adminIdByName,
} = require('./helpers');
const { fixturePass } = require('./test-env');

const PREFIX = 'e616-';
const LIMITED = { name: 'e616-limited', pass: fixturePass('e616-limited-2026') };
const API_ROOT = { name: 'e616-api-root', pass: fixturePass('e616-api-root-2026'), type: '0' };
const API_LIMITED = { name: 'e616-api-limited', pass: fixturePass('e616-api-limited-2026'), type: '1' };

let root, limited, limitedId;
/** 開跑時的防護檔位；改過的 test 在 finally 改回 */
let initialProfile;
/** 帶 token header 的對外 API context：超管、受限 */
let tokenApi, limitedTokenApi;
const apiAdminIds = [];
/** 假來源：path → { status, location, body }；hits 記錄收到的 path */
let source, sourceUrl;
const routes = new Map();
const hits = [];

async function createApiAdmin({ name, pass, type }) {
  const added = await (await apiPost(root, '/adminPage/admin/addOver', { form: { name, api: 'true', type } })).json();
  expect(added.success, JSON.stringify(added)).toBe(true);
  const id = await adminIdByName(root, name);
  expect(id).toBeTruthy();
  apiAdminIds.push(id);
  const changed = await (await apiPost(root, '/adminPage/admin/changePassOver', { form: { id, pass, auth: 'false' } })).json();
  expect(changed.success).toBe(true);

  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    const token = await (await anonymous.post('/token/getToken', { form: { name, pass } })).json();
    expect(token.success, JSON.stringify(token)).toBe(true);
    return request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: token.obj.token } });
  } finally {
    await anonymous.dispose();
  }
}

test.beforeAll(async () => {
  source = http.createServer((req, res) => {
    hits.push(req.url);
    const route = routes.get(req.url);
    if (!route) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(route.status, route.location ? { Location: route.location } : { 'Content-Type': 'text/plain' });
    res.end(route.body ?? '');
  });
  await new Promise((resolve, reject) => {
    source.once('error', reject);
    source.listen(0, '127.0.0.1', resolve);
  });
  sourceUrl = `http://127.0.0.1:${source.address().port}`;

  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  limitedId = await createLimitedAdmin(root, LIMITED);
  limited = await loginAs(LIMITED.name, LIMITED.pass);
  expect(limited).not.toBeNull();
  tokenApi = await createApiAdmin(API_ROOT);
  limitedTokenApi = await createApiAdmin(API_LIMITED);
  initialProfile = (await asnRead(root, 'profile')).profile;
  expect(initialProfile).toBeTruthy();
});

test.afterAll(async () => {
  try {
    for (const row of (await lists()).filter((r) => r.name?.startsWith(PREFIX))) {
      await apiPost(root, '/adminPage/denyAllow/del', { form: { id: row.id } });
    }
    for (const row of (await asnRead(root, 'intents')).filter((r) => r.note?.startsWith(PREFIX) && r.status !== 'revoked')) {
      await asnPost(root, 'revokeIntent', { id: row.id });
    }
    const rules = (await asnRead(root, 'list')).filter((r) => r.orgName?.startsWith(PREFIX));
    if (rules.length) await asnPost(root, 'del', { id: rules.map((r) => r.id).join(',') });
    const ids = [limitedId, ...apiAdminIds].filter(Boolean).join(',');
    if (ids) await apiPost(root, '/adminPage/admin/del', { form: { id: ids } });
  } finally {
    await tokenApi?.dispose();
    await limitedTokenApi?.dispose();
    await limited?.dispose();
    await root?.dispose();
    source?.closeAllConnections();
    await new Promise((resolve) => (source ? source.close(resolve) : resolve()));
  }
});

async function messages() {
  return (await (await root.get('/adminPage/i18n')).json()).obj.messages;
}

/** 兩份名單的列（依 type 標記），來源是 pageData */
async function lists() {
  const body = await (await root.get('/adminPage/protectionCert/pageData')).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return [
    ...body.obj.blackList.map((r) => ({ ...r, type: 'deny' })),
    ...body.obj.whiteList.map((r) => ({ ...r, type: 'allow' })),
  ];
}

const findList = async (name) => (await lists()).find((r) => r.name === name);

async function addOver(ctx, form) {
  return (await apiPost(ctx, '/adminPage/denyAllow/addOver', { form })).json();
}

async function detail(ctx, id) {
  return (await ctx.get(`/adminPage/denyAllow/detail?id=${encodeURIComponent(id)}`)).json();
}

async function asnPost(ctx, action, form = {}) {
  return (await apiPost(ctx, `/adminPage/asn/${action}`, { form })).json();
}

async function asnRead(ctx, action) {
  const body = await (await ctx.get(`/adminPage/asn/${action}`)).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

const findRule = async (orgName) => (await asnRead(root, 'list')).find((r) => r.orgName === orgName);
const intentsOf = async (asn) => (await asnRead(root, 'intents')).filter((r) => r.asn === asn);

/** 暫時切換防護檔位；結束一律改回 beforeAll 讀到的值 */
async function withProfile(profile, run) {
  try {
    expect(await asnPost(root, 'setProfile', { profile })).toMatchObject({ success: true });
    await run();
  } finally {
    expect(await asnPost(root, 'setProfile', { profile: initialProfile })).toMatchObject({ success: true });
  }
}

/** 直接改 SQLite 的主鍵（API 產不出非法 id）；結束一律改回 */
async function withRawIds(table, pairs, run) {
  const change = (from, to) => {
    const db = new DatabaseSync(TEST_DATA_DIR + '/sqlite.db');
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      return db.prepare(`UPDATE ${table} SET id = ? WHERE id = ?`).run(to, from).changes;
    } finally {
      db.close();
    }
  };
  try {
    for (const [id, raw] of pairs) expect(change(id, raw)).toBe(1);
    await run();
  } finally {
    for (const [id, raw] of pairs) change(raw, id);
  }
}

test('api denyAllow type and error responses', async () => {
  const msgs = await messages();

  const foo = await addOver(root, { name: 'e616-type-foo', type: 'foo', ip: '203.0.113.1' });
  expect(foo.success).toBe(false);
  expect(foo.msg).toBe(msgs['commonStr.errorInfo']);
  const all = await (await tokenApi.get('/api/denyAllow/getList')).json();
  expect(all.success).toBe(true);
  expect(all.obj.some((r) => r.name === 'e616-type-foo')).toBe(false);

  const none = await addOver(root, { name: 'e616-type-none', ip: '203.0.113.2' });
  expect(none.success, JSON.stringify(none)).toBe(true);
  const saved = await findList('e616-type-none');
  expect(saved).toMatchObject({ type: 'deny', ipCount: 1 });

  const delRes = await apiPost(root, '/adminPage/denyAllow/del', { form: {} });
  expect(delRes.status()).toBe(200);
  const del = await delRes.json();
  expect(del.success).toBe(false);
  expect(del.msg).toBe(msgs['commonStr.errorInfo']);
  expect(await findList('e616-type-none')).toMatchObject({ id: saved.id });

  const unknown = await detail(root, 'e616-none');
  expect(unknown.success).toBe(false);
  expect(unknown.msg).toBe(msgs['commonStr.errorInfo']);
  const known = await detail(root, saved.id);
  expect(known).toMatchObject({ success: true, obj: { id: saved.id, ip: '203.0.113.2', type: 'deny' } });
});

test('api sourceUrl blocked', async () => {
  const blocked = (await messages())['denyAllowStr.sourceUrlBlocked'];
  expect(blocked).toBeTruthy();

  for (const url of ['http://169.254.169.254/latest/meta-data/', 'file:///etc/passwd']) {
    const body = await addOver(root, { name: 'e616-blocked', type: 'deny', ip: '203.0.113.3', sourceUrl: url, fetchTime: '' });
    expect(body.success, url).toBe(false);
    expect(body.msg, url).toBe(blocked);
  }
  expect(await findList('e616-blocked')).toBeUndefined();

  // 會 302 轉到 metadata 位址的來源：轉址那一跳不發出，當抓取失敗，照舊存表單的 IP
  routes.set('/redirect', { status: 302, location: 'http://169.254.169.254/' });
  hits.length = 0;
  const saved = await addOver(root, {
    name: 'e616-redirect', type: 'deny', ip: '203.0.113.4', sourceUrl: `${sourceUrl}/redirect`, fetchTime: '',
  });
  expect(saved.success, JSON.stringify(saved)).toBe(true);
  expect(hits).toEqual(['/redirect']);
  const row = await findList('e616-redirect');
  const body = await detail(root, row.id);
  expect(body.obj.ip).toBe('203.0.113.4');
  expect(body.obj.lastFetchAt ?? null).toBeNull();

  // 允許的來源照常抓
  routes.set('/list.txt', { status: 200, body: '# comment\n203.0.113.5\n203.0.113.6\n' });
  const ok = await addOver(root, {
    name: 'e616-fetched', type: 'deny', ip: '', sourceUrl: `${sourceUrl}/list.txt`, fetchTime: '',
  });
  expect(ok.success, JSON.stringify(ok)).toBe(true);
  expect(await findList('e616-fetched')).toMatchObject({ ipCount: 2 });
});

test('api token insertOrUpdate conflict', async () => {
  const msgs = await messages();
  const white = await addOver(root, { name: 'e616-white', type: 'allow', ip: '203.0.113.10' });
  expect(white.success, JSON.stringify(white)).toBe(true);

  const conflict = await (await tokenApi.post('/api/denyAllow/insertOrUpdate', {
    form: { name: 'e616-token-conflict', type: 'deny', ip: '203.0.113.10' },
  })).json();
  expect(conflict.success).toBe(false);
  expect(conflict.msg).toBe(msgs['denyAllowStr.typeConflict'].replace('{ips}', '203.0.113.10'));
  expect(await findList('e616-token-conflict')).toBeUndefined();

  const ok = await (await tokenApi.post('/api/denyAllow/insertOrUpdate', {
    form: { name: 'e616-token-ok', type: 'deny', ip: '203.0.113.11' },
  })).json();
  expect(ok.success, JSON.stringify(ok)).toBe(true);
  expect(await findList('e616-token-ok')).toMatchObject({ type: 'deny', ipCount: 1 });
});

test('api denyAllow blank type resolved', async () => {
  const conflict = (ip) => ({ success: false, msg: msgs['denyAllowStr.typeConflict'].replace('{ips}', ip) });
  const ctxs = [
    ['session', (form) => addOver(root, form), 80],
    ['token', async (form) => (await tokenApi.post('/api/denyAllow/insertOrUpdate', { form })).json(), 60],
  ];
  for (const [via, save, base] of ctxs) {
    const ip = (n) => `203.0.113.${base + n}`;
    const name = (suffix) => `e616-blank-${via}-${suffix}`;

    // 明傳空字串新增：列在黑名單
    expect(await save({ name: name('add'), type: '', ip: ip(0) }), via).toMatchObject({ success: true });
    expect(await findList(name('add')), via).toMatchObject({ type: 'deny', ipCount: 1 });

    // 編輯白名單：空字串與省略都仍在白名單
    expect(await save({ name: name('white'), type: 'allow', ip: ip(1) }), via).toMatchObject({ success: true });
    const { id } = await findList(name('white'));
    for (const [suffix, blank] of [['white-empty', { type: '' }], ['white-omitted', {}]]) {
      expect(await save({ id, name: name(suffix), ip: ip(1), ...blank }), `${via} ${suffix}`).toMatchObject({ success: true });
      expect(await findList(name(suffix)), `${via} ${suffix}`).toMatchObject({ id, type: 'allow', ipCount: 1 });
    }

    // 省略 type，來源抓回的 IP 在另一類名單：新增對照白名單、編輯白名單對照黑名單，都不存
    routes.set(`/${via}-white.txt`, { status: 200, body: `${ip(1)}\n` });
    routes.set(`/${via}-black.txt`, { status: 200, body: `${ip(0)}\n` });
    const rows = await lists();
    const stored = await detail(root, id);
    hits.length = 0;
    expect(await save({ name: name('fetch'), ip: '', sourceUrl: `${sourceUrl}/${via}-white.txt`, fetchTime: '' }), via)
      .toMatchObject(conflict(ip(1)));
    expect(await save({ id, name: name('fetch'), ip: '', sourceUrl: `${sourceUrl}/${via}-black.txt`, fetchTime: '' }), via)
      .toMatchObject(conflict(ip(0)));
    expect(hits).toEqual([`/${via}-white.txt`, `/${via}-black.txt`]);
    expect(await lists(), via).toEqual(rows);
    expect(await detail(root, id), via).toEqual(stored);
  }
});

test('limited session cannot write denyAllow', async () => {
  const denied = (await messages())['loginStr.notPermission'];
  const created = await addOver(root, { name: 'e616-keep', type: 'deny', ip: '203.0.113.20' });
  expect(created.success, JSON.stringify(created)).toBe(true);
  const keep = await findList('e616-keep');
  const before = await lists();

  const add = await addOver(limited, { name: 'e616-by-limited', type: 'deny', ip: '203.0.113.21' });
  expect(add).toMatchObject({ success: false, msg: denied });
  const del = await (await apiPost(limited, '/adminPage/denyAllow/del', { form: { id: keep.id } })).json();
  expect(del).toMatchObject({ success: false, msg: denied });
  expect(await lists()).toEqual(before);

  const pageData = await (await limited.get('/adminPage/protectionCert/pageData')).json();
  expect(pageData.success).toBe(true);
  expect(pageData.obj.blackList.some((r) => r.id === keep.id)).toBe(true);
  expect(await detail(limited, keep.id)).toMatchObject({ success: true, obj: { id: keep.id, ip: '203.0.113.20' } });

  const rootAdd = await addOver(root, { name: 'e616-by-limited', type: 'deny', ip: '203.0.113.21' });
  expect(rootAdd.success, JSON.stringify(rootAdd)).toBe(true);
  const rootDel = await (await apiPost(root, '/adminPage/denyAllow/del', { form: { id: keep.id } })).json();
  expect(rootDel.success, JSON.stringify(rootDel)).toBe(true);
  expect(await findList('e616-keep')).toBeUndefined();
  expect(await findList('e616-by-limited')).toBeTruthy();
});

test('limited token cannot write denyAllow api', async () => {
  const denied = (await messages())['loginStr.notPermission'];
  const created = await (await tokenApi.post('/api/denyAllow/insertOrUpdate', {
    form: { name: 'e616-token-keep', type: 'deny', ip: '203.0.113.30' },
  })).json();
  expect(created.success, JSON.stringify(created)).toBe(true);
  const keep = await findList('e616-token-keep');
  const before = await lists();

  const add = await (await limitedTokenApi.post('/api/denyAllow/insertOrUpdate', {
    form: { name: 'e616-token-by-limited', type: 'deny', ip: '203.0.113.31' },
  })).json();
  expect(add).toMatchObject({ success: false, msg: denied });
  const del = await (await limitedTokenApi.post('/api/denyAllow/del', { form: { id: keep.id } })).json();
  expect(del).toMatchObject({ success: false, msg: denied });
  expect(await lists()).toEqual(before);

  const list = await (await limitedTokenApi.post('/api/denyAllow/getList')).json();
  expect(list.success).toBe(true);
  expect(list.obj.some((r) => r.id === keep.id)).toBe(true);

  // 超管的 token 照常
  const rootDel = await (await tokenApi.post('/api/denyAllow/del', { form: { id: keep.id } })).json();
  expect(rootDel.success, JSON.stringify(rootDel)).toBe(true);
  expect(await findList('e616-token-keep')).toBeUndefined();
});

test('limited session cannot write asn', async () => {
  const denied = (await messages())['loginStr.notPermission'];
  await withProfile('manual', async () => {
    const intent = await asnPost(root, 'addIntent', { asn: '64511', duration: '24h', note: 'e616-keep' });
    expect(intent.success, JSON.stringify(intent)).toBe(true);
    const added = await asnPost(root, 'addOver', { asn: '64512', orgName: 'e616-keep', enable: 'true' });
    expect(added.success, JSON.stringify(added)).toBe(true);
    const rule = await findRule('e616-keep');
    const snapshot = async () => ({
      profile: await asnRead(root, 'profile'), intents: await asnRead(root, 'intents'), list: await asnRead(root, 'list'),
    });
    const before = await snapshot();

    // syncMeta 放最後：權限整組失效時前面就會失敗，不會真的連外同步
    for (const [action, form] of [
      ['setProfile', { profile: 'strict' }],
      ['addIntent', { asn: '64513', duration: '24h', note: 'e616-by-limited' }],
      ['pushIntent', { id: intent.obj.id }],
      ['revokeIntent', { id: intent.obj.id }],
      ['suggestCandidates', { category: 'hosting' }],
      ['addOver', { asn: '64514', orgName: 'e616-by-limited', enable: 'true' }],
      ['setEnable', { id: rule.id, enable: 'false' }],
      ['del', { id: rule.id }],
      ['syncMeta', {}],
    ]) {
      expect(await asnPost(limited, action, form), action).toMatchObject({ success: false, msg: denied });
    }
    expect(await snapshot()).toEqual(before);

    // 讀取照常
    expect((await asnRead(limited, 'list')).some((r) => r.id === rule.id)).toBe(true);
    expect((await asnRead(limited, 'intents')).some((r) => r.id === intent.obj.id)).toBe(true);
    expect(await asnRead(limited, 'profile')).toEqual(before.profile);
    expect(await asnRead(limited, 'catalog?curr=1&limit=10')).toBeTruthy();
    expect(await asnPost(limited, 'syncStatus')).toMatchObject({ success: true, obj: { syncing: false } });

    // 超管照常；syncMeta、pushIntent、suggestCandidates 的放行由 JUnit 驗，這裡不打
    expect(await asnPost(root, 'setProfile', { profile: 'strict' })).toMatchObject({ success: true });
    expect((await asnRead(root, 'profile')).profile).toBe('strict');
    const rootIntent = await asnPost(root, 'addIntent', { asn: '64513', duration: '24h', note: 'e616-by-root' });
    expect(rootIntent.success, JSON.stringify(rootIntent)).toBe(true);
    expect(await asnPost(root, 'revokeIntent', { id: rootIntent.obj.id })).toMatchObject({ success: true });
    expect(await intentsOf('64513')).toMatchObject([{ id: rootIntent.obj.id, status: 'revoked' }]);
    expect(await asnPost(root, 'addOver', { asn: '64514', orgName: 'e616-by-root', enable: 'true' })).toMatchObject({ success: true });
    const rootRule = await findRule('e616-by-root');
    expect(await asnPost(root, 'setEnable', { id: rootRule.id, enable: 'false' })).toMatchObject({ success: true });
    expect(await findRule('e616-by-root')).toMatchObject({ asn: '64514', enable: false });
    expect(await asnPost(root, 'del', { id: rootRule.id })).toMatchObject({ success: true });
    expect(await findRule('e616-by-root')).toBeUndefined();
  });
});

test('api asn duplicate intent and never pushed revoke', async () => {
  const duplicate = (await messages())['asnStr.duplicate'];
  const add = () => asnPost(root, 'addIntent', { asn: '13335', duration: '24h', note: 'e616-dup' });
  await withProfile('manual', async () => {
    expect((await asnRead(root, 'profile')).crowdsecConfigured).toBe(false);
    const first = await add();
    expect(first.success, JSON.stringify(first)).toBe(true);

    expect(await add()).toMatchObject({ success: false, msg: duplicate });
    expect(await intentsOf('13335')).toHaveLength(1);

    // 沒推送過：CrowdSec 沒設定也能撤銷
    const revoked = await asnPost(root, 'revokeIntent', { id: first.obj.id });
    expect(revoked.success, JSON.stringify(revoked)).toBe(true);
    expect(await intentsOf('13335')).toMatchObject([{ id: first.obj.id, status: 'revoked' }]);

    const again = await add();
    expect(again.success, JSON.stringify(again)).toBe(true);
    expect((await intentsOf('13335')).map((r) => r.status).sort()).toEqual(['pending', 'revoked']);
  });
});

test('api legacy asn rule checks', async () => {
  const msgs = await messages();
  for (const [asn, orgName] of [['64521', 'e616-rule-a'], ['64522', 'e616-rule-b']]) {
    expect(await asnPost(root, 'addOver', { asn, orgName, enable: 'true' })).toMatchObject({ success: true });
  }
  const b = await findRule('e616-rule-b');

  expect(await asnPost(root, 'addOver', { id: b.id, asn: '64521', orgName: 'e616-rule-b', enable: 'true' }))
    .toMatchObject({ success: false, msg: msgs['asnStr.duplicate'] });
  expect(await findRule('e616-rule-b')).toEqual(b);

  expect(await asnPost(root, 'addOver', { id: b.id, asn: '64522', orgName: 'e616-rule-b2', enable: 'true' }))
    .toMatchObject({ success: true });
  expect(await findRule('e616-rule-b2')).toMatchObject({ id: b.id, asn: '64522' });

  expect(await asnPost(root, 'setEnable', { id: 'e616-none', enable: 'false' }))
    .toMatchObject({ success: false, msg: msgs['commonStr.errorInfo'] });
});

/** 以超管開一個瀏覽器頁面 */
async function withRootPage(browser, run) {
  const context = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  try {
    const page = await context.newPage();
    page.on('dialog', (dialog) => dialog.accept());
    await run(page);
  } finally {
    await context.close();
  }
}

/** 資料裡的 HTML 沒有被執行，也沒有變成元素 */
async function expectInert(page) {
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
}

const IMG = '<img src=x onerror=window.__x=1>';

test('legacy list names and conflict literal', async ({ browser }) => {
  const name = PREFIX + IMG;
  // 標籤輸入框以空白切開，所以 IP 的內容不含空白
  const badIp = '<img/src="x"onerror="window.__x=1">';
  const rawIds = { deny: `e616'x"y`, allow: `e616'x"z` };
  for (const [type, ip] of [['deny', '198.18.93.40'], ['allow', badIp]]) {
    const added = await addOver(root, { name: `${name}-${type}`, type, ip });
    expect(added.success, JSON.stringify(added)).toBe(true);
  }
  const ids = {
    deny: (await findList(`${name}-deny`)).id,
    allow: (await findList(`${name}-allow`)).id,
  };

  const serverMsg = `e616-msg ${IMG}`;
  const stub = (page, action) => page.route(`**/adminPage/denyAllow/${action}**`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: false, msg: serverMsg }) }));
  const toast = (page) => page.locator('.layui-layer-msg .layui-layer-content').last();
  // 提示預設停 3 秒，直接關掉，下一則才不會跟這一則混在一起
  const closeToast = async (page) => {
    await page.evaluate(() => layer.closeAll());
    await expect(page.locator('.layui-layer-msg')).toHaveCount(0);
  };

  await withRawIds('deny_allow', [[ids.deny, rawIds.deny], [ids.allow, rawIds.allow]], () => withRootPage(browser, async (page) => {
    // 「防護與憑證」舊頁：黑名單是第 2 個分頁，白名單是第 3 個
    const legacy = {
      url: '/adminPage/protectionCert?legacy=1', da: 'da', form: '#daWindowDiv',
      tabs: [['deny', 1, 'blackIds'], ['allow', 2, 'whiteIds']],
    };
    // 獨立頁有分頁，非法 id 排在最後面，所以把每頁筆數開大
    const standalone = {
      url: '/adminPage/denyAllow?curr=1&limit=1000', da: '', form: '#windowDiv', tabs: [['deny', 0, 'ids'], ['allow', 0, 'ids']],
    };
    for (const { url, da, form, tabs } of [legacy, standalone]) {
      const field = (id) => page.locator(da ? `#da${id}` : `#${id[0].toLowerCase()}${id.slice(1)}`);
      for (const [type, tab, checkbox] of tabs) {
        await page.goto(url);
        await page.locator('.layui-tab-title > li').nth(tab).click();
        const row = page.locator('tr', { hasText: `${name}-${type}` });
        await expect(row, `${url} ${type}`).toBeVisible();
        await expect(row.locator(`input[name="${checkbox}"]`)).toHaveValue(rawIds[type]);
        await expectInert(page);

        // 真的 id 帶得進編輯與刪除
        await row.locator('button', { hasText: /编辑|編輯|Edit/ }).click();
        await expect(page.locator(form)).toBeVisible();
        await expect(field('Id')).toHaveValue(rawIds[type]);
        await expect(field('Name')).toHaveValue(`${name}-${type}`);
        await expectInert(page);
      }

      // 後端訊息照字面：detail、del（單筆與批量）、addOver 以攔截的回應觸發
      await page.goto(url);
      await page.locator('.layui-tab-title > li').nth(tabs[0][1]).click();
      const row = page.locator('tr', { hasText: `${name}-deny` });
      await stub(page, 'detail');
      await row.locator('button', { hasText: /编辑|編輯|Edit/ }).click();
      await expect(toast(page)).toHaveText(serverMsg);
      await closeToast(page);

      await stub(page, 'del');
      const delRequest = page.waitForRequest('**/adminPage/denyAllow/del');
      await row.locator('button', { hasText: /删除|刪除|Del/ }).click();
      expect(new URLSearchParams((await delRequest).postData()).get('id')).toBe(rawIds.deny);
      await expect(toast(page)).toHaveText(serverMsg);
      await closeToast(page);

      await row.locator('.layui-form-checkbox').click();
      await page.evaluate((isLegacy) => (isLegacy ? denyAllowNS.delMany('black') : delMany()), Boolean(da));
      await expect(toast(page)).toHaveText(serverMsg);
      await closeToast(page);

      await stub(page, 'addOver');
      await page.evaluate((isLegacy) => (isLegacy ? denyAllowNS.add('deny') : add()), Boolean(da));
      await field('Name').fill('e616-literal');
      await field('TagInput').fill('198.18.93.41');
      await field('TagInput').press('Enter');
      await page.locator(`${form} button`, { hasText: /提交|Submit/ }).click();
      await expect(toast(page)).toHaveText(serverMsg);
      await expectInert(page);
      for (const action of ['detail', 'del', 'addOver']) await page.unroute(`**/adminPage/denyAllow/${action}**`);
    }

    // 真的衝突訊息帶著使用者輸入的 IP：只有「防護與憑證」舊頁會送 type
    await page.goto(legacy.url);
    await page.locator('.layui-tab-title > li').nth(1).click();
    await page.evaluate(() => denyAllowNS.add('deny'));
    await page.locator('#daName').fill('e616-conflict');
    await page.locator('#daTagInput').fill(badIp);
    await page.locator('#daTagInput').press('Enter');
    await page.locator('#daWindowDiv button', { hasText: /提交|Submit/ }).click();
    await page.locator('.layui-layer-btn0').click(); // 有無效 IP，確認送出
    await expect(toast(page)).toHaveText((await messages())['denyAllowStr.typeConflict'].replace('{ips}', badIp));
    await expectInert(page);
  }));
  expect(await findList('e616-conflict')).toBeUndefined();
});

/** 舊獨立頁的表單不送 type：新增當黑名單檢查衝突，編輯沿用原本的類型；全程走真後端 */
test('legacy standalone page without type', async ({ browser }) => {
  const ip = '203.0.113.70';
  expect(await addOver(root, { name: 'e616-alone-white', type: 'allow', ip })).toMatchObject({ success: true });
  const { id } = await findList('e616-alone-white');
  routes.set('/alone.txt', { status: 200, body: `${ip}\n` });

  await withRootPage(browser, async (page) => {
    const submit = async () => {
      const saved = page.waitForResponse('**/adminPage/denyAllow/addOver');
      await page.locator('#windowDiv button', { hasText: /提交|Submit/ }).click();
      const res = await saved;
      expect(new URLSearchParams(res.request().postData()).has('type')).toBe(false);
      return res;
    };
    await page.goto('/adminPage/denyAllow?curr=1&limit=1000');

    // 只填名稱與來源 URL，抓回白名單已有的 IP
    const rows = await lists();
    hits.length = 0;
    await page.locator('#searchForm button', { hasText: /添加|新增|Add/ }).click();
    await expect(page.locator('#windowDiv')).toBeVisible();
    await page.locator('#name').fill('e616-alone-conflict');
    await page.locator('#sourceUrl').fill(`${sourceUrl}/alone.txt`);
    await submit();
    await expect(page.locator('.layui-layer-msg .layui-layer-content').last())
      .toHaveText(msgs['denyAllowStr.typeConflict'].replace('{ips}', ip));
    expect(hits).toEqual(['/alone.txt']);
    expect(await lists()).toEqual(rows);

    // 編輯白名單只改名稱：仍是白名單
    await page.goto('/adminPage/denyAllow?curr=1&limit=1000');
    await page.locator('tr', { hasText: 'e616-alone-white' }).locator('button', { hasText: /编辑|編輯|Edit/ }).click();
    await expect(page.locator('#windowDiv')).toBeVisible();
    await expect(page.locator('#name')).toHaveValue('e616-alone-white');
    await page.locator('#name').fill('e616-alone-renamed');
    await submit();
    await expect(page.locator('tr', { hasText: 'e616-alone-renamed' })).toBeVisible(); // 存檔成功會重新載入
    expect(await findList('e616-alone-renamed')).toMatchObject({ id, type: 'allow', ipCount: 1 });
    expect(await detail(root, id)).toMatchObject({ success: true, obj: { ip, type: 'allow' } });
  });
});

test('legacy asn rule ids escaped', async ({ browser }) => {
  const orgName = 'e616-escaped';
  expect(await asnPost(root, 'addOver', { asn: '64531', orgName, enable: 'true' })).toMatchObject({ success: true });
  const { id } = await findRule(orgName);
  const rawId = `e616"><img src=x onerror=window.__x=1>'`;

  await withRawIds('asn_rule', [[id, rawId]], () => withRootPage(browser, async (page) => {
    for (const url of ['/adminPage/protectionCert?legacy=1', '/adminPage/denyAllow']) {
      await page.goto(url);
      await page.locator('.layui-tab-title > li', { hasText: /ASN/ }).click();
      const legacySection = page.locator('#asnLegacySection > summary');
      if (await legacySection.count()) await legacySection.click();
      const row = page.locator('#asnTableBody tr', { hasText: orgName });
      await expect(row, url).toBeVisible();
      await expect(page.locator('#asnTableBody img')).toHaveCount(0);
      await expectInert(page);
      await expect(row.locator('input[name="asnIds"]')).toHaveValue(rawId);
      await expect(row.locator('input[lay-filter="asnEnable"]')).toHaveAttribute('data-id', rawId);

      await row.locator('button', { hasText: /编辑|編輯|Edit/ }).click();
      await expect(page.locator('#asnWindowDiv')).toBeVisible();
      await expect(page.locator('#asnId')).toHaveValue(rawId);
      await expect(page.locator('#asnNumber')).toHaveValue('64531');
      await page.evaluate(() => layer.closeAll());

      const delRequest = page.waitForRequest('**/adminPage/asn/del');
      await page.route('**/adminPage/asn/del', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' }));
      await row.locator('button', { hasText: /删除|刪除|Del/ }).click();
      await page.locator('.layui-layer-btn0').click();
      expect(new URLSearchParams((await delRequest).postData()).get('id')).toBe(rawId);
      await page.unroute('**/adminPage/asn/del');
      expect(await page.evaluate(() => window.__x)).toBeUndefined();
    }
  }));
});

// ==================== E-616 Task 5：預設網址的黑名單、白名單、ASN 分頁 ====================

const P = '/adminPage/protectionCert';
const LEGACY = '/adminPage/protectionCert?legacy=1';
const TAB_KEYS = ['geoip', 'deny', 'allow', 'geo', 'asn', 'cert'];
const SHOT_DIR = path.join(__dirname, 'screenshots');
const CJK = /[一-鿿]/;

const noSpaces = (text) => text.replace(/\s/g, '');
const payload = (req) => {
  const params = Object.fromEntries(new URLSearchParams(req.postData() ?? ''));
  delete params._csrf;
  return params;
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = (page, name) => page.screenshot({
  path: path.join(SHOT_DIR, `e616-${name}.png`), fullPage: true, animations: 'disabled',
});
/** 同前端 t() 的 {0}、{1}（照字面代入） */
const fill = (key, ...args) => args.reduce((text, arg, i) => text.split(`{${i}}`).join(String(arg)), msgs[key]);
/** 整段文字相符；ant 的 Button 會在兩個中文字之間插空白，所以忽略空白 */
const label = (key) => new RegExp(`^\\s*${[...noSpaces(msgs[key])].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('\\s*')}\\s*$`);
const two = (n) => String(n).padStart(2, '0');
const localTime = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

let msgs;
test.beforeAll(async () => {
  msgs = await messages();
});

/** 刪掉本 spec 的名單與舊版規則、撤銷本 spec 的意圖（keep 以外的）、檔位改回開跑時的值 */
async function cleanVue(keep) {
  const steps = [
    async () => {
      if ((await asnRead(root, 'profile')).profile === initialProfile) return;
      expect(await asnPost(root, 'setProfile', { profile: initialProfile })).toMatchObject({ success: true });
    },
    async () => {
      const ids = (await lists()).filter((r) => r.name?.startsWith(PREFIX)).map((r) => r.id);
      if (ids.length) await apiPost(root, '/adminPage/denyAllow/del', { form: { id: ids.join(',') } });
    },
    async () => {
      const ids = (await asnRead(root, 'list')).filter((r) => r.orgName?.startsWith(PREFIX)).map((r) => r.id);
      if (ids.length) await asnPost(root, 'del', { id: ids.join(',') });
    },
    async () => {
      for (const row of (await asnRead(root, 'intents')).filter((r) => !keep.includes(r.id) && r.status !== 'revoked')) {
        expect(await asnPost(root, 'revokeIntent', { id: row.id })).toMatchObject({ success: true });
      }
    },
  ];
  const failed = [];
  for (const step of steps) await step().catch((e) => failed.push(e));
  if (failed.length) throw failed[0];
}

/** 清掉本 spec 先前的資料後開瀏覽器頁面跑 body，檢查沒有 pageerror；最後一定關 context 並清掉資料。loads 記主框架 load 次數 */
async function withPage(browser, body, account = [TEST_ADMIN, TEST_PASS]) {
  const others = (await asnRead(root, 'intents')).filter((r) => !r.note?.startsWith(PREFIX)).map((r) => r.id);
  await cleanVue(others); // 上面的 API test 會留著 pending 的 13335 到 afterAll
  const context = await newSessionAs(browser, ...account);
  try {
    const page = await context.newPage();
    const errors = [];
    const loads = { count: 0 };
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('load', () => { loads.count++; });
    await body({ context, page, loads });
    expect(errors).toEqual([]);
  } finally {
    try {
      await context.close();
    } finally {
      await cleanVue(others);
    }
  }
}

async function addList(form) {
  const added = await addOver(root, form);
  expect(added.success, JSON.stringify(added)).toBe(true);
  return findList(form.name);
}

async function addRule(asn, orgName) {
  expect(await asnPost(root, 'addOver', { asn, orgName, enable: 'true' })).toMatchObject({ success: true });
  return findRule(orgName);
}

async function setProfile(profile) {
  expect(await asnPost(root, 'setProfile', { profile })).toMatchObject({ success: true });
}

async function changeLang(lang) {
  expect(await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang } })).json()).toMatchObject({ success: true });
}

/** 收集送往某個路徑的請求 */
function track(page, pathname) {
  const requests = [];
  page.on('request', (req) => { if (new URL(req.url()).pathname === pathname) requests.push(req); });
  return requests;
}

const tabs = (page) => page.locator('#app .ant-tabs-tab');
const activePane = (page) => page.locator('#app .ant-tabs-tabpane-active');
const action = (scope, name) => scope.locator(`[data-action="${name}"]`);
const toast = (page, text) => page.locator('.ant-message-notice').filter({ hasText: text }).last();
const confirmBox = (page) => page.locator('.ant-modal-confirm:visible');
const okButton = (box) => box.locator('.ant-btn-primary');
const cancelButton = (box) => box.locator('.ant-btn-default');
/** 同一個事件迴圈內連按兩次：真人連點時第二下也可能早於遮罩出現 */
const clickTwice = (button) => button.evaluate((el) => { el.click(); el.click(); });

/** 執行 start 並擋住它送出的那一次讀取。回傳放行函式：等回應收完、頁面處理過才結束 */
async function holdNext(page, url, start) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(url, async (route) => {
    await held;
    await route.continue();
  }, { times: 1 });
  const sent = page.waitForRequest(url);
  await start();
  const req = await sent;
  return async () => {
    release();
    const res = await req.response();
    expect(res.status()).toBe(200);
    await res.finished();
    // 多等幾個影格，讓（不該出現的）對話框有機會掛上畫面
    await page.evaluate(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r)); });
  };
}

async function openTab(page, key) {
  await page.goto('about:blank'); // 免得只有 hash 不同時變成同文件導覽
  await page.goto(`${P}#${key}`);
  await expect(tabs(page)).toHaveCount(6);
  await expect(page.locator(key === 'asn' ? '#app .asn-tab' : '#app .deny-allow-tab').first()).toBeVisible();
}
const switchTab = (page, key) => tabs(page).nth(TAB_KEYS.indexOf(key)).click();

// ---------- 名單 ----------

const listRow = (page, name) => activePane(page).locator('tr.ant-table-row').filter({
  has: page.locator('td').getByText(name, { exact: true }),
});
const listModal = (page) => page.locator('.ant-modal:visible').filter({ has: page.locator('#da-name') });
const batchModal = (page) => page.locator('.ant-modal:visible').filter({ has: page.locator('#ip-batch-text') });
const tags = (page) => listModal(page).locator('.ip-tag-text');

async function openAdd(page) {
  await action(activePane(page), 'da-add').click();
  await expect(listModal(page)).toBeVisible();
}

async function enterIp(page, text, key = 'Enter') {
  const input = listModal(page).locator('.ip-tag-input');
  await input.fill(text);
  await input.press(key);
  await expect(input).toHaveValue('');
}

async function submitList(page) {
  await action(listModal(page), 'da-submit').click();
}

const LIST_HEADS = ['denyAllowStr.name', 'denyAllowStr.ipCount', 'denyAllowStr.lastFetchAt', 'denyAllowStr.scope', 'commonStr.operation'];

test('deny allow tables and toolbar', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    routes.set('/bl-a.txt', { status: 200, body: '198.51.100.1\n198.51.100.2\n' });
    await addList({ name: 'e616-bl-a', type: 'deny', ip: '', sourceUrl: `${sourceUrl}/bl-a.txt`, fetchTime: '' });
    await addList({ name: 'e616-wl-a', type: 'allow', ip: '198.51.100.3' });

    await openTab(page, 'deny');
    for (const [key, name] of [['deny', 'e616-bl-a'], ['allow', 'e616-wl-a']]) {
      await switchTab(page, key);
      const pane = activePane(page);
      await expect(action(pane, 'da-add')).toHaveText(label('commonStr.add'));
      await expect(action(pane, 'da-del-many')).toHaveText(label('commonStr.delAll'));
      await expect(pane.getByText(msgs['denyAllowStr.globalNote'], { exact: true })).toBeVisible();
      await expect(pane.locator('thead th')).toHaveText(['', ...LIST_HEADS.map((k) => msgs[k])]);
      await expect(pane.locator('thead th').first().getByRole('checkbox', { name: msgs['remoteStr.selectAll'] })).toBeVisible();
      const row = listRow(page, name);
      await expect(row).toHaveCount(1);
      await expect(row.locator('td').nth(4)).toHaveText(msgs['denyAllowStr.globalScope']);
      await expect(action(row, 'da-edit')).toHaveText(label('commonStr.edit'));
      await expect(action(row, 'da-del')).toHaveText(label('commonStr.del'));
      await shot(page, `root-${key}`);
    }
    const white = listRow(page, 'e616-wl-a').locator('td');
    await expect(white.nth(2)).toHaveText('1');
    await expect(white.nth(3)).toHaveText(msgs['denyAllowStr.neverFetched']);
    await expect(listRow(page, 'e616-bl-a')).toHaveCount(0);
    await switchTab(page, 'deny');
    const black = listRow(page, 'e616-bl-a').locator('td');
    await expect(black.nth(2)).toHaveText('2');
    await expect(black.nth(3)).toHaveText(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
    await expect(listRow(page, 'e616-wl-a')).toHaveCount(0);

    // 兩份都沒有資料
    await page.route('**/adminPage/protectionCert/pageData*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, obj: { ...body.obj, blackList: [], whiteList: [] } } });
    });
    await openTab(page, 'deny');
    for (const key of ['deny', 'allow']) {
      await switchTab(page, key);
      await expect(activePane(page).locator('.ant-table-placeholder')).toHaveText(msgs['commonStr.noData']);
    }
  });
});

test('list dialog fields and edit prefill', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    routes.set('/bl-a.txt', { status: 200, body: '198.51.100.1\n198.51.100.2\n' });
    const url = `${sourceUrl}/bl-a.txt`;
    await addList({ name: 'e616-bl-a', type: 'deny', ip: '', sourceUrl: url, fetchTime: '03:00' });
    await openTab(page, 'deny');

    await openAdd(page);
    const modal = listModal(page);
    await expect(modal.locator('.ant-modal-title')).toHaveText(msgs['commonStr.add']);
    await expect(modal.locator('.da-label')).toHaveText(
      ['name', 'sourceUrl', 'fetchTime', 'ipTip'].map((k) => msgs[`denyAllowStr.${k}`]));
    const name = modal.getByLabel(msgs['denyAllowStr.name'], { exact: true });
    const source = modal.getByLabel(msgs['denyAllowStr.sourceUrl'], { exact: true });
    const time = modal.getByLabel(msgs['denyAllowStr.fetchTime'], { exact: true });
    await expect(name).toHaveValue('');
    await expect(source).toHaveAttribute('placeholder', msgs['denyAllowStr.sourceUrlTip']);
    await expect(time).toHaveAttribute('placeholder', msgs['denyAllowStr.fetchTimeTip']);
    await expect(modal.locator('.da-hint')).toHaveText(msgs['denyAllowStr.formatHint']);
    await expect(modal.locator('.ip-tag-search')).toHaveAttribute('placeholder', msgs['denyAllowStr.searchIp']);
    await expect(modal.locator('.ip-tag-stats')).toHaveText(`${msgs['denyAllowStr.totalIps']}: 0`);
    await expect(action(modal, 'ip-batch-import')).toHaveText(label('denyAllowStr.batchImport'));
    await expect(modal.locator('.ip-tag-input')).toHaveAttribute('placeholder', msgs['denyAllowStr.inputPlaceholder']);
    await expect(modal.locator('.ant-modal-footer button')).toHaveText([label('commonStr.submit'), label('commonStr.close')]);
    await action(modal, 'da-close').click();
    await expect(modal).toHaveCount(0);

    await action(listRow(page, 'e616-bl-a'), 'da-edit').click();
    await expect(modal.locator('.ant-modal-title')).toHaveText(msgs['commonStr.edit']);
    await expect(name).toHaveValue('e616-bl-a');
    await expect(source).toHaveValue(url);
    await expect(time).toHaveValue('03:00');
    await expect(tags(page)).toHaveText(['198.51.100.1', '198.51.100.2']);
    await shot(page, 'root-list-dialog');
  });
});

test('ip tag editor', async ({ browser }) => {
  await withPage(browser, async ({ context, page }) => {
    await openTab(page, 'deny');
    await openAdd(page);
    const modal = listModal(page);
    const stats = modal.locator('.ip-tag-stats');
    const total = (n) => `${msgs['denyAllowStr.totalIps']}: ${n}`;
    const invalidOne = `${msgs['denyAllowStr.invalidIps']}: 1`;

    await enterIp(page, '1.1.1.1');
    await expect(modal.locator('.ip-tag-valid .ip-tag-text')).toHaveText(['1.1.1.1']);
    await enterIp(page, '2.2.2.2,3.3.3.3;4.4.4.4');
    await expect(modal.locator('.ip-tag-valid .ip-tag-text')).toHaveText(['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4']);
    await expect(stats).toHaveText(total(4));

    await enterIp(page, '999.1.1.1', ',');
    await expect(modal.locator('.ip-tag-invalid .ip-tag-text')).toHaveText(['999.1.1.1']);
    await expect(stats).toHaveText(`${total(5)} ${invalidOne}`);

    // 合成的 paste 事件不會帶入文字，所以接著用 insertText 模擬瀏覽器的預設動作
    const input = modal.locator('.ip-tag-input');
    await input.focus();
    await page.evaluate((text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      document.execCommand('insertText', false, text);
    }, '5.5.5.5\n6.6.6.6');
    const seven = ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4', '999.1.1.1', '5.5.5.5', '6.6.6.6'];
    await expect(tags(page)).toHaveText(seven);
    await expect(input).toHaveValue('');

    await enterIp(page, '1.1.1.1');
    await expect(tags(page)).toHaveText(seven);
    await expect(stats).toHaveText(`${total(7)} ${invalidOne}`);

    const search = modal.locator('.ip-tag-search');
    await search.fill('2.2');
    await expect(tags(page)).toHaveText(['2.2.2.2']);
    await expect(stats).toHaveText(`${total(7)} ${invalidOne} ${fill('denyAllowStr.matchedCount', 1)}`);
    await modal.getByRole('button', { name: fill('denyAllowStr.removeIp', '2.2.2.2'), exact: true }).click();
    await expect(tags(page)).toHaveCount(0);
    await search.fill('');
    const six = seven.filter((ip) => ip !== '2.2.2.2');
    await expect(tags(page)).toHaveText(six);

    // 真的剪貼簿與 Ctrl+V
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL });
    await page.evaluate((text) => navigator.clipboard.writeText(text), '7.7.7.7\n8.8.8.8');
    await input.focus();
    await page.keyboard.press('ControlOrMeta+V');
    await expect(tags(page)).toHaveText([...six, '7.7.7.7', '8.8.8.8']);
  });
});

test('batch import text and file', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await openTab(page, 'deny');
    await openAdd(page);
    await enterIp(page, '1.1.1.1');
    const modal = batchModal(page);
    const open = async () => {
      await action(listModal(page), 'ip-batch-import').click();
      await expect(modal).toBeVisible();
    };

    await open();
    await expect(modal.locator('.ant-modal-title')).toHaveText(msgs['denyAllowStr.batchImport']);
    const text = modal.locator('#ip-batch-text');
    await expect(text).toHaveAttribute('placeholder', msgs['denyAllowStr.batchPlaceholder']);
    await expect(modal.locator('input[type="file"]')).toHaveAttribute('accept', '.txt,.csv');
    await expect(modal.locator('.ip-batch-note')).toHaveText(`${msgs['denyAllowStr.importFile']} (.txt / .csv)`);
    await text.fill('7.7.7.7\n8.8.8.8, 1.1.1.1');
    await action(modal, 'ip-batch-submit').click();
    await expect(toast(page, fill('denyAllowStr.importedCount', 2))).toBeVisible();
    await expect(modal).toHaveCount(0);
    await expect(tags(page)).toHaveText(['1.1.1.1', '7.7.7.7', '8.8.8.8']);

    await open();
    await expect(text).toHaveValue('');
    await text.fill('6.6.6.6');
    await modal.locator('input[type="file"]').setInputFiles({ name: 'e616.txt', mimeType: 'text/plain', buffer: Buffer.from('9.9.9.9\n') });
    await expect(modal.getByText('e616.txt', { exact: true })).toBeVisible();
    await action(modal, 'ip-batch-submit').click();
    await expect(modal).toHaveCount(0);
    await expect(tags(page)).toHaveText(['1.1.1.1', '7.7.7.7', '8.8.8.8', '9.9.9.9']);
  });
});

test('submit check order', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const posts = track(page, '/adminPage/denyAllow/addOver');
    let reply = async (route) => {
      await delay(1000);
      return route.fulfill({ json: { success: false, msg: 'X<b>1</b>' } });
    };
    await page.route('**/adminPage/denyAllow/addOver', (route) => reply(route));
    await openTab(page, 'deny');
    await openAdd(page);
    const modal = listModal(page);
    const submit = action(modal, 'da-submit');

    await submit.click();
    await expect(toast(page, msgs['serverStr.noFill'])).toBeVisible();
    await modal.locator('#da-name').fill('e616-order');
    await submit.click();
    await expect(toast(page, msgs['denyAllowStr.emptyList'])).toBeVisible();
    expect(posts).toHaveLength(0);

    // 有無效 IP：先確認
    await enterIp(page, '999.1.1.1');
    await submit.click();
    const box = confirmBox(page);
    await expect(box.locator('.ant-modal-confirm-content')).toHaveText(fill('denyAllowStr.invalidWarn', 1));
    await expect(okButton(box)).toHaveText(label('commonStr.submit'));
    await expect(cancelButton(box)).toHaveText(label('commonStr.close'));
    await cancelButton(box).click();
    await expect(box).toHaveCount(0);
    expect(posts).toHaveLength(0);
    await submit.click();
    await okButton(box).click();
    await expect(submit).toBeDisabled();
    await expect(toast(page, 'X<b>1</b>')).toBeVisible();
    await expect(page.locator('.ant-message b')).toHaveCount(0);
    expect(posts).toHaveLength(1);
    expect(payload(posts[0])).toEqual({ id: '', type: 'deny', ip: '999.1.1.1', name: 'e616-order', sourceUrl: '', fetchTime: '' });
    await expect(submit).toBeEnabled();
    await expect(box).toHaveCount(0);

    // 沒有無效 IP：連按兩次只送一次，送出中停用
    await modal.getByRole('button', { name: fill('denyAllowStr.removeIp', '999.1.1.1'), exact: true }).click();
    await enterIp(page, '198.51.100.9');
    await clickTwice(submit);
    await expect(submit).toBeDisabled();
    await expect(submit).toBeEnabled();
    expect(posts).toHaveLength(2);
    await expect(modal).toBeVisible();

    reply = (route) => route.fulfill({ status: 500 });
    await submit.click();
    await expect(toast(page, msgs['commonStr.errorInfo'])).toBeVisible();
    await expect(modal).toBeVisible();
    expect(posts).toHaveLength(3);
  });
  expect(await findList('e616-order')).toBeUndefined();
});

test('type conflict keeps dialog', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    // 別的 spec 可能留著含 10.0.0.1 的黑名單，API 會擋：先建別的 IP，再直接改資料庫
    const { id } = await addList({ name: 'e616-white-conflict', type: 'allow', ip: '198.51.100.10' });
    const db = new DatabaseSync(TEST_DATA_DIR + '/sqlite.db');
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      expect(db.prepare('UPDATE deny_allow SET ip = ? WHERE id = ?').run('10.0.0.1', id).changes).toBe(1);
    } finally {
      db.close();
    }
    expect((await detail(root, id)).obj.ip).toBe('10.0.0.1');
    await openTab(page, 'deny');
    await openAdd(page);
    await listModal(page).locator('#da-name').fill('e616-black-conflict');
    await enterIp(page, '10.0.0.1');
    await submitList(page);
    await expect(toast(page, msgs['denyAllowStr.typeConflict'].replace('{ips}', '10.0.0.1'))).toBeVisible();
    await expect(action(listModal(page), 'da-submit')).toBeEnabled();
    await expect(listModal(page)).toBeVisible();
    await expect(tags(page)).toHaveText(['10.0.0.1']);
    expect(await findList('e616-black-conflict')).toBeUndefined();
  });
});

test('delete and batch delete', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const ids = {};
    for (const [i, name] of ['bl-a', 'bl-b', 'bl-c', 'bl-d', 'bl-e', 'bl-f', 'bl-g', 'bl-h'].entries()) {
      ids[name] = (await addList({ name: `e616-${name}`, type: 'deny', ip: `198.51.100.${110 + i}` })).id;
    }
    const row = (name) => listRow(page, `e616-${name}`);
    const dels = track(page, '/adminPage/denyAllow/del');
    await openTab(page, 'deny');
    const box = confirmBox(page);

    // 單筆
    await action(row('bl-a'), 'da-del').click();
    await expect(box.locator('.ant-modal-confirm-content')).toHaveText(msgs['commonStr.confirmDel']);
    await okButton(box).click();
    await expect(row('bl-a')).toHaveCount(0);
    await expect(box).toHaveCount(0);
    await expect(page).toHaveURL(/#deny$/);
    await expect(page.locator('#app .ant-tabs-tab-active')).toHaveText(msgs['denyAllowStr.blackTab']);
    expect(dels.map(payload)).toEqual([{ id: ids['bl-a'] }]);

    // 沒有勾選：黑、白名單都只提示
    for (const key of ['allow', 'deny']) {
      await switchTab(page, key);
      await expect(page.locator('.ant-message-notice')).toHaveCount(0);
      await action(activePane(page), 'da-del-many').click();
      await expect(toast(page, msgs['commonStr.unselected'])).toBeVisible();
      await expect(box).toHaveCount(0);
    }

    // 批量
    for (const name of ['bl-b', 'bl-c']) await row(name).getByRole('checkbox').check();
    await action(activePane(page), 'da-del-many').click();
    await okButton(box).click();
    for (const name of ['bl-b', 'bl-c']) await expect(row(name)).toHaveCount(0);
    await expect(box).toHaveCount(0);
    expect(dels).toHaveLength(2);
    expect(payload(dels[1])).toEqual({ id: `${ids['bl-b']},${ids['bl-c']}` });

    // 疊出兩個確認框，兩個都確認：只送一次
    await clickTwice(action(row('bl-d'), 'da-del'));
    await expect(box).toHaveCount(2);
    await okButton(box.last()).click();
    await expect(box).toHaveCount(1);
    await okButton(box).click();
    await expect(box).toHaveCount(0);
    await expect(row('bl-d')).toHaveCount(0);
    expect(dels).toHaveLength(3);
    expect(payload(dels[2])).toEqual({ id: ids['bl-d'] });

    // 疊出兩個，取消其中一個：另一個仍可用
    await clickTwice(action(row('bl-e'), 'da-del'));
    await expect(box).toHaveCount(2);
    await cancelButton(box.last()).click();
    await expect(box).toHaveCount(1);
    expect(dels).toHaveLength(3);
    await okButton(box).click();
    await expect(row('bl-e')).toHaveCount(0);
    await expect(box).toHaveCount(0);
    expect(dels).toHaveLength(4);

    const detailUrl = '**/adminPage/denyAllow/detail*';
    const edit = (name) => action(row(name), 'da-edit').click();
    const noDialogOverConfirm = async (openConfirm, release) => {
      await openConfirm();
      await expect(box).toHaveCount(1);
      await release();
      await expect(listModal(page)).toHaveCount(0);
      await expect(box).toHaveCount(1);
    };

    // 明細還沒到就按刪除：明細到了也不開窗，滑鼠點得到確認鈕
    await noDialogOverConfirm(() => action(row('bl-f'), 'da-del').click(), await holdNext(page, detailUrl, () => edit('bl-f')));
    await okButton(box).click();
    await expect(row('bl-f')).toHaveCount(0);
    await expect(box).toHaveCount(0);
    await expect(listModal(page)).toHaveCount(0);
    expect(dels).toHaveLength(5);
    expect(payload(dels[4])).toEqual({ id: ids['bl-f'] });

    // 取消刪除後重新點編輯：同一列、別列都正常開窗
    await noDialogOverConfirm(() => action(row('bl-g'), 'da-del').click(), await holdNext(page, detailUrl, () => edit('bl-g')));
    await cancelButton(box).click();
    await expect(box).toHaveCount(0);
    await expect(listModal(page)).toHaveCount(0);
    for (const [name, ip] of [['bl-g', '198.51.100.116'], ['bl-h', '198.51.100.117']]) {
      await edit(name);
      await expect(listModal(page).locator('#da-name')).toHaveValue(`e616-${name}`);
      await expect(tags(page)).toHaveText([ip]);
      await action(listModal(page), 'da-close').click();
      await expect(listModal(page)).toHaveCount(0);
    }
    expect(dels).toHaveLength(5);

    // 批次刪除同樣情境
    await row('bl-g').getByRole('checkbox').check();
    await noDialogOverConfirm(
      () => action(activePane(page), 'da-del-many').click(), await holdNext(page, detailUrl, () => edit('bl-g')));
    await okButton(box).click();
    await expect(row('bl-g')).toHaveCount(0);
    await expect(box).toHaveCount(0);
    await expect(listModal(page)).toHaveCount(0);
    expect(dels).toHaveLength(6);
    expect(payload(dels[5])).toEqual({ id: ids['bl-g'] });

    // 沒有勾選就按批次刪除：只提示，進行中的編輯照常開窗
    const release = await holdNext(page, detailUrl, () => edit('bl-h'));
    await action(activePane(page), 'da-del-many').click();
    await expect(toast(page, msgs['commonStr.unselected'])).toBeVisible();
    await expect(box).toHaveCount(0);
    await release();
    await expect(listModal(page).locator('#da-name')).toHaveValue('e616-bl-h');

    // 對話框開著該筆時刪除成功：對話框關閉。列被遮罩蓋住，滑鼠點不到，所以直接觸發列上的刪除鈕
    await action(row('bl-h'), 'da-del').evaluate((el) => el.click());
    await expect(box).toHaveCount(1);
    await okButton(box).click();
    await expect(listModal(page)).toHaveCount(0);
    await expect(row('bl-h')).toHaveCount(0);
    expect(dels).toHaveLength(7);
    expect(payload(dels[6])).toEqual({ id: ids['bl-h'] });
  });
});

test('fetch time padding', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const posts = track(page, '/adminPage/denyAllow/addOver');
    await openTab(page, 'deny');
    await openAdd(page);
    const modal = listModal(page);
    await modal.locator('#da-name').fill('e616-time');
    await enterIp(page, '198.51.100.30');
    const time = modal.locator('#da-fetch-time');
    await time.fill('25:00');
    await submitList(page);
    await expect(modal.locator('.da-fetch-time-error')).toHaveText(msgs['denyAllowStr.fetchTimeTip']);
    await expect(modal).toBeVisible();
    expect(posts).toHaveLength(0);

    await time.fill('3:00');
    await expect(modal.locator('.da-fetch-time-error')).toHaveCount(0);
    await submitList(page);
    await expect(modal).toHaveCount(0);
    await expect(listRow(page, 'e616-time')).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(payload(posts[0]).fetchTime).toBe('03:00');
    const { id } = await findList('e616-time');
    expect((await detail(root, id)).obj.fetchTime).toBe('03:00');

    await action(listRow(page, 'e616-time'), 'da-edit').click();
    await expect(time).toHaveValue('03:00');
    await time.fill('');
    await submitList(page);
    await expect(modal).toHaveCount(0);
    expect(posts).toHaveLength(2);
    expect(payload(posts[1])).toMatchObject({ id, fetchTime: '' });
  });
});

test('pending input submitted', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const posts = track(page, '/adminPage/denyAllow/addOver');
    await openTab(page, 'deny');
    await openAdd(page);
    await listModal(page).locator('#da-name').fill('e616-pending');
    await listModal(page).locator('.ip-tag-input').fill('1.2.3.4');
    await submitList(page);
    await expect(listModal(page)).toHaveCount(0);
    expect(posts).toHaveLength(1);
    expect(payload(posts[0]).ip).toBe('1.2.3.4');
    expect((await detail(root, (await findList('e616-pending')).id)).obj.ip).toBe('1.2.3.4');
  });
});

// ---------- ASN ----------

const asnTab = (page) => page.locator('#app .asn-tab');
const radio = (page, profile) => asnTab(page).getByRole('radio', {
  name: msgs[`asnStr.profile${profile[0].toUpperCase()}${profile.slice(1)}`], exact: true,
});
const banner = (page, key) => asnTab(page).locator('.ant-alert').getByText(msgs[key], { exact: true });
const intentRow = (page, asn, status) => page.locator('#app .asn-intents tr.ant-table-row').filter({
  has: page.locator('td:nth-child(1)').getByText(asn, { exact: true }),
}).filter({ has: page.locator('td:nth-child(2)').getByText(status, { exact: true }) });
const asnModal = (page, key) => page.locator('.ant-modal:visible').filter({
  has: page.locator('.ant-modal-title').getByText(msgs[key], { exact: true }),
});
const json = (obj) => ({ json: { success: true, obj } });

/** 攔截檔位的讀取與切換：state 就是假伺服器的狀態；回傳收到的 setProfile 請求 */
async function fakeProfile(page, state) {
  const posts = [];
  await page.route('**/adminPage/asn/profile*', (route) => route.fulfill(json({ ...state })));
  await page.route('**/adminPage/asn/setProfile', (route) => {
    posts.push(route.request());
    state.profile = payload(route.request()).profile;
    return route.fulfill({ json: { success: true } });
  });
  return posts;
}

/** 攔截名錄：依 curr 每頁 10 筆；回傳收到的查詢參數 */
async function fakeCatalog(page, count) {
  const queries = [];
  const all = Array.from({ length: count }, (_, i) => ({
    asn: String(64601 + i), handle: `E616-${i + 1}`, description: `e616 org ${i + 1}`, countryCode: 'TW', category: 'hosting',
  }));
  await page.route('**/adminPage/asn/catalog*', (route) => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    queries.push(query);
    const curr = Number(query.curr);
    return route.fulfill(json({ records: all.slice((curr - 1) * 10, curr * 10), count, curr, limit: 10 }));
  });
  return queries;
}

test('asn banners and profile', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await setProfile('light');
    const posts = track(page, '/adminPage/asn/setProfile');
    await openTab(page, 'asn');
    await expect(banner(page, 'asnStr.phase1Banner')).toBeVisible();
    await expect(banner(page, 'asnStr.crowdsecRequired')).toBeVisible();
    await expect(banner(page, 'asnStr.bulkPushWarn')).toHaveCount(0);
    await expect(asnTab(page).locator('.asn-profile .ant-radio-wrapper')).toHaveText(
      ['asnStr.profileLight', 'asnStr.profileManual', 'asnStr.profileStrict'].map((k) => msgs[k]));
    await expect(radio(page, 'light')).toBeChecked();
    const tip = asnTab(page).locator('.asn-profile-tip');
    await expect(tip).toHaveText(msgs['asnStr.profileLightTip']);

    await radio(page, 'manual').check();
    await expect(banner(page, 'asnStr.bulkPushWarn')).toBeVisible();
    await expect(tip).toHaveText(msgs['asnStr.profileManualTip']);
    await expect(radio(page, 'manual')).toBeChecked();
    await expect(page.locator('.ant-modal:visible')).toHaveCount(0);
    expect(posts.map(payload)).toEqual([{ profile: 'manual' }]);
    expect((await asnRead(root, 'profile')).profile).toBe('manual');
    await shot(page, 'root-asn');
  });
});

test('switch to light confirm', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const state = { profile: 'manual', crowdsecConfigured: true };
    const posts = await fakeProfile(page, state);
    await openTab(page, 'asn');
    const modal = asnModal(page, 'asnStr.switchLightTitle');
    const buttons = modal.locator('.ant-modal-footer button');

    await radio(page, 'light').click();
    await expect(modal.locator('.ant-modal-body')).toHaveText(msgs['asnStr.switchLightMsg']);
    await expect(buttons).toHaveText(['asnStr.switchLightKeep', 'asnStr.switchLightRevoke', 'commonStr.close'].map(label));
    await buttons.nth(2).click();
    await expect(modal).toHaveCount(0);
    await expect(radio(page, 'manual')).toBeChecked();
    await expect(radio(page, 'light')).not.toBeChecked();
    expect(posts).toHaveLength(0);

    await radio(page, 'light').click();
    await buttons.nth(1).click();
    await expect(modal).toHaveCount(0);
    await expect(asnTab(page).locator('.asn-profile-tip')).toHaveText(msgs['asnStr.profileLightTip']);
    await expect(radio(page, 'light')).toBeChecked();
    expect(posts.map(payload)).toEqual([{ profile: 'light', revokeMode: 'revoke' }]);

    // 沒有 CrowdSec：只能保留或關閉
    Object.assign(state, { profile: 'manual', crowdsecConfigured: false });
    await openTab(page, 'asn');
    await radio(page, 'light').click();
    await expect(buttons).toHaveText(['asnStr.switchLightKeep', 'commonStr.close'].map(label));
    await buttons.nth(0).click();
    await expect(radio(page, 'light')).toBeChecked();
    await expect.poll(() => posts.length).toBe(2);
    expect(payload(posts[1])).toEqual({ profile: 'light', revokeMode: 'keep' });
  });
});

test('catalog sync progress', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const queries = await fakeCatalog(page, 1);
    const lastSyncAt = Date.UTC(2026, 11, 18, 4, 5);
    const never = { syncing: false, processed: 0, total: 0, lastSyncAt: null, lastSyncError: '' };
    let replies = [never, { ...never, syncing: true, processed: 5 }, { ...never, total: 25, lastSyncAt }];
    const calls = [];
    await page.route('**/adminPage/asn/syncStatus', (route) => {
      calls.push({ method: route.request().method(), at: Date.now() });
      return route.fulfill(json(replies.length > 1 ? replies.shift() : replies[0]));
    });
    await page.route('**/adminPage/asn/syncMeta', (route) => route.fulfill({ json: { success: true } }));
    const started = track(page, '/adminPage/asn/syncMeta');
    await openTab(page, 'asn');
    const status = asnTab(page).getByRole('status');
    const sync = action(asnTab(page), 'asn-sync');
    await expect(sync).toHaveText(label('asnStr.syncMeta'));
    await expect(status).toHaveText(msgs['asnStr.neverSynced']);
    await expect(sync).toBeEnabled();
    expect(calls).toHaveLength(1);
    expect(queries).toHaveLength(1);

    await sync.click();
    await expect(toast(page, msgs['asnStr.syncStarted'])).toBeVisible();
    await expect(status).toHaveText(fill('asnStr.syncing', 5));
    await expect(sync).toBeDisabled();
    await expect(status).toHaveText(fill('asnStr.lastSync', localTime(lastSyncAt), 25));
    await expect(toast(page, msgs['asnStr.syncDone'])).toBeVisible();
    await expect(sync).toBeEnabled();
    await expect.poll(() => queries.length).toBe(2);
    expect(started).toHaveLength(1);
    expect(calls.map((c) => c.method)).toEqual(['POST', 'POST', 'POST']);
    const gap = calls[2].at - calls[1].at;
    expect(gap).toBeGreaterThanOrEqual(1900);
    expect(gap).toBeLessThan(4000);
    await page.waitForTimeout(5000); // 證明結束後不再輪詢
    expect(calls).toHaveLength(3);

    replies = [{ ...never, lastSyncError: '<b>x</b>' }];
    await openTab(page, 'asn');
    await expect(status).toHaveText(fill('asnStr.syncFailed', '<b>x</b>'));
    await expect(page.locator('#app b')).toHaveCount(0);
  });
});

test('catalog search and paging', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const queries = await fakeCatalog(page, 25);
    await openTab(page, 'asn');
    const catalog = asnTab(page).locator('.asn-catalog');
    const rows = catalog.locator('tr.ant-table-row');
    const info = catalog.locator('.asn-page-info');
    const prev = action(catalog, 'asn-prev');
    const next = action(catalog, 'asn-next');
    await expect(catalog.locator('thead th')).toHaveText(
      ['asnStr.asn', 'asnStr.handle', 'asnStr.description', 'asnStr.country', 'asnStr.category', 'commonStr.operation'].map((k) => msgs[k]));
    await expect(rows).toHaveCount(10);
    await expect(info).toHaveText(fill('asnStr.pageInfo', 1, 3, 25));
    await expect(prev).toHaveText(label('asnStr.prevPage'));
    await expect(next).toHaveText(label('asnStr.nextPage'));
    await expect(prev).toBeDisabled();

    await next.click();
    await expect(info).toHaveText(fill('asnStr.pageInfo', 2, 3, 25));
    await expect(rows.first().locator('td').first()).toHaveText('64611');
    await expect(prev).toBeEnabled();
    expect(queries.at(-1)).toMatchObject({ curr: '2', limit: '10' });

    await catalog.locator('input.asn-country').fill('tw');
    await catalog.locator('input.asn-country').press('Enter');
    await expect(info).toHaveText(fill('asnStr.pageInfo', 1, 3, 25));
    expect(queries).toHaveLength(3);
    expect(queries[2]).toEqual({ curr: '1', limit: '10', q: '', category: '', countryCode: 'TW' });

    await catalog.locator('.asn-category').click();
    const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option');
    await expect(options).toHaveText(
      [msgs['asnStr.allCategories'], 'hosting', 'isp', 'business', 'education_research', 'government_admin']);
    await options.nth(2).click();
    await catalog.locator('input.asn-keyword').fill('e616');
    await action(catalog, 'asn-search').click();
    await expect.poll(() => queries.length).toBe(4);
    expect(queries[3]).toEqual({ curr: '1', limit: '10', q: 'e616', category: 'isp', countryCode: 'TW' });
  });
});

test('block intents', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await setProfile('light');
    await fakeCatalog(page, 2);
    const adds = track(page, '/adminPage/asn/addIntent');
    await openTab(page, 'asn');
    const rowAdd = action(asnTab(page), 'asn-add-row');
    const add = action(asnTab(page), 'asn-add-intent');
    await expect(rowAdd).toHaveText([label('asnStr.addIntent'), label('asnStr.addIntent')]);
    await expect(add).toHaveText(label('asnStr.addIntent'));
    for (const button of [rowAdd.nth(0), rowAdd.nth(1), add]) await expect(button).toBeDisabled();

    await radio(page, 'manual').check();
    for (const button of [rowAdd.nth(0), rowAdd.nth(1), add]) await expect(button).toBeEnabled();
    await expect(asnTab(page).locator('input.asn-duration')).toHaveValue('24h');
    await add.click();
    const modal = asnModal(page, 'asnStr.addIntent');
    await modal.getByRole('textbox').fill('AS1');
    await modal.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(toast(page, msgs['asnStr.invalidAsn'])).toBeVisible();
    expect(adds).toHaveLength(0);
    await modal.getByRole('textbox').fill('13335');
    await modal.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(modal).toHaveCount(0);
    const row = intentRow(page, '13335', 'pending');
    await expect(row).toHaveCount(1);
    await expect(row.locator('td').nth(2)).toHaveText('24h');
    await expect(row.locator('td').nth(3)).toHaveText('--');
    expect(adds.map(payload)).toEqual([{ asn: '13335', duration: '24h', note: '' }]);

    // 名錄列上的按鈕
    await rowAdd.nth(0).click();
    await expect(intentRow(page, '64601', 'pending')).toHaveCount(1);
    expect(payload(adds[1])).toEqual({ asn: '64601', duration: '24h', note: '' });

    // 沒設定 CrowdSec：推送停用，從沒推送過的仍可撤銷
    await expect(action(row, 'asn-push')).toHaveText(label('asnStr.push'));
    await expect(action(row, 'asn-push')).toBeDisabled();
    await expect(action(row, 'asn-revoke')).toBeEnabled();

    // 已設定 CrowdSec：推送（攔截）與撤銷
    const { id } = (await intentsOf('13335')).find((r) => r.status === 'pending');
    await fakeProfile(page, { profile: 'manual', crowdsecConfigured: true });
    const pushes = track(page, '/adminPage/asn/pushIntent');
    const revokes = track(page, '/adminPage/asn/revokeIntent');
    await page.route('**/adminPage/asn/pushIntent', async (route) => {
      await delay(1000);
      await route.fulfill({ json: { success: true } });
    });
    await openTab(page, 'asn');
    await expect(banner(page, 'asnStr.crowdsecRequired')).toHaveCount(0);
    await action(row, 'asn-push').click();
    await expect(action(row, 'asn-push')).toBeDisabled();
    await expect(action(row, 'asn-revoke')).toBeDisabled();
    await expect(toast(page, msgs['commonStr.success'])).toBeVisible();
    await expect(action(row, 'asn-push')).toBeEnabled();
    expect(pushes.map(payload)).toEqual([{ id }]);

    await action(row, 'asn-revoke').click();
    await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(msgs['commonStr.confirmDel']);
    expect(revokes).toHaveLength(0);
    await okButton(confirmBox(page)).click();
    await expect(row).toHaveCount(0);
    expect(revokes.map(payload)).toEqual([{ id }]);
  });
});

test('revoke never pushed intent without crowdsec', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    // 第一段：五種狀態的按鈕
    const intent = (id, asn, status, lastPushAt) => ({ id, asn, status, duration: '24h', lastPushAt, lastError: null });
    await fakeProfile(page, { profile: 'manual', crowdsecConfigured: false });
    await page.route('**/adminPage/asn/intents*', (route) => route.fulfill(json([
      intent('e616-i1', '64701', 'candidate', null),
      intent('e616-i2', '64702', 'pending', null),
      intent('e616-i3', '64703', 'pending', 1766000000000),
      intent('e616-i4', '64704', 'active', 1766000000000),
      intent('e616-i5', '64705', 'failed', 1766000000000),
    ])));
    await page.route('**/adminPage/asn/revokeIntent', (route) => route.fulfill({ json: { success: true } }));
    const revokes = track(page, '/adminPage/asn/revokeIntent');
    await openTab(page, 'asn');
    const rows = asnTab(page).locator('.asn-intents tr.ant-table-row');
    await expect(rows).toHaveCount(5);
    for (const [i, revocable] of [true, true, false, false, false].entries()) {
      await expect(action(rows.nth(i), 'asn-push')).toBeDisabled();
      await expect(action(rows.nth(i), 'asn-revoke'), `row ${i}`).toBeEnabled({ enabled: revocable });
    }
    await action(rows.nth(1), 'asn-revoke').click();
    await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(msgs['commonStr.confirmDel']);
    expect(revokes).toHaveLength(0);
    await okButton(confirmBox(page)).click();
    await expect(toast(page, msgs['commonStr.success'])).toBeVisible();
    expect(revokes.map(payload)).toEqual([{ id: 'e616-i2' }]);

    // 第二段：真後端
    await page.unrouteAll({ behavior: 'wait' });
    await setProfile('manual');
    expect((await asnRead(root, 'profile')).crowdsecConfigured).toBe(false);
    await openTab(page, 'asn');
    const add = async () => {
      await action(asnTab(page), 'asn-add-intent').click();
      const modal = asnModal(page, 'asnStr.addIntent');
      await modal.getByRole('textbox').fill('13335');
      await modal.locator('.ant-modal-footer .ant-btn-primary').click();
      await expect(modal).toHaveCount(0);
    };
    const pending = intentRow(page, '13335', 'pending');
    const revoked = intentRow(page, '13335', 'revoked');
    await expect(asnTab(page).locator('.asn-intents .ant-spin-spinning')).toHaveCount(0);
    const before = (await intentsOf('13335')).filter((r) => r.status === 'revoked').length;
    await add();
    await expect(pending).toHaveCount(1);
    await expect(revoked).toHaveCount(before);
    const { id } = (await intentsOf('13335')).find((r) => r.status === 'pending');
    await action(pending, 'asn-revoke').click();
    await okButton(confirmBox(page)).click();
    await expect(pending).toHaveCount(0);
    await expect(revoked).toHaveCount(before + 1);
    expect((await intentsOf('13335')).find((r) => r.id === id).status).toBe('revoked');
    await add();
    await expect(pending).toHaveCount(1);
    await expect(revoked).toHaveCount(before + 1);
  });
});

test('suggest candidates', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const state = { profile: 'manual', crowdsecConfigured: false };
    await fakeProfile(page, state);
    await page.route('**/adminPage/asn/suggestCandidates', (route) =>
      route.fulfill(json({ added: 3, scanned: 60, capped: true, max: 50 })));
    const posts = track(page, '/adminPage/asn/suggestCandidates');
    const button = action(page.locator('#app'), 'asn-suggest');
    await openTab(page, 'asn');
    await expect(radio(page, 'manual')).toBeChecked();
    await expect(button).toHaveCount(0);

    state.profile = 'strict';
    await openTab(page, 'asn');
    await expect(button).toHaveText(label('asnStr.suggestHosting'));
    await button.click();
    await expect(confirmBox(page).locator('.ant-modal-confirm-content')).toHaveText(msgs['asnStr.suggestConfirm']);
    expect(posts).toHaveLength(0);
    await okButton(confirmBox(page)).click();
    await expect(page.locator('.ant-message-notice')).toHaveText(`${fill('asnStr.suggestAdded', 3)} ${msgs['asnStr.suggestCapped']}`);
    expect(posts.map(payload)).toEqual([{ category: 'hosting' }]);
  });
});

test('asn sources links', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const { asnSourceUrls } = (await (await root.get('/adminPage/protectionCert/pageData')).json()).obj;
    await openTab(page, 'asn');
    const box = asnTab(page).locator('.asn-sources');
    await expect(box.locator('strong')).toHaveText(`${msgs['asnStr.sources']}:`);
    const links = box.getByRole('link');
    await expect(links).toHaveText(['Lens', 'Meta', 'Blocks', 'Tools'].map((k) => msgs[`asnStr.source${k}`]));
    for (const [i, key] of ['lens', 'meta', 'blocks', 'tools'].entries()) {
      expect(asnSourceUrls[key]).toMatch(/^https:\/\//);
      await expect(links.nth(i)).toHaveAttribute('href', asnSourceUrls[key]);
      await expect(links.nth(i)).toHaveAttribute('target', '_blank');
      await expect(links.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });
});

const legacyBox = (page) => asnTab(page).locator('.asn-legacy details');
const ruleRow = (page, orgName) => legacyBox(page).locator('tr.ant-table-row').filter({
  has: page.locator('td').getByText(orgName, { exact: true }),
});

test('legacy asn rules section', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await page.route('**/adminPage/asn/list*', (route) => route.fulfill(json([])));
    const listed = page.waitForResponse('**/adminPage/asn/list*');
    await openTab(page, 'asn');
    await listed;
    await expect(asnTab(page).locator('.asn-sources')).toBeVisible();
    await expect(legacyBox(page)).toHaveCount(0);
    await expect(asnTab(page)).not.toContainText(msgs['asnStr.legacyTitle']);
    await page.unroute('**/adminPage/asn/list*');

    const rule = await addRule('64541', 'e616-rule-vue');
    await openTab(page, 'asn');
    const box = legacyBox(page);
    await expect(box.locator('summary')).toHaveText(msgs['asnStr.legacyTitle']);
    await expect(action(box, 'asn-rule-add')).toBeHidden();
    await box.locator('summary').click();
    await expect(action(box, 'asn-rule-add')).toHaveText(label('commonStr.add'));
    await expect(action(box, 'asn-rule-del-many')).toHaveText(label('commonStr.delAll'));
    await expect(box.locator('thead th')).toHaveText(
      ['', ...['asnStr.asn', 'asnStr.orgName', 'asnStr.enable', 'commonStr.operation'].map((k) => msgs[k])]);
    await expect(box.locator('thead th').first().getByRole('checkbox', { name: msgs['remoteStr.selectAll'] })).toBeVisible();

    const saves = track(page, '/adminPage/asn/addOver');
    const row = ruleRow(page, 'e616-rule-vue');
    await action(row, 'asn-rule-edit').click();
    const modal = asnModal(page, 'asnStr.editTitle');
    await expect(modal.locator('#asn-rule-asn')).toHaveValue('64541');
    await expect(modal.locator('#asn-rule-org')).toHaveValue('e616-rule-vue');
    await modal.locator('#asn-rule-asn').fill('x');
    await action(modal, 'asn-rule-submit').click();
    await expect(toast(page, msgs['asnStr.invalidAsn'])).toBeVisible();
    expect(saves).toHaveLength(0);
    await action(modal, 'asn-rule-close').click();
    await expect(modal).toHaveCount(0);

    const toggles = track(page, '/adminPage/asn/setEnable');
    const enable = row.getByRole('switch');
    await expect(enable).toBeChecked();
    await enable.click();
    await expect(enable).not.toBeChecked();
    await expect.poll(async () => (await findRule('e616-rule-vue')).enable).toBe(false);
    expect(toggles.map(payload)).toEqual([{ id: rule.id, enable: 'false' }]);

    await action(box, 'asn-rule-del-many').click();
    await expect(toast(page, msgs['commonStr.unselected'])).toBeVisible();
    await expect(confirmBox(page)).toHaveCount(0);

    // 重讀還沒到就按刪除（單筆、批次）：到了也不開窗，滑鼠點得到確認鈕
    const listUrl = '**/adminPage/asn/list*';
    const other = await addRule('64543', 'e616-rule-other');
    await openTab(page, 'asn');
    await box.locator('summary').click();
    const otherRow = ruleRow(page, 'e616-rule-other');
    const confirm = confirmBox(page);
    const dels = track(page, '/adminPage/asn/del');
    const noDialogOverConfirm = async (target, openConfirm) => {
      const release = await holdNext(page, listUrl, () => action(target, 'asn-rule-edit').click());
      await openConfirm();
      await expect(confirm).toHaveCount(1);
      await release();
      await expect(modal).toHaveCount(0);
      await expect(confirm).toHaveCount(1);
    };
    await noDialogOverConfirm(row, () => action(row, 'asn-rule-del').click());
    await cancelButton(confirm).click();
    await expect(confirm).toHaveCount(0);
    await expect(modal).toHaveCount(0);
    for (const [target, asn, org] of [[row, '64541', 'e616-rule-vue'], [otherRow, '64543', 'e616-rule-other']]) {
      await action(target, 'asn-rule-edit').click();
      await expect(modal.locator('#asn-rule-asn')).toHaveValue(asn);
      await expect(modal.locator('#asn-rule-org')).toHaveValue(org);
      await action(modal, 'asn-rule-close').click();
      await expect(modal).toHaveCount(0);
    }
    expect(dels).toHaveLength(0);
    await noDialogOverConfirm(row, () => action(row, 'asn-rule-del').click());
    await okButton(confirm).click();
    await expect(row).toHaveCount(0);
    await expect(confirm).toHaveCount(0);

    // 沒有勾選就按批次刪除：只提示，進行中的編輯照常開窗
    const release = await holdNext(page, listUrl, () => action(otherRow, 'asn-rule-edit').click());
    await action(box, 'asn-rule-del-many').click();
    await expect(toast(page, msgs['commonStr.unselected'])).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await release();
    await expect(modal.locator('#asn-rule-asn')).toHaveValue('64543');
    await action(modal, 'asn-rule-close').click();
    await expect(modal).toHaveCount(0);

    await otherRow.getByRole('checkbox').check();
    await noDialogOverConfirm(otherRow, () => action(box, 'asn-rule-del-many').click());
    await okButton(confirm).click();
    await expect(otherRow).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    expect(dels.map(payload)).toEqual([{ id: rule.id }, { id: other.id }]);
  });
});

test('asn legacy switch failure reverts', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await addRule('64542', 'e616-rule-fail');
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/adminPage/asn/setEnable', async (route) => {
      await held;
      await route.fulfill({ json: { success: false, msg: 'E616' } });
    });
    await openTab(page, 'asn');
    await legacyBox(page).locator('summary').click();
    const enable = ruleRow(page, 'e616-rule-fail').getByRole('switch');
    await expect(enable).toBeChecked();
    await enable.click();
    await expect(enable).not.toBeChecked();
    release();
    await expect(toast(page, 'E616')).toBeVisible();
    await expect(enable).toBeChecked();
    await expect(enable).toBeEnabled();
    expect((await findRule('e616-rule-fail')).enable).toBe(true);
  });
});

// ---------- 兩種分頁共通 ----------

test('stays on tab after operations', async ({ browser }) => {
  await withPage(browser, async ({ page, loads }) => {
    await setProfile('manual');
    await page.goto(`${P}#deny`);
    await expect(tabs(page)).toHaveCount(6);
    const staysOn = async (key, titleKey) => {
      await expect(page.locator('#app .ant-tabs-tab-active')).toHaveText(msgs[titleKey]);
      await expect(page).toHaveURL(new RegExp(`/adminPage/protectionCert#${key}$`));
      expect(loads.count).toBe(1);
    };
    for (const [key, titleKey, ip] of [['deny', 'denyAllowStr.blackTab', '198.51.100.40'], ['allow', 'denyAllowStr.whiteTab', '198.51.100.41']]) {
      await switchTab(page, key);
      await openAdd(page);
      await listModal(page).locator('#da-name').fill(`e616-stay-${key}`);
      await enterIp(page, ip);
      await submitList(page);
      await expect(listRow(page, `e616-stay-${key}`)).toBeVisible();
      await staysOn(key, titleKey);
      await action(listRow(page, `e616-stay-${key}`), 'da-del').click();
      await okButton(confirmBox(page)).click();
      await expect(listRow(page, `e616-stay-${key}`)).toHaveCount(0);
      await expect(confirmBox(page)).toHaveCount(0);
      await staysOn(key, titleKey);
    }
    await switchTab(page, 'asn');
    await action(asnTab(page), 'asn-add-intent').click();
    const modal = asnModal(page, 'asnStr.addIntent');
    await modal.getByRole('textbox').fill('64551');
    await modal.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(intentRow(page, '64551', 'pending')).toHaveCount(1);
    await staysOn('asn', 'asnStr.title');
  });
});

const ASN_WRITE_ACTIONS = ['asn-sync', 'asn-suggest', 'asn-add-row', 'asn-add-intent', 'asn-push', 'asn-revoke',
  'asn-rule-add', 'asn-rule-del-many', 'asn-rule-del'];

test('limited account deny allow asn read only', async ({ browser }) => {
  const prepare = async (page) => {
    await setProfile('strict'); // 嚴格檔位時超管的控制項最多
    await addList({ name: 'e616-ro-deny', type: 'deny', ip: '198.51.100.60\n198.51.100.61', sourceUrl: '', fetchTime: '03:00' });
    await addList({ name: 'e616-ro-allow', type: 'allow', ip: '198.51.100.62' });
    await addRule('64561', 'e616-ro-rule');
    expect(await asnPost(root, 'addIntent', { asn: '64562', duration: '24h', note: 'e616-ro' })).toMatchObject({ success: true });
    return fakeCatalog(page, 25);
  };

  await withPage(browser, async ({ page }) => {
    const queries = await prepare(page);
    const writes = [];
    page.on('request', (req) => {
      if (/\/(denyAllow|asn)\/(?!detail|list|catalog|syncStatus|profile|intents)/.test(new URL(req.url()).pathname)) writes.push(req.url());
    });
    await openTab(page, 'deny');
    await expect(page.locator('#app .pc-readonly')).toHaveText(msgs['spaStr.readOnly']);
    for (const key of ['deny', 'allow']) {
      await switchTab(page, key);
      const pane = activePane(page);
      const row = listRow(page, `e616-ro-${key}`);
      await expect(row).toBeVisible();
      await expect(pane.locator('thead th')).toHaveText(LIST_HEADS.map((k) => msgs[k]));
      await expect(pane.getByRole('checkbox')).toHaveCount(0);
      await expect(pane.locator('[data-action="da-add"], [data-action="da-del-many"], [data-action="da-del"]')).toHaveCount(0);
      await expect(pane.getByText(msgs['denyAllowStr.globalNote'], { exact: true })).toBeVisible();
      await shot(page, `limited-${key}`);

      await action(row, 'da-edit').click();
      const modal = listModal(page);
      await expect(modal.locator('.ant-modal-title')).toHaveText(msgs['commonStr.edit']);
      await expect(modal.locator('#da-name')).toHaveValue(`e616-ro-${key}`);
      await expect(tags(page)).toHaveText(key === 'deny' ? ['198.51.100.60', '198.51.100.61'] : ['198.51.100.62']);
      const inputs = modal.locator('input, textarea');
      await expect(inputs).toHaveCount(5);
      await expect(modal.locator('input:disabled')).toHaveCount(5);
      await expect(modal.locator('.ip-tag-remove, [data-action="ip-batch-import"], [data-action="da-submit"]')).toHaveCount(0);
      await expect(modal.locator('.ant-modal-footer button')).toHaveText([label('commonStr.close')]);
      if (key === 'deny') await shot(page, 'limited-list-dialog');
      await action(modal, 'da-close').click();
      await expect(modal).toHaveCount(0);
    }

    await switchTab(page, 'asn');
    const tab = asnTab(page);
    await expect(intentRow(page, '64562', 'pending')).toHaveCount(1);
    await expect(tab.getByRole('radio')).toHaveCount(3);
    for (const one of await tab.getByRole('radio').all()) await expect(one).toBeDisabled();
    await expect(radio(page, 'strict')).toBeChecked();
    await expect(tab.locator('.asn-catalog tr.ant-table-row')).toHaveCount(10);
    await legacyBox(page).locator('summary').click();
    const rule = ruleRow(page, 'e616-ro-rule');
    await expect(rule.getByRole('switch')).toBeDisabled();
    await expect(legacyBox(page).getByRole('checkbox')).toHaveCount(0);
    for (const name of ASN_WRITE_ACTIONS) await expect(action(tab, name), name).toHaveCount(0);
    await shot(page, 'limited-asn');

    // 名錄搜尋與翻頁照常
    await action(tab, 'asn-next').click();
    await expect(tab.locator('.asn-page-info')).toHaveText(fill('asnStr.pageInfo', 2, 3, 25));
    await tab.locator('input.asn-keyword').fill('e616');
    await action(tab, 'asn-search').click();
    await expect(tab.locator('.asn-page-info')).toHaveText(fill('asnStr.pageInfo', 1, 3, 25));
    expect(queries.at(-1)).toMatchObject({ curr: '1', q: 'e616' });

    await action(rule, 'asn-rule-edit').click();
    const modal = asnModal(page, 'asnStr.editTitle');
    await expect(modal.locator('#asn-rule-asn')).toHaveValue('64561');
    await expect(modal.locator('input')).toHaveCount(2);
    await expect(modal.locator('input:disabled')).toHaveCount(2);
    await expect(modal.locator('.ant-modal-footer button')).toHaveText([label('commonStr.close')]);
    expect(writes).toEqual([]);
  }, [LIMITED.name, LIMITED.pass]);

  // 對照：超管沒有提示，控制項都在
  await withPage(browser, async ({ page }) => {
    await prepare(page);
    await openTab(page, 'deny');
    await expect(page.locator('#app .pc-readonly')).toHaveCount(0);
    for (const key of ['deny', 'allow']) {
      await switchTab(page, key);
      await expect(action(activePane(page), 'da-add')).toBeEnabled();
      await expect(action(activePane(page), 'da-del-many')).toBeEnabled();
      await expect(listRow(page, `e616-ro-${key}`).getByRole('checkbox')).toBeEnabled();
      await expect(action(listRow(page, `e616-ro-${key}`), 'da-del')).toBeEnabled();
    }
    await switchTab(page, 'asn');
    await expect(intentRow(page, '64562', 'pending')).toHaveCount(1);
    for (const one of await asnTab(page).getByRole('radio').all()) await expect(one).toBeEnabled();
    await legacyBox(page).locator('summary').click();
    await expect(ruleRow(page, 'e616-ro-rule').getByRole('switch')).toBeEnabled();
    for (const name of ASN_WRITE_ACTIONS) await expect(action(asnTab(page), name).first(), name).toBeVisible();
  });
});

/** 只留本 spec 的名單、規則與意圖：其他 spec 的資料可能含中文 */
async function onlyOwnData(page) {
  const own = (text) => text?.startsWith(PREFIX);
  const filter = (url, pick) => page.route(url, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, obj: pick(body.obj) } });
  });
  await filter('**/adminPage/protectionCert/pageData*', (obj) => ({
    ...obj, blackList: obj.blackList.filter((r) => own(r.name)), whiteList: obj.whiteList.filter((r) => own(r.name)),
  }));
  await filter('**/adminPage/asn/list*', (obj) => obj.filter((r) => own(r.orgName)));
  await filter('**/adminPage/asn/intents*', (obj) => obj.filter((r) => own(r.note)));
}

test('english has no cjk on deny allow asn', async ({ browser }) => {
  try {
    await changeLang('en_US');
    const en = await messages();
    await withPage(browser, async ({ page }) => {
      await setProfile('strict');
      await addList({ name: 'e616-en-deny', type: 'deny', ip: '198.51.100.70' });
      await addList({ name: 'e616-en-allow', type: 'allow', ip: '198.51.100.71' });
      await addRule('64571', 'e616-en-rule');
      expect(await asnPost(root, 'addIntent', { asn: '64572', duration: '24h', note: 'e616-en' })).toMatchObject({ success: true });
      await onlyOwnData(page);
      await fakeCatalog(page, 2);
      // #app 與所有浮層的文字，加上 placeholder、aria-label、title
      const noCjk = async (where) => {
        const text = await page.evaluate(() => [...document.querySelectorAll('#app, .ant-modal-root, .ant-select-dropdown, .ant-message')]
          .flatMap((root) => [root.textContent, ...[root, ...root.querySelectorAll('*')].flatMap((el) =>
            ['placeholder', 'aria-label', 'title'].map((name) => el.getAttribute(name) ?? ''))]).join('\n'));
        expect(text.split('\n').filter((line) => CJK.test(line)), where).toEqual([]);
        return text;
      };

      await openTab(page, 'deny');
      await expect(page.locator('#app h1')).toHaveText(en['menuStr.protectionCert']);
      for (const key of ['deny', 'allow']) {
        await switchTab(page, key);
        await expect(listRow(page, `e616-en-${key}`)).toBeVisible();
        await openAdd(page);
        await enterIp(page, '999.1.1.1');
        expect(await noCjk(`${key} add`)).toContain(en['denyAllowStr.formatHint']);
        if (key === 'deny') await shot(page, 'english-list-dialog');
        await action(listModal(page), 'ip-batch-import').click();
        await expect(batchModal(page)).toBeVisible();
        expect(await noCjk(`${key} batch import`)).toContain(en['denyAllowStr.batchPlaceholder']);
        await batchModal(page).locator('.ant-modal-footer button').last().click();
        await expect(batchModal(page)).toHaveCount(0);
        await action(listModal(page), 'da-close').click();
        await expect(listModal(page)).toHaveCount(0);
      }

      await switchTab(page, 'asn');
      const modal = page.locator('.ant-modal:visible');
      await expect(intentRow(page, '64572', 'pending')).toHaveCount(1);
      await legacyBox(page).locator('summary').click();
      await expect(ruleRow(page, 'e616-en-rule')).toBeVisible();
      expect(await noCjk('asn')).toContain(en['asnStr.profileStrictTip']);
      await shot(page, 'english-asn');
      await action(asnTab(page), 'asn-add-intent').click();
      await expect(modal.locator('.ant-modal-title')).toHaveText(en['asnStr.addIntent']);
      await noCjk('intent add');
      await modal.locator('.ant-modal-footer button').last().click();
      await expect(modal).toHaveCount(0);
      await action(legacyBox(page), 'asn-rule-add').click();
      await expect(modal.locator('.ant-modal-title')).toHaveText(en['asnStr.addTitle']);
      await noCjk('rule add');
      await action(modal, 'asn-rule-close').click();
      await expect(modal).toHaveCount(0);
    });
  } finally {
    await changeLang('zh');
  }
});

test('checkboxes and switches have names', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    await setProfile('manual');
    await addList({ name: 'e616-a11y-deny', type: 'deny', ip: '198.51.100.80' });
    await addList({ name: 'e616-a11y-allow', type: 'allow', ip: '198.51.100.81' });
    await addRule('64581', 'e616-a11y-rule');
    await fakeCatalog(page, 2);
    /** 範圍內的按鈕、勾選框、開關、radio 都有名稱；回傳各角色的數量 */
    const named = async (scope) => {
      const counts = {};
      for (const role of ['button', 'checkbox', 'switch', 'radio']) {
        const found = await scope.getByRole(role).all();
        counts[role] = found.length;
        for (const control of found) await expect(control).toHaveAccessibleName(/\S/);
      }
      return counts;
    };
    await openTab(page, 'deny');
    for (const key of ['deny', 'allow']) {
      await switchTab(page, key);
      const row = listRow(page, `e616-a11y-${key}`);
      await expect(row.getByRole('checkbox')).toHaveAccessibleName(`e616-a11y-${key}`);
      expect((await named(activePane(page))).checkbox).toBeGreaterThanOrEqual(2); // 全選加至少一列
      await openAdd(page);
      await enterIp(page, '198.51.100.82');
      expect((await named(listModal(page))).button).toBe(5); // 右上角關閉、批量匯入、標籤 ×、提交、關閉
      await action(listModal(page), 'ip-batch-import').click();
      await expect(batchModal(page)).toBeVisible();
      await named(batchModal(page));
      await batchModal(page).locator('.ant-modal-footer button').last().click();
      await expect(batchModal(page)).toHaveCount(0);
      await action(listModal(page), 'da-close').click();
      await expect(listModal(page)).toHaveCount(0);
    }
    await switchTab(page, 'asn');
    await legacyBox(page).locator('summary').click();
    await expect(ruleRow(page, 'e616-a11y-rule').getByRole('switch')).toHaveAccessibleName(`${msgs['asnStr.enable']} 64581`);
    const counts = await named(asnTab(page));
    expect(counts.switch).toBeGreaterThanOrEqual(1);
    expect(counts.checkbox).toBeGreaterThanOrEqual(2);
    expect(counts.radio).toBe(3);
    await expect(page.locator('#app a[href^="javascript:"]')).toHaveCount(0);
  });
});

test('literal values in lists and conflict', async ({ browser }) => {
  await withPage(browser, async ({ page }) => {
    const names = { img: `e616-${IMG}`, italic: 'e616-<i>x</i>', allow: 'e616-literal-allow' };
    await addList({ name: names.img, type: 'deny', ip: '198.51.100.90' });
    await addList({ name: names.italic, type: 'deny', ip: '198.51.100.91' });
    await addList({ name: names.allow, type: 'allow', ip: '"<b>"' });
    const inert = async () => {
      expect(await page.evaluate(() => window.__x)).toBeUndefined();
      await expect(page.locator(':is(#app, .ant-modal-root, .ant-message) :is(img, b, i)')).toHaveCount(0);
    };
    await openTab(page, 'allow');
    await action(listRow(page, names.allow), 'da-edit').click();
    await expect(tags(page)).toHaveText(['"<b>"']);
    await expect(listModal(page).getByRole('button', { name: fill('denyAllowStr.removeIp', '"<b>"'), exact: true })).toBeVisible();
    await inert();
    await action(listModal(page), 'da-close').click();

    await switchTab(page, 'deny');
    await expect(listRow(page, names.img)).toBeVisible();
    await expect(listRow(page, names.italic)).toBeVisible();
    await inert();
    await openAdd(page);
    await listModal(page).locator('#da-name').fill(names.img);
    await enterIp(page, '"<b>"');
    await submitList(page);
    await okButton(confirmBox(page)).click(); // 無效 IP，確認送出
    await expect(toast(page, msgs['denyAllowStr.typeConflict'].replace('{ips}', '"<b>"'))).toBeVisible();
    await expect(listModal(page)).toBeVisible();
    await inert();
  });
});

test('same request params as legacy', async ({ browser }) => {
  routes.set('/cmp.txt', { status: 200, body: '198.51.100.51\n198.51.100.52\n' });
  const form = { name: 'e616-cmp', sourceUrl: `${sourceUrl}/cmp.txt`, fetchTime: '03:00', ip: '198.51.100.50' };

  /** 每一輪：新增、改名、加入意圖、切 strict；回傳送出的參數（編輯的 id 換成代號） */
  const round = async (steps) => {
    const sent = {};
    await withPage(browser, async ({ page }) => {
      await setProfile('manual');
      const capture = async (name, pathname, run) => {
        const request = page.waitForRequest((r) => new URL(r.url()).pathname === pathname && r.method() === 'POST');
        await run();
        sent[name] = payload(await request);
        // 舊頁 textarea 的 serialize() 把換行送成 CRLF
        if (sent[name].ip !== undefined) sent[name].ip = sent[name].ip.replaceAll('\r\n', '\n');
      };
      await steps.open(page);
      await capture('add', '/adminPage/denyAllow/addOver', () => steps.add(page));
      await expect.poll(async () => (await findList('e616-cmp'))?.ipCount).toBe(2);
      const { id } = await findList('e616-cmp');
      await capture('edit', '/adminPage/denyAllow/addOver', () => steps.rename(page, 'e616-cmp-2'));
      expect(sent.edit.id).toBe(id);
      sent.edit.id = '<id>';
      await expect.poll(async () => (await findList('e616-cmp-2'))?.id).toBe(id);
      await capture('addIntent', '/adminPage/asn/addIntent', () => steps.addIntent(page));
      await expect.poll(async () => (await intentsOf('13335')).filter((r) => r.status === 'pending').length).toBe(1);
      await capture('setProfile', '/adminPage/asn/setProfile', () => steps.strict(page));
      await expect.poll(async () => (await asnRead(root, 'profile')).profile).toBe('strict');
    });
    return sent;
  };

  // 舊頁存檔成功會整頁重新載入並回到第 1 個分頁
  const legacyTab = (page, index) => page.locator('.layui-tab-title > li').nth(index).click();
  const legacySave = async (page) => {
    const reloaded = page.waitForEvent('load');
    await page.locator('#daWindowDiv button[onclick="denyAllowNS.addOver()"]').click();
    await reloaded;
  };
  const legacy = await round({
    open: async (page) => {
      await page.goto(LEGACY);
      await legacyTab(page, 1);
    },
    add: async (page) => {
      await page.locator(`.layui-tab-item.layui-show button[onclick="denyAllowNS.add('deny')"]`).click();
      await page.locator('#daName').fill(form.name);
      await page.locator('#daSourceUrl').fill(form.sourceUrl);
      await page.locator('#daFetchTime').fill(form.fetchTime);
      await page.locator('#daTagInput').fill(form.ip);
      await page.locator('#daTagInput').press('Enter');
      await legacySave(page);
    },
    rename: async (page, name) => {
      await legacyTab(page, 1);
      await page.locator('tr', { hasText: form.name }).locator('button', { hasText: /编辑|編輯|Edit/ }).click();
      await expect(page.locator('#daName')).toHaveValue(form.name);
      await page.locator('#daName').fill(name);
      await legacySave(page);
    },
    addIntent: async (page) => {
      await legacyTab(page, 4);
      await page.locator('#btnAsnAddIntent').click();
      await page.locator('.layui-layer-prompt .layui-layer-input').fill('13335');
      await page.locator('.layui-layer-prompt .layui-layer-btn0').click();
    },
    strict: async (page) => {
      await expect(page.locator('.layui-layer-prompt')).toHaveCount(0);
      await page.locator('#asnProfileStrict + .layui-form-radio').click();
    },
  });
  const vue = await round({
    open: (page) => openTab(page, 'deny'),
    add: async (page) => {
      await openAdd(page);
      await listModal(page).locator('#da-name').fill(form.name);
      await listModal(page).locator('#da-source-url').fill(form.sourceUrl);
      await listModal(page).locator('#da-fetch-time').fill(form.fetchTime);
      await enterIp(page, form.ip);
      await submitList(page);
    },
    rename: async (page, name) => {
      await action(listRow(page, form.name), 'da-edit').click();
      await expect(listModal(page).locator('#da-name')).toHaveValue(form.name);
      await listModal(page).locator('#da-name').fill(name);
      await submitList(page);
    },
    addIntent: async (page) => {
      await expect(listModal(page)).toHaveCount(0);
      await switchTab(page, 'asn');
      await action(asnTab(page), 'asn-add-intent').click();
      const modal = asnModal(page, 'asnStr.addIntent');
      await modal.getByRole('textbox').fill('13335');
      await modal.locator('.ant-modal-footer .ant-btn-primary').click();
    },
    strict: async (page) => {
      await expect(page.locator('.ant-modal:visible')).toHaveCount(0);
      await radio(page, 'strict').check();
    },
  });

  expect(legacy).toEqual({
    add: { id: '', type: 'deny', ...form },
    edit: { id: '<id>', type: 'deny', ...form, name: 'e616-cmp-2', ip: '198.51.100.51\n198.51.100.52' },
    addIntent: { asn: '13335', duration: '24h', note: '' },
    setProfile: { profile: 'strict' },
  });
  expect(vue).toEqual(legacy);
});
