const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');
const { withAdminHttps } = require('./fixtures/admin-transport');

// 同一組斷言可對直連 TLS、TLS 終止代理和預設的 HTTP 測試站執行。避免將 Cookie 值寫進錯誤訊息。
async function checkTransport(page, baseURL, https) {
  expect(new URL(baseURL).protocol).toBe(https ? 'https:' : 'http:');
  const expected = https ? ['max-age=31536000'] : [];
  // HTTP 不可因客戶端聲稱使用 HTTPS 而升級，HTTPS 也不可被降級。
  await page.setExtraHTTPHeaders({
    'X-Forwarded-Proto': https ? 'http' : 'https',
    'X-Forwarded-For': '127.0.0.1',
    Forwarded: 'proto=https',
  });
  async function checkCookie(name, httpOnly) {
    const cookie = (await page.context().cookies(baseURL)).find(c => c.name === name);
    expect(cookie != null, name).toBe(true);
    expect(cookie.secure, name).toBe(https);
    expect(cookie.httpOnly, name).toBe(httpOnly);
    expect(cookie.sameSite, name).toBe('Strict');
  }

  const before = await page.goto('/adminPage/login');
  expect(await before.headerValues('strict-transport-security')).toEqual(expected);
  await checkCookie('SOLONID', true);

  await login(page);
  const after = await page.reload();
  expect(await after.headerValues('strict-transport-security')).toEqual(expected);
  await checkCookie('SOLONID', true);
  await checkCookie('NWUI_CSRF', false);
  expect(await page.evaluate(() => document.cookie.includes('NWUI_CSRF='))).toBe(true);

  const url = '/adminPage/basic/del';
  const form = { id: require('node:crypto').randomUUID() };
  expect((await page.request.post(url, { form })).status()).toBe(403);
  const result = await csrfPost(page, url, { form });
  expect((await result.json()).success).toBe(true);
}

test('HTTP 不採信偽造的轉發標頭', async ({ page, baseURL }) => {
  await checkTransport(page, baseURL, false);
});

for (const [name, proxied] of [['直連 HTTPS', false], ['可信代理終止 TLS', true]]) {
  test.describe(name, () => {
    test.describe.configure({ timeout: 90000 });
    test.use({
      ignoreHTTPSErrors: true,
      baseURL: async ({}, use) => withAdminHttps(proxied, use),
    });
    test('保護登入前後的 Cookie 與 HSTS', async ({ page, baseURL }) => {
      await checkTransport(page, baseURL, true);
    });
  });
}
