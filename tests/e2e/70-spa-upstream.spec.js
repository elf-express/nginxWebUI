const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

const url = '/adminPage/upstream';
// 本 spec 建立的 upstream 名稱都以這個前綴開頭，清理時只刪這些
const PREFIX = 'e561-';
let messages;

async function json(res) {
  const body = await res.json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

async function pageData(page, query = '?curr=1&limit=1000') {
  return json(await page.request.get(url + '/pageData' + query));
}

/** 以舊版 addOver 建一筆舊模式（非區塊）upstream */
async function createUpstream(page, name, servers, extra = {}) {
  const upstream = { id: '', name, proxyType: 0, tactics: '', monitor: 0, ...extra };
  const serverRows = servers.map(server => ({ status: 'none', ...server }));
  await json(await csrfPost(page, url + '/addOver', {
    form: {
      upstreamJson: JSON.stringify(upstream),
      upstreamParamJson: '[]',
      upstreamServerJson: JSON.stringify(serverRows),
    },
  }));
  return (await pageData(page)).records.find(row => row.name === name);
}

async function cleanup(page) {
  const ids = (await pageData(page)).records.filter(row => row.name.startsWith(PREFIX)).map(row => row.id);
  if (ids.length) await json(await csrfPost(page, url + '/del', { form: { id: ids.join(',') } }));
  // 恢復每頁筆數
  await page.request.get(url + '/pageData?curr=1&limit=10');
}

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  await cleanup(page);
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await login(page);
  await cleanup(page);
  await page.close();
});

test('pageData lists structured servers', async ({ page }) => {
  const name = PREFIX + 'pagedata';
  await createUpstream(page, name, [
    { server: '10.0.0.1', port: 80, weight: 2, failTimeout: 10, maxFails: 3, maxConns: 5, param: 'backup' },
    { server: '::1', port: 8080 },
  ]);

  const res = await page.request.get(`${url}/pageData?curr=1&keywords=${encodeURIComponent('pagedata')}`);
  const text = await res.text();
  expect(text).not.toContain('serverStr');
  const body = JSON.parse(text);
  expect(body.success, text).toBe(true);
  const obj = body.obj;

  expect(obj.count).toBeGreaterThanOrEqual(1);
  expect(typeof obj.upstreamMonitor).toBe('boolean');
  const row = obj.records.find(item => item.name === name);
  expect(row).toBeTruthy();
  expect(row.servers.length).toBe(2);
  // 序列化器不輸出 null 欄位：填滿的那台每個鍵都在，空欄位的那台缺鍵視同 null
  const [full, sparse] = row.servers;
  for (const key of ['server', 'port', 'weight', 'failTimeout', 'maxFails', 'maxConns', 'status', 'param', 'monitorStatus']) {
    expect(full, key).toHaveProperty(key);
  }
  expect(full).toMatchObject({ server: '10.0.0.1', port: 80, weight: 2, failTimeout: 10, maxFails: 3, maxConns: 5, param: 'backup' });
  for (const key of ['server', 'port', 'status', 'monitorStatus']) expect(sparse, key).toHaveProperty(key);
  for (const key of ['weight', 'failTimeout', 'maxFails', 'maxConns']) expect(sparse[key] ?? null, key).toBeNull();
  expect(row.servers.map(server => server.server)).toEqual(['10.0.0.1', '::1']);
});

test('legacy descr dialog title uses upstreamStr.descr', async ({ page }) => {
  const name = PREFIX + 'descr';
  await createUpstream(page, name, [{ server: '10.0.0.2', port: 81 }]);

  await page.goto(url + '?legacy=1');
  const row = page.locator('tbody tr').filter({ hasText: name });
  await row.locator('button.link-button').click();

  const title = page.locator('.layui-layer-title');
  await expect(title).toHaveText(messages['upstreamStr.descr']);
  expect(messages['upstreamStr.descr']).toBeTruthy();
});
