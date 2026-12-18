const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

async function openPanel(page) {
  await page.getByRole('button', { name: /设置http参数|設置http參數|HTTP params/ }).click();
  await page.waitForSelector('.panel-row input[type=checkbox]', { state: 'attached' });
}
async function reopenPanel(page) {
  await page.goto('/adminPage/http');
  await page.waitForSelector('table');
  await openPanel(page);
}
// 重新全選 + 存檔,把共用 DB 的 Http.enable 還原成全開
async function restoreAllEnabled(page) {
  await reopenPanel(page);
  for (const row of await page.locator('.panel-row').all()) {
    const cb = row.locator('input');
    if (await cb.isEnabled() && !await cb.isChecked()) await row.locator('strong').click();
  }
  const saved = page.waitForResponse(r => r.url().endsWith('/adminPage/http/saveEnable'));
  await page.locator('[data-action=panel-save]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  expect((await (await saved).json()).success).toBe(true);
}

test.describe('http 參數配置頁 — 參數面板三態 mode', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/http');
    await page.waitForSelector('table');
    await openPanel(page);
  });

  test('locked group(base/realip)的 checkbox 為 disabled', async ({ page }) => {
    const info = await page.evaluate(() => {
      const scope = document.querySelector('.ant-modal');
      const cbs = [...scope.querySelectorAll('.panel-row input[type=checkbox]')];
      const locked = cbs.filter((c) => ['base', 'realip'].includes(c.closest('.panel-row').dataset.group));
      return { lockedCount: locked.length, allDisabled: locked.every((c) => c.disabled) };
    });
    expect(info.lockedCount).toBeGreaterThan(0);   // 測試 DB 有 base/realip 指令
    expect(info.allDisabled).toBe(true);
  });

  test('後端 enforce:送空 checkedIds,locked 仍 enable=true', async ({ page }) => {
    try {
      const status = await page.evaluate(async () => {
        const res = await fetch('/adminPage/http/saveEnable', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': csrfToken() },
          body: 'checkedIds=',
        });
        return res.status;
      });
      expect(status).toBe(200);

      await reopenPanel(page);
      const lockedAllChecked = await page.evaluate(() => {
        const scope = document.querySelector('.ant-modal');
        const locked = [...scope.querySelectorAll('.panel-row input[type=checkbox]')]
          .filter((c) => ['base', 'realip'].includes(c.closest('.panel-row').dataset.group));
        return locked.length > 0 && locked.every((c) => c.checked);
      });
      expect(lockedAllChecked).toBe(true);   // enforce:locked 不受空送影響
      // 反向不變量:空 POST 確實生效(optional gzip 被打成未勾),證明非 no-op
      const gzipUnchecked = await page.evaluate(() => {
        const scope = document.querySelector('.ant-modal');
        const gzip = scope.querySelector('.panel-row[data-group="gzip"] input[type=checkbox]');
        return gzip ? gzip.checked : null;
      });
      expect(gzipUnchecked).toBe(false);
    } finally {
      await restoreAllEnabled(page);
    }
  });

  test('mutex group(geoip)勾 >1 → 存檔跳 confirm', async ({ page }) => {
    const rows = page.locator('.panel-row[data-group=geoip]');
    expect(await rows.count()).toBeGreaterThan(1);
    for (const row of await rows.all()) {
      if (!await row.locator('input').isChecked()) await row.locator('strong').click();
    }
    await page.locator('[data-action=panel-save]').click();
    const confirmBox = page.locator('.ant-modal-confirm');
    await expect(confirmBox).toBeVisible();
    const txt = await confirmBox.textContent();
    expect(txt).toMatch(/擇一|择一|三選一|三选一|一起|memory|耗記憶|耗内存/i);
  });

  test('optional group(gzip)可正常 toggle', async ({ page }) => {
    const gzip = await page.evaluate(() => {
      const scope = document.querySelector('.ant-modal');
      const c = scope.querySelector('.panel-row[data-group="gzip"] input[type=checkbox]');
      return c ? { disabled: c.disabled, group: c.closest('.panel-row').dataset.group } : null;
    });
    expect(gzip).not.toBeNull();
    expect(gzip.disabled).toBe(false);   // optional 不 disabled
  });

  test('checkbox 點擊取消後能再勾回', async ({ page }) => {
    const label = page.locator('.panel-row[data-group=gzip]').first();
    const cb = label.locator('input[type=checkbox]');
    await expect(cb).toBeChecked();       // gzip 預設 enable
    await label.locator('strong').click();
    await expect(cb).not.toBeChecked();   // 點一下取消
    await label.locator('strong').click();
    await expect(cb).toBeChecked();       // 再點勾回 ← 修復前這裡會失敗
    await label.locator('strong').click();
    await expect(cb).not.toBeChecked();   // 再來回一次確保穩定
    await label.locator('strong').click();
    await expect(cb).toBeChecked();
  });
});
