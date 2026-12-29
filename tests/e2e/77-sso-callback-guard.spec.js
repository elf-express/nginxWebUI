const { test, expect } = require('@playwright/test');
const http = require('node:http');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { BASE_URL, TEST_ADMIN, TEST_DATA_DIR, login, csrfPost } = require('./helpers');

const sso = '/adminPage/sso';
const form = {
  codeUrl: BASE_URL + '/auth', tokenUrl: BASE_URL + '/token', userinfoUrl: BASE_URL + '/user',
  jsonpath: '$.user', clientID: 'e905', clientSecret: '', callbackUrl: BASE_URL + sso + '/code',
};
let page;
let original;
let messages;

async function pageData() {
  return (await (await page.request.get(sso + '/pageData')).json()).obj;
}

async function save(values) {
  expect((await (await csrfPost(page, sso + '/save', { form: values })).json()).success).toBe(true);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ baseURL: BASE_URL });
  await login(page);
  const { clientSecretSet, ...fields } = await pageData();
  const callbackUrl = (fields.callbackUrl ?? '').trim() ? fields.callbackUrl : BASE_URL + sso + '/code';
  original = { ...fields, callbackUrl, clientSecret: '' };
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterAll(async () => {
  try {
    if (original) await save(original);
  } finally {
    await page?.close();
  }
});

test('application startup records the SSO migration in the test database', () => {
  const db = new DatabaseSync(path.join(TEST_DATA_DIR, 'sqlite.db'), { readOnly: true, timeout: 5000 });
  try {
    const row = db.prepare('SELECT value FROM setting WHERE key = ?').get('ssoReconfirm20261215');
    expect(row?.value).toBe('1');
  } finally {
    db.close();
  }
});

test('saving blocked token url shows urlInvalid', async () => {
  const before = await pageData();
  await page.goto(sso);
  await page.locator('#app #tokenUrl').fill('http://0.0.0.0/t');
  await page.locator('#app button[type=submit], #app button.ant-btn-primary').first().click();
  const expected = messages['ssoStr.urlInvalid'].replace('{0}', messages['ssoStr.tokenAddr']);
  await expect(page.locator('.ant-message-error')).toHaveText(expected);
  expect((await pageData()).tokenUrl).toBe(before.tokenUrl);
});

test('incomplete settings reject callback', async ({ request }) => {
  await save({ codeUrl: BASE_URL + '/auth', clientID: 'incomplete', tokenUrl: '',
    userinfoUrl: '', jsonpath: '', clientSecret: '', callbackUrl: BASE_URL + sso + '/code' });
  const response = await request.get(sso + '/code?code=x&state=y');
  expect(await response.json()).toMatchObject({ success: false, msg: messages['ssoStr.notConfigured'] });
});

test('blank callback is rejected and keeps the saved one', async () => {
  await save(form);
  const before = await pageData();
  const urlInvalid = messages['ssoStr.urlInvalid'].replace('{0}', messages['ssoStr.codeAddr']);
  for (const [rejected, msg] of [
    [{ ...form, callbackUrl: '' }, messages['ssoStr.callbackRequired']],
    [{ ...form, callbackUrl: '   ' }, messages['ssoStr.callbackRequired']],
    [{ ...form, codeUrl: 'not-a-url', callbackUrl: '' }, urlInvalid],
  ]) {
    const result = await (await csrfPost(page, sso + '/save', { form: rejected })).json();
    expect(result.success).toBe(false);
    expect(result.msg).toBe(msg);
    expect(await pageData()).toEqual(before);
  }
  expect(before.callbackUrl).toBe(form.callbackUrl);
});

test('clearing five fields disables sso on the login page', async () => {
  const ssoConfigured = async () =>
    (await (await page.request.get('/adminPage/login/pageData')).json()).obj.ssoConfigured;
  await save(form);
  expect(await ssoConfigured()).toBe(true);
  await save({ ...form, codeUrl: '', tokenUrl: '', userinfoUrl: '', jsonpath: '', clientID: '' });
  expect(await ssoConfigured()).toBe(false);
});

test.describe('configured callback', () => {
  let idp;
  let tokens;
  let origin;

  test.beforeEach(async () => {
    tokens = 0;
    idp = http.createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://localhost');
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && pathname === '/token') {
        tokens++;
        res.end(JSON.stringify({ access_token: 't77' }));
      } else if (req.method === 'GET' && pathname === '/user') {
        res.end(JSON.stringify({ user: TEST_ADMIN }));
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise((resolve, reject) => idp.once('error', reject).listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + idp.address().port;
    await save({ codeUrl: ` ${origin}/auth `, tokenUrl: ` ${origin}/token `, userinfoUrl: ` ${origin}/user `,
      clientID: 'test', jsonpath: '$.user', clientSecret: '', callbackUrl: ` ${BASE_URL}${sso}/code ` });
  });

  test.afterEach(async () => {
    await new Promise(resolve => idp.close(resolve));
  });

  test('callback without state creates no session', async ({ request }) => {
    const response = await request.get(sso + '/code?code=x');
    expect(await response.json()).toMatchObject({ success: false, msg: messages['ssoStr.stateInvalid'] });
    expect(tokens).toBe(0);
    const pageData = await request.get(sso + '/pageData', { maxRedirects: 0 });
    expect(pageData.status()).toBe(302);
    expect(pageData.headers().location).toContain('/adminPage/login');
  });

  test('state can be used once', async ({ request }) => {
    const redirect = await request.get(sso + '/redirect', { maxRedirects: 0 });
    const authorization = new URL(redirect.headers().location);
    expect(authorization.origin + authorization.pathname).toBe(origin + '/auth');
    expect(authorization.searchParams.get('redirect_uri')).toBe(BASE_URL + sso + '/code');
    const state = authorization.searchParams.get('state');
    expect(state).toBeTruthy();
    const callback = sso + '/code?code=x&state=' + encodeURIComponent(state);
    expect(await (await request.get(callback)).text()).toContain('/adminPage/monitor');
    expect(await (await request.get(callback)).json()).toMatchObject({ success: false, msg: messages['ssoStr.stateInvalid'] });
    expect(tokens).toBe(1);
  });
});
