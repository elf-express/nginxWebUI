/**
 * E-554 / E-553：「防護與憑證」Vue 頁框的後端讀取端點（pageData、certPage）。
 * fixture 前綴 e553-；每個 test 刪掉自己建的資料。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, apiPost, loginAs } = require('./helpers');

test.describe.configure({ mode: 'serial' });

const SECRET_FIELDS = [
  'aliKey', 'aliSecret', 'dpId', 'dpKey', 'tencentSecretId', 'tencentSecretKey',
  'cfEmail', 'cfKey', 'cfToken', 'gdKey', 'gdSecret', 'hwUsername', 'hwPassword',
  'hwDomainName', 'awsAccessKeyId', 'awsSecretAccessKey', 'ipv64Token',
];
const secretValue = (field) => `e576-secret-${field}`;
const NINETY_DAYS = 7776000000;

let root;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
});

test.afterAll(async () => {
  await root?.dispose();
});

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
