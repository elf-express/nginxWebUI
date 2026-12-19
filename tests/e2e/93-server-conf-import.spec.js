const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');
const MARKER = 'e629-';

async function json(response) {
  const result = await response.json();
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.obj;
}
const post = async (page, endpoint, form = {}) => json(await csrfPost(page, '/adminPage/' + endpoint, { form }));
const data = async (page, keywords = '') => json(await page.request.get('/adminPage/server/pageData', { params: { keywords, limit: 100 } }));
const preview = (page, id) => post(page, 'main/preview', { id, type: 'server' });
// 去重讓匯入不再冪等，殘留的 e629- 資料會讓後面的筆數對不上，所以前後都清
const clean = async page => {
  for (const row of (await data(page, MARKER)).records) await post(page, 'server/del', { id: row.id });
};

test.beforeEach(async ({ page }) => {
  await login(page);
  await clean(page);
});
test.afterEach(async ({ page }) => {
  await clean(page);
});

async function save(page, fields) {
  await post(page, 'server/addOver', {
    serverJson: JSON.stringify({ proxyType: 0, ...fields }),
    locationJson: '[]', serverParamJson: '[]',
  });
  return (await data(page, fields.serverName)).records.find(r => r.listen === fields.listen).id;
}

test('https redirect uses first listen port', async ({ page }) => {
  const ssl = { serverName: MARKER + 'redirect.test', ssl: 1, rewrite: 1, rewriteListen: '18080' };
  const bracketed = await save(page, { ...ssl, listen: '[::1]:18443' });
  expect(await preview(page, bracketed)).toContain('return 301 https://$host:18443$request_uri;');
  const ranged = await save(page, { ...ssl, listen: '18443-18445' });
  const text = await preview(page, ranged);
  expect(text).toContain('https://$host:18443$request_uri');
  expect(text).not.toContain('18443-18445$request_uri');
});

test('server param position 1 goes first', async ({ page }) => {
  await post(page, 'server/addOver', {
    serverJson: JSON.stringify({ proxyType: 0, serverName: MARKER + 'position.test', listen: '18081' }),
    locationJson: '[]',
    serverParamJson: JSON.stringify([
      { name: 'set', value: '$e629 1', position: 1 },
      { name: 'client_max_body_size', value: '1m', position: 0 },
    ]),
  });
  const id = (await data(page, MARKER + 'position.test')).records[0].id;
  const text = await preview(page, id);
  expect(text.indexOf('set $e629 1;')).toBeGreaterThan(-1);
  expect(text.indexOf('set $e629 1;')).toBeLessThan(text.indexOf('server_name'));
  expect(text.indexOf('client_max_body_size 1m;')).toBeGreaterThan(text.indexOf('listen'));
});

const fixture = name => path.join(__dirname, 'fixtures', name);
const importResult = async (page, ...numbers) => {
  const { messages } = await json(await page.request.get('/adminPage/i18n'));
  return numbers.reduce((text, n, i) => text.replace('{' + i + '}', n), messages['serverStr.importResult']);
};

test('import reports counts and skips duplicates', async ({ page }) => {
  await page.goto('/adminPage/server');
  const modal = page.locator('.ant-modal:visible').filter({ has: page.locator('[data-dialog=import]') });
  const send = async text => {
    await page.locator('[data-action=import]').click();
    await modal.locator('#import-path').fill(fixture('e629-import-three.conf'));
    await modal.locator('[data-action=do-import]').click();
    await expect(page.locator('.ant-message-notice').filter({ hasText: text })).toBeVisible();
  };
  await send(await importResult(page, 2, 1, 0, 1, 0));
  const names = (await data(page, MARKER)).records.map(r => r.serverName).sort();
  expect(names).toEqual([MARKER + 'a.test', MARKER + 'b.test']);
  await send(await importResult(page, 0, 3, 2, 1, 0));
  expect((await data(page, MARKER)).records).toHaveLength(2);
});

test('legacy import shows result then reloads', async ({ page }) => {
  await page.goto('/adminPage/server?legacy=1');
  await page.evaluate(() => { window.__e629 = 1; });
  await page.locator('button[onclick="openImport()"]').click();
  await page.locator('#nginxPath').fill(fixture('e629-import-legacy.conf'));
  await page.locator('button[onclick="importServer()"]').click();
  const dialog = page.locator('.layui-layer-dialog .layui-layer-content');
  await expect(dialog).toHaveText(await importResult(page, 1, 0, 0, 0, 0));
  expect(await page.evaluate(() => window.__e629)).toBe(1);
  await page.locator('.layui-layer-dialog .layui-layer-btn0').click();
  await expect.poll(() => page.evaluate(() => window.__e629)).toBeUndefined();
  await expect(page.locator('table').first()).toContainText(MARKER + 'legacy.test');
});

test('pure ipv6 import previews a single listen line', async ({ page }) => {
  const result = await post(page, 'server/importServer', { nginxPath: fixture('e629-import-ipv6.conf') });
  expect(result).toBe(await importResult(page, 1, 0, 0, 0, 0));
  const row = (await data(page, MARKER + 'v6')).records[0];
  expect(row.listen).toBe('[::]:18634');
  const lines = (await preview(page, row.id)).split('\n').map(l => l.trim()).filter(l => l.startsWith('listen '));
  expect(lines).toEqual(['listen [::]:18634 ssl;']);
});
