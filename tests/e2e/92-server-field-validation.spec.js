const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');
const p = '/adminPage/server';
const PORTS = Array.from({ length: 10 }, (_, i) => String(18940 + i));
const action = (scope, name) => scope.locator('[data-action="' + name + '"]');
const dialog = (page, name) => page.locator('.ant-modal:visible').filter({ has: page.locator('[data-dialog="' + name + '"]') });
const form = page => dialog(page, 'server-form');
const ok = modal => modal.locator('.ant-modal-footer .ant-btn-primary').click();
const field = (page, id) => page.locator('#server-' + id);
const msg = key => messages['serverStr.' + key];
let messages;

async function json(response) {
  const result = await response.json();
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.obj;
}
const post = async (page, endpoint, formData = {}) => json(await csrfPost(page, '/adminPage/' + endpoint, { form: formData }));
const records = async page => (await json(await page.request.get(p + '/pageData?limit=1000'))).records;
const preview = (page, id) => post(page, 'main/preview', { id, type: 'server' });
const rowOf = async (page, listen) => (await records(page)).find(r => r.listen === listen);

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await json(await page.request.get('/adminPage/i18n'))).messages;
});
// 以 listen 找出本檔用的列再刪，斷言失敗時也清得掉
test.afterEach(async ({ page }) => {
  for (const record of await records(page)) {
    if (PORTS.includes(record.listen)) await post(page, 'server/del', { id: record.id });
  }
});

async function saveRaw(page, server, locations = []) {
  const response = await csrfPost(page, '/adminPage/server/addOver', { form: {
    serverJson: JSON.stringify({ proxyType: 0, enable: true, ...server }),
    serverParamJson: '[]', locationJson: JSON.stringify(locations.map(l => ({ enable: 1, type: 0, ...l }))),
  } });
  return response.json();
}

test('new page shows field error for invalid server name', async ({ page }) => {
  await page.goto(p);
  await action(page, 'add-server').click();
  await field(page, 'port').fill('18940');
  await field(page, 'serverName').fill('a.test; error_log /tmp/x');
  await ok(form(page));
  await expect(page.locator('.ant-message-error')).toContainText(msg('invalidField') + ' serverName');
  await expect(form(page)).toBeVisible();
  expect(await rowOf(page, '18940')).toBeUndefined();
});

test('legacy page shows field error for invalid server name', async ({ page }) => {
  await page.goto(p + '?legacy=1');
  await page.locator('button[onclick="add()"]').click();
  await page.locator('#listen').fill('18941');
  await page.locator('#serverName').fill('a.test; error_log /tmp/x');
  await page.locator(".layui-layer button[onclick='addOver()']").click();
  await expect(page.locator('.layui-layer-msg')).toContainText(msg('invalidField') + ' serverName');
  expect(await rowOf(page, '18941')).toBeUndefined();
});

test('regex names and paths are saved and previewed', async ({ page }) => {
  const regexName = 'waf-skip.test ~^waf\\d+\\.test$';
  await page.goto(p);
  await action(page, 'add-server').click();
  await field(page, 'port').fill('18942');
  await field(page, 'serverName').fill(regexName);
  await action(form(page), 'add-location').click();
  const row = form(page).locator('[data-location-row]').last();
  await row.getByRole('textbox', { name: msg('listenPath'), exact: true }).fill('~ ^/api/(v1|v2)/');
  await row.getByRole('textbox', { name: msg('proxyTarget'), exact: true }).fill('http://127.0.0.1:18529/');
  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await ok(form(page));
  await json(await saved);
  await expect(form(page)).toBeHidden();
  const created = await rowOf(page, '18942');
  expect(created).toBeDefined();
  const conf = await preview(page, created.id);
  expect(conf).toContain('server_name ' + regexName + ';');
  expect(conf).toContain('location ~ ^/api/(v1|v2)/');

  const paths = ['~ "^/[0-9]{3}/"', '= /', '^~ /static/', '@fallback'];
  const result = await saveRaw(page, { listen: '18943', serverName: 'e628-paths.test' },
    paths.map(path => ({ path, value: 'http://127.0.0.1:18529/' })));
  expect(result.success, JSON.stringify(result)).toBe(true);
  const second = await rowOf(page, '18943');
  const secondConf = await preview(page, second.id);
  expect(secondConf).toContain('^/[0-9]{3}/');
});
