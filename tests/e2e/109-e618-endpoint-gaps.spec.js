/**
 * E-781（E-618 第 65、79 條）：受限帳號仍可讀國家規則列表；新增手動憑證沒帶到期日時，
 * 伺服器從憑證檔取 notAfter，帶了就照存。
 * fixture 前綴 e781-；憑證、帳號與資料夾都只刪自己建的，前面失敗也會收尾。
 */
const fs = require('node:fs');
const path = require('node:path');
const { X509Certificate } = require('node:crypto');
const { test, expect } = require('@playwright/test');
const {
  TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, adminIdByName, apiPost, createLimitedAdmin, loginAs,
} = require('./helpers');
const { PEM_CERT, copyPemPair } = require('./fixtures/e553-pem');
const { fixturePass } = require('./test-env');

const LIMITED = { name: 'e781-limited', pass: fixturePass('e781-limited-2026') };
// 不放系統暫存目錄：那裡的檔案會被當成未發票證的上傳檔擋下
const CERT_DIR = path.join(TEST_DATA_DIR, 'e781-certs');
const certIds = [];

let root, limited;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  await createLimitedAdmin(root, LIMITED);
  limited = await loginAs(LIMITED.name, LIMITED.pass);
  expect(limited).not.toBeNull();
});

test.afterAll(async () => {
  try {
    if (root && certIds.length) await deleteOwn('/adminPage/cert/del', certIds.join(','));
  } finally {
    try {
      const limitedId = root && await adminIdByName(root, LIMITED.name);
      if (limitedId) await deleteOwn('/adminPage/admin/del', limitedId);
    } finally {
      fs.rmSync(CERT_DIR, { recursive: true, force: true });
      await limited?.dispose();
      await root?.dispose();
    }
  }
});

async function deleteOwn(url, id) {
  const body = await (await apiPost(root, url, { form: { id } })).json();
  expect(body.success, `${url}: ${JSON.stringify(body)}`).toBe(true);
}

/** 新增一筆手動憑證（不帶 id），再從 cert/detail 讀回存下的到期日 */
async function savedEndTime(name, endTime) {
  const { pem, key } = copyPemPair(CERT_DIR, `${name}.pem`, `${name}.key`);
  const added = await (await apiPost(root, '/adminPage/cert/addOver', {
    form: { type: '1', domain: `${name}.invalid`, pem, key, endTime },
  })).json();
  if (added.obj?.id) certIds.push(added.obj.id);
  expect(added.success, JSON.stringify(added)).toBe(true);
  const detail = await (await root.get(`/adminPage/cert/detail?id=${added.obj.id}`)).json();
  expect(detail.success, JSON.stringify(detail)).toBe(true);
  return detail.obj.endTime;
}

test('restricted account can read geo list', async () => {
  const response = await limited.get('/adminPage/geo/list');
  expect(response.status()).toBe(200);
  const list = await response.json();
  expect(list.success, JSON.stringify(list)).toBe(true);
  expect(Array.isArray(list.obj), JSON.stringify(list)).toBe(true);

  // 同一個登入寫入會被擋，證明上面讀得到的真的是受限帳號
  const { messages } = (await (await root.get('/adminPage/i18n')).json()).obj;
  expect(messages['loginStr.notPermission']).toBeTruthy();
  const denied = await (await apiPost(limited, '/adminPage/geo/addOver', {
    form: { id: '', mode: '0', countries: '', enable: 'false' },
  })).json();
  expect(denied.success, JSON.stringify(denied)).toBe(false);
  expect(denied.msg).toBe(messages['loginStr.notPermission']);
});

test('new cert with empty endTime stores notAfter', async () => {
  const notAfter = Date.parse(new X509Certificate(PEM_CERT).validTo);
  expect(await savedEndTime('e781-empty', '')).toBe(notAfter);

  const given = 1900000000000;
  expect(given).not.toBe(notAfter);
  expect(await savedEndTime('e781-given', String(given))).toBe(given);
});
