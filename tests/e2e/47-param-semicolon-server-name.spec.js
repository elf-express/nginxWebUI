const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL } = require('./helpers');

// E-483：額外參數值結尾自帶分號不得產生 ";;"；server_name 前後空白不得讓拆分檔名多出底線。
test.describe.serial('額外參數結尾分號與 server_name 空白', () => {
  const HOST = 'e2e-e483.test';
  let context;
  let page;
  let baseURL;
  let serverId = null;
  let originalDecompose = null;

  async function post(path, form) {
    const resp = await csrfPost(page, baseURL + path, form ? { form } : {});
    expect(resp.ok(), path).toBeTruthy();
    return resp.json();
  }

  test.beforeAll(async ({ browser }, testInfo) => {
    baseURL = testInfo.project.use.baseURL || BASE_URL;
    context = await browser.newContext();
    page = await context.newPage();
    await login(page);
  });

  test.afterAll(async () => {
    try {
      if (serverId) {
        await csrfPost(page, baseURL + '/adminPage/server/del', { form: { id: serverId } });
      }
      if (originalDecompose !== null) {
        await csrfPost(page, baseURL + '/adminPage/conf/decompose', { form: { decompose: originalDecompose } });
      }
    } finally {
      await context.close();
    }
  });

  test('存檔後 server_name 已正規化，產生的設定只有一個分號，拆分檔名沒有底線', async () => {
    const confPage = await (await page.request.get(baseURL + '/adminPage/conf')).text();
    originalDecompose = /lay-filter="decompose"[^>]*checked/.test(confPage) ? 'true' : 'false';

    const serverJson = JSON.stringify({
      proxyType: 0, serverName: ` ${HOST} `, listen: '18483', enable: true,
      def: 0, ipv6: 0, ssl: 0, proxyProtocol: 0, rewrite: 0, http2: 0,
    });
    const serverParamJson = JSON.stringify([
      { name: 'add_header', value: 'Strict-Transport-Security "max-age=31536000" always;' },
      { name: 'client_max_body_size', value: '525M;;' },
      { name: 'proxy_http_version', value: '1.1 ;' },
      { name: 'proxy_read_timeout', value: '60s;\nproxy_send_timeout 61s;\nproxy_connect_timeout 62s;' },
    ]);
    const saved = await post('/adminPage/server/addOver', { serverJson, serverParamJson, locationJson: '[]' });
    expect(saved.success).toBe(true);

    // 存檔時 server_name 已去掉前後空白
    const list = await (await page.request.get(baseURL + '/adminPage/server/pageData', { params: { keywords: HOST } })).json();
    expect(list.success).toBe(true);
    const row = list.obj.records.find(record => record.serverName === HOST);
    expect(row?.id, 'server row').toBeTruthy();
    serverId = row.id;
    const detail = await post('/adminPage/server/detail', { id: serverId });
    expect(detail.obj.server.serverName).toBe(HOST);

    // 拆分模式：檔名不得以底線開頭
    expect((await post('/adminPage/conf/decompose', { decompose: 'true' })).success).toBe(true);
    const loaded = await post('/adminPage/conf/loadConf');
    expect(loaded.success).toBe(true);
    expect(loaded.obj.conf).toContain(`include conf.d/${HOST}.conf;`);
    const names = loaded.obj.fileList.map((f) => f.name);
    expect(names).toContain(`${HOST}.conf`);
    expect(names).not.toContain(`_${HOST}.conf`);

    const block = loaded.obj.fileList.find((f) => f.name === `${HOST}.conf`).conf;
    expect(block).toContain(`server_name ${HOST};`);
    expect(block).toContain('add_header Strict-Transport-Security "max-age=31536000" always;');
    expect(block).toContain('client_max_body_size 525M;');
    expect(block).toContain('proxy_http_version 1.1;');
    expect(block).toContain('proxy_read_timeout 60s;');
    expect(block).toContain('proxy_send_timeout 61s;');
    expect(block).toContain('proxy_connect_timeout 62s;');
    expect(block).not.toContain(';;');
  });
});
