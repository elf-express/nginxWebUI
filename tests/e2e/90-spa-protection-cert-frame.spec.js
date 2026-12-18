/**
 * E-554 / E-553：「防護與憑證」Vue 頁框的後端讀取端點（pageData、certPage）、
 * geo／geoip 寫入端點限超管、protectionCert/role 只看本機 session。
 * fixture 前綴 e553-；每個 test 刪掉自己建的資料，改過的全域國家規則在 afterEach 還原。
 */
const fs = require('node:fs');
const path = require('node:path');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, apiPost, loginAs, createLimitedAdmin,
} = require('./helpers');

test.describe.configure({ mode: 'serial' });

const SECRET_FIELDS = [
  'aliKey', 'aliSecret', 'dpId', 'dpKey', 'tencentSecretId', 'tencentSecretKey',
  'cfEmail', 'cfKey', 'cfToken', 'gdKey', 'gdSecret', 'hwUsername', 'hwPassword',
  'hwDomainName', 'awsAccessKeyId', 'awsSecretAccessKey', 'ipv64Token',
];
const secretValue = (field) => `e576-secret-${field}`;
const NINETY_DAYS = 7776000000;

const LIMITED = { name: 'e553-limited', pass: 'E553-limited-2026' };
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
    expect(wl.lastFetchAtStr ?? null).toBeNull();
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
