const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

test.describe('參數模板分組編輯器', () => {
  test('新增彈窗含分組下拉且參數 textarea 高度約 40px', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/template');
    await page.locator('#app button', { hasText: /添加参数模板|添加參數模板|Add parameter template/ }).click();
    await page.waitForSelector('.ant-modal', { state: 'visible' });
    const dialog = page.locator('.ant-modal:visible');
    // #groupName is the ant Select's inner input; assert presence + name input visibility
    await expect(page.locator('#groupName')).toBeAttached();
    await expect(page.locator('#name')).toBeVisible();
    // multi-select context tags (replaces single #def <select>)
    await expect(page.locator('#defTags')).toBeAttached();
    await expect(page.locator('#defTags input[name=defTag]')).toHaveCount(7);
    // Group dropdown should be rendered in the dialog (label + ant Select)
    await expect(dialog.getByText(/分组|分組|Group/).first()).toBeVisible();

    // add one param row
    await dialog.locator('button', { hasText: /添加参数|添加參數|Add parameter/ }).click();
    const ta = page.locator('#paramList textarea').first();
    await expect(ta).toBeVisible();
    const box = await ta.boundingBox();
    expect(box.height).toBeLessThanOrEqual(56); // 40px + padding
    expect(box.height).toBeGreaterThanOrEqual(32);

    // HTTP-only directive "if" → stream/tcp/udp tags disabled (safety lock)
    await ta.fill('if');
    await page.locator('#paramList textarea').nth(1).fill('($x) { return 403; }');
    await expect(page.locator('#defTags input[name=defTag][value=stream]')).toBeDisabled();
    await expect(page.locator('#defTags input[name=defTag][value=server1]')).toBeDisabled();
    await expect(page.locator('#defTags input[name=defTag][value=server]')).toBeEnabled();
  });

  test('列表存在分組 collapse（含 CORS 或 compress）', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/template');
    const title = page.locator('#app .ant-collapse-header');
    await expect(title.first()).toBeVisible();
    const text = await page.locator('#app .ant-collapse').innerText();
    expect(text.length).toBeGreaterThan(20);
    // Seed groups should include cors/compress-related content (case-insensitive)
    expect(/cors|compress|gzip|跨域|壓縮|压缩/i.test(text)).toBeTruthy();
  });
});
