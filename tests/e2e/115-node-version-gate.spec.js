/**
 * E-820：已切到遠端節點時，主控轉發頁面前先比對節點版本；不同就由主控回提示頁與「切回本機」按鈕。
 * 遠端節點用本機 loopback stub；fixture 前綴 e820-，每則測試自己清理。
 */
const { test: base, expect } = require('@playwright/test');
const { projectVersion, login, csrfPost, adminIdByName, newSessionAs, TEST_CAPTCHA } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const OLD_VERSION = '0.0.1';
const SERVER = '/adminPage/server';
const VERSION = '/adminPage/remote/version';
const CHANGE = '/adminPage/remote/change';
const NODE_PAGE = 'e820 node page';
const NOTICE = {
  zh: '节点版本过旧，请先升级',
  zh_TW: '節點版本過舊，請先升級',
  en_US: 'This node runs an older version. Upgrade it first.',
};

async function post(page, path, form) {
  const response = await csrfPost(page, path, { form });
  expect(response.status(), path).toBe(200);
  expect((await response.json()).success, path).toBe(true);
}

async function bootstrap(page) {
  return (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj;
}

const test = base.extend({
  /** 登入超管並停在空白頁；清理由後往前逐項做，一項失敗不影響其他項，最後檢查沒有 pageerror */
  env: async ({ page, browser }, use) => {
    const pageErrors = [];
    const cleanups = [];
    const watch = (target) => target.on('pageerror', (error) => pageErrors.push(error.message));
    const allNodes = async () => (await (await page.request.get('/adminPage/remote/allTable')).json()).data;

    /** 切到節點。先離開目前頁面，避免它的輪詢混進 stub.calls */
    async function switchTo(target, id) {
      await target.goto('about:blank');
      await post(target, CHANGE, { id });
    }

    async function addNode(label, { descr = `e820-${label}`, parentId = '' } = {}) {
      const stub = await startRemoteStub();
      cleanups.push(() => stub.close());
      await post(page, '/adminPage/remote/addOver', {
        protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA,
        descr, ip: stub.host, port: stub.port, parentId,
      });
      const { id } = (await allNodes()).find((row) => row.ip === stub.host && row.port === stub.port);
      cleanups.push(() => post(page, '/adminPage/remote/del', { id }));
      return { id, stub };
    }

    /** 建一個只看得到自己群組的受限帳號，回傳它的頁面與群組 id */
    async function addLimited() {
      const name = `e820-${Date.now()}`;
      const pass = fixturePass('e820-limited');
      await post(page, '/adminPage/remote/addGroupOver', { name, parentId: '' });
      const { id: groupId } = (await allNodes()).find((row) => row.type === 1 && row.descr === name);
      cleanups.push(() => post(page, '/adminPage/remote/delGroup', { id: groupId }));
      await post(page, '/adminPage/admin/addOver', { name, type: '1', api: 'false', parentId: groupId });
      const id = await adminIdByName(page, name);
      expect(id).toBeTruthy();
      cleanups.push(() => post(page, '/adminPage/admin/del', { id }));
      await post(page, '/adminPage/admin/changePassOver', { id, pass, auth: 'false' });
      const context = await newSessionAs(browser, name, pass);
      cleanups.push(() => context.close());
      const limited = await context.newPage();
      watch(limited);
      await limited.request.get('/adminPage/monitor'); // 先拿到 CSRF cookie，csrfPost 才帶得到
      cleanups.push(() => post(limited, CHANGE, { id: 'local' }));
      return { limited, groupId };
    }

    try {
      watch(page);
      await login(page);
      await page.goto('about:blank');
      await use({ addNode, addLimited, switchTo, cleanups });
    } finally {
      cleanups.push(() => post(page, CHANGE, { id: 'local' }));
      const failures = [];
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          failures.push(error.message.split('\n')[0]); // 後面幾行可能帶請求標頭（cookie）
        }
      }
      expect(failures, 'cleanup').toEqual([]);
    }
    expect(pageErrors).toEqual([]);
  },
});

function setVersion(stub, version) {
  stub.set(VERSION, (_, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ version, nginx: 1 }));
  });
}

function setNodePage(stub) {
  stub.set(SERVER, (_, res) => {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end(`<!DOCTYPE html><title>node</title><p>${NODE_PAGE}</p>`);
  });
}

const pathsSince = (stub, start) => stub.calls.slice(start).map((call) => call.path);

async function expectNotice(page) {
  const { lang } = await bootstrap(page);
  await expect(page.locator('[data-node-outdated] [role="alert"]')).toHaveText(NOTICE[lang]);
}

/** 按「切回本機」，檢查送出的內文；只比對布林值，失敗訊息才不會印出 token */
async function clickBackToLocal(page) {
  const token = (await page.context().cookies()).find((cookie) => cookie.name === 'NWUI_CSRF')?.value;
  expect(Boolean(token)).toBe(true);
  const [request] = await Promise.all([
    page.waitForRequest((req) => new URL(req.url()).pathname === CHANGE),
    page.locator('button[data-back-to-local]').click(),
  ]);
  const body = request.postData() ?? '';
  expect(body.includes('id=local'), 'body has id=local').toBe(true);
  expect(body.includes(`_csrf=${token}`), 'body has the CSRF cookie value').toBe(true);
}

/** 本機的伺服器頁：等到頁面資料也由主控回來，之後才適合檢查 stub 沒有新請求 */
async function backToLocalServerPage(page) {
  const data = page.waitForResponse((res) => new URL(res.url()).pathname === `${SERVER}/pageData`);
  await clickBackToLocal(page);
  expect((await data).status()).toBe(200);
  await expect(page.locator('#app h1')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(SERVER);
}

test('outdated node gets the notice, then back to local', async ({ page, env }) => {
  const { id, stub } = await env.addNode('outdated');
  await env.switchTo(page, id);
  setVersion(stub, OLD_VERSION);

  let start = stub.calls.length;
  const response = await page.goto(SERVER);
  expect(response.status()).toBe(200);
  await expectNotice(page);
  expect(pathsSince(stub, start)).toEqual([VERSION]);
  for (const selector of ['#adminShellApp', 'script[src]', 'link']) {
    await expect(page.locator(selector)).toHaveCount(0);
  }

  start = stub.calls.length;
  await backToLocalServerPage(page);
  expect(pathsSince(stub, start)).toEqual([]);

  // 帶分頁 hash 的頁面：切回本機後留在同一個分頁
  setVersion(stub, projectVersion());
  await env.switchTo(page, id);
  setVersion(stub, OLD_VERSION);
  await page.goto('/adminPage/protectionCert#asn');
  await expectNotice(page);
  await clickBackToLocal(page);
  await expect(page.locator('#app h1')).toBeVisible();
  await expect(page.locator('[data-node-outdated]')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('#asn');
});

test('same version forwards, upgraded node recovers', async ({ page, env }) => {
  const { id, stub } = await env.addNode('same');
  setNodePage(stub);
  await env.switchTo(page, id);
  const changes = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === CHANGE) changes.push(req.method());
  });

  await page.goto(SERVER);
  await expect(page.locator('body')).toContainText(NODE_PAGE);

  setVersion(stub, OLD_VERSION);
  await page.goto(SERVER);
  await expectNotice(page);

  // 節點升到同版：重新整理就轉發，不必再切換
  setVersion(stub, projectVersion());
  await page.reload();
  await expect(page.locator('body')).toContainText(NODE_PAGE);
  expect(changes).toEqual([]);
});

test('crowdsecGuard page is compared too', async ({ page, env }) => {
  const guard = '/adminPage/crowdsecGuard';
  const { id, stub } = await env.addNode('crowdsec');
  stub.set(guard, (_, res) => {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end(`<!DOCTYPE html><title>node</title><p>${NODE_PAGE}</p>`);
  });
  await env.switchTo(page, id);

  await page.goto(guard);
  await expect(page.locator('body')).toContainText(NODE_PAGE);

  setVersion(stub, OLD_VERSION);
  let start = stub.calls.length;
  const response = await page.goto(guard);
  expect(response.status()).toBe(200);
  await expectNotice(page);
  expect(pathsSince(stub, start)).toEqual([VERSION]);
  for (const selector of ['#adminShellApp', 'script[src]', 'link']) {
    await expect(page.locator(selector)).toHaveCount(0);
  }

  // 等本機頁面的字典也由主控回來，之後才適合檢查 stub 沒有新請求
  start = stub.calls.length;
  const dictionary = page.waitForResponse((res) => new URL(res.url()).pathname === '/adminPage/i18n');
  await clickBackToLocal(page);
  expect((await dictionary).status()).toBe(200);
  await expect(page.locator('h1')).toHaveText(/CrowdSec/);
  expect(new URL(page.url()).pathname).toBe(guard);
  expect(pathsSince(stub, start)).toEqual([]);
});

test('dead or versionless node goes to noServer', async ({ page, env }) => {
  const { id, stub } = await env.addNode('dead');
  await env.switchTo(page, id);

  async function expectNoServer(state) {
    const response = await page.request.get(SERVER, { maxRedirects: 0 });
    expect(response.status(), state).toBe(302);
    expect(response.headers().location, state).toMatch(/\/adminPage\/login\/noServer$/);
  }

  const start = stub.calls.length;
  stub.set(VERSION, (_, res) => res.end('{"version":""}'));
  await expectNoServer('blank version');
  stub.set(VERSION, 'hang');
  await expectNoServer('version request hangs');
  // 兩次都真的問過版本，也都沒有轉發頁面
  expect(pathsSince(stub, start)).toEqual([VERSION, VERSION]);
  await stub.close();
  await expectNoServer('node is down');
  expect(stub.calls.map((call) => call.path)).not.toContain(SERVER);
});

test('notice in three languages, data request not compared', async ({ page, env }) => {
  const { id, stub } = await env.addNode('lang');
  const setLang = (lang) => post(page, '/adminPage/login/changeLang', { lang });
  const { lang: original } = await bootstrap(page);
  env.cleanups.push(() => setLang(original));
  await env.switchTo(page, id);
  setVersion(stub, OLD_VERSION);

  for (const lang of ['zh', 'zh_TW', 'en_US']) {
    await setLang(lang);
    await page.goto(SERVER);
    await expect(page.locator('[data-node-outdated] [role="alert"]')).toHaveText(NOTICE[lang]);
    const { messages } = await bootstrap(page);
    expect(messages['shellStr.backToLocal']).toBeTruthy();
    await expect(page.locator('button[data-back-to-local]')).toHaveText(messages['shellStr.backToLocal']);
  }

  const start = stub.calls.length;
  await page.request.get(`${SERVER}/pageData`);
  expect(pathsSince(stub, start)).toEqual([`${SERVER}/pageData`]);
});

test('limited account gets a literal notice and goes back', async ({ env }) => {
  const descr = '<b>e820-x</b>';
  const { limited, groupId } = await env.addLimited();
  const { id, stub } = await env.addNode('limited', { descr, parentId: groupId });
  await env.switchTo(limited, id);
  expect((await bootstrap(limited)).node).toEqual({ kind: 'remote', label: descr });
  setVersion(stub, '<img src=x onerror=alert(1)>');

  const response = await limited.goto(SERVER);
  await expectNotice(limited);
  await expect(limited.locator('img')).toHaveCount(0);
  await expect(limited.locator('b')).toHaveCount(0);
  const html = await response.text();
  expect(html).not.toContain('onerror');
  expect(html).not.toContain('e820-x');

  await backToLocalServerPage(limited);
});
