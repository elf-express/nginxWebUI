const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const LISTING_PAGES = [
  '/adminPage/server',
  '/adminPage/upstream',
  '/adminPage/http',
  '/adminPage/stream',
  '/adminPage/cert',
  '/adminPage/denyAllow',
  '/adminPage/protectionCert',
  '/adminPage/admin',
  '/adminPage/remote',
  '/adminPage/basic',
];

// Vue 版頁面要等內容掛載完才檢查，新遷移的頁面加進這裡
const SPA_PAGES = ['/adminPage/basic'];

async function gotoSettled(page, path) {
  await page.goto(path);
  await page.waitForLoadState('domcontentloaded');
  // Vue 後台外框（E-379）掛載完成、舊版 header／選單已隱藏後才檢查
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
  if (SPA_PAGES.includes(path)) {
    await expect(page.locator('#app h1')).toBeVisible();
  }
}

// 外框啟用時只排除被隱藏的舊版 header／選單；外框回退時沿用舊版側欄 nav-tree 群組標題的例外
function countJavascriptLinks() {
  const shellActive = document.body.dataset.adminShell === 'active';
  return Array.from(document.querySelectorAll('a[href^="javascript:"]'))
    .filter((a) => !a.closest('[data-admin-shell-hidden]') && (shellActive || !a.closest('.layui-nav-tree'))).length;
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

for (const path of LISTING_PAGES) {
  test(`${path}: no <a href="javascript:"> in main content or visible navigation`, async ({ page }) => {
    await gotoSettled(page, path);
    const bad = await page.evaluate(countJavascriptLinks);
    expect(bad, `${path} has <a href="javascript:"> in main content or visible navigation`).toBe(0);
    // 可見的 Vue 導覽本身也不得有 javascript: 動作連結
    expect(await page.locator('#adminShellApp nav a[href^="javascript:"]').count()).toBe(0);
  });

  test(`${path}: every visible <button> has accessible name`, async ({ page }) => {
    await gotoSettled(page, path);
    const buttons = await page.locator('button:visible').all();
    const missing = [];
    for (const b of buttons) {
      const ariaLabel = (await b.getAttribute('aria-label')) || '';
      const text = (await b.innerText()) || '';
      if (!ariaLabel.trim() && !text.trim()) {
        missing.push(await b.evaluate(el => el.outerHTML.slice(0, 200)));
      }
    }
    expect(missing, `buttons missing accessible name on ${path}: ${JSON.stringify(missing)}`).toEqual([]);
  });

  test(`${path}: no 'javacript:' typo`, async ({ page }) => {
    await gotoSettled(page, path);
    const html = await page.content();
    expect(html, `${path} contains 'javacript:' typo`).not.toContain('javacript:');
  });
}
