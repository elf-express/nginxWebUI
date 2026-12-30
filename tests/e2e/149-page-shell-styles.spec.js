/**
 * E-969：17 個後台頁面殼的版面由 css/adminPage/page-shell.css 提供，class 是 page-shell、page-shell-frame、page-shell-body。
 *
 * 保護的行為：每個頁面殼都換成新 class，內容區的定位、層級與外框讓出的上、左、右邊界一致，HTML 不再出現 layui 的版面 class。
 * 為什麼單元測試抓不到：版面由頁面殼、page-shell.css 與外框的 shell.css 疊加決定，jsdom 不排版，量不到內容區的實際位置。
 *
 * 不寫入伺服器資料，沒有要還原的東西。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const SHELL_PAGES = [
  'admin', 'basic', 'conf', 'crowdsecGuard', 'export', 'http', 'log', 'monitor', 'operateLog',
  'protectionCert', 'remote', 'server', 'siteResource', 'sso', 'stream', 'template', 'upstream',
];

test.describe('page shell layout', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page);
  });

  for (const name of SHELL_PAGES) {
    test(`layout of ${name}`, async ({ page }) => {
      await page.goto(`/adminPage/${name}`);
      await expect(page.locator('body[data-admin-shell=active]')).toHaveCount(1);

      await expect(page.locator('body.page-shell')).toHaveCount(1);
      await expect(page.locator('body.page-shell')).toHaveCSS('overflow-x', 'hidden');

      const content = page.locator('.page-shell-frame > .page-shell-body');
      await expect(content).toHaveCount(1);
      await expect(content).toHaveCSS('position', 'absolute');
      await expect(content).toHaveCSS('z-index', '900');
      await expect(content).toHaveCSS('box-sizing', 'border-box');

      const { box, shell } = await content.evaluate((el) => {
        const { top, left, right } = el.getBoundingClientRect();
        const inset = (side) => parseFloat(document.body.style.getPropertyValue(`--admin-shell-${side}`));
        return {
          box: { top, left, right },
          shell: { top: inset('top'), left: inset('left'), right: window.innerWidth - inset('right') },
        };
      });
      expect(box).toEqual(shell);

      const html = await page.content();
      expect(html).not.toContain('layui-layout');
      expect(html).not.toContain('layui-body');
    });
  }
});
