const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

// 重演 E-661 後續清單第 2 項：一般對話框的開啟動畫還停在第一格時就按下「新增參數」，
// 按下後動畫才往前走，放開時按鈕已移走，點擊落空、參數列沒有新增。
test('一般對話框剛打開就按新增參數，不會因開啟動畫而落空', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    let held;
    const hold = () => {
      const box = document.querySelector('[data-dialog="param-list"]')?.closest('.ant-modal.ant-zoom-enter-active');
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
  await page.goto('/adminPage/server');
  await page.locator('[data-action="add-server"]').click();
  await page.locator('#server-port').fill('18999');
  await page.locator('[data-action="server-params"]').click();
  const params = page.locator('.ant-modal:visible').filter({ has: page.locator('[data-dialog="param-list"]') });
  await params.locator('.param-toolbar button').first().click();
  await expect(params.locator('tr.ant-table-row')).toHaveCount(1);
});
