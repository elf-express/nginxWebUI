const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

// E-494：http 頁的 map 區（區塊模式）與 WebSocket 精靈不覆蓋使用者 map。

async function loadConf(page) {
  const loaded = await (await csrfPost(page, '/adminPage/conf/loadConf')).json();
  expect(loaded.success).toBe(true);
  return loaded.obj.conf;
}

async function mapIdByText(page, text) {
  await page.goto('/adminPage/http');
  const row = page.locator('#httpMapTable tr[data-map-id]', { hasText: text });
  if (await row.count() === 0) return null;
  return row.first().getAttribute('data-map-id');
}

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

test('map section adds, edits and deletes an http map block that reaches nginx.conf', async ({ page }) => {
  await login(page);
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto('/adminPage/http');
  await expect(page.locator('#httpMapTitle')).toBeVisible();

  await page.locator('#httpMapAdd').click();
  await expect(page.locator('#blockHeader')).toHaveValue('map ');
  await expect(page.locator('#blockHttpMapHelp')).toBeVisible();
  await page.locator('#blockHeader').fill('map $http_user_agent $e494_is_bot');
  await page.locator('#blockBody').fill('\n    default 0; # e494 keep {comment}\n    ~*bot 1;\n');
  await Promise.all([page.waitForEvent('load'), page.locator('#blockSave').click()]);

  const row = page.locator('#httpMapTable tr[data-map-id]', { hasText: '$e494_is_bot' });
  await expect(row).toHaveCount(1);
  await expect(row.locator('.http-map-body')).toContainText('~*bot 1;');
  const id = await row.getAttribute('data-map-id');
  // map 列不出現在 http 參數啟用面板
  await expect(page.locator(`input[name="httpParamItem"][value="${id}"]`)).toHaveCount(0);

  let conf = await loadConf(page);
  expect(conf).toContain('map $http_user_agent $e494_is_bot {');
  expect(conf).toContain('default 0; # e494 keep {comment}');

  await page.evaluate((mapId) => editMap(mapId), id);
  await expect(page.locator('#blockHeader')).toHaveValue('map $http_user_agent $e494_is_bot');
  await page.locator('#blockBody').fill('\n    default 0;\n    ~*crawler 1;\n');
  await Promise.all([page.waitForEvent('load'), page.locator('#blockSave').click()]);
  conf = await loadConf(page);
  expect(conf).toContain('~*crawler 1;');
  expect(conf).not.toContain('~*bot 1;');

  await page.goto('/adminPage/http');
  await Promise.all([
    page.waitForEvent('load'),
    page.locator(`#httpMapTable tr[data-map-id="${id}"] .layui-btn-danger`).click(),
  ]);
  await expect(page.locator('#httpMapTable tr[data-map-id]', { hasText: '$e494_is_bot' })).toHaveCount(0);
  expect(await loadConf(page)).not.toContain('$e494_is_bot');
});

test('map editor rejects system variables, nested blocks and duplicates without losing input', async ({ page }) => {
  await login(page);
  const created = await (await csrfPost(page, '/adminPage/http/saveBlock', {
    form: { header: 'map $uri $e494_dup', rawContent: 'default 0;' },
  })).json();
  expect(created.success).toBe(true);
  try {
    await page.goto('/adminPage/http');
    for (const [header, body] of [
      ['map $remote_addr $nwu_allowlist', 'default 0;'],
      ['map $remote_addr $geo_block_global', 'default 0;'],
      ['map $args $e494_dup', 'default 1;'],
      ['map $uri $e494_nested', 'inner { x 1; }'],
    ]) {
      await page.locator('#httpMapAdd').click();
      await page.locator('#blockHeader').fill(header);
      await page.locator('#blockBody').fill(body);
      await page.locator('#blockSave').click();
      await expect(page.locator('#blockError')).not.toBeEmpty();
      await expect(page.locator('#blockBody')).toHaveValue(body);
      await page.locator('#blockClose').click();
    }
    await page.reload();
    await expect(page.locator('#httpMapTable tr[data-map-id]', { hasText: '$e494_dup' })).toHaveCount(1);
    await expect(page.locator('#httpMapTable tr[data-map-id]', { hasText: 'nwu_allowlist' })).toHaveCount(0);
  } finally {
    await csrfPost(page, '/adminPage/http/del', { form: { id: created.obj.id } });
  }
});

test('WebSocket guide keeps a legacy user map and adds connection_upgrade only once', async ({ page }) => {
  await login(page);
  page.on('dialog', (dialog) => dialog.accept());
  const legacyValue = '$host $e494_site_tier {\r\n    default low;\r\n}\r\n';
  const legacy = await (await csrfPost(page, '/adminPage/http/addOver', {
    form: { name: 'map', value: legacyValue },
  })).json();
  expect(legacy.success).toBe(true);
  const legacyId = await mapIdByText(page, '$e494_site_tier');
  let upgradeId = null;
  try {
    const guide = { json: '[]', logStatus: 'false', webSocket: 'true', mimeTypes: 'false' };
    expect((await (await csrfPost(page, '/adminPage/http/addGiudeOver', { form: guide })).json()).success).toBe(true);
    expect((await (await csrfPost(page, '/adminPage/http/addGiudeOver', { form: guide })).json()).success).toBe(true);

    const detail = await (await csrfPost(page, '/adminPage/http/detail', { form: { id: legacyId } })).json();
    expect(detail.obj.value).toBe(legacyValue);
    expect(detail.obj.name).toBe('map');

    const conf = await loadConf(page);
    expect(countOf(conf, '$connection_upgrade {')).toBe(1);
    expect(conf).toContain('map $host $e494_site_tier');
    upgradeId = await mapIdByText(page, '$connection_upgrade');

    // 舊格式 map 出現在 map 區並可轉成區塊模式
    const legacyRow = page.locator(`#httpMapTable tr[data-map-id="${legacyId}"]`);
    await expect(legacyRow.locator('.layui-badge')).toBeVisible();
    await page.evaluate((mapId) => editMap(mapId), legacyId);
    await expect(page.locator('#blockHeader')).toHaveValue('map $host $e494_site_tier');
    await expect(page.locator('#blockSnapshot')).toBeVisible();
    await page.locator('#blockBody').fill('\n    default high;\n');
    await Promise.all([page.waitForEvent('load'), page.locator('#blockSave').click()]);
    const converted = await (await csrfPost(page, '/adminPage/http/detail', { form: { id: legacyId } })).json();
    expect(converted.obj.configMode).toBe('block');
    expect(await loadConf(page)).toContain('default high;');
  } finally {
    const ids = [legacyId, upgradeId].filter(Boolean).join(',');
    if (ids) await csrfPost(page, '/adminPage/http/del', { form: { id: ids } });
  }
});

test('map switch toggles output and setEnable only changes enable', async ({ page }) => {
  await login(page);
  const created = await (await csrfPost(page, '/adminPage/http/saveBlock', {
    form: { header: 'map $uri $e494_switch', rawContent: 'default 0;' },
  })).json();
  expect(created.success).toBe(true);
  const id = created.obj.id;
  try {
    await page.goto('/adminPage/http');
    await page.locator(`#httpMapTable tr[data-map-id="${id}"] .layui-form-switch`).click();
    await expect.poll(async () => (await loadConf(page)).includes('$e494_switch')).toBe(false);

    const injected = await (await csrfPost(page, '/adminPage/http/setEnable', {
      form: { id, enable: '1', name: 'map $uri $e494_hijack', rawContent: 'evil;', configMode: 'block' },
    })).json();
    expect(injected.success).toBe(true);
    const detail = (await (await csrfPost(page, '/adminPage/http/detail', { form: { id } })).json()).obj;
    expect(detail.enable).toBe(true);
    expect(detail.name).toBe('map $uri $e494_switch');
    expect(detail.rawContent).toBe('default 0;');
  } finally {
    await csrfPost(page, '/adminPage/http/del', { form: { id } });
  }
});
