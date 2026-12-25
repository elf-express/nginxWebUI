const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_DATA_DIR } = require('./helpers');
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

// ---- 編輯時送 location id（Task 5）----
const row = (page, id) => page.locator('[data-row-key="' + id + '"]');
const detailOf = async (page, id) => json(await page.request.get(p + '/detail', { params: { id } }));

async function seedWithDescr(page, listen, name, path = '/a') {
  const result = await saveRaw(page, { listen, serverName: name }, [{ path, value: 'http://127.0.0.1:18529/' }]);
  expect(result.success, JSON.stringify(result)).toBe(true);
  const created = await rowOf(page, listen);
  const location = (await detailOf(page, created.id)).locationList[0];
  await post(page, 'server/setLocationDescr', { id: location.id, descr: 'e628-d' });
  return { id: created.id, locationId: location.id };
}
const addOverRequest = page => page.waitForResponse('**/adminPage/server/addOver');
const sentLocations = async response => JSON.parse(new URLSearchParams(response.request().postData()).get('locationJson'));
async function openNew(page, id, mode) {
  await page.goto(p);
  await action(row(page, id), mode).click();
  if (mode === 'clone') await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(field(page, 'port')).not.toHaveValue('');
}
const pathInput = scope => scope.locator('[data-location-row]').first().getByRole('textbox', { name: msg('listenPath'), exact: true });
async function openLegacy(page, name, id, mode) {
  await page.goto(p + '?legacy=1&keywords=' + name);
  if (mode === 'clone') {
    page.once('dialog', d => d.accept());
    await page.locator(`button[onclick="clone('${id}')"]`).click();
  } else {
    await page.locator(`button[onclick="edit('${id}', false)"]`).click();
  }
  await expect(page.locator('#itemList tr').first()).toBeVisible();
}
// 成功存檔後舊頁會重載、回應本文會丟失；用 route 在重載前讀下請求與回應，等重載後回傳送出的 location
async function saveLegacyForm(page) {
  const url = '**/adminPage/server/addOver';
  let done;
  const outcome = new Promise((resolve, reject) => { done = { resolve, reject }; });
  outcome.catch(() => {});
  await page.route(url, async route => {
    try {
      const response = await route.fetch();
      const sent = JSON.parse(new URLSearchParams(route.request().postData()).get('locationJson'));
      const result = await response.json();
      await route.fulfill({ response });
      done.resolve({ sent, result });
    } catch (e) {
      done.reject(e);
      throw e;
    }
  });
  const reload = page.waitForEvent('load');
  reload.catch(() => {});
  await page.locator(".layui-layer button[onclick='addOver()']").click();
  const { sent, result } = await outcome;
  expect(result.success, JSON.stringify(result)).toBe(true);
  await reload;
  await page.unroute(url);
  return sent;
}

test('new page keeps location description after path change', async ({ page }) => {
  const { id, locationId } = await seedWithDescr(page, '18944', 'e628-new-path.test');
  await openNew(page, id, 'edit');
  await pathInput(form(page)).fill('/b');
  const saved = addOverRequest(page);
  await ok(form(page));
  const response = await saved;
  expect((await sentLocations(response))[0].id).toBe(locationId);
  const location = (await detailOf(page, id)).locationList[0];
  expect(location.path).toBe('/b');
  expect(location.descr).toBe('e628-d');
});

test('legacy page keeps location description after path change', async ({ page }) => {
  const name = 'e628-legacy-path.test';
  const { id, locationId } = await seedWithDescr(page, '18945', name);
  await openLegacy(page, name, id, 'edit');
  await page.locator('#itemList input[name=path]').first().fill('/b');
  expect((await saveLegacyForm(page))[0].id).toBe(locationId);
  const location = (await detailOf(page, id)).locationList[0];
  expect(location.path).toBe('/b');
  expect(location.descr).toBe('e628-d');
});

test('legacy edit sends location ids and added row has none', async ({ page }) => {
  const name = 'e628-legacy-add.test';
  const { id, locationId } = await seedWithDescr(page, '18946', name);
  await openLegacy(page, name, id, 'edit');
  await page.locator('button[onclick="addItem()"]').click();
  const added = page.locator('#itemList tr').nth(1);
  await added.locator('input[name=path]').fill('/added');
  await added.locator('input[name=value]').fill('http://127.0.0.1:18529/');
  const sent = await saveLegacyForm(page);
  expect(sent).toHaveLength(2);
  expect(sent[0].id).toBe(locationId);
  expect(sent[1]).not.toHaveProperty('id');
  expect((await detailOf(page, id)).locationList).toHaveLength(2);
});

test('clone sends no location ids on both pages', async ({ page }) => {
  const name = 'e628-clone.test';
  const { id } = await seedWithDescr(page, '18947', name);
  await openNew(page, id, 'clone');
  const saved = addOverRequest(page);
  await ok(form(page));
  const response = await saved;
  const sent = await sentLocations(response);
  await json(response);
  expect(sent).toHaveLength(1);
  for (const location of sent) expect(location).not.toHaveProperty('id');

  await openLegacy(page, name, id, 'clone');
  const legacySent = await saveLegacyForm(page);
  expect(legacySent).toHaveLength(1);
  for (const location of legacySent) expect(location).not.toHaveProperty('id');
  expect((await records(page)).filter(r => r.listen === '18947')).toHaveLength(3);
});

test('null path location opens and saves on both pages', async ({ page }) => {
  const name = 'e628-null-path.test';
  const { id } = await seedWithDescr(page, '18948', name);
  await page.route('**/adminPage/server/detail*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.obj && body.obj.locationList && body.obj.locationList.length) body.obj.locationList[0].path = null;
    await route.fulfill({ response, json: body });
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e));

  await openLegacy(page, name, id, 'edit');
  expect(errors).toHaveLength(0);
  await expect(page.locator('#itemList input[name=path]').first()).toHaveValue('');
  await page.locator('#itemList input[name=path]').first().fill('/x');
  await saveLegacyForm(page);
  await expect.poll(async () => (await detailOf(page, id)).locationList[0].path).toBe('/x');

  await openNew(page, id, 'edit');
  await pathInput(form(page)).fill('/y');
  const saved = addOverRequest(page);
  await ok(form(page));
  await saved;
  await expect.poll(async () => (await detailOf(page, id)).locationList[0].path).toBe('/y');
});

// 啟動掃描只讀這次啟動的 stdout（startApp 會重建檔案），檔案由非同步串流寫入，所以用 poll
function readStdout() {
  try {
    return fs.readFileSync(path.join(TEST_DATA_DIR, 'server-stdout.log'), 'utf8');
  } catch (e) {
    return '';
  }
}

test('startup log reports clean server data check', async () => {
  await expect.poll(readStdout, { timeout: 15000 }).toContain('Server data check: 0 issue(s)');
  expect(readStdout()).not.toContain('Server data check failed');
  expect(readStdout()).not.toContain('is invalid; edit it on the Reverse Proxy page');
});
