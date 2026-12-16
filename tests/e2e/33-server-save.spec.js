// server 儲存流程端對端:新增 → 存檔 → 重載驗證持久化 → 編輯 → enable 切換 → 刪除清理。
// 背景:此前沒有任何 spec 觸發過 /adminPage/server/addOver(儲存零覆蓋),
// 生產環境(PostgreSQL)儲存壞掉時測試照樣全綠。本 spec 同時被 playwright.pg.config.js
// 選入 PG smoke,於 PostgreSQL 上驗證同一條路徑。
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

test.describe('server 儲存流程 — 新增/編輯/enable 持久化', () => {
  const NAME = 'e2e-save-33.test';

  test('新增 → 存檔 → 編輯 → enable 切換 → 刪除,全程持久化', async ({ page }) => {
    await login(page);
    const row = page.locator('#app tr[data-row-key]', { hasText: NAME });
    const toggle = row.getByRole('switch');
    const form = page.locator('.ant-modal:visible:has([data-dialog=server-form])');

    async function reloadList() {
      // 先卸載上一頁，避免把存檔或刪除觸發的重新查詢當成本次載入。
      await page.goto('about:blank');
      const loaded = page.waitForResponse('**/adminPage/server/pageData*');
      await page.goto('/adminPage/server');
      expect((await (await loaded).json()).success).toBe(true);
      await expect(page.locator('[data-action=add-server]')).toBeEnabled();
    }

    async function save() {
      const response = page.waitForResponse('**/adminPage/server/addOver');
      await form.locator('.ant-modal-footer .ant-btn-primary').click();
      const saved = await response;
      expect(saved.ok()).toBeTruthy();
      expect((await saved.json()).success).toBe(true);
      await expect(form).toBeHidden();
    }

    await reloadList();
    await page.locator('[data-action=add-server]').click();
    await expect(form).toBeVisible();

    // 編輯視窗不應再有黑白名單綁定 UI
    await expect(page.locator("button[onclick='setDenyAllow()']")).toHaveCount(0);
    await expect(page.locator('#denyAllowDiv')).toHaveCount(0);
    await expect(form.getByRole('button', { name: /黑白名單|黑白名单|deny.?allow|blacklist|whitelist/i })).toHaveCount(0);
    await expect(form.locator('[id*=denyAllow], [data-action*=deny-allow]')).toHaveCount(0);
    await page.locator('#server-serverName').fill(NAME);
    await page.locator('#server-port').fill('9001');
    await save();

    await reloadList();
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('9001');
    await row.locator('[data-action=edit]').click();
    await expect(page.locator('#server-serverName')).toHaveValue(NAME);
    await page.locator('#server-port').fill('9002');
    await save();

    await reloadList();
    await expect(row).toContainText('9002');
    // Boolean 欄位 update 路徑曾在 PG 上失效
    await expect(toggle).toBeChecked();
    const enabled = page.waitForResponse('**/adminPage/server/setEnable*');
    await toggle.click();
    const enableResp = await enabled;
    expect(enableResp.ok()).toBeTruthy();
    expect((await enableResp.json()).success).toBe(true);

    await reloadList();
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();

    await row.locator('[data-action=del]').click();
    const deleted = page.waitForResponse('**/adminPage/server/del');
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();
    const delResp = await deleted;
    expect(delResp.ok()).toBeTruthy();
    expect((await delResp.json()).success).toBe(true);

    await reloadList();
    await expect(row).toHaveCount(0);
  });
});
