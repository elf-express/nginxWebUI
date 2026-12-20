const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

// 重演 2026-12-19 的現場：Playwright 判定「穩定」時確認框動畫還停在第一格，按下後動畫才往前走，放開時按鈕已移走。
test('確認框剛打開就按確認，不會因開啟動畫而落空', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    let held;
    const hold = () => {
      const box = document.querySelector('.ant-modal-confirm.ant-zoom-enter-active');
      if (box && !held) {
        held = box.getAnimations().find((a) => a.animationName);
        if (held) {
          held.pause();
          held.currentTime = 0;
          setTimeout(() => held.playState === 'paused' && held.play(), 400);
        }
      }
      requestAnimationFrame(hold);
    };
    requestAnimationFrame(hold);
    window.addEventListener('mousedown', () => {
      if (held && held.playState === 'paused') {
        held.currentTime = 80;
        held.play();
      }
    }, true);
  });
  await login(page);
  await page.route('**/conf/loadOrg', (route) => route.fulfill({
    json: { success: true, obj: { conf: 'events {}', fileList: [] } },
  }));
  await page.goto('/adminPage/conf');
  await page.waitForSelector('.generated-main .CodeMirror');
  await page.locator('[data-action="edit-mode"]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(page.locator('.edit-mode-banner')).toBeVisible();
});
