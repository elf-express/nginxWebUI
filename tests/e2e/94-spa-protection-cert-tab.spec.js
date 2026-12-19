const { X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { TEST_DATA_DIR, login, csrfPost } = require('./helpers');
const { PEM_CERT, copyPemPair } = require('./fixtures/e553-pem');

// 手動檔不能放在系統暫存目錄：那是後端的上傳暫存區，未發票證的路徑會先回 certStr.uploadInvalid。
const API_DIR = path.join(TEST_DATA_DIR, 'e553-api');
let messages;
let certIds;
let uploaded;

test.beforeEach(async ({ page }) => {
  certIds = [];
  uploaded = [];
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterEach(async ({ page }) => {
  for (const file of uploaded) fs.rmSync(path.dirname(file), { recursive: true, force: true });
  if (certIds.length) await csrfPost(page, '/adminPage/cert/del', { form: { id: certIds.join(',') } });
});

test.afterAll(() => {
  fs.rmSync(API_DIR, { recursive: true, force: true });
});

async function addManual(page, domain, files) {
  const result = await (await csrfPost(page, '/adminPage/cert/addOver', { form: { type: '1', domain, ...files } })).json();
  if (result.success) certIds.push(result.obj.id);
  return result;
}

async function expectNotSaved(page, domain) {
  const result = await (await page.request.get('/adminPage/protectionCert/certPage', { params: { keywords: domain } })).json();
  expect(result.success).toBe(true);
  expect(result.obj.count).toBe(0);
}

async function upload(page, name, content) {
  const result = await (await csrfPost(page, '/adminPage/main/upload', {
    multipart: { file: { name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) } },
  })).json();
  expect(result.success).toBe(true);
  uploaded.push(result.obj);
  return result.obj;
}

test('api manual cert requires both files', async ({ page }) => {
  const domain = 'e553-manual-one.example.com';
  const { pem } = copyPemPair(API_DIR, 'one.pem', 'one.key');
  const result = await addManual(page, domain, { pem });
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['commonStr.IncompleteEntry']);
  await expectNotSaved(page, domain);
});

test('api manual cert rejects non pem and oversize', async ({ page }) => {
  const domain = 'e553-manual-bad.example.com';
  const { pem, key } = copyPemPair(API_DIR, 'good.pem', 'good.key');
  const text = path.join(API_DIR, 'text.key');
  fs.writeFileSync(text, 'e553 plain text');
  const big = path.join(API_DIR, 'big.pem');
  fs.writeFileSync(big, PEM_CERT.padEnd(1024 * 1024 + 1, '\n'));
  expect(fs.statSync(big).size).toBe(1024 * 1024 + 1);
  const issued = await upload(page, 'e553-text.pem', 'e553 plain text');
  for (const files of [{ pem: '/etc/passwd', key }, { pem, key: text }, { pem: big, key }, { pem: issued, key }]) {
    const result = await addManual(page, domain, files);
    expect(result.success, JSON.stringify(files)).toBe(false);
    expect(messages['certStr.invalidPemKey']).toBeTruthy();
    expect(result.msg).toBe(messages['certStr.invalidPemKey']);
  }
  expect(fs.existsSync(path.join(TEST_DATA_DIR, 'cert', domain))).toBe(false);
  expect(fs.existsSync(issued)).toBe(true);
  await expectNotSaved(page, domain);
});

test('api manual cert valid pair saves notAfter', async ({ page }) => {
  const pair = copyPemPair(API_DIR, 'valid.pem', 'valid.key');
  const result = await addManual(page, 'e553-manual-ok.example.com', pair);
  expect(result.success, JSON.stringify(result)).toBe(true);
  const detail = await (await page.request.get('/adminPage/cert/detail', { params: { id: result.obj.id } })).json();
  expect(detail.obj).toMatchObject(pair);
  expect(detail.obj.endTime).toBe(Date.parse(new X509Certificate(PEM_CERT).validTo));
});
