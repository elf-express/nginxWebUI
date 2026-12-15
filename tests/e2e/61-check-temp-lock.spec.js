const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_DATA_DIR } = require('./helpers');

// E-538：三個校驗入口（checkDetail／checkBase／http 參數存檔預檢）共用一把鎖。
// 這裡同時打 checkDetail 與 checkBase（E2E 環境沒設 nginxExe，存檔預檢會直接 SKIPPED，所以不打）。
// E2E 環境不一定有 nginx，只確認同時送出時不會卡死、回應格式不變，
// temp/nginx.conf 最後是其中一份完整內容，不會混雜。互斥順序由 JUnit 的 NginxTestLockTest 驗證。
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const payload = (tag) => JSON.stringify({ nginxContent: b64(`events {}\nhttp { # ${tag}\n}\n`), subContent: [], subName: [] });

test('同時送出多個校驗請求都會回應，temp 內容完整（E-538）', async ({ page }) => {
  await login(page);
  const started = Date.now();
  const [d1, base, d2] = await Promise.all([
    csrfPost(page, '/adminPage/conf/checkDetail', { form: { json: payload('e538-a') } }),
    csrfPost(page, '/adminPage/conf/checkBase'),
    csrfPost(page, '/adminPage/conf/checkDetail', { form: { json: payload('e538-b') } }),
  ]);
  expect(Date.now() - started).toBeLessThan(30000);

  for (const resp of [d1, d2]) {
    expect(resp.ok()).toBeTruthy();
    const json = await resp.json();
    expect(json.success).toBe(true);
    expect(typeof json.obj.passed).toBe('boolean');
    expect(json.obj.html).toContain('nginx');
  }
  expect(base.ok()).toBeTruthy();
  expect(typeof (await base.json()).success).toBe('boolean');

  const conf = fs.readFileSync(path.join(TEST_DATA_DIR, 'temp', 'nginx.conf'), 'utf8');
  const known = [`events {}\nhttp { # e538-a\n}\n`, `events {}\nhttp { # e538-b\n}\n`];
  if (!known.includes(conf)) {
    // checkBase 寫的是目前資料庫產生的設定，至少要是完整的檔案
    expect(conf.trim().endsWith('}')).toBe(true);
  }
  expect(fs.statSync(path.join(TEST_DATA_DIR, 'temp', 'logs')).isDirectory()).toBe(true);
});

// E-538：nginx -t 卡住時，到時限（E2E 用系統屬性縮成 10 秒）停掉並回報「逾時」，不當成語法錯誤，也不提供 AI 修正；鎖要放開。
test('nginx -t 卡住時逾時並回報，下一次校驗不受影響（E-538）', async ({ page }) => {
  test.skip(process.platform === 'win32', '假 nginx 用 sh 腳本');
  test.setTimeout(60000);
  await login(page);
  const dir = path.join(TEST_DATA_DIR, 'e538-fake-nginx');
  fs.mkdirSync(dir, { recursive: true });
  const slow = path.join(dir, 'slow', 'nginx');
  const fast = path.join(dir, 'fast', 'nginx');
  fs.mkdirSync(path.dirname(slow), { recursive: true });
  fs.mkdirSync(path.dirname(fast), { recursive: true });
  fs.writeFileSync(slow, '#!/bin/sh\nsleep 40\n', { mode: 0o755 });
  fs.writeFileSync(fast, "#!/bin/sh\necho 'nginx: configuration file x test is successful'\n", { mode: 0o755 });

  const started = Date.now();
  const resp = await csrfPost(page, '/adminPage/conf/checkDetail', { form: { nginxExe: slow, nginxDir: '', json: payload('e538-slow') }, timeout: 45000 });
  const elapsed = Date.now() - started;
  expect(resp.ok()).toBeTruthy();
  const json = await resp.json();
  expect(json.obj.passed).toBe(false);
  expect(json.obj.timedOut).toBe(true);
  expect(json.obj.html).toMatch(/nginx -t (執行逾時|执行超时|timed out)/);
  expect(elapsed).toBeGreaterThan(8000);
  expect(elapsed).toBeLessThan(25000);

  const next = await (await csrfPost(page, '/adminPage/conf/checkDetail', { form: { nginxExe: fast, nginxDir: '', json: payload('e538-fast') } })).json();
  expect(next.obj.passed).toBe(true);
  expect(next.obj.timedOut).toBe(false);
});
