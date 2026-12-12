const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_DATA_DIR } = require('./helpers');

// E-537：校驗時 app 重建 {home}temp/，要一併建立 temp/logs/，
// 照文件帶 -p temp/ 手動跑 nginx -t 時才不會因為開不了 logs/error.log 而失敗。
// 測試環境不一定有 nginx，只檢查 app 寫出的目錄，不看 nginx -t 的結果。
const TEMP = path.join(TEST_DATA_DIR, 'temp');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

test.describe.serial('校驗時建立 temp/logs（E-537）', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('checkDetail 寫出的 temp 含 logs 目錄', async ({ page }) => {
    const resp = await csrfPost(page, '/adminPage/conf/checkDetail', {
      form: { json: JSON.stringify({ nginxContent: b64('events {}\nhttp {}\n'), subContent: [], subName: [] }) },
    });
    expect(resp.ok()).toBeTruthy();
    expect(fs.existsSync(path.join(TEMP, 'nginx.conf'))).toBe(true);
    expect(fs.statSync(path.join(TEMP, 'logs')).isDirectory()).toBe(true);
  });

  test('checkBase 寫出的 temp 含 logs 目錄', async ({ page }) => {
    const resp = await csrfPost(page, '/adminPage/conf/checkBase');
    expect(resp.ok()).toBeTruthy();
    expect(fs.existsSync(path.join(TEMP, 'nginx.conf'))).toBe(true);
    expect(fs.statSync(path.join(TEMP, 'logs')).isDirectory()).toBe(true);
  });
});
