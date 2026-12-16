const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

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
