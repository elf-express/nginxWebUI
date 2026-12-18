const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

// 在 http 參數配置頁開啟全域參數面板,回傳 panel 已就緒的 page
async function openPanel(page) {
  await page.getByRole('button', { name: /设置http参数|設置http參數|HTTP params/ }).click();
  await page.waitForSelector('.panel-row input[type=checkbox]', { state: 'attached' });
}

async function reopenServerPanel(page) {
  await page.goto('/adminPage/http');
  await page.waitForSelector('table');
  await openPanel(page);
}

// 預設勾選多個 geoip 選項，確認警示後才會送出。
async function saveAndConfirm(page) {
  const saved = page.waitForResponse(r => r.url().endsWith('/adminPage/http/saveEnable'));
  await page.locator('[data-action=panel-save]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  expect((await (await saved).json()).success).toBe(true);
}

test.describe('http 參數配置頁 — 參數面板存檔', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/http');
    await page.waitForSelector('table');
  });

  test('取消一個 optional 項存檔後,重開該項未勾（enable 落 DB）', async ({ page }) => {
    await openPanel(page);

    // 取一個 optional(非 locked disabled、非 mutex)可安全取消的項並取消
    // (phase 3:locked 不可關 + 後端 enforce;mutex 會跳 warn)
    const row = page.locator('.panel-row[data-group=gzip]').first();
    const targetId = await row.getAttribute('data-http-id');
    expect(targetId).toBeTruthy();
    const checkbox = page.locator(`.panel-row[data-http-id="${targetId}"] input`);
    await expect(checkbox).toBeChecked();
    await row.locator('strong').click();
    await expect(checkbox).not.toBeChecked();
    try {
      await saveAndConfirm(page);
      await reopenServerPanel(page);
      await expect(checkbox).not.toBeChecked();
    } finally {
      await reopenServerPanel(page);
      if (!await checkbox.isChecked()) await row.locator('strong').click();
      await saveAndConfirm(page);
    }
  });

  test('存檔顯示後端 i18n 成功 toast（測試環境 nginxExe 未設 → 略過預檢照存）', async ({ page }) => {
    await openPanel(page);
    // 全勾含 geoip mutex → saveAndConfirm 會點掉 mutex 提示後真存
    await saveAndConfirm(page);
    const toast = page.locator('.ant-message-success');
    await expect(toast).toBeVisible();
    // 驗證 toast 文字為後端 i18n（httpParamSaved / httpParamPrecheckSkipped）,非空白/undefined
    const msg = await toast.textContent();
    expect(msg).toMatch(/已存|Saved/i);
    expect(msg).not.toContain('undefined');
  });

  test('panel 顯示「全域設定」警示提示', async ({ page }) => {
    await openPanel(page);
    const text = await page.evaluate(() => document.querySelector('.ant-modal').textContent);
    // 精確驗證新增的 httpParamGlobalHint(非說明裡泛泛的「全局」字):特徵是「套用到所有 server」
    expect(text).toMatch(/套用到所有 server|applies to all servers/i);
  });
});
