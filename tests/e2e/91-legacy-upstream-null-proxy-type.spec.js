// E-615: legacy upstream rows may keep proxy_type NULL (the startup backfill no longer rewrites it).
// The old Layui page (?legacy=1) must treat NULL as http, like the Vue page: list column says http/https,
// the edit form selects http/https with the tactics field visible and saves, and block rows open in the
// http-upstream context.
const { test, expect } = require('@playwright/test');
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const { login, TEST_DATA_DIR } = require('./helpers');

const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');
const LEGACY = { id: 'e615legacy', name: 'e615_null_legacy' };
const BLOCK = { id: 'e615block', name: 'e615_null_block' };
const SERVER_ID = 'e615srv';

function withDb(fn) {
  const db = new DatabaseSync(DB_FILE);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function cleanup() {
  withDb((db) => {
    db.prepare('DELETE FROM upstream_server WHERE upstream_id IN (?, ?)').run(LEGACY.id, BLOCK.id);
    db.prepare('DELETE FROM upstream WHERE id IN (?, ?)').run(LEGACY.id, BLOCK.id);
  });
}

function seed() {
  cleanup();
  withDb((db) => {
    const now = String(Date.now());
    db.prepare("INSERT INTO upstream(id,name,proxy_type,monitor,config_mode,raw_content,tactics,seq,create_time,update_time)"
      + " VALUES(?,?,NULL,'0','legacy',NULL,'',?,?,?)").run(LEGACY.id, LEGACY.name, now, now, now);
    db.prepare("INSERT INTO upstream(id,name,proxy_type,monitor,config_mode,raw_content,seq,create_time,update_time)"
      + " VALUES(?,?,NULL,'0','block',?,?,?,?)").run(BLOCK.id, BLOCK.name, '\n    server 10.6.15.2:80;\n', now, now, now);
    db.prepare("INSERT INTO upstream_server(id,upstream_id,server,port,weight,fail_timeout,max_fails,status,monitor_status,enable,create_time,update_time)"
      + " VALUES(?,?,'10.6.15.1','8080','1','10','1','none','-1','1',?,?)").run(SERVER_ID, LEGACY.id, now, now);
  });
}

function proxyTypeOf(id) {
  return withDb((db) => db.prepare('SELECT proxy_type FROM upstream WHERE id = ?').get(id).proxy_type);
}

function row(page, name) {
  return page.locator('tbody tr').filter({ has: page.locator('td', { hasText: new RegExp(`^${name}$`) }) });
}

// the description cell also has an "edit" button, so pick the row action by its handler
function editButton(page, id) {
  return page.locator(`button[onclick="edit('${id}', false)"]`);
}

test.describe('E-615 legacy upstream page with NULL proxy_type', () => {
  test.beforeEach(seed);
  test.afterEach(cleanup);

  test('list shows http/https, edit selects http with tactics visible and saves as 0', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/upstream?legacy=1&keywords=e615_null');
    expect(proxyTypeOf(LEGACY.id)).toBeNull();

    // soft: keep going so a failure here still shows what the edit form does
    await expect.soft(row(page, LEGACY.name).locator('td').nth(1)).toHaveText('http/https');
    await expect.soft(row(page, BLOCK.name).locator('td').nth(1)).toHaveText('http/https');

    await editButton(page, LEGACY.id).click();
    const windowDiv = page.locator('#windowDiv');
    await expect(windowDiv).toBeVisible();
    await expect(page.locator('#name')).toHaveValue(LEGACY.name);
    expect(await page.locator('#proxyType').inputValue()).toBe('0');
    // layui renders the visible select as an input next to the hidden <select>
    await expect(page.locator('#proxyType + .layui-form-select input')).toHaveValue('http/https');
    // #tacticsDiv only holds floated children (zero-height box), so check display and the rendered select
    await expect(page.locator('#tacticsDiv')).not.toHaveCSS('display', 'none');
    await expect(page.locator('#tacticsDiv .layui-form-select')).toBeVisible();
    await test.info().attach('legacy-edit-null-proxy-type', { body: await page.screenshot(), contentType: 'image/png' });

    // success reloads the page (its response body is gone by then); a rejected save would stay and show a message
    const reloaded = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() });
    await windowDiv.getByRole('button', { name: /^(提交|Submit)$/ }).click();
    await reloaded;
    await page.waitForLoadState('load');
    expect(proxyTypeOf(LEGACY.id)).toBe('0');
    await expect(row(page, LEGACY.name).locator('td').nth(1)).toHaveText('http/https');
    await test.info().attach('legacy-list-after-save', { body: await page.screenshot(), contentType: 'image/png' });
  });

  test('block row with NULL proxy_type opens the block editor in http-upstream context', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/upstream?legacy=1&keywords=e615_null');
    await page.evaluate(() => {
      const original = window.blockEditor.open;
      window.__e615Contexts = [];
      window.blockEditor.open = (options) => {
        window.__e615Contexts.push(options.context);
        return original(options);
      };
    });

    await editButton(page, BLOCK.id).click();
    await expect.poll(() => page.evaluate(() => window.__e615Contexts)).toEqual(['http-upstream']);
    await test.info().attach('legacy-block-null-proxy-type', { body: await page.screenshot(), contentType: 'image/png' });
  });
});
