/**
 * E-562：SMTP 密碼（mail_pass）不從匯出、同步、備份、日誌與通用設定讀取端點外流。
 * 71 也會改 SMTP 設定（workers:1 依序執行）；本檔只依賴 e562-secret 不出現與 mail_passSet。
 */
const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, apiPost, loginAs, apiCsrfHeaders } = require('./helpers');

const SECRET = 'e562-secret';

test.describe.configure({ mode: 'serial' });

let root;
let original;

async function getSetting() {
  const body = await (await root.post('/adminPage/admin/getMailSetting', { headers: await apiCsrfHeaders(root) })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  original = await getSetting();
  const body = await (await apiPost(root, '/adminPage/admin/updateMailSetting', {
    form: { mail_host: '127.0.0.1', mail_port: '1', mail_from: 'e562@example.com', mail_user: 'e562-user', mail_ssl: 'false', mail_interval: '7', mail_pass: SECRET },
  })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
});

test.afterAll(async () => {
  // 盡力還原 host／port／user；密碼無法清空（見 E-561 R8）
  await apiPost(root, '/adminPage/admin/updateMailSetting', {
    form: {
      mail_host: original.mail_host ?? '', mail_port: original.mail_port ?? '', mail_from: original.mail_from ?? '',
      mail_user: original.mail_user ?? '', mail_ssl: original.mail_ssl ?? 'true', mail_interval: original.mail_interval ?? '',
      mail_pass: '',
    },
  });
  await root.dispose();
});

test('data export has no secret', async () => {
  const res = await root.get('/adminPage/export/dataExport');
  expect(res.status()).toBe(200);
  const text = await res.text();
  expect(text.length).toBeGreaterThan(2);
  expect(text).not.toContain(SECRET);
});

test('remote sync pack has no secret', async () => {
  const res = await apiPost(root, '/adminPage/remote/getAsycPack', { form: { asycData: 'all' } });
  expect(res.status()).toBe(200);
  const text = await res.text();
  expect(text.length).toBeGreaterThan(2);
  expect(text).not.toContain(SECRET);
});

test('generic setting reads hide secret', async () => {
  const calls = [
    ['/adminPage/conf/getKey', { key: 'mail_pass' }],
    ['/adminPage/conf/getKey', { key: 'MAIL_PASS' }],
    ['/adminPage/conf/getLastCmd', { type: 'mail_pass' }],
  ];
  for (const [url, form] of calls) {
    const text = await (await apiPost(root, url, { form })).text();
    expect(text, url).not.toContain(SECRET);
    const body = JSON.parse(text);
    expect(body.success, text).toBe(true);
    // snack4 會省略 null 值的鍵：obj 不存在或為 null 都算
    expect(body.obj ?? null, text).toBeNull();
  }
  const ok = JSON.parse(await (await apiPost(root, '/adminPage/conf/getKey', { form: { key: 'nginxPath' } })).text());
  expect(ok.success).toBe(true);
  expect(ok.obj).toBeTruthy();
});

test('setKey cannot change mail settings', async () => {
  for (const [key, val] of [['mail_host', 'evil.example'], ['mail_pass', 'x']]) {
    const text = await (await apiPost(root, '/adminPage/conf/setKey', { form: { key, val } })).text();
    expect(JSON.parse(text).success, key + ': ' + text).toBe(false);
  }
  const setting = await getSetting();
  expect(setting.mail_host).toBe('127.0.0.1');
  expect(setting.mail_passSet).toBe(true);

  const key = 'e562-setkey-probe';
  try {
    const set = JSON.parse(await (await apiPost(root, '/adminPage/conf/setKey', { form: { key, val: 'probe-value' } })).text());
    expect(set.success, JSON.stringify(set)).toBe(true);
    const got = JSON.parse(await (await apiPost(root, '/adminPage/conf/getKey', { form: { key } })).text());
    expect(got.obj).toBe('probe-value');
  } finally {
    await apiPost(root, '/adminPage/conf/setKey', { form: { key, val: '' } });
  }
});

test('runCmd cannot change mail settings', async () => {
  const text = await (await apiPost(root, '/adminPage/conf/runCmd', { form: { type: 'mail_host', cmd: 'evil.example' } })).text();
  expect(JSON.parse(text).success, text).toBe(false);
  expect((await getSetting()).mail_host).toBe('127.0.0.1');
});

test('operate log and backup have no secret', async () => {
  const list = await root.get('/adminPage/operateLog/pageData?curr=1&limit=100');
  expect(list.status()).toBe(200);
  const listText = await list.text();
  expect(listText).not.toContain(SECRET);
  const rows = JSON.parse(listText).obj.records || [];
  for (const row of rows.slice(0, 20)) {
    const detail = await (await root.get('/adminPage/operateLog/detail?id=' + row.id)).text();
    expect(detail).not.toContain(SECRET);
  }
  const bak = await root.get('/adminPage/bak');
  expect(bak.status()).toBe(200);
  expect(await bak.text()).not.toContain(SECRET);
});

test('log export has no secret after a failed test mail', async () => {
  const mail = JSON.parse(await (await apiPost(root, '/adminPage/admin/testMail', { form: { mail: 'to@example.com' } })).text());
  expect(mail.success, JSON.stringify(mail)).toBe(false);

  // export/logExport 讀 log/nginxWebUI.log，但 server 實際寫的是 log/ 下別的檔名（例如「Nginx Web UI.log」），
  // 所以 logExport 常回空；這裡先驗證 logExport 若有內容就不含密碼，再直接讀 server 的 log 檔，避免斷言空轉
  const res = await root.get('/adminPage/export/logExport');
  const exported = res.status() === 200 ? await res.text() : '';
  expect(exported).not.toContain(SECRET);

  const logDir = path.join(TEST_DATA_DIR, 'log');
  const files = fs.existsSync(logDir) ? fs.readdirSync(logDir).filter((f) => f.endsWith('.log')) : [];
  expect(files.length, 'server log file not found in ' + logDir).toBeGreaterThan(0);
  let total = 0;
  for (const f of files) {
    const content = fs.readFileSync(path.join(logDir, f), 'utf8');
    total += content.length;
    expect(content, f).not.toContain(SECRET);
  }
  expect(total).toBeGreaterThan(0);
});

test('import without mail_pass keeps password', async () => {
  const exported = await (await root.get('/adminPage/export/dataExport')).body();
  const res = await apiPost(root, '/adminPage/export/dataImport', {
    multipart: { format: 'json', file: { name: 'e562.json', mimeType: 'application/json', buffer: exported } },
  });
  const body = await res.json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  expect((await getSetting()).mail_passSet).toBe(true);
});
