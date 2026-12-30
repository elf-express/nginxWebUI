const http = require('node:http');
const { test, expect } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, login, csrfPost, apiPost, loginAs, createLimitedAdmin, projectVersion } = require('./helpers');
const { fixturePass } = require('./test-env');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const url = '/adminPage/sso';
const fields = {
  codeUrl: 'https://id.example.org/auth', tokenUrl: 'https://id.example.org/token',
  userinfoUrl: 'https://id.example.org/user', jsonpath: '$.user', clientID: 'e544-client',
};
const submit = page => page.locator('#app button').filter({ hasText: /提\s*交/ });

async function seed(page) {
  const form = { ...fields, clientSecret: 'e544-secret', callbackUrl: 'https://old.example.org/callback' };
  expect((await (await csrfPost(page, url + '/save', { form })).json()).success).toBe(true);
}

async function open(page) {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText(/SSO登[錄录]配置/);
}

async function save(page) {
  await expect(page.locator('.ant-message-success')).toHaveCount(0);
  const refreshed = page.waitForResponse('**/adminPage/sso/pageData');
  await submit(page).click();
  await expect(page.locator('.ant-message-success')).toHaveText('保存成功');
  expect((await refreshed).ok()).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await login(page);
  // Assertions below expect Simplified Chinese; the language is server-wide, so do not rely on the previous spec.
  await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
});

test('loads Vue version by default', async ({ page }) => {
  await open(page);
  await expect(page.locator('script[src*="/js/spa/sso.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-table')).toHaveCount(0);
  await expect(submit(page)).toBeVisible();
});

for (const [name, pattern, response, textOf] of [
  ['bundle 404', '**/js/spa/sso.js*', { status: 404, body: '' }, dictionaryText],
  ['bundle runtime error', '**/js/spa/sso.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }, dictionaryText],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }, builtInText],
]) {
  test('shows load failure on ' + name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(pattern, route => route.fulfill(response));
    await expectStaysOnLoadFailure(page, url, text, '.layui-body #addForm, .page-shell-body #addForm');
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/sso/pageData*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await open(page);
  await expect(page.locator('#app .ant-alert-error')).toBeVisible();
  await page.unroute(pattern);
  await page.getByRole('button', { name: /重新載入|重新加载/ }).click();
  await expect(submit(page)).toBeVisible();
});

test('english labels and error', async ({ page }) => {
  const change = async lang => {
    const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
    expect((await res.json()).success).toBe(true);
  };
  try {
    await change('en_US');
    await page.goto(url);
    await expect(page.locator('#app h1')).toHaveText('SSO Configuration');
    await expect(page.locator('#app label')).toHaveText([
      'Code request address', 'Token acquisition address', 'Userinfo acquisition address',
      'User attribute key', 'clientID', 'clientSecret', 'Callback address',
    ]);
    await expect(page.locator('#app')).not.toContainText(/[\u4e00-\u9fff]/);
    await page.route('**/adminPage/sso/save', route => route.abort());
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.locator('.ant-message-error')).toHaveText('There is an error. Please contact the developer.');
  } finally {
    await change('zh');
  }
});

test('session expired', async ({ page, context }) => {
  await open(page);
  await expect(submit(page)).toBeVisible();
  await page.waitForLoadState('networkidle');
  await context.clearCookies();
  await submit(page).click();
  await expect(page).toHaveURL(/adminPage\/login/);
});

test('loads saved values and editable callback', async ({ page }) => {
  await seed(page);
  await open(page);
  for (const [key, value] of Object.entries(fields)) {
    await expect(page.locator('#app #' + key)).toHaveValue(value);
  }
  await expect(page.locator('#app #clientSecret')).toHaveValue('');
  await expect(page.locator('#app #callbackUrl')).toHaveValue('https://old.example.org/callback');
  await expect(page.locator('#app #callbackUrl')).toBeEditable();
});

test('save tokenUrl persists', async ({ page }) => {
  await seed(page);
  await open(page);
  const token = page.locator('#app #tokenUrl');
  await token.fill(fields.tokenUrl + '-new');
  await save(page);
  await page.reload();
  await expect(token).toHaveValue(fields.tokenUrl + '-new');
});

test('failed save shows server message and keeps edits', async ({ page }) => {
  await open(page);
  const token = page.locator('#app #tokenUrl');
  await token.fill('edited');
  await page.route('**/adminPage/sso/save', route => route.fulfill({ json: { success: false, msg: 'Save failed' } }));
  await submit(page).click();
  await expect(page.locator('.ant-message-error')).toHaveText('Save failed');
  await expect(token).toHaveValue('edited');
  await expect(submit(page)).toBeEnabled();
});

test('network error shows errorInfo', async ({ page }) => {
  await open(page);
  await page.route('**/adminPage/sso/save', route => route.abort());
  await submit(page).click();
  await expect(page.locator('.ant-message-error')).toHaveText(/出错了，请联系开发者|出錯了，請聯繫開發者/);
});

test('clientSecret masked, retained and replaced', async ({ page }) => {
  await seed(page);
  const data = page.waitForResponse('**/adminPage/sso/pageData');
  await open(page);
  const secret = page.locator('#app #clientSecret');
  await expect(secret).toHaveAttribute('type', 'password');
  await expect(secret).toHaveAttribute('autocomplete', 'new-password');
  await expect(secret).toHaveValue('');
  await expect(page.locator('#app')).toContainText(/已设定，留空表示不变|已設定，留空表示不變/);
  expect(await page.content()).not.toContain('e544-secret');
  expect(await (await data).text()).not.toContain('e544-secret');
  expect((await (await data).json()).obj).toEqual({ ...fields, clientSecretSet: true, needsResave: false, callbackUrl: 'https://old.example.org/callback' });
  await save(page);
  const redirect = await page.request.get(url + '/redirect?hop=1', { maxRedirects: 0 });
  expect(new URL(redirect.headers().location).searchParams.get('client_id')).toBe(fields.clientID);
  expect(new URL(redirect.headers().location).searchParams.get('redirect_uri')).toBe('https://old.example.org/callback');
  await secret.fill('replacement');
  const saving = page.waitForRequest('**/adminPage/sso/save');
  await save(page);
  expect(new URLSearchParams((await saving).postData()).get('clientSecret')).toBe('replacement');
  await expect(secret).toHaveValue('');
  expect((await (await page.request.get(url + '/pageData')).json()).obj.clientSecretSet).toBe(true);
});

test('blank secret still allows a public SSO callback to establish a session', async ({ page, request }) => {
  let tokenQuery, tokenBody, tokenContentType;
  const idp = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && pathname === '/token') {
      tokenQuery = searchParams;
      tokenContentType = req.headers['content-type'];
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      tokenBody = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      if (tokenBody.get('client_secret') === 'e544-secret' && tokenBody.get('code') === 'test-code') {
        res.end(JSON.stringify({ access_token: 'test-token' }));
        return;
      }
    }
    if (req.method === 'GET' && pathname === '/user' && searchParams.get('access_token') === 'test-token') {
      res.end(JSON.stringify({ user: TEST_ADMIN }));
      return;
    }
    res.writeHead(400);
    res.end('{}');
  });
  await new Promise((resolve, reject) => idp.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const origin = 'http://127.0.0.1:' + idp.address().port;
    const form = {
      ...fields, codeUrl: origin + '/auth', tokenUrl: origin + '/token', userinfoUrl: origin + '/user',
      clientSecret: 'e544-secret', callbackUrl: BASE_URL + url + '/code',
    };
    expect((await (await csrfPost(page, url + '/save', { form })).json()).success).toBe(true);
    await open(page);
    await expect(page.locator('#clientSecret')).toHaveValue('');
    await save(page);
    const before = await request.get(url + '/pageData', { maxRedirects: 0 });
    expect(before.status()).toBe(302);
    expect(before.headers().location).toContain('/adminPage/login');
    const redirect = await request.get(url + '/redirect', { maxRedirects: 0 });
    expect(redirect.status()).toBe(302);
    const loginUrl = new URL(redirect.headers().location);
    expect(loginUrl.searchParams.get('client_id')).toBe(fields.clientID);
    expect(loginUrl.searchParams.get('redirect_uri')).toBe(form.callbackUrl);
    const callback = await request.get(form.callbackUrl + '?code=test-code&state=' + encodeURIComponent(loginUrl.searchParams.get('state')), { maxRedirects: 0 });
    expect(tokenBody.get('client_secret')).toBe(form.clientSecret);
    expect(tokenBody.get('client_id')).toBe(form.clientID);
    expect(tokenBody.get('code')).toBe('test-code');
    expect(tokenBody.get('redirect_uri')).toBe(form.callbackUrl);
    expect(tokenBody.get('grant_type')).toBe('authorization_code');
    expect(tokenQuery.get('client_secret')).toBeNull();
    expect(tokenContentType).toMatch(/^application\/x-www-form-urlencoded/);
    expect(await callback.text()).toContain('/adminPage/monitor');
    const after = await request.get(url + '/pageData', { maxRedirects: 0 });
    expect((await after.json()).success).toBe(true);
  } finally {
    await new Promise(resolve => idp.close(resolve));
  }
});

test('restricted admin gets 401', async ({ page }) => {
  await seed(page);
  const user = { name: 'e544-limited', pass: fixturePass('e544-limited-pass') };
  const id = await createLimitedAdmin(page.request, user);
  let api;
  try {
    api = await loginAs(user.name, user.pass);
    expect(api).not.toBeNull();
    for (const path of [url, url + '/pageData']) {
      expect(await (await api.get(path)).json()).toMatchObject({ success: false, status: '401' });
    }
    const save = await apiPost(api, url + '/save', { form: { ...fields, clientID: 'changed' } });
    expect(await save.json()).toMatchObject({ success: false, status: '401' });
    const data = await (await page.request.get(url + '/pageData')).json();
    expect(data.success).toBe(true);
    expect(data.obj).toEqual({ ...fields, clientSecretSet: true, needsResave: false, callbackUrl: 'https://old.example.org/callback' });
  } finally {
    await api?.dispose();
    await csrfPost(page, '/adminPage/admin/del', { form: { id } });
  }
});

test('sso redirect still public', async ({ page, request }) => {
  await seed(page);
  const form = { ...fields, callbackUrl: BASE_URL + url + '/code' };
  expect((await (await csrfPost(page, url + '/save', { form })).json()).success).toBe(true);
  const res = await request.get(url + '/redirect', { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers().location.startsWith(fields.codeUrl + '?')).toBe(true);
  expect(new URL(res.headers().location).searchParams.get('state')).toBeTruthy();
  const cookie = res.headersArray().find(h => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith('NWUI_SSO_STATE='));
  expect(cookie?.value).toMatch(/SameSite=Lax/i);
  expect(cookie?.value).toMatch(/;\s*HttpOnly(?:;|$)/i);
  expect(cookie?.value).toMatch(/;\s*Max-Age=600(?:;|$)/i);
  expect(cookie?.value).toMatch(/;\s*path=\/(?:;|$)/i);
});

test('offline remote session can load and save local SSO settings', async ({ page }) => {
  await seed(page);
  const remote = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/adminPage/remote/version')) return res.end(JSON.stringify({ version: projectVersion(), nginx: 0 }));
    res.end(JSON.stringify({ success: true, obj: { system: 'Linux', creditKey: 'test-only' } }));
  });
  await new Promise((resolve, reject) => remote.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = remote.address().port;
  const descr = 'sso-offline-' + port;
  const change = async id => {
    expect((await (await csrfPost(page, '/adminPage/remote/change', { form: { id } })).json()).success).toBe(true);
  };
  let id;
  try {
    const form = { protocol: 'http', ip: '127.0.0.1', port, descr, name: 'stub', pass: fixturePass('stub'), code: '1234', monitor: '0' };
    expect((await (await csrfPost(page, '/adminPage/remote/addOver', { form })).json()).success).toBe(true);
    const rows = (await (await page.request.get('/adminPage/remote/allTable')).json()).data;
    id = rows.find(row => row.descr === descr).id;
    // 先離開監控頁，避免切換遠端後的 noServer 轉址中斷 SSO 導覽。
    await page.goto('about:blank');
    await change(id);
    await new Promise(resolve => remote.close(resolve));
    const info = await page.request.get('/adminPage/monitor/nginxInfo', { maxRedirects: 0 });
    expect(info.headers().location).toContain('/adminPage/login/noServer');

    await open(page);
    const token = page.locator('#app #tokenUrl');
    await expect(token).toHaveValue(fields.tokenUrl);
    await token.fill(fields.tokenUrl + '-local');
    await save(page);
    await change('local');
    const local = await (await page.request.get(url + '/pageData')).json();
    expect(local.obj.tokenUrl).toBe(fields.tokenUrl + '-local');
  } finally {
    if (remote.listening) await new Promise(resolve => remote.close(resolve));
    if (id) await csrfPost(page, '/adminPage/remote/del', { form: { id } });
  }
});

test('callback url is saved as typed', async ({ page }) => {
  await seed(page);
  await open(page);
  const callback = page.locator('#app #callbackUrl');
  const typed = 'https://sso.example.test/adminPage/sso/code';
  await expect(callback).toHaveValue('https://old.example.org/callback');
  await expect(callback).not.toHaveAttribute('readonly');
  await callback.fill(typed);
  const saving = page.waitForRequest('**/adminPage/sso/save');
  await save(page);
  expect(Object.fromEntries(new URLSearchParams((await saving).postData())))
    .toEqual({ ...fields, clientSecret: '', callbackUrl: typed });
  await expect(callback).toHaveValue(typed);
  // 再由登入轉址的 redirect_uri 確認伺服器真的存進去
  const redirect = await page.request.get(url + '/redirect?hop=1', { maxRedirects: 0 });
  expect(new URL(redirect.headers().location).searchParams.get('redirect_uri')).toBe(typed);
  await page.reload();
  await expect(callback).toHaveValue(typed);
  await expect(callback).not.toHaveAttribute('readonly');
});

test('blank callback is refused on the page', async ({ page }) => {
  await seed(page);
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  const saves = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname.endsWith(url + '/save')) saves.push(req);
  });
  for (const value of ['', '   ']) {
    await open(page);
    await page.locator('#app #callbackUrl').fill(value);
    await submit(page).click();
    // 先等訊息出現再數請求，否則送出前就數會誤判通過
    await expect(page.locator('.ant-message-error')).toHaveText(messages['ssoStr.callbackRequired']);
    expect(saves).toHaveLength(0);
    await expect(page.locator('#app #callbackUrl')).toHaveValue(value);
    await expect(submit(page)).toBeEnabled();
    await expect(submit(page)).not.toHaveClass(/ant-btn-loading/);
    for (const [key, expected] of Object.entries(fields)) {
      await expect(page.locator('#app #' + key)).toHaveValue(expected);
    }
  }
  const redirect = await page.request.get(url + '/redirect?hop=1', { maxRedirects: 0 });
  expect(new URL(redirect.headers().location).searchParams.get('redirect_uri')).toBe('https://old.example.org/callback');
});

test('never saved callback prefills the current origin', async ({ page }) => {
  await seed(page);
  // 空白存不進去，改寫真的 pageData 回應來模擬沒存過
  await page.route('**/adminPage/sso/pageData*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.obj.callbackUrl = '';
    await route.fulfill({ response, json });
  });
  await open(page);
  await expect(page.locator('#app #callbackUrl')).toHaveValue(new URL(BASE_URL).origin + url + '/code');
});

test('invalid callback url keeps the input', async ({ page }) => {
  await seed(page);
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  await open(page);
  const callback = page.locator('#app #callbackUrl');
  await callback.fill('not-a-url');
  await submit(page).click();
  await expect(page.locator('.ant-message-error'))
    .toHaveText(messages['ssoStr.urlInvalid'].replace('{0}', messages['ssoStr.callbackAddr']));
  await expect(callback).toHaveValue('not-a-url');
  for (const [key, value] of Object.entries(fields)) {
    await expect(page.locator('#app #' + key)).toHaveValue(value);
  }
  const redirect = await page.request.get(url + '/redirect?hop=1', { maxRedirects: 0 });
  expect(new URL(redirect.headers().location).searchParams.get('redirect_uri')).toBe('https://old.example.org/callback');
});
