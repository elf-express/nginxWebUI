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

async function confPaths() {
  const body = await (await root.get('/adminPage/conf/pageData')).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  const { nginxPath, nginxExe, nginxDir } = body.obj;
  return { nginxPath, nginxExe, nginxDir };
}

async function postOk(url, form) {
  const body = await (await apiPost(root, url, { form })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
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
  for (const key of ['mail_pass', 'MAIL_PASS']) {
    const resp = await apiPost(root, '/adminPage/conf/getKey', { form: { key } });
    expect(resp.status()).toBe(404);
    expect(await resp.text()).not.toContain(SECRET);
  }
  const resp = await apiPost(root, '/adminPage/conf/getLastCmd', { form: { type: 'mail_pass' } });
  const text = await resp.text();
  expect(text).not.toContain(SECRET);
  const body = JSON.parse(text);
  expect(body.success).toBe(true);
  expect(body.obj ?? null).toBeNull();
  expect(fs.existsSync('/.dockerenv') || process.env.RUNNER_ENVIRONMENT === 'github-hosted',
    'Run nginx start/stop checks inside Docker or a GitHub-hosted runner').toBe(true);
  await apiPost(root, '/adminPage/conf/runCmd', { form: { type: 'cmdStart', cmd: 'pkill nginx' } });
  const ok = await (await apiPost(root, '/adminPage/conf/getLastCmd', { form: { type: 'cmdStart' } })).json();
  expect(ok.success).toBe(true);
  expect(ok.obj).toBe('pkill nginx');
});

test('setKey cannot change mail settings', async () => {
  for (const [key, val] of [['mail_host', 'evil.example'], ['mail_pass', 'x']]) {
    const resp = await apiPost(root, '/adminPage/conf/setKey', { form: { key, val } });
    expect(resp.status()).toBe(404);
  }
  const setting = await getSetting();
  expect(setting.mail_host).toBe('127.0.0.1');
  expect(setting.mail_passSet).toBe(true);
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

  // 先用目前的設定產生一筆備份，下面的備份檢查才不會空轉
  const before = await confPaths();
  const dir = fs.mkdtempSync(path.join(TEST_DATA_DIR, 'e562-bak-'));
  try {
    const nginxPath = path.join(dir, 'nginx.conf').replace(/\\/g, '/');
    fs.writeFileSync(nginxPath, '# e562\n');
    await postOk('/adminPage/conf/saveCmd', { ...before, nginxPath });
    await postOk('/adminPage/conf/replace', {});
  } finally {
    try {
      await postOk('/adminPage/conf/saveCmd', before);
      expect(await confPaths()).toEqual(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  const bakText = await (await root.get('/adminPage/bak/pageData?curr=1&limit=10')).text();
  expect(bakText).not.toContain(SECRET);
  const { records } = JSON.parse(bakText).obj;
  expect(records.length).toBeGreaterThanOrEqual(1);
  for (const { id } of records.slice(0, 5)) {
    const content = await (await root.get('/adminPage/bak/content?id=' + id)).text();
    expect(JSON.parse(content).success, content).toBe(true);
    expect(content).not.toContain(SECRET);
    // 最早一筆沒有前一份可比，會回失敗訊息；這裡只看有沒有密碼
    const compare = await root.get('/adminPage/bak/getCompare?id=' + id);
    expect(compare.status()).toBe(200);
    expect(await compare.text()).not.toContain(SECRET);
  }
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
