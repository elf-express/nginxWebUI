/**
 * E-606 / E-576：憑證 JSON 讀取端點不得回傳 DNS provider 金鑰明文，改回傳白名單 CertView。
 */
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, apiPost, loginAs, createLimitedAdmin, adminIdByName,
} = require('./helpers');
const { fixturePass } = require('./test-env');

test.describe.configure({ mode: 'serial' });

const SECRET_FIELDS = [
  'aliKey', 'aliSecret', 'dpId', 'dpKey', 'tencentSecretId', 'tencentSecretKey',
  'cfEmail', 'cfKey', 'cfToken', 'gdKey', 'gdSecret', 'hwUsername', 'hwPassword',
  'hwDomainName', 'awsAccessKeyId', 'awsSecretAccessKey', 'ipv64Token',
];
const secretValue = (field) => `e576-secret-${field}`;

// CertView 照原值回傳的欄位（不含任何機密值本身）。
const PLAIN_KEYS = [
  'id', 'createTime', 'updateTime', 'domain', 'pem', 'key', 'type', 'encryption',
  'makeTime', 'endTime', 'autoRenew', 'dnsType', 'cfAccountId', 'cfZoneId',
];
const EXPECTED_KEYS = [...PLAIN_KEYS, ...SECRET_FIELDS.map((field) => field + 'Set')].sort();

const LIMITED = { name: 'e576-limited', pass: fixturePass('e576-limited-2026') };
const API_ADMIN = { name: 'e576-api', pass: fixturePass('e576-api-2026') };
const CERT_DOMAIN = 'e576-a.example.com';

let root, limited, api;
let limitedId, apiAdminId;
const certIds = [];

async function exportedPack() {
  const res = await root.get('/adminPage/export/dataExport');
  expect(res.status()).toBe(200);
  return JSON.parse((await res.body()).toString('utf8'));
}

async function exportedCert(id) {
  return (await exportedPack()).certList.find((c) => c.id === id);
}

async function currentMessages() {
  return (await (await root.get('/adminPage/i18n')).json()).obj.messages;
}

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();

  const form = {
    domain: CERT_DOMAIN,
    type: '0',
    dnsType: 'ali',
    cfAccountId: 'acc',
    cfZoneId: 'zone',
    makeTime: '1700000000000',
    endTime: '1707776000000',
    pem: 'e576-fixture.pem',
    key: 'e576-fixture.key',
  };
  for (const field of SECRET_FIELDS) form[field] = secretValue(field);
  const added = await (await apiPost(root, '/adminPage/cert/addOver', { form })).json();
  expect(added.success, JSON.stringify(added)).toBe(true);
  certIds.push(added.obj.id);

  limitedId = await createLimitedAdmin(root, LIMITED);
  limited = await loginAs(LIMITED.name, LIMITED.pass);
  expect(limited).not.toBeNull();

  const addedApi = await (await apiPost(root, '/adminPage/admin/addOver', {
    form: { name: API_ADMIN.name, api: 'true', type: '0' },
  })).json();
  expect(addedApi.success, JSON.stringify(addedApi)).toBe(true);
  apiAdminId = await adminIdByName(root, API_ADMIN.name);
  expect(apiAdminId).toBeTruthy();
  const changed = await (await apiPost(root, '/adminPage/admin/changePassOver', {
    form: { id: apiAdminId, pass: API_ADMIN.pass, auth: 'false' },
  })).json();
  expect(changed.success, JSON.stringify(changed)).toBe(true);

  const anonymous = await request.newContext({ baseURL: BASE_URL });
  const token = await (await anonymous.post('/token/getToken', {
    form: { name: API_ADMIN.name, pass: API_ADMIN.pass },
  })).json();
  await anonymous.dispose();
  expect(token.success, JSON.stringify(token)).toBe(true);
  api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: token.obj.token } });
});

test.afterAll(async () => {
  if (certIds.length) await apiPost(root, '/adminPage/cert/del', { form: { id: certIds.join(',') } });
  if (limitedId) await apiPost(root, '/adminPage/admin/del', { form: { id: limitedId } });
  if (apiAdminId) await apiPost(root, '/adminPage/admin/del', { form: { id: apiAdminId } });
  await api?.dispose();
  await limited?.dispose();
  await root?.dispose();
});

test('detail keys are the view whitelist', async () => {
  const response = await limited.get(`/adminPage/cert/detail?id=${certIds[0]}`);
  const text = await response.text();
  const obj = JSON.parse(text).obj;
  expect(Object.keys(obj).sort(), JSON.stringify(Object.keys(obj).sort())).toEqual(EXPECTED_KEYS);
  expect(text).not.toContain('e576-secret');
  expect(obj.cfAccountId).toBe('acc');
  expect(obj.cfZoneId).toBe('zone');
  expect(obj.aliKeySet).toBe(true);
});

test('api getPage hides secrets', async () => {
  const response = await api.get('/api/cert/getPage?limit=1000');
  const text = await response.text();
  expect(text).not.toContain('e576-secret');
  const records = JSON.parse(text).obj.records;
  const record = records.find((r) => r.domain === CERT_DOMAIN);
  expect(record).toBeTruthy();
  expect(record.aliSecretSet).toBe(true);
  expect(record.endTime).toBe(1700000000000 + 7776000000);
});

test('addOver responses hide secrets', async () => {
  const form = {
    type: '0', dnsType: 'gd',
    gdKey: secretValue('gdKey'), gdSecret: secretValue('gdSecret'),
  };
  const adminResp = await apiPost(root, '/adminPage/cert/addOver', {
    form: { ...form, domain: 'e576-b.example.com' },
  });
  const adminText = await adminResp.text();
  expect(adminText).not.toContain('e576-secret');
  const adminObj = JSON.parse(adminText).obj;
  certIds.push(adminObj.id);
  expect(adminObj.gdKeySet).toBe(true);
  expect(adminObj.gdSecretSet).toBe(true);
  expect(adminObj.id).toBeTruthy();

  const apiResp = await api.post('/api/cert/addOver', {
    form: { ...form, domain: 'e576-c.example.com' },
  });
  const apiText = await apiResp.text();
  expect(apiText).not.toContain('e576-secret');
  const apiObj = JSON.parse(apiText).obj;
  certIds.push(apiObj.id);
  expect(apiObj.gdKeySet).toBe(true);
  expect(apiObj.gdSecretSet).toBe(true);
  expect(apiObj.id).toBeTruthy();
});

test('cert pages do not print secrets', async () => {
  for (const page of [
    '/adminPage/protectionCert',
    '/adminPage/protectionCert/pageData',
    '/adminPage/protectionCert/certPage',
    '/adminPage/server',
  ]) {
    const resp = await root.get(page, { maxRedirects: 0 });
    expect(resp.status(), page).toBe(200);
    expect(await resp.text(), page).not.toContain('e576-secret');
  }
});

test('blank edit keeps secrets', async () => {
  const detail = JSON.parse(await (await root.get(`/adminPage/cert/detail?id=${certIds[0]}`)).text()).obj;
  const form = { ...detail, cloneFrom: '' };
  for (const field of SECRET_FIELDS) form[field] = '';
  const resp = await apiPost(root, '/adminPage/cert/addOver', { form });
  const body = JSON.parse(await resp.text());
  expect(body.success, JSON.stringify(body)).toBe(true);

  const stored = await exportedCert(certIds[0]);
  expect(stored).toBeTruthy();
  for (const field of SECRET_FIELDS) {
    expect(stored[field], field).toBe(secretValue(field));
  }
});

test('api blank edit keeps secrets', async () => {
  const resp = await api.post('/api/cert/addOver', { form: { id: certIds[0], aliSecret: '' } });
  const body = JSON.parse(await resp.text());
  expect(body.success, JSON.stringify(body)).toBe(true);
  const stored = await exportedCert(certIds[0]);
  expect(stored).toBeTruthy();
  expect(stored.aliSecret).toBe(secretValue('aliSecret'));
});

test('clone api copies secrets server side', async () => {
  const before = await exportedPack();
  const form = { domain: 'e576-clone.example.com', type: '0', dnsType: 'ali', cloneFrom: certIds[0] };
  for (const field of SECRET_FIELDS) form[field] = '';
  const resp = await apiPost(root, '/adminPage/cert/addOver', { form });
  const text = await resp.text();
  const body = JSON.parse(text);
  expect(body.success, text).toBe(true);
  expect(text).not.toContain('e576-secret');
  expect(body.obj.aliSecretSet).toBe(true);
  const cloneId = body.obj.id;
  certIds.push(cloneId);

  const stored = await exportedCert(cloneId);
  expect(stored).toBeTruthy();
  for (const field of SECRET_FIELDS) {
    expect(stored[field], field).toBe(secretValue(field));
  }

  const badResp = await apiPost(root, '/adminPage/cert/addOver', {
    form: { ...form, domain: 'e576-clone-bad.example.com', cloneFrom: 'e576-nope' },
  });
  const badText = await badResp.text();
  const badBody = JSON.parse(badText);
  expect(badBody.success, badText).toBe(false);
  expect(badBody.msg).toBe((await currentMessages())['certStr.cloneSourceInvalid']);
  const after = await exportedPack();
  expect(after.certList.length).toBe(before.certList.length + 1);
});

test('blank cloneFrom on add is treated as absent', async () => {
  const before = (await exportedPack()).certList.length;
  const resp = await apiPost(root, '/adminPage/cert/addOver', {
    form: {
      domain: 'c.example.com', type: '0', dnsType: 'ali', cloneFrom: '',
      aliKey: secretValue('aliKey'), aliSecret: secretValue('aliSecret'),
    },
  });
  const body = await resp.json();
  if (body.obj?.id) certIds.push(body.obj.id);
  expect(body.msg ?? null).not.toBe((await currentMessages())['certStr.cloneSourceInvalid']);
  expect(body.success, JSON.stringify(body)).toBe(true);
  expect((await exportedPack()).certList.length).toBe(before + 1);
});
