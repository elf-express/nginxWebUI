const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

test.describe('HTTP 參數分組顯示', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/http');
    await page.waitForSelector('.ant-collapse');
  });

  test('頁面使用可折疊分組佈局', async ({ page }) => {
    const collapse = page.locator('.ant-collapse');
    await expect(collapse).toBeVisible();

    // 應有多個分組
    const groups = page.locator('.ant-collapse-item');
    const count = await groups.count();
    expect(count).toBeGreaterThanOrEqual(2);
  });

  test('每個分組標題有參數數量 badge', async ({ page }) => {
    const badges = page.locator('.ant-collapse-header .group-count');
    const count = await badges.count();
    expect(count).toBeGreaterThanOrEqual(2);
  });

  test('gzip 分組包含 gzip 相關參數', async ({ page }) => {
    const content = await page.locator('.ant-collapse-item')
      .filter({ has: page.getByText('gzip_min_length', { exact: true }) })
      .locator('[data-http-id] td:first-child .literal').allTextContents();
    expect(content).toContain('gzip');
    expect(content).toContain('gzip_min_length');
    expect(content).toContain('gzip_types');
  });

  test('安全 Headers 分組包含 add_header 參數', async ({ page }) => {
    const values = await page.locator('.ant-collapse-item')
      .filter({ has: page.getByText(/^X-Frame-Options /) })
      .locator('[data-http-id]').filter({ has: page.getByText('add_header', { exact: true }) })
      .locator('td:nth-child(2) .literal').allTextContents();
    const content = values.map(value => value.split(' ')[0]);
    expect(content).toContain('X-Frame-Options');
    expect(content).toContain('X-Content-Type-Options');
  });

  test('分組可折疊/展開', async ({ page }) => {
    const first = page.locator('.ant-collapse-item').first();
    const title = first.locator('.ant-collapse-header');
    const table = first.locator('table').first();
    await expect(table).toBeVisible();
    await title.click();
    await expect(table).toBeHidden();
    await title.click();
    await expect(table).toBeVisible();
  });

  test('每個分組內有獨立的表格', async ({ page }) => {
    const tables = page.locator('.ant-collapse-content table');
    const count = await tables.count();
    expect(count).toBeGreaterThanOrEqual(2);
  });

});
