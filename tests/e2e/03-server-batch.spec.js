const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

async function openBatch(page, location = false) {
  await login(page);
  await page.goto('/adminPage/server');
  await page.locator('[data-action=add-server]').click();
  if (location) {
    await page.locator('[data-action=add-location]').click();
    await page.locator('[data-location-row] [data-action=location-params]').click();
  } else {
    await page.locator('[data-action=server-params]').click();
  }
  await page.locator('[data-dialog=param-list] [data-action=batch-input]').click();
  return page.locator('#batch-input-text');
}

test.describe('server 額外參數批量輸入', () => {
  test('server 設置額外參數 — 批量輸入可打開', async ({ page }) => {
    const textarea = await openBatch(page);
    await expect(textarea).toBeVisible();
  });

  test('server 額外參數批量輸入並提交', async ({ page }) => {
    const textarea = await openBatch(page);
    await textarea.fill('client_max_body_size 200m\nproxy_read_timeout 300s');
    await page.locator('[data-action=batch-confirm]').click();

    const rows = page.locator('[data-dialog=param-list] tr.ant-table-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first().locator('textarea').first()).toHaveValue('client_max_body_size');
    await expect(rows.last().locator('textarea').first()).toHaveValue('proxy_read_timeout');
  });
});

test.describe('location 額外參數批量輸入', () => {
  test('location 設置額外參數 — 批量輸入可打開', async ({ page }) => {
    const textarea = await openBatch(page, true);
    await expect(textarea).toBeVisible();
  });
});
