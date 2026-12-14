const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const MIGRATED_PAGES = ['/adminPage/export', '/adminPage/operateLog', '/adminPage/log', '/adminPage/sso'];
// Vue 版頁面要等內容掛載完才檢查
const SPA_PAGES = ['/adminPage/basic', ...MIGRATED_PAGES];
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
  ...SPA_PAGES,
];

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

test('icon-only buttons on migrated pages have aria-label', async ({ page }) => {
  for (const path of MIGRATED_PAGES) {
    await gotoSettled(page, path);
    if (path === '/adminPage/log') {
      await page.locator('#app button.ant-btn-primary').click();
      // 對話框由 Teleport 掛到 #app 外，先確認選檔按鈕存在。
      await expect(page.getByRole('dialog').locator('#log-path + button')).toBeVisible();
    }
    const missing = await page.locator('#app button, [role="dialog"] button').evaluateAll(buttons =>
      buttons.filter(b => !b.textContent.trim() && !b.getAttribute('aria-label')?.trim())
        .map(b => b.outerHTML.slice(0, 200))
    );
    expect(missing, `icon-only buttons missing aria-label on ${path}`).toEqual([]);
  }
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
