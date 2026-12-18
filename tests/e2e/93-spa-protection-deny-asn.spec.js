/**
 * E-616 / E-553：「防護與憑證」的黑名單、白名單、ASN。
 * 這裡先放後端端點的情境：名單類型與錯誤回應、來源 URL 檢查、API 衝突回傳、名單寫入限超管。
 * fixture 前綴 e616-；來源 URL 一律用 spec 內的 node:http 假伺服器（127.0.0.1）。
 */
const http = require('node:http');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, apiPost, loginAs, createLimitedAdmin, adminIdByName,
} = require('./helpers');

const PREFIX = 'e616-';
const LIMITED = { name: 'e616-limited', pass: 'E616-limited-2026' };
const API_ROOT = { name: 'e616-api-root', pass: 'E616-api-root-2026', type: '0' };
const API_LIMITED = { name: 'e616-api-limited', pass: 'E616-api-limited-2026', type: '1' };

let root, limited, limitedId;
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
});

test.afterAll(async () => {
  try {
    for (const row of (await lists()).filter((r) => r.name?.startsWith(PREFIX))) {
      await apiPost(root, '/adminPage/denyAllow/del', { form: { id: row.id } });
    }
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
