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
        }
      }
      requestAnimationFrame(hold);
    };
    requestAnimationFrame(hold);
    window.addEventListener('mousedown', () => {
      if (held && held.playState === 'paused') {
        held.currentTime = held.effect.getComputedTiming().duration * (80 / 300);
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
  // 開啟動畫約 300ms 就結束；slowMo 1200 時點擊會晚於動畫，測不到落空，所以把動畫拉長。
  await page.addStyleTag({ content: '.ant-modal-confirm.ant-zoom-enter-active { animation-duration: 600s !important; }' });
  await page.locator('[data-action="edit-mode"]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(page.locator('.edit-mode-banner')).toBeVisible();
});
