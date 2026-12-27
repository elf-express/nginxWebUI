const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_DATA_DIR } = require('./helpers');
const { expectedOf } = require('./fixtures/e558-expected');

const p = '/adminPage/http';
const badMap = { header: 'map $http_x $e551_e', rawContent: 'default 0;\nx {' };
let messages;

async function httpPost(page, endpoint, form) {
  return (await csrfPost(page, p + '/' + endpoint, { form })).json();
}

async function pageData(page) {
  const response = await page.request.get(p + '/pageData');
  expect(response.status()).toBe(200);
  const result = await response.json();
  expect(result.success).toBe(true);
  return result.obj;
}

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});

test('api pageData shape', async ({ page }) => {
  const before = await pageData(page);
  const original = new Set([...before.groups.flatMap(g => g.items), ...before.maps].map(row => row.id));
  const rawContent = '\n  default 0;\n';
  const value = '$http_y $e551_old { default 1; }';
  try {
    expect((await httpPost(page, 'addOver', { name: 'e551_custom', value: '1' })).success).toBe(true);
    expect((await httpPost(page, 'saveBlock', { header: 'map $http_x $e551_blk', rawContent })).success).toBe(true);
    expect((await httpPost(page, 'addOver', { name: 'map', value })).success).toBe(true);
    const data = await pageData(page);
    expect(Object.keys(data).sort()).toEqual(['groups', 'isLinux', 'lockedGroups', 'maps', 'missingRequiredModules', 'mutexGroups']);
    const fixed = ['base', 'realip', 'geoip', 'gzip', 'brotli', 'headers', 'proxy', 'logging', '_custom'];
    const names = data.groups.map(g => g.groupName);
    expect(names).toEqual([...fixed.filter(n => names.includes(n)), ...names.filter(n => !fixed.includes(n))]);
    const custom = data.groups.find(g => g.groupName === '_custom');
    expect(custom.displayName).toBe(messages['httpGroup.custom']);
    expect(custom.items).toContainEqual(expect.objectContaining({ name: 'e551_custom', value: '1' }));
    expect(data.maps).toContainEqual(expect.objectContaining({ header: 'map $http_x $e551_blk', body: rawContent, legacy: false }));
    expect(data.maps).toContainEqual(expect.objectContaining({ header: expect.stringMatching(/^map /), body: value, legacy: true }));
    expect(data.lockedGroups).toEqual(['base', 'realip']);
    expect(data.mutexGroups).toEqual(['geoip']);
  } finally {
    const data = await pageData(page);
    const created = [
      ...data.groups.flatMap(g => g.items).filter(row => row.name === 'e551_custom'),
      ...data.maps.filter(row => row.header === 'map $http_x $e551_blk' || row.body === value),
    ];
    for (const { id } of created) {
      if (!original.has(id)) expect((await httpPost(page, 'del', { id })).success).toBe(true);
    }
  }
});

test('api guide without flags or json', async ({ page }) => {
  expect(messages['commonStr.IncompleteEntry']).toBeTruthy();
  const ids = data => new Set([...data.groups.flatMap(g => g.items), ...data.maps].map(row => row.id));
  const before = ids(await pageData(page));
  const ok = await httpPost(page, 'addGiudeOver', { json: '[]' });
  expect(ok.success, ok.msg).toBe(true);
  expect(ids(await pageData(page))).toEqual(before);
  const missing = await httpPost(page, 'addGiudeOver', {});
  expect(missing.success).toBe(false);
  expect(missing.msg).toBe(messages['commonStr.IncompleteEntry']);
  expect(ids(await pageData(page))).toEqual(before);
});

test('api map errors carry line and column', async ({ page }) => {
  const saved = await httpPost(page, 'saveBlock', badMap);
  expect(saved.success).toBe(false);
  expect(saved.obj).toEqual({ line: 2, column: expect.any(Number) });
  expect(saved.msg).toBe(messages['blockEditorStr.invalidBlock'].replace('{0}', '2').replace('{1}', String(saved.obj.column)));
  const parsed = await httpPost(page, 'parseBlock', { text: 'map $a $e551_p {\n}}' });
  expect(parsed.success).toBe(false);
  expect(parsed.obj).toEqual({ line: 2, column: 2 });
  const reserved = await httpPost(page, 'saveBlock', { header: 'map $remote_addr $nwu_allowlist', rawContent: 'default 0;' });
  expect(reserved.success).toBe(false);
  expect(reserved.msg).toBe(messages['httpMapStr.reservedVariable'].replace('{0}', '$nwu_allowlist'));
  expect(reserved.obj?.line).toBeUndefined();
});

test('legacy map editor still shows text error', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const saved = await httpPost(page, 'saveBlock', badMap);
  await page.goto(p + '?legacy=1');
  await page.locator('#httpMapAdd').click();
  await page.locator('#blockHeader').fill(badMap.header);
  await page.locator('#blockBody').fill(badMap.rawContent);
  await page.locator('#blockSave').click();
  await expect(page.locator('#blockError')).toHaveText(saved.msg);
  expect(errors).toEqual([]);
});

test('default is Vue', async ({ page }) => {
  await page.goto(p);
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.http']);
  await expect(page.locator('#app .spa-breadcrumb .ant-breadcrumb-link')).toHaveText(
    [messages['commonStr.home'], messages['menuStr.http']]);
  await expect(page.locator('script[src*="/js/spa/http.js"]')).toHaveCount(1);
  await expect(page.locator('.layui-collapse, #windowDiv, script[src*="/js/adminPage/http/index.js"], script[src*="blockEditor.js"], script[src*="batchParamParser.js"], script[src*="select_template.js"]')).toHaveCount(0);
});

test('legacy=1 is legacy', async ({ page }) => {
  await page.goto(p + '?legacy=1');
  await expect(page.locator('.layui-collapse')).toBeVisible();
  await expect(page.locator('#guideDiv')).toHaveCount(1);
  await expect(page.locator('script[src*="/js/adminPage/http/index.js"]')).toHaveCount(1);
  await expect(page.locator('#app')).toHaveCount(0);
});

for (const [name, url, status] of [
  ['bundle 404 falls back once', '**/js/spa/http.js*', 404],
  ['i18n 500 falls back once', '**/adminPage/i18n*', 500],
  ['pageData 404 falls back to legacy', '**/adminPage/http/pageData*', 404],
]) {
  test(name, async ({ page }) => {
    const navigations = [];
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    await page.route(url, route => route.fulfill({ status }));
    await page.goto(p, { waitUntil: 'commit' });
    await expect(page).toHaveURL(/legacy=1/);
    await expect(page.locator('.layui-collapse')).toBeVisible();
    expect(navigations).toHaveLength(2); // 初次進入及一次回落
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const url = '**/adminPage/http/pageData*';
  await page.route(url, route => route.fulfill({ status: 500 }));
  await page.goto(p);
  const alert = page.locator('#app .ant-alert-error');
  await expect(alert).toContainText(messages['spaStr.loadFailed']);
  const reload = alert.getByRole('button');
  expect((await reload.innerText()).replace(/\s/g, '')).toBe(messages['spaStr.reload'].replace(/\s/g, ''));
  await page.unroute(url);
  await reload.click();
  await expect(page.locator('#app .ant-collapse')).toBeVisible();
});

const action = (scope, key) => scope.locator('[data-action="' + key + '"]');
const dialog = page => page.locator('.ant-modal:visible').last();
const confirm = page => page.locator('.ant-modal-confirm:visible');
const submit = page => dialog(page).locator('.ant-modal-footer .ant-btn-primary').click();
const close = page => dialog(page).locator('.ant-modal-close').click();
const toast = (page, text) => page.locator('.ant-message-notice').filter({ hasText: text }).last();
const row = (page, name) => page.locator('tr[data-http-id]').filter({ has: page.getByText(name, { exact: true }) });
const mapRow = (page, name) => page.locator('tr[data-map-id]').filter({ hasText: name });
const flat = data => data.groups.flatMap(g => g.items);
const noSpaces = text => text.replace(/\s/g, '');
const matches = endpoint => request => new URL(request.url()).pathname === p + '/' + endpoint;
const refreshed = page => page.waitForResponse(matches('pageData'));
const payload = request => Object.fromEntries(new URLSearchParams(request.postData()));

async function post(page, endpoint, form) {
  const result = await httpPost(page, endpoint, form);
  expect(result.success, result.msg).toBe(true);
  return result.obj;
}

// 白名單之後沒有任何 API 能建立動態組，直接改 SQLite（82 只在 SQLite 設定跑，寫法同 74-spa-remote-ops）
// timeout：Node 預設不等鎖（busy_timeout 0），伺服器正常的毫秒級讀寫一撞到就丟 database is locked，所以等最多 5 秒
function withDb(fn, readOnly = false) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(TEST_DATA_DIR + '/sqlite.db', { readOnly, timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function setGroup(name, groupName, unit) {
  withDb(db => {
    const group = db.prepare('UPDATE http SET group_name = ? WHERE name = ?').run(groupName, name);
    expect(group.changes).toBe(1);
    if (unit !== undefined) {
      expect(db.prepare('UPDATE http SET unit = ? WHERE name = ?').run(unit, name).changes).toBe(1);
    }
  });
}

function rowOf(id) {
  return withDb(db => db.prepare('SELECT seq, unit, group_name FROM http WHERE id = ?').get(id), true);
}

const groupOf = (data, id) => data.groups.find(g => g.items.some(item => item.id === id));
const idOf = async (page, name) => flat(await pageData(page)).find(item => item.name === name).id;

async function open(page, legacy = false) {
  await page.goto(p + (legacy ? '?legacy=1' : ''));
  await page.locator(legacy ? '.layui-collapse' : '#app .ant-collapse').first().waitFor();
}

async function preview(page) {
  const data = await (await csrfPost(page, '/adminPage/main/preview', { form: { type: 'http' } })).json();
  expect(data.success).toBe(true);
  return data.obj;
}

async function choose(page, key, ok) {
  await expect(confirm(page)).toContainText(messages[key]);
  await confirm(page).locator(ok ? '.ant-btn-primary' : '.ant-btn-default').click();
  await expect(confirm(page)).toHaveCount(0);
}

async function toggle(page, target, isMap = false) {
  const id = await target.getAttribute(isMap ? 'data-map-id' : 'data-http-id');
  const control = target.getByRole('switch');
  await expect(control).toHaveAttribute('aria-checked', 'true');
  await expect(control.locator('.ant-switch-inner-checked')).toHaveText(messages['commonStr.open']);
  const request = page.waitForRequest(matches('setEnable'));
  const done = refreshed(page);
  await control.click();
  expect(payload(await request)).toEqual({ id, enable: '0' });
  await done;
  await expect(control).toHaveAttribute('aria-checked', 'false');
  await expect(control.locator('.ant-switch-inner-unchecked')).toHaveText(messages['commonStr.close']);
  const data = await pageData(page);
  expect((isMap ? data.maps : flat(data)).find(r => r.id === id).enable).toBe(false);
  for (const error of ['x', messages['commonStr.errorInfo']]) {
    await page.route('**/http/setEnable', route => error === 'x'
      ? route.fulfill({ json: { success: false, msg: error } }) : route.abort(), { times: 1 });
    await control.click();
    await expect(toast(page, error)).toBeVisible();
    await expect(control).toHaveAttribute('aria-checked', 'false');
  }
}

async function cancelThenDelete(page, target, key) {
  const deletes = [];
  page.on('request', r => { if (matches('del')(r)) deletes.push(payload(r)); });
  await action(target, key).click();
  await choose(page, 'commonStr.confirmDel', false);
  expect(deletes).toHaveLength(0);
  await action(target, key).click();
  await choose(page, 'commonStr.confirmDel', true);
  await expect(target).toHaveCount(0);
  expect(deletes).toHaveLength(1);
}

async function clearNginxExe(page) {
  const result = await (await page.request.get('/adminPage/conf/pageData')).json();
  expect(result.success, result.msg).toBe(true);
  const saved = {};
  for (const key of ['nginxPath', 'nginxExe', 'nginxDir']) {
    saved[key] = result.obj[key];
    expect(typeof saved[key], key).toBe('string');
  }
  await saveCmd(page, { ...saved, nginxExe: '' });
  return saved;
}

async function saveCmd(page, form) {
  expect((await (await csrfPost(page, '/adminPage/conf/saveCmd', { form })).json()).success).toBe(true);
}

test.describe('http page', () => {
  let cmd;
  test.beforeAll(async ({ browser, baseURL }) => {
    const page = await browser.newPage({ baseURL });
    try {
      await login(page);
      cmd = await clearNginxExe(page);
    } finally { await page.close(); }
  });
  test.afterAll(async ({ browser, baseURL }) => {
    if (!cmd) return;
    const page = await browser.newPage({ baseURL });
    try {
      await login(page);
      await saveCmd(page, cmd);
    } finally { await page.close(); }
  });

  let initial;
  test.beforeEach(async ({ page }) => { initial = await pageData(page); });
  test.afterEach(async ({ page }) => {
    const data = await pageData(page);
    const known = new Set([...flat(initial), ...initial.maps].map(r => r.id));
    for (const r of [...flat(data), ...data.maps]) {
      if (!known.has(r.id) && (r.name?.startsWith('e551_') || /\$(e551_|connection_upgrade)/.test(r.header))) {
        await post(page, 'del', { id: r.id });
      }
    }
  });

  test('toolbar has four buttons', async ({ page }) => {
    await open(page);
    await page.locator('.spa-toolbar [data-action="add"]').waitFor();
    const buttons = page.locator('.spa-toolbar button');
    expect((await buttons.allTextContents()).map(noSpaces)).toEqual(
      ['httpStr.add', 'httpStr.guide', 'serverStr.httpParm', 'commonStr.preview'].map(k => noSpaces(messages[k])));
  });

  test('groups table and literal values', async ({ page }) => {
    const value = '<script>window.__x=1</script>';
    await post(page, 'addOver', { name: 'e551_lit', value });
    await post(page, 'addOver', { name: 'e551_tpl', value: '1' });
    setGroup('e551_tpl', 'e551-tpl');
    const { groups } = await pageData(page);
    const custom = groups.findIndex(g => g.groupName === '_custom');
    const template = groups.findIndex(g => g.groupName === 'e551-tpl');
    expect(custom).toBeGreaterThanOrEqual(0);
    expect(template).toBeGreaterThan(custom);
    expect(groups[template].items.map(item => item.name)).toContain('e551_tpl');
    await open(page);
    const panels = page.locator('#app .ant-collapse-item');
    await expect(panels).toHaveCount(groups.length);
    await expect(panels.nth(custom).getByText('e551_lit', { exact: true })).toBeVisible();
    await expect(panels.nth(template).getByText('e551_tpl', { exact: true })).toBeVisible();
    for (const [i, group] of groups.entries()) {
      const panel = panels.nth(i);
      await expect(panel.locator('.ant-collapse-header')).toContainText(group.displayName);
      await expect(panel.locator('.group-count')).toHaveText(String(group.items.length));
      await expect(panel.locator('.group-desc')).toHaveText(group.description ?? '');
      if (group.moduleNote) await expect(panel.locator('.group-module')).toHaveText(group.moduleNote);
      await expect(panel.locator('thead th')).toHaveText(headers());
      await expect(panel.locator('[data-http-id]')).toHaveCount(group.items.length);
    }
    await expect(page.locator('table input[type=checkbox]')).toHaveCount(0);
    const gzip = panels.nth(groups.findIndex(g => g.groupName === 'gzip'));
    await gzip.locator('.ant-collapse-header').click();
    await expect(gzip.locator('tbody')).toBeHidden();
    await expect(page.locator('.ant-collapse-item-active')).toHaveCount(groups.length - 1);
    await gzip.locator('.ant-collapse-header').click();
    await expect(gzip.locator('tbody')).toBeVisible();
    await expect(row(page, 'e551_lit')).toContainText(value);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
  });

  function headers() {
    return ['commonStr.name', 'commonStr.value', 'serverStr.status', 'commonStr.operation'].map(k => messages[k]);
  }

  test('addOver ignores group seq and enable', async ({ page }) => {
    await post(page, 'addOver', { name: 'e551_ign', value: '1', groupName: 'base', seq: '1', enable: 'false' });
    const data = await pageData(page);
    const id = flat(data).find(item => item.name === 'e551_ign').id;
    expect(groupOf(data, id).groupName).toBe('_custom');
    expect(flat(data).find(item => item.id === id).enable).toBe(true);
    expect(data.groups.find(g => g.groupName === 'base').items.map(item => item.name)).not.toContain('e551_ign');
    expect(rowOf(id).seq).not.toBe('1');
  });

  test('addOver keeps a dynamic disabled row', async ({ page }) => {
    await post(page, 'addOver', { name: 'e551_keep', value: '1' });
    const id = await idOf(page, 'e551_keep');
    await post(page, 'setEnable', { id, enable: '0' });
    setGroup('e551_keep', 'e551-g', 'k');
    const before = rowOf(id);
    expect(before.group_name).toBe('e551-g');
    await post(page, 'addOver', { id, value: '2', groupName: 'base', seq: '1', enable: 'true' });
    const data = await pageData(page);
    expect(groupOf(data, id).groupName).toBe('e551-g');
    const item = flat(data).find(r => r.id === id);
    expect(item.value).toBe('2');
    expect(item.enable).toBe(false);
    const after = rowOf(id);
    expect(after.unit).toBe('k');
    expect(after.seq).toBe(before.seq);
    expect(after.group_name).toBe('e551-g');
  });

  test('addOver with unknown id is rejected', async ({ page }) => {
    expect(messages['httpStr.paramNotExist']).toBeTruthy();
    const before = flat(await pageData(page)).length;
    const result = await httpPost(page, 'addOver', { id: 'nope', name: 'e551_nope', value: '1' });
    expect(result.success).toBe(false);
    expect(result.msg).toBe(messages['httpStr.paramNotExist']);
    expect(flat(await pageData(page))).toHaveLength(before);
  });

  test('param enable switch', async ({ page }) => {
    await post(page, 'addOver', { name: 'e551_switch', value: '1' });
    await open(page);
    await toggle(page, row(page, 'e551_switch'));
  });

  test('add and edit param', async ({ page }) => {
    await open(page);
    const nav = [], saves = [];
    page.on('framenavigated', f => nav.push(f.url()));
    page.on('request', r => { if (matches('addOver')(r)) saves.push(payload(r)); });
    await action(page, 'add').click();
    await submit(page);
    await expect(toast(page, messages['httpStr.noname'])).toBeVisible();
    expect(saves).toHaveLength(0);
    await page.fill('#http-name', 'e551_test_a');
    await page.fill('#http-value', '1');
    await submit(page);
    const target = row(page, 'e551_test_a');
    await expect(target.locator('td').nth(1)).toHaveText('1');
    await action(target, 'edit').click();
    await expect(page.locator('#http-value')).toHaveValue('1');
    await page.fill('#http-value', '2');
    await submit(page);
    await expect(target.locator('td').nth(1)).toHaveText('2');
    await page.route('**/http/detail*', route => route.fulfill({ json: { success: true } }));
    await action(target, 'edit').click();
    await expect(toast(page, messages['commonStr.errorInfo'])).toBeVisible();
    await expect(page.locator('#http-value')).toBeHidden();
    expect(nav).toHaveLength(0);
  });

  test('edit a deleted param shows paramNotExist', async ({ page }) => {
    expect(messages['httpStr.paramNotExist']).toBeTruthy();
    const idOf = async name => flat(await pageData(page)).find(r => r.name === name).id;
    await post(page, 'addOver', { name: 'e551_gone', value: '1' });
    await open(page);
    const target = row(page, 'e551_gone');
    await expect(target).toHaveCount(1);
    await post(page, 'del', { id: await idOf('e551_gone') });
    await action(target, 'edit').click();
    await expect(toast(page, messages['httpStr.paramNotExist'])).toBeVisible();
    await expect(page.locator('#http-value')).toBeHidden();

    await post(page, 'addOver', { name: 'e551_gone2', value: '1' });
    await open(page, true);
    const id = await idOf('e551_gone2');
    await post(page, 'del', { id });
    await page.evaluate(value => window.edit(value), id);
    await expect(page.locator('.layui-layer-msg')).toContainText(messages['httpStr.paramNotExist']);
    await expect(page.locator('#windowDiv')).toBeHidden();
  });

  test('delete param', async ({ page }) => {
    await post(page, 'addOver', { name: 'e551_del', value: '1' });
    await open(page);
    const nav = [];
    page.on('framenavigated', f => nav.push(f.url()));
    await cancelThenDelete(page, row(page, 'e551_del'), 'del');
    expect(nav).toHaveLength(0);
  });

  test('move param up and down', async ({ page }) => {
    const names = ['e551_o1', 'e551_o2'];
    for (const name of names) await post(page, 'addOver', { name, value: '1' });
    for (const legacy of [false, true]) {
      await open(page, legacy);
      for (const count of [-1, 1]) {
        const request = page.waitForRequest(matches('setOrder'));
        const done = legacy ? page.waitForEvent('load') : refreshed(page);
        await move(page, names[1], count, legacy);
        expect(payload(await request).count).toBe(String(count));
        await done;
        const expected = count === -1 ? names.slice().reverse() : names;
        expect(flat(await pageData(page)).map(r => r.name).filter(n => names.includes(n))).toEqual(expected);
        if (!legacy) await expect(page.locator('tr[data-http-id] td:first-child .literal').filter({ hasText: /^e551_o/ })).toHaveText(expected);
      }
    }
  });

  async function move(page, name, count, legacy) {
    if (legacy) {
      await page.locator('.layui-collapse tr').filter({ hasText: name })
        .locator('button[onclick^=setOrder]').nth(count === -1 ? 0 : 1).click();
    } else {
      await row(page, name).locator('.actions button').nth(count === -1 ? 2 : 3).click();
    }
  }

  test('preview', async ({ page }) => {
    await open(page);
    await action(page, 'preview').click();
    await expect(dialog(page).locator('.ant-modal-title')).toHaveText(messages['commonStr.preview']);
    const expected = await preview(page);
    await expect.poll(() => dialog(page).locator('.code-text').textContent()).toBe(expected);
    await expect(dialog(page).locator('input, textarea, [contenteditable]')).toHaveCount(0);
  });

  test('guide fields and defaults', async ({ page }) => {
    await open(page);
    await action(page, 'guide').click();
    const expected = [
      ['include mime.types', true, 'includeMime'],
      ['keepalive_timeout', '75', 'timeout', 's'],
      ['gzip', true, 'gzip'],
      ['gzip_min_length', '4', 'gzipMinLength', 'KB'],
      ['gzip_comp_level', '4', 'gzipCompLevel'],
      ['gzip_types', ['js', 'css', 'json', 'xml'], 'gzipType'],
      ['client_max_body_size', '1024', 'maxBodySize', 'MB'],
      ['client_header_buffer_size', '32', 'headerBufferSize', 'KB'],
      ['client_body_buffer_size', '8', 'bodyBufferSize', 'MB'],
      ['server_names_hash_bucket_size', '512', 'serverNamesHash'],
      ['proxy_headers_hash_max_size', '51200', 'proxyHeadersMax'],
      ['proxy_headers_hash_bucket_size', '6400', 'proxyHeadersHash'],
      [messages['httpStr.logStatus'], false, 'logStatusTips'],
      [messages['httpStr.webSocket'], false, 'webSocketTips'],
    ];
    const rows = page.locator('.guide-row');
    await expect(rows).toHaveCount(expected.length);
    for (const [i, [name, value, tip, unit]] of expected.entries()) {
      const field = rows.nth(i);
      await expect(field.locator(':scope > label').first()).toHaveText(name);
      await expect(field).toContainText(messages['httpStr.' + tip]);
      if (unit) await expect(field.locator('.ant-input-prefix')).toHaveText(unit);
      if (i === 1) await expect(field).toContainText(messages['httpStr.second']);
      if (Array.isArray(value)) {
        await expect(field.locator('[role=group] label')).toHaveText(value);
        await expect(field.locator('input:checked')).toHaveCount(4);
      } else if (typeof value === 'boolean') await expect(field.locator('input')).toBeChecked({ checked: value });
      else await expect(field.locator('input')).toHaveValue(value);
    }
  });

  async function saveGuide(page, setup = async () => {}) {
    await action(page, 'guide').click();
    await setup();
    const request = page.waitForRequest(matches('addGiudeOver'));
    const done = refreshed(page);
    await submit(page);
    await done;
    return payload(await request);
  }

  const GUIDE_DEFAULT_JSON = '[{"name":"keepalive_timeout","value":"75","unit":"s"},{"name":"gzip","value":"on","unit":""},{"name":"gzip_min_length","value":"4","unit":"k"},{"name":"gzip_comp_level","value":"4","unit":""},{"name":"client_max_body_size","value":"1024","unit":"m"},{"name":"client_header_buffer_size","value":"32","unit":"k"},{"name":"client_body_buffer_size","value":"8","unit":"m"},{"name":"server_names_hash_bucket_size","value":"512","unit":""},{"name":"proxy_headers_hash_max_size","value":"51200","unit":""},{"name":"proxy_headers_hash_bucket_size","value":"6400","unit":""},{"name":"gzip_types","value":"application/javascript application/x-javascript text/javascript text/css application/json application/xml ","unit":""}]';

  test('guide default json matches stored value', async ({ page }) => {
    await open(page);
    let reloads = 0, reads = 0;
    page.on('framenavigated', () => reloads++);
    page.on('request', r => { if (matches('pageData')(r)) reads++; });
    const vue = await saveGuide(page);
    expect(vue).toEqual({ json: GUIDE_DEFAULT_JSON, mimeTypes: 'true', logStatus: 'false', webSocket: 'false' });
    expect(reads).toBe(1);
    expect(reloads).toBe(0);
  });

  test('guide ignores group and enable', async ({ page }) => {
    await post(page, 'addGiudeOver', {
      json: JSON.stringify([{ name: 'e551_guide', value: '1', unit: 'k', groupName: 'base', enable: false }]),
      logStatus: 'false', webSocket: 'false', mimeTypes: 'false',
    });
    const { groups } = await pageData(page);
    const owners = groups.filter(g => g.items.some(item => item.name === 'e551_guide'));
    expect(owners.map(g => g.groupName)).toEqual(['_custom']);
    expect(owners[0].items.find(item => item.name === 'e551_guide')).toMatchObject({ value: '1k', enable: true });
  });

  test('guide gzip types and websocket once', async ({ page }) => {
    await open(page);
    for (let i = 0; i < 2; i++) {
      const form = await saveGuide(page, async () => {
        for (const key of ['js', 'json', 'xml']) {
          await page.getByRole('checkbox', { name: key, exact: true }).uncheck();
        }
        await page.locator('#guide-webSocket').check();
      });
      expect(JSON.parse(form.json)).toContainEqual({ name: 'gzip_types', value: 'text/css ', unit: '' });
      await expect(page.locator('#guide-webSocket')).toBeHidden();
    }
    expect((await pageData(page)).maps.filter(m => m.header.endsWith('$connection_upgrade'))).toHaveLength(1);
  });

  const panel = (page, group) => page.locator('.panel-row[data-group="' + group + '"]');
  async function showPanel(page) {
    await action(page, 'panel').click();
    await page.locator('.panel-row').first().waitFor();
  }
  async function mutex(page) {
    const checks = panel(page, 'geoip').locator('input');
    for (const input of [checks.first(), checks.nth(1)]) {
      if (!await input.isChecked()) await input.check();
    }
    await action(page, 'panel-save').click();
    await expect(confirm(page)).toContainText(messages['serverStr.httpParamMutexWarn']);
  }

  test('param panel', async ({ page }) => {
    await open(page);
    await showPanel(page);
    for (const key of ['Desc', 'GlobalHint', 'Note1', 'Note2', 'Note3', 'Phase2', 'Apply', 'Unit']) {
      await expect(dialog(page)).toContainText(messages['serverStr.httpParam' + key]);
    }
    const rows = page.locator('.panel-row');
    expect(await rows.evaluateAll(list => list.map(r => r.dataset.httpId))).toEqual(flat(initial).map(r => r.id));
    for (const group of ['base', 'realip']) {
      const locked = panel(page, group);
      await expect(locked.first()).toBeVisible();
      await expect(locked.locator('input:not(:disabled)')).toHaveCount(0);
      await expect(locked.locator('[aria-label="' + messages['serverStr.httpParamLockedTip'] + '"]')).toHaveCount(await locked.count());
    }
    for (const group of ['geoip', 'brotli']) await expect(panel(page, group).first().locator('.module-missing')).toBeVisible();
    const count = await rows.locator('input:checked').count();
    const marker = page.locator('#httpParamCount');
    await expect(marker).toContainText(String(count));
    const item = panel(page, 'gzip').first().locator('strong');
    await item.click();
    await expect(marker).toContainText(String(count - 1));
    await item.click();
    await expect(marker).toContainText(String(count));
  });

  test('param panel save', async ({ page }) => {
    await open(page);
    const saves = [];
    page.on('request', r => { if (matches('saveEnable')(r)) saves.push(payload(r)); });
    try {
      await showPanel(page);
      const gzip = panel(page, 'gzip').first();
      const id = await gzip.getAttribute('data-http-id');
      await gzip.locator('strong').click();
      await mutex(page);
      await choose(page, 'serverStr.httpParamMutexWarn', false);
      expect(saves).toHaveLength(0);
      const done = refreshed(page);
      await mutex(page);
      await choose(page, 'serverStr.httpParamMutexWarn', true);
      await done;
      expect(saves).toHaveLength(1);
      await expect(toast(page, messages['serverStr.httpParamPrecheckSkipped'].trim())).toBeVisible();
      await expect(page.locator('tr[data-http-id="' + id + '"] .ant-switch')).toHaveAttribute('aria-checked', 'false');
      await showPanel(page);
      await expect(gzip.locator('input')).not.toBeChecked();
      await post(page, 'saveEnable', { checkedIds: '' });
      for (const g of (await pageData(page)).groups.filter(g => initial.lockedGroups.includes(g.groupName))) {
        expect(g.items.every(i => i.enable)).toBe(true);
      }
    } finally {
      await post(page, 'saveEnable', { checkedIds: flat(initial).filter(i => i.enable).map(i => i.id).join(',') });
    }
  });

  test('panel precheck failure shows literal text', async ({ page }) => {
    await page.route('**/http/saveEnable', route => route.fulfill({ json: {
      success: false, msg: "X<br>line1<br><img src=x onerror=window.__x=1><span class='green'>OK</span>",
    } }));
    await open(page);
    await showPanel(page);
    await mutex(page);
    await confirm(page).locator('.ant-btn-primary').click();
    const body = page.locator('.ant-modal-confirm .nginx-result-body');
    await expect(body).toBeVisible();
    expect(await body.textContent()).toBe("X\nline1\n<img src=x onerror=window.__x=1><span class='green'>OK</span>");
    await expect(body.locator('img,span')).toHaveCount(0);
    await page.waitForTimeout(3000); // 必須等使用者關閉，不能像 toast 自動消失
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
    await expect(body).toBeVisible();
    await confirm(page).locator('.ant-btn-primary').click();
    await expect(body).toBeHidden();
  });

  test('map section', async ({ page }) => {
    const header = 'map $http_x $e551_html';
    const rawContent = '\n    "<b>a</b>" 1;\n    default 0;\n';
    const value = '$host $e551_old { default 1; }';
    await post(page, 'saveBlock', { header, rawContent });
    await post(page, 'addOver', { name: 'map', value });
    await open(page);
    const section = page.locator('[data-map-section]');
    await expect(section.locator('h2')).toContainText(messages['httpMapStr.title']);
    await expect(section.locator('h2 .ant-tag')).toHaveText(String(initial.maps.length + 2));
    await expect(section.locator('p')).toHaveText(messages['httpMapStr.desc']);
    await expect(action(section, 'map-add')).toHaveText(messages['httpMapStr.add']);
    await expect(section.locator('thead th')).toHaveText(headers());
    const block = mapRow(page, '$e551_html'), legacy = mapRow(page, '$e551_old');
    await expect(block.locator('code')).toHaveText(header);
    await expect(legacy.locator('.map-legacy')).toHaveText(messages['httpMapStr.legacy']);
    await expect(legacy.locator('.map-legacy')).toHaveAttribute('title', messages['httpMapStr.legacyTip']);
    expect(await block.locator('pre').textContent()).toBe(rawContent);
    expect(await legacy.locator('pre').textContent()).toBe(value);
    await expect(block.locator('pre b')).toHaveCount(0);
    await expect(block.locator('button:not([role=switch])')).toHaveCount(2);
    await toggle(page, block, true);
    await cancelThenDelete(page, block, 'map-del');
    await cancelThenDelete(page, legacy, 'map-del');
    await expect(section.locator('tr[data-map-id]')).toHaveCount(initial.maps.length);
    // 同一輪其他情境若有保留 map，僅隔離列表回應，不刪除非本例建立的資料。
    if (initial.maps.length) {
      await page.route('**/http/pageData*', route => route.fulfill({
        json: { success: true, obj: { ...initial, maps: [] } },
      }));
      await open(page);
    }
    await expect(section).toContainText(messages['commonStr.noData']);
  });

  test('map add and edit', async ({ page }) => {
    await post(page, 'addOver', { name: 'map', value: '$uri $e551_old { default 1; }' });
    await open(page);
    const calls = [];
    page.on('request', r => { if (r.url().includes('/stream/previewBlock')) calls.push(r); });
    await action(page, 'map-add').click();
    const header = page.locator('#blockHeader'), body = page.locator('#blockBody');
    const name = 'map $http_x $e551_v';
    await expect(page.locator('#blockContext')).toBeDisabled();
    await expect(page.locator('.block-context')).toContainText(messages['blockEditorStr.contextHttpMap']);
    await expect(header).toHaveValue('map ');
    await expect(page.locator('#blockHelp')).toHaveText(messages['blockEditorStr.pasteHelp']);
    await expect(page.locator('#blockHttpMapHelp')).toHaveText(messages['httpMapStr.help']);
    await header.fill(name);
    await body.fill('default 0;');
    await page.click('#blockPreview');
    await expect(page.locator('#blockOutput')).toContainText(name);
    expect(calls).toHaveLength(0);
    await page.click('#blockSave');
    await expect(mapRow(page, '$e551_v')).toBeVisible();
    expect(await preview(page)).toContain(name);
    const legacy = mapRow(page, '$e551_old');
    await action(legacy, 'map-edit').click();
    await expect(page.locator('#blockSnapshot')).toHaveText(messages['blockEditorStr.snapshot']);
    await page.click('#blockSave');
    const save = page.waitForRequest(matches('saveBlock'));
    await choose(page, 'blockEditorStr.confirmConvert', true);
    expect(payload(await save)).not.toHaveProperty('convertLegacy');
    await expect(legacy.locator('.map-legacy')).toHaveCount(0);
    await action(page, 'map-add').click();
    await header.fill(badMap.header);
    await body.fill(badMap.rawContent);
    await page.click('#blockSave');
    await expect(page.locator('#blockError[role=alert]')).not.toBeEmpty();
    await expect(body).toHaveValue(badMap.rawContent);
    await expect.poll(() => body.evaluate(el => el.value.slice(0, el.selectionStart).split('\n').length)).toBe(2);
    await body.fill('default 0;');
    for (const [variable, key] of [['$nwu_allowlist', 'reservedVariable'], ['$e551_v', 'duplicateVariable']]) {
      await header.fill('map $uri ' + variable);
      await page.click('#blockSave');
      await expect(page.locator('#blockError')).toHaveText(messages['httpMapStr.' + key].replace('{0}', variable));
    }
    await body.fill('map $a $e551_c { default 0; }');
    await page.click('#blockParse');
    await choose(page, 'blockEditorStr.titleConflict', false);
    await expect(header).toHaveValue('map $uri $e551_v');
  });

  async function resetComparison(page) {
    const data = await pageData(page);
    for (const r of [...flat(data), ...data.maps]) {
      if (r.name?.startsWith('e551_cmp_') || r.header?.endsWith('$e551_cmp')) await post(page, 'del', { id: r.id });
    }
    const id = data.groups.find(g => g.groupName === 'headers').items[0].id;
    await post(page, 'setEnable', { id, enable: '1' });
    return id;
  }

  async function runComparisonOps(page, id) {
    await open(page);
    const saved = async click => {
      const done = refreshed(page);
      await click();
      await done;
    };
    for (const [name, value, edit] of [['e551_cmp_a', '1'], ['e551_cmp_b', '2'], ['e551_cmp_a', '11', true]]) {
      await action(edit ? row(page, name) : page, edit ? 'edit' : 'add').click();
      const field = page.locator('#http-name');
      if (edit) await expect(field).toHaveValue(name);
      else await field.fill(name);
      await page.fill('#http-value', value);
      await saved(() => submit(page));
    }
    await saved(() => move(page, 'e551_cmp_b', -1));
    const params = flat(await pageData(page)).filter(r => r.name.startsWith('e551_cmp_'));
    expect(params.map(r => [r.name, r.value])).toEqual([['e551_cmp_b', '2'], ['e551_cmp_a', '11']]);
    await saveGuide(page);
    await showPanel(page);
    await page.locator('.panel-row[data-http-id="' + id + '"] strong').click();
    await action(page, 'panel-save').click();
    await saved(() => choose(page, 'serverStr.httpParamMutexWarn', true));
    await action(page, 'map-add').click();
    await page.fill('#blockHeader', 'map $http_x $e551_cmp');
    await page.fill('#blockBody', 'default 0;');
    await saved(() => page.click('#blockSave'));
    const data = await pageData(page);
    expect(data.maps.some(m => m.header.endsWith('$e551_cmp'))).toBe(true);
    expect(flat(data).find(r => r.id === id).enable).toBe(false);
    return preview(page);
  }

  /** 逐行差異（最長共同子序列），依出現順序 */
  function lineDiff(before, after) {
    const a = before.split('\n'), b = after.split('\n');
    const common = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
      }
    }
    const removed = [], added = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
      else if (j === b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) removed.push(a[i++]);
      else added.push(b[j++]);
    }
    return { removed, added };
  }

  test('config change matches stored diff after same operations', async ({ page }) => {
    test.setTimeout(120000);
    try {
      // 初始有兩筆 include，舊後端每次精靈只會按名稱更新第一筆並移到最後。
      // 讓兩筆都走過一次，再取操作前的設定。
      await open(page);
      const includeCount = flat(initial).filter(r => r.name === 'include').length;
      for (let i = 0; i < includeCount; i++) await saveGuide(page);
      const id = await resetComparison(page);
      const baseline = await preview(page);
      expect(lineDiff(baseline, await runComparisonOps(page, id))).toEqual(expectedOf('82:config-diff'));
    } finally { await resetComparison(page); }
  });

  test('english has no CJK', async ({ page }) => {
    const changeLang = async lang => {
      expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
      const data = (await (await page.request.get('/adminPage/i18n')).json()).obj;
      expect(data.lang).toBe(lang);
      messages = data.messages;
    };
    const previous = (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
    try {
      await changeLang('en_US');
      await post(page, 'addOver', { name: 'e551_en', value: '1' });
      await open(page);
      const data = await pageData(page);
      const exclusions = [...flat(data).map(i => i.value), ...data.groups.filter(g =>
        !['base', 'realip', 'geoip', 'gzip', 'brotli', 'headers', 'proxy', 'logging', '_custom'].includes(g.groupName)
      ).map(g => g.displayName)].filter(s => s && /\p{Script=Han}/u.test(s));
      async function check(scope) {
        await expect(scope).toBeVisible();
        let text = await scope.innerText();
        for (const value of exclusions) text = text.replaceAll(value, '');
        expect(text).not.toMatch(/\p{Script=Han}/u);
      }
      await check(page.locator('#app'));
      // 圖示按鈕的名稱在 aria-label，上面的文字比對看不到
      const iconNames = await page.locator('tr[data-http-id] .actions button').evaluateAll(els => els.map(el => el.getAttribute('aria-label')).join(' '));
      expect(iconNames).toContain(messages['commonStr.edit']);
      expect(iconNames).not.toMatch(/\p{Script=Han}/u);
      for (const key of ['add', 'guide', 'panel', 'map-add', 'preview']) {
        await action(page, key).click();
        await check(dialog(page));
        await close(page);
        await expect(dialog(page)).toHaveCount(0);
      }
      await action(row(page, 'e551_en'), 'del').click();
      await check(confirm(page));
      await choose(page, 'commonStr.confirmDel', false);
      await showPanel(page);
      await mutex(page);
      await check(confirm(page));
      await choose(page, 'serverStr.httpParamMutexWarn', false);
    } finally { await changeLang(previous); }
  });
});
