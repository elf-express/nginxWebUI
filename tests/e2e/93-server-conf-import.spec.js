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
