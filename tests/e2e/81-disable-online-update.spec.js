const fs = require('node:fs');
const path = require('node:path');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, JAR_PATH, TEST_CAPTCHA, login, csrfPost, loginAs, apiPost, createLimitedAdmin,
} = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

async function dictionary(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj;
}

async function setLang(page, lang) {
  const response = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await response.json()).success).toBe(true);
}

async function expectDisabled(page, response) {
  const msg = (await dictionary(page)).messages['confStr.updateDisabled'];
  expect(msg).toBeTruthy();
  expect(await response.json()).toMatchObject({ success: false, msg });
  return msg;
}

test.describe('disabled online update API', () => {
  const name = 'e575-' + Date.now().toString(36);
  const pass = 'Limited1234';
  let page, id, lang, stub;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage({ baseURL: BASE_URL });
    await login(page);
    lang = (await dictionary(page)).lang;
    id = await createLimitedAdmin(page.request, { name, pass });
    stub = await startRemoteStub();
  });

  test.afterAll(async () => {
    try {
      if (lang) await setLang(page, lang);
      if (id) {
        const response = await csrfPost(page, '/adminPage/admin/del', { form: { id } });
        expect((await response.json()).success).toBe(true);
      }
    } finally {
      await stub?.close();
      await page?.close();
    }
  });

  test('api update endpoints are disabled for super and limited admins', async () => {
    const limited = await loginAs(name, pass);
    expect(limited).toBeTruthy();
    const jarFiles = () => fs.readdirSync(path.dirname(JAR_PATH)).sort();
    const before = jarFiles();
    try {
      for (const api of [page.request, limited]) {
        const post = api === limited ? apiPost.bind(null, limited) : csrfPost.bind(null, page);
        await expectDisabled(page, await post('/adminPage/main/autoUpdate', { form: { url: stub.base + '/x.jar' } }));
        await expectDisabled(page, await post('/adminPage/conf/update'));
        const response = await api.get('/adminPage/server', { maxRedirects: 0 });
        expect(response.status()).toBe(200);
        expect(response.url()).not.toContain('/login');
      }
      expect(stub.calls).toHaveLength(0);
      expect(jarFiles()).toEqual(before);
    } finally {
      await limited.dispose();
    }
  });

  test('api credit key update is disabled', async () => {
    const b64 = value => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
    await page.request.get('/adminPage/login/getRemoteCode');
    const credit = await page.request.post('/adminPage/login/getCredit', {
      form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA) },
    });
    const { creditKey } = (await credit.json()).obj;
    expect(creditKey).toBeTruthy();
    const api = await request.newContext({ baseURL: BASE_URL });
    try {
      await expectDisabled(page, await api.post('/adminPage/conf/update', { form: { creditKey } }));
      expect(stub.calls).toHaveLength(0);
    } finally {
      await api.dispose();
    }
  });

  test('english disabled message has no CJK', async () => {
    await setLang(page, 'en_US');
    const msg = await expectDisabled(page, await csrfPost(page, '/adminPage/main/autoUpdate'));
    expect(msg).not.toMatch(/[\u3400-\u9fff]/);
  });
});

function projectVersion() {
  const pom = fs.readFileSync(path.resolve(__dirname, '../../pom.xml'), 'utf8');
  return pom.match(/<artifactId>nginxWebUI<\/artifactId>\s*<version>([^<]+)<\/version>/)[1];
}

function rawPost(path, cookies, url) {
  const { hostname, port } = new URL(BASE_URL);
  const headers = {
    Cookie: cookies.map(c => c.name + '=' + c.value).join('; '),
    'X-CSRF-Token': cookies.find(c => c.name === 'NWUI_CSRF').value,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  return new Promise((resolve, reject) => {
    const req = require('node:http').request({ hostname, port, path, method: 'POST', headers }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end(new URLSearchParams({ url }).toString());
  });
}

test.describe('disabled update in remote mode', () => {
  let page, stub, id, msg;

  async function remote(action, form) {
    const res = await csrfPost(page, '/adminPage/remote/' + action, { form });
    expect((await res.json()).success).toBe(true);
  }

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage({ baseURL: BASE_URL });
    await login(page);
    // Stop dashboard polling before switching nodes, keeping the same session cookies.
    await page.goto('about:blank');
    msg = (await dictionary(page)).messages['confStr.updateDisabled'];
    expect(msg).toBeTruthy();
    stub = await startRemoteStub({ version: projectVersion() });
    const descr = 'e575-node-' + stub.port;
    await remote('addOver', {
      protocol: 'http', ip: stub.host, port: String(stub.port), descr,
      name: 'stub-user', pass: 'stub-password', code: TEST_CAPTCHA,
    });
    const rows = (await (await page.request.get('/adminPage/remote/allTable')).json()).data;
    id = rows.find(row => row.descr === descr).id;
    await remote('change', { id });
  });

  test.afterAll(async () => {
    try {
      if (id) {
        await remote('change', { id: 'local' });
        await remote('del', { id });
      }
    } finally {
      await stub?.close();
      await page?.close();
    }
  });

  test('remote mode keeps update endpoints local', async () => {
    const before = stub.calls.length;
    for (const path of ['/adminPage/main/autoUpdate', '/adminPage/conf/update']) {
      const res = await csrfPost(page, path, { form: { url: stub.base + '/x.jar' } });
      expect(await res.json()).toMatchObject({ success: false, msg });
    }
    await csrfPost(page, '/adminPage/Main/AutoUpdate/');
    expect(stub.calls).toHaveLength(before);
  });

  test('remote mode still forwards other paths', async () => {
    for (const path of ['/adminPage/conf/checkBase', '/adminPage/conf/updateX']) {
      const before = stub.calls.length;
      await csrfPost(page, path);
      expect(stub.calls.slice(before)).toEqual([expect.objectContaining({ path, method: 'POST' })]);
    }
  });

  test('raw paths are never forwarded', async () => {
    const paths = [
      '//adminPage/main/autoUpdate', '/adminPage//main/autoUpdate', '/adminPage/main/autoUpdat%65',
      '/adminPage%2fmain%2fautoUpdate', '/adminPage/main%2FautoUpdate', '/adminPage/Main/AutoUpdate',
      '/adminPage/main/autoUpdate/', '/adminPage/main/autoUpdate;x=1', '/adminPage/main/autoUpdate%3b',
      '/adminPage/x/../main/autoUpdate', '/adminPage/x/%2e%2e/main/autoUpdate', '/adminPage/./main/autoUpdate',
      '/adminPage/main%5cautoUpdate', '/adminPage/main/autoUpdate%20', '/adminPage/conf/%75pdate',
      '/adminPage/conf/update/',
    ];
    const cookies = await page.context().cookies(BASE_URL);
    for (const path of paths) {
      const before = stub.calls.length;
      const { status, body } = await rawPost(path, cookies, stub.base + '/x.jar');
      const description = [path, status, stub.calls.length - before, body.slice(0, 80)].join(' ');
      test.info().annotations.push({ type: 'raw path', description });
      console.log(description);
      expect(stub.calls, path).toHaveLength(before);
      if (status === 200) expect(JSON.parse(body)).toMatchObject({ success: false, msg });
      else expect([400, 404], path).toContain(status);
    }
  });
});

test('admin pages render without a release check', async ({ page }) => {
  await login(page);
  for (const path of ['/adminPage/server', '/adminPage/basic']) {
    const response = await page.goto(path);
    expect(response.status()).toBe(200);
    expect(await response.text()).not.toMatch(/\bdata-(docker|update)=/);
    const heading = path === '/adminPage/server' ? '.layui-body .layui-field-title legend' : '#app h1';
    await expect(page.locator(heading).first()).toBeVisible();
  }
});
