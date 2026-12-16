const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, apiPost, adminIdByName, login, csrfPost } = require('./helpers');
const url = '/adminPage/server';
let messages;
let cleanup;

async function json(response) {
  const result = await response.json();
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.obj;
}

async function post(page, path, form) {
  return json(await csrfPost(page, '/adminPage/' + path, { form }));
}

test.beforeEach(async ({ page }) => {
  cleanup = [];
  await login(page);
  messages = (await json(await page.request.get('/adminPage/i18n'))).messages;
});

test.afterEach(async ({ page }) => {
  for (const [path, id] of cleanup.reverse()) await post(page, path + '/del', { id });
});
let tokenApi, apiAdminId, adminSession;
const apiUser = { name: 'e549-api598', pass: 'E598-api-pass' };

test.beforeAll(async () => {
  const encode = value => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
  adminSession = await request.newContext({ baseURL: BASE_URL });
  await adminSession.get('/adminPage/login/getCode');
  const session = await (await adminSession.post('/adminPage/login/login', {
    form: { name: encode(TEST_ADMIN), pass: encode(TEST_PASS), code: encode(TEST_CAPTCHA), authCode: encode('') },
  })).json();
  expect(session.success).toBe(true);
  const added = await (await apiPost(adminSession, '/adminPage/admin/addOver', {
    form: { name: apiUser.name, api: 'true', type: '0' },
  })).json();
  expect(added.success).toBe(true);
  apiAdminId = await adminIdByName(adminSession, apiUser.name);
  expect(apiAdminId).toBeTruthy();
  const changed = await (await apiPost(adminSession, '/adminPage/admin/changePassOver', {
    form: { id: apiAdminId, pass: apiUser.pass, auth: 'false' },
  })).json();
  expect(changed.success).toBe(true);
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    const result = await (await anonymous.post('/token/getToken', { form: apiUser })).json();
    expect(result.success).toBe(true);
    tokenApi = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: result.obj.token } });
  } finally {
    await anonymous.dispose();
  }
});

test.afterAll(async () => {
  try {
    if (apiAdminId) await json(await apiPost(adminSession, '/adminPage/admin/del', { form: { id: apiAdminId } }));
  } finally {
    await Promise.all([tokenApi?.dispose(), adminSession?.dispose()]);
  }
});

const legacy = url + '?legacy=1';
const detail = async (page, id) => json(await page.request.get(url + '/detail', { params: { id } }));
const preview = (page, id) => post(page, 'main/preview', { id, type: 'server' });

async function editLegacy(page) {
  const serverName = 'e549-legacy598.test';
  const { id } = await json(await tokenApi.post('/api/server/insertOrUpdate', {
    form: { proxyType: 0, listen: '18898', serverName, enable: true },
  }));
  cleanup.push(['server', id]);
  await json(await tokenApi.post('/api/server/insertOrUpdateLocation', {
    form: { serverId: id, path: '/original', type: 0, enable: 1, value: 'http://127.0.0.1:8080', websocket: 1, cros: 1 },
  }));
  await page.goto(legacy + '&keywords=' + serverName);
  await page.locator(`button[onclick="edit('${id}', false)"]`).click();
  await expect(page.locator('#itemList input[name=path]')).toHaveValue('/original');
  return id;
}

async function saveLegacy(page, id) {
  const reload = page.waitForEvent('load');
  const saved = page.waitForResponse('**/adminPage/server/addOver');
  await page.locator(".layui-layer button[onclick='addOver()']").click();
  expect((await saved).ok()).toBe(true);
  await reload;
  return (await detail(page, id)).locationList;
}

test('legacy keywords escaped', async ({ page }) => {
  const keywords = '"><img src=x onerror=window.__x=1>';
  await page.goto(legacy + '&keywords=' + encodeURIComponent(keywords));
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
  expect(await page.locator('input[name=keywords]').inputValue()).toBe(keywords);
  await expect(page.locator('#searchForm img')).toHaveCount(0);
});

test('websocket and cors kept in legacy', async ({ page }) => {
  const id = await editLegacy(page);
  await page.locator('#itemList input[name=path]').fill('/edited');
  const locations = await saveLegacy(page, id);
  expect(locations).toMatchObject([{ path: '/edited', websocket: 1, cros: 1 }]);
  const conf = await preview(page, id);
  expect(conf).toContain('proxy_set_header Upgrade');
  expect(conf).toContain('Access-Control-Allow-Origin');
});

test('legacy new location sends zero', async ({ page }) => {
  const id = await editLegacy(page);
  await page.getByRole('button', { name: messages['serverStr.addLocation'] }).click();
  await page.locator('#itemList input[name=path]').nth(1).fill('/new');
  await page.locator('#itemList input[name=value]').nth(1).fill('http://127.0.0.1:8081');
  const locations = await saveLegacy(page, id);
  expect(locations.find(l => l.path === '/new')).toMatchObject({ websocket: 0, cros: 0 });
});
