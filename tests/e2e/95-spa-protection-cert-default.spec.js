/**
 * E-618：防護與憑證預設入口與舊頁。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const DEFAULT = '/adminPage/protectionCert';
const LEGACY = DEFAULT + '?legacy=1';

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('standalone legacy pages still work', async ({ page }) => {
  for (const url of ['/adminPage/cert', '/adminPage/denyAllow']) {
    const response = await page.goto(url);
    expect(response.status(), url).toBe(200);
    expect(new URL(page.url()).pathname, url).toBe(url);
    await expect(page.locator('.layui-table').first(), url).toBeVisible();
    await expect(page.locator('#app'), url).toHaveCount(0);
  }
});
