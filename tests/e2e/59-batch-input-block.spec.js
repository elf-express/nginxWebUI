const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL } = require('./helpers');

// E-535：批量輸入含 if { ... } 區塊時，不得產生 "{;"、"} ;"、"};"。
// 前端把區塊合併成一筆參數；後端對已逐行存成多筆的舊資料也要輸出正確設定。
const IF_BLOCK = 'if ($http_authorization !~ "^Bearer (xxx|yyy)$") {\n    return 401;\n}';
const BATCH_TEXT = '# e535 auth\nproxy_read_timeout 600s;\n' + IF_BLOCK + '\nproxy_set_header X-Real-IP $remote_addr;';
const EXPECTED_BLOCK = 'if ($http_authorization !~ "^Bearer (xxx|yyy)$") {\n            return 401;\n        }';

function expectCleanConf(conf) {
  expect(conf).not.toContain('{;');
  expect(conf).not.toContain('} ;');
  expect(conf).not.toContain('};');
  expect(conf).not.toContain(';;');
}

test.describe.serial('批量輸入大括號區塊（E-535）', () => {
  let context;
  let page;
  let baseURL;
  const serverIds = [];
  const httpIds = [];
  let originalDecompose = null;

  async function post(path, form) {
    const resp = await csrfPost(page, baseURL + path, form ? { form } : {});
    expect(resp.ok(), path).toBeTruthy();
    return resp.json();
  }

  async function saveServer(host, port, locationParams) {
    const serverJson = JSON.stringify({
      proxyType: 0, serverName: host, listen: String(port), enable: true,
      def: 0, ipv6: 0, ssl: 0, proxyProtocol: 0, rewrite: 0, http2: 0,
    });
    const locationJson = JSON.stringify([{
      enable: 1, path: '/', type: '0', value: 'http://127.0.0.1:18535',
      locationParamJson: JSON.stringify(locationParams),
      header: 0, websocket: 0, cros: 0, returnPath: 0,
    }]);
    const saved = await post('/adminPage/server/addOver', { serverJson, serverParamJson: '[]', locationJson });
    expect(saved.success, JSON.stringify(saved)).toBe(true);
    await trackServer(host);
  }

  async function trackServer(host) {
    const list = await (await page.request.get(baseURL + '/adminPage/server/pageData', { params: { keywords: host } })).json();
    expect(list.success).toBe(true);
    const row = list.obj.records.find(record => record.serverName === host);
    expect(row?.id, 'server row').toBeTruthy();
    serverIds.push(row.id);
  }

  function paramRows() {
    return page.locator('[data-dialog=param-list] tr.ant-table-row');
  }

  async function batchInput(text, location = false) {
    await page.goto('/adminPage/server');
    await page.locator('[data-action=add-server]').click();
    if (location) {
      await page.locator('[data-action=add-location]').click();
      await page.locator('[data-location-row] [data-action=location-params]').click();
    } else {
      await page.locator('[data-action=server-params]').click();
    }
    await page.locator('[data-dialog=param-list] [data-action=batch-input]').click();
    await page.locator('#batch-input-text').fill(text);
    await page.locator('[data-action=batch-confirm]').click();
    await expect(page.locator('#batch-input-text')).toBeHidden();
  }

  async function serverConf(host) {
    const loaded = await post('/adminPage/conf/loadConf');
    expect(loaded.success).toBe(true);
    const file = loaded.obj.fileList.find((f) => f.name === `${host}.conf`);
    expect(file, `${host}.conf`).toBeTruthy();
    return file.conf;
  }

  test.beforeAll(async ({ browser }, testInfo) => {
    baseURL = testInfo.project.use.baseURL || BASE_URL;
    context = await browser.newContext();
    page = await context.newPage();
    await login(page);
    const conf = await (await page.request.get(baseURL + '/adminPage/conf/pageData')).json();
    expect(conf.success).toBe(true);
    originalDecompose = String(conf.obj.decompose);
    expect((await post('/adminPage/conf/decompose', { decompose: 'true' })).success).toBe(true);
  });

  test.afterAll(async () => {
    try {
      for (const id of serverIds) {
        await csrfPost(page, baseURL + '/adminPage/server/del', { form: { id } });
      }
      for (const id of httpIds) {
        await csrfPost(page, baseURL + '/adminPage/http/del', { form: { id } });
      }
      if (originalDecompose !== null) {
        await csrfPost(page, baseURL + '/adminPage/conf/decompose', { form: { decompose: originalDecompose } });
      }
    } finally {
      await context.close();
    }
  });

  test('location 批量輸入把 if 區塊合併成一筆，產生的設定正確', async () => {
    await batchInput(BATCH_TEXT, true);
    await expect(paramRows()).toHaveCount(4);
    const rows = await paramRows().evaluateAll(trs => trs.map(tr => {
      const [name, value] = tr.querySelectorAll('textarea');
      return { name: name.value, value: value.value };
    }));
    expect(rows).toEqual([
      { name: '#', value: 'e535 auth' },
      { name: 'proxy_read_timeout', value: '600s' },
      { name: 'if', value: IF_BLOCK.substring(3) },
      { name: 'proxy_set_header', value: 'X-Real-IP $remote_addr' },
    ]);

    const paramsDialog = page.locator('.ant-modal:visible:has([data-dialog=param-list])');
    await paramsDialog.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(paramsDialog).toBeHidden();

    const host = 'e2e-e535-batch.test';
    await page.locator('#server-serverName').fill(host);
    await page.locator('#server-port').fill('18535');
    await page.locator('[data-location-row] input[placeholder*="http://127.0.0.1:8080"]').fill('http://127.0.0.1:18535');
    const response = page.waitForResponse('**/adminPage/server/addOver');
    await page.locator('.ant-modal:has([data-dialog=server-form]) .ant-modal-footer .ant-btn-primary').click();
    const saved = await response;
    expect(saved.ok()).toBeTruthy();
    expect((await saved.json()).success).toBe(true);
    await trackServer(host);
    const body = new URLSearchParams(saved.request().postData());
    const [location] = JSON.parse(body.get('locationJson'));
    const params = JSON.parse(location.locationParamJson);
    expect(params.length).toBe(4);
    expect(params.map(({ name, value }) => ({ name, value }))).toEqual(rows);
    const conf = await serverConf(host);
    expectCleanConf(conf);
    expect(conf).toContain(EXPECTED_BLOCK);
    expect(conf).toContain('proxy_read_timeout 600s;');
    expect(conf).toContain('proxy_set_header X-Real-IP $remote_addr;');
  });

  test('已逐行存成三筆的舊資料，產生設定時同樣正確', async () => {
    const host = 'e2e-e535-legacy.test';
    await saveServer(host, 18536, [
      { name: 'if', value: '($http_authorization !~ "^Bearer (xxx|yyy)$") {', position: 0 },
      { name: 'return', value: '401', position: 0 },
      { name: '}', value: '', position: 0 },
    ]);
    const conf = await serverConf(host);
    expectCleanConf(conf);
    expect(conf).toContain(EXPECTED_BLOCK);
  });

  test('大括號不成對時逐行處理並提示', async () => {
    await batchInput('if ($a) {\nreturn 401;');
    await expect(page.locator('.ant-message-notice')).toContainText(/大括號不成對|大括号不成对|Unbalanced braces/);
    await expect(paramRows()).toHaveCount(2);
  });

  test('分號後緊接的 # 註解裡有大括號時不提示不成對（E-542）', async () => {
    await batchInput('add_header X-E542 y;#{\nif ($a) {#}\nreturn 401;\n}');
    await expect(paramRows()).toHaveCount(2);
    const rows = await paramRows().evaluateAll(trs => trs.map(tr => tr.querySelector('textarea').value));
    expect(rows).toEqual(['add_header', 'if']);
    await expect(page.locator('.ant-message-notice')).toHaveCount(0);
  });

  test('http 參數批量輸入同樣把 map 區塊合併成一筆', async () => {
    await page.goto('/adminPage/http?legacy=1');
    await page.waitForSelector('table');
    await page.evaluate(() => showBatchInput());
    await page.locator('#batchInputText').fill("map $http_upgrade $e535_conn {\n    default upgrade;\n    '' close;\n}");
    await Promise.all([
      page.waitForEvent('load'),
      page.evaluate(() => parseBatchInput()),
    ]);
    const html = await page.content();
    const idMatch = /<tr[^>]*data-map-id="([^"]+)"[^>]*>(?:(?!<\/tr>)[\s\S])*\$e535_conn/.exec(html);
    expect(idMatch, 'http map row').toBeTruthy();
    httpIds.push(idMatch[1]);

    const loaded = await post('/adminPage/conf/loadConf');
    expect(loaded.success).toBe(true);
    expectCleanConf(loaded.obj.conf);
    expect(loaded.obj.conf).toContain('map $http_upgrade $e535_conn {');
    expect(loaded.obj.conf).toMatch(/map \$http_upgrade \$e535_conn \{\n\s+default upgrade;\n\s+'' close;\n\s+\}/);
  });

  test('http 預覽同樣不含多餘分號', async () => {
    const mapIds = async () => {
      const data = await (await page.request.get(baseURL + '/adminPage/http/pageData')).json();
      expect(data.success).toBe(true);
      return data.obj.maps.map(row => row.id);
    };
    const before = await mapIds();
    expect((await post('/adminPage/http/addOver', {
      name: 'map', value: "$http_upgrade $e535_prev {\n    default upgrade;\n    '' close;\n}",
    })).success).toBe(true);
    const added = (await mapIds()).filter(id => !before.includes(id));
    httpIds.push(...added);
    expect(added).toHaveLength(1);

    const preview = await post('/adminPage/main/preview', { type: 'http' });
    expect(preview.success).toBe(true);
    expectCleanConf(preview.obj);
    expect(preview.obj).toMatch(/map \$http_upgrade \$e535_prev \{\n\s+default upgrade;/);
  });

  test('http 批量輸入大括號不成對時不送出、提示並保留對話框', async () => {
    await page.goto('/adminPage/http?legacy=1');
    await page.waitForSelector('table');
    let posted = 0;
    page.on('request', (r) => { if (new URL(r.url()).pathname === '/adminPage/http/addOver') posted++; });
    await page.evaluate(() => showBatchInput());
    await page.locator('#batchInputText').fill('map $a $e535_bad {\ndefault 0;');
    await page.evaluate(() => parseBatchInput());
    await expect(page.locator('.layui-layer-msg')).toContainText(/大括號不成對|大括号不成对|Unbalanced braces/);
    await expect(page.locator('#batchInputText')).toBeVisible();
    expect(posted).toBe(0);
  });

  test('http 已逐行存成多筆的舊資料，產生設定與預覽都正確', async () => {
    const rows = [
      { name: 'map', value: '$http_x_e535 $e535_legacy {' },
      { name: 'default', value: '0' },
      { name: '}', value: '' },
    ];
    const httpRowIds = async () => {
      const data = await (await page.request.get(baseURL + '/adminPage/http/pageData')).json();
      expect(data.success).toBe(true);
      return new Set([...data.obj.groups.flatMap(g => g.items), ...data.obj.maps].map(row => row.id));
    };
    const before = await httpRowIds();
    for (const row of rows) {
      expect((await post('/adminPage/http/addOver', { ...row, enable: 'true' })).success).toBe(true);
    }
    const added = [...await httpRowIds()].filter(id => !before.has(id));
    httpIds.push(...added);
    expect(added).toHaveLength(3);
    const loaded = await post('/adminPage/conf/loadConf');
    expectCleanConf(loaded.obj.conf);
    expect(loaded.obj.conf).toMatch(/map \$http_x_e535 \$e535_legacy \{\n\s+default 0;\n\s+\}/);
    const preview = await post('/adminPage/main/preview', { type: 'http' });
    expectCleanConf(preview.obj);
    expect(preview.obj).toMatch(/map \$http_x_e535 \$e535_legacy \{\n\s+default 0;\n\s+\}/);
  });
});
