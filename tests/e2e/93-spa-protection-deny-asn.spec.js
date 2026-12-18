/**
 * E-616 / E-553：「防護與憑證」的黑名單、白名單、ASN。
 * 這裡先放後端端點的情境：名單類型與錯誤回應、來源 URL 檢查、API 衝突回傳、名單與 ASN 寫入限超管、
 * ASN 意圖與舊版規則的檢查；以及舊頁（?legacy=1 與 /adminPage/denyAllow）的跳脫。
 * fixture 前綴 e616-；來源 URL 一律用 spec 內的 node:http 假伺服器（127.0.0.1）。
 */
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, apiPost, loginAs, newSessionAs, createLimitedAdmin, adminIdByName,
} = require('./helpers');

const PREFIX = 'e616-';
const LIMITED = { name: 'e616-limited', pass: 'E616-limited-2026' };
const API_ROOT = { name: 'e616-api-root', pass: 'E616-api-root-2026', type: '0' };
const API_LIMITED = { name: 'e616-api-limited', pass: 'E616-api-limited-2026', type: '1' };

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
