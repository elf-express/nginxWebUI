const fs = require('node:fs');
const path = require('node:path');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, JAR_PATH, TEST_CAPTCHA, login, csrfPost, loginAs, apiPost, createLimitedAdmin,
} = require('./helpers');
const { fixturePass } = require('./test-env');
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
  const pass = fixturePass('limited1234');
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
      name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA,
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
  for (const [path, heading] of [
    ['/adminPage/server', '#app h1'],
    ['/adminPage/server?legacy=1', '.layui-body .layui-field-title legend'],
    ['/adminPage/basic', '#app h1'],
  ]) {
    const response = await page.goto(path);
    expect(response.status()).toBe(200);
    expect(await response.text()).not.toMatch(/\bdata-(docker|update)=/);
    await expect(page.locator(heading).first()).toBeVisible();
  }
});

test.describe('release download', () => {
  const url = 'https://github.com/elf-express/nginxWebUI/releases/tag/v9.9.9';
  let page, messages, lang;
  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage({ baseURL: BASE_URL });
    await login(page);
    ({ messages, lang } = await dictionary(page));
    await page.context().route('https://github.com/**', route => route.fulfill({ body: 'offline' }));
  });
  test.afterAll(async () => {
    try {
      if (lang) await setLang(page, lang);
    } finally {
      await page.close();
    }
  });
  test.afterEach(async () => {
    await page.unrouteAll({ behavior: 'wait' });
  });

  async function capture(name) {
    if (process.env.E604_SCREENSHOTS) {
      await page.screenshot({ path: '.superpowers/sdd/e604-' + name + '.png' });
    }
  }

  async function render({ compact = false, legacy = false, seed = true } = {}) {
    await page.setViewportSize({ width: compact ? 390 : 1600, height: 900 });
    if (seed) {
      await page.route('**/adminPage/shell/bootstrap', async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.obj.update = { version: '9.9.9', url };
        await route.fulfill({ response, json });
      });
      await page.route('**/adminPage/server', async route => {
        const response = await route.fetch();
        let body = await response.text();
        if (legacy) {
          // 由實際模板代入測試資料，避免寫死預期的連結而掩蓋回歸。
          const template = fs.readFileSync('src/main/resources/WEB-INF/view/adminPage/header.html', 'utf8');
          const link = template.match(/<#if hasNewVersion[^>]*>([\s\S]*?)<\/#if>/)[1]
            .replaceAll("${(newVersion.url!'')?html}", url)
            .replaceAll("${(newVersion.version!'')?html}", '9.9.9')
            .replaceAll('${commonStr.newVersion}', messages['commonStr.newVersion'])
            .replaceAll('${commonStr.goDownload}', messages['commonStr.goDownload']);
          body = body.replace(/(<li class="layui-nav-item" style="line-height:normal;">)\s*<\/li>/, '$1' + link + '</li>');
        }
        await route.fulfill({ response, body });
      });
    }
    if (legacy) {
      await page.route('**/js/spa/adminShell.js*', route =>
        route.fulfill({ status: 200, contentType: 'application/javascript', body: 'throw new Error("shell boom")' }));
      const failed = page.waitForEvent('console', m => m.type() === 'error' && /shell boom/.test(m.text()));
      await page.goto('/adminPage/server');
      await failed;
      await expect(page.locator('.layui-header')).toBeVisible();
      await expect(page.locator('body[data-admin-shell]')).toHaveCount(0);
    } else {
      await page.goto('/adminPage/server');
      await expect(page.locator('#adminShellApp header')).toBeVisible();
    }
  }

  async function checkLink(link) {
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', url);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toHaveText(messages['commonStr.newVersion'] + ' 9.9.9 ' + messages['commonStr.goDownload']);
  }

  async function opensOnce(activate) {
    const posts = [], popups = [];
    const onRequest = req => {
      if (req.method() === 'POST' && req.url().includes('/adminPage/')) posts.push(req.url());
    };
    const onPopup = popup => popups.push(popup);
    page.on('request', onRequest);
    page.on('popup', onPopup);
    try {
      const [popup] = await Promise.all([page.waitForEvent('popup'), activate()]);
      await popup.waitForLoadState();
      expect(popup.url()).toBe(url);
      expect(popups).toHaveLength(1);
      expect(posts).toEqual([]);
    } finally {
      page.off('request', onRequest);
      page.off('popup', onPopup);
      for (const tab of popups) await tab.close();
    }
  }

  test('vue shell shows release link', async () => {
    await render();
    const link = page.locator('#adminShellApp header a[data-shell-update-link]');
    await checkLink(link);
    await capture('wide');
    await opensOnce(() => link.click());
  });

  test('compact shell menu shows release link', async () => {
    await render({ compact: true });
    const more = page.getByRole('button', { name: messages['shellStr.more'], exact: true });
    const link = page.locator('.shell-more-dropdown a[data-shell-update-link]');
    await more.click();
    await checkLink(link);
    await capture('compact');
    await opensOnce(() => page.locator('.shell-more-dropdown li').filter({ has: page.locator('a[data-shell-update-link]') }).click({ position: { x: 3, y: 8 } }));
    await expect(link).toBeHidden();
    await more.click();
    await checkLink(link);
    await opensOnce(() => link.press('Enter'));
    await expect(link).toBeHidden();
  });

  test('legacy header shows release link after shell fallback', async () => {
    await render({ legacy: true });
    await checkLink(page.locator('.layui-header a.header-link-btn'));
    await capture('legacy');
  });

  test('no auto update functions remain', async () => {
    for (const legacy of [false, true]) {
      await render({ legacy, seed: false });
      expect(await page.evaluate(() => [typeof window.showUpdate, typeof window.autoUpdate])).toEqual(['undefined', 'undefined']);
      await expect(page.locator('[onclick*="showUpdate"], [data-update-action]')).toHaveCount(0);
      if (!legacy) await capture('normal');
    }
  });

  test('english download text has no CJK', async () => {
    await setLang(page, 'en_US');
    expect((await dictionary(page)).messages['commonStr.goDownload']).toBe('Download');
  });
});
