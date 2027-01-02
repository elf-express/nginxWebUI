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
  let page, stub, id, msg, notInstalled;

  async function remote(action, form) {
    const res = await csrfPost(page, '/adminPage/remote/' + action, { form });
    expect((await res.json()).success).toBe(true);
  }

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage({ baseURL: BASE_URL });
    await login(page);
    // Stop dashboard polling before switching nodes, keeping the same session cookies.
    await page.goto('about:blank');
    const { messages } = await dictionary(page);
    msg = messages['confStr.updateDisabled'];
    expect(msg).toBeTruthy();
    // The shared app has no upgrader, so this answer proves that it was the local one
    notInstalled = messages['upgradeStr.notInstalled'];
    expect(notInstalled).toBeTruthy();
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
    const started = await csrfPost(page, '/adminPage/update/start', { form: { version: '9.9.9' } });
    expect(await started.json()).toMatchObject({ success: false, msg: notInstalled });
    await csrfPost(page, '/adminPage/Update/Start/');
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
    const startPaths = [
      '/adminPage/update/start', '//adminPage/update/start', '/adminPage//update/start', '/adminPage/update/star%74',
      '/adminPage%2fupdate%2fstart', '/adminPage/update%2Fstart', '/adminPage/Update/Start', '/adminPage/update/start/',
      '/adminPage/update/start;x=1', '/adminPage/update/start%3b', '/adminPage/x/../update/start',
      '/adminPage/x/%2e%2e/update/start', '/adminPage/./update/start', '/adminPage/update%5cstart',
      '/adminPage/update/start%20',
    ];
    const cookies = await page.context().cookies(BASE_URL);
    for (const path of [...paths, ...startPaths]) {
      const expected = startPaths.includes(path) ? notInstalled : msg;
      const before = stub.calls.length;
      const { status, body } = await rawPost(path, cookies, stub.base + '/x.jar');
      const description = [path, status, stub.calls.length - before, body.slice(0, 80)].join(' ');
      test.info().annotations.push({ type: 'raw path', description });
      console.log(description);
      expect(stub.calls, path).toHaveLength(before);
      if (status === 200) expect(JSON.parse(body)).toMatchObject({ success: false, msg: expected });
      else expect([400, 404], path).toContain(status);
    }
  });
});

test('admin pages render without a release check', async ({ page }) => {
  await login(page);
  for (const [path, heading] of [
    ['/adminPage/server', '#app h1'],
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

  async function render({ compact = false, seed = true } = {}) {
    await page.setViewportSize({ width: compact ? 390 : 1600, height: 900 });
    if (seed) {
      await page.route('**/adminPage/shell/bootstrap', async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.obj.update = { version: '9.9.9', url };
        await route.fulfill({ response, json });
      });
      // 已裝升版服務的單機；視窗本身由 159 驗
      await page.route('**/adminPage/update/status', route => route.fulfill({ json: { success: true, obj: {
        jobId: null, state: 'idle', from: null, to: null, steps: [], reason: null, warnings: [], backupPath: null, nodes: null,
        syncPaused: false, installed: true, codeRequired: false,
      } } }));
    }
    await page.goto('/adminPage/server');
    await expect(page.locator('#adminShellApp header')).toBeVisible();
  }

  async function checkLink(link) {
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', url);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toHaveText(messages['shellStr.upgradeNotes']);
  }

  const noticeText = () => messages['shellStr.upgradeNotice'].replace('{0}', '9.9.9');
  const dialog = () => page.getByRole('dialog', { name: messages['shellStr.upgradeTitle'], exact: true });
  const dialogLink = () => dialog().locator('a[data-shell-update-link]');

  /** 執行動作並回傳期間送出的後台 POST 與開出的分頁 */
  async function watchPage(run) {
    const posts = [], popups = [];
    const onRequest = req => {
      if (req.method() === 'POST' && req.url().includes('/adminPage/')) posts.push(req.url());
    };
    const onPopup = popup => popups.push(popup);
    page.on('request', onRequest);
    page.on('popup', onPopup);
    try {
      await run(popups);
      expect(posts).toEqual([]);
    } finally {
      page.off('request', onRequest);
      page.off('popup', onPopup);
      for (const tab of popups) await tab.close();
    }
  }

  async function opensOnce(activate) {
    await watchPage(async popups => {
      const [popup] = await Promise.all([page.waitForEvent('popup'), activate()]);
      await popup.waitForLoadState();
      expect(popup.url()).toBe(url);
      expect(popups).toHaveLength(1);
    });
  }

  /** 點提示只開視窗，不連出去；Release 連結在視窗裡 */
  async function opensWindow(activate) {
    await watchPage(async popups => {
      await activate();
      await checkLink(dialogLink());
      expect(popups).toEqual([]);
    });
  }

  test('vue shell shows release link', async () => {
    await render();
    const notice = page.locator('#adminShellApp header button[data-shell-update]');
    await expect(notice).toHaveText(noticeText());
    await expect(page.locator('a[data-shell-update-link]')).toHaveCount(0);
    await opensWindow(() => notice.click());
    await capture('wide');
    await opensOnce(() => dialogLink().click());
  });

  test('compact shell menu shows release link', async () => {
    await render({ compact: true });
    const more = page.getByRole('button', { name: messages['shellStr.more'], exact: true });
    const notice = page.locator('.shell-more-dropdown [data-shell-update]');
    const row = page.locator('.shell-more-dropdown').getByRole('menuitem').filter({ has: page.locator('[data-shell-update]') });
    await more.click();
    await expect(notice).toHaveText(noticeText());
    await expect(page.locator('a[data-shell-update-link]')).toHaveCount(0);
    // 點在列的邊緣也要有作用
    await opensWindow(() => row.click({ position: { x: 3, y: 8 } }));
    await expect(notice).toBeHidden();
    await capture('compact');
    await opensOnce(() => dialogLink().click());
    await dialogLink().press('Escape');
    await expect(dialog()).toBeHidden();
    await more.click();
    await opensWindow(() => row.press('Enter'));
    await expect(notice).toBeHidden();
    await opensOnce(() => dialogLink().press('Enter'));
  });

  test('no auto update functions remain', async () => {
    await render({ seed: false });
    expect(await page.evaluate(() => [typeof window.showUpdate, typeof window.autoUpdate])).toEqual(['undefined', 'undefined']);
    await expect(page.locator('[onclick*="showUpdate"], [data-update-action]')).toHaveCount(0);
    await capture('normal');
  });

  test('english download text has no CJK', async () => {
    await setLang(page, 'en_US');
    const english = (await dictionary(page)).messages;
    expect(english['commonStr.goDownload']).toBe('Download');
    for (const [key, text] of [['shellStr.upgradeNotice', 'New version {0}'], ['shellStr.upgradeNotes', 'View what is new']]) {
      expect(english[key], key).toBe(text);
      expect(english[key], key).not.toMatch(/[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/);
    }
  });
});
