/**
 * E-1019：「遠端伺服器」頁改成只有主備狀態的「Nginx 主備設定」，網址不變；舊的 noServer 網址仍可使用。
 * 保護的是跨頁的結果：選單、標題與麵包屑的新名稱、頁面不再有節點清單與手動同步，以及編輯模式的不同步提醒。
 * 「已啟用」只換掉 ha/status 回應裡的主備欄位，不啟用真的主備；真的一對在 955-ha-failover.spec.js。
 */
const { test, expect } = require('@playwright/test');
const {
  TEST_ADMIN, TEST_PASS, apiPost, closeNginxGuide, createLimitedAdmin, csrfPost, fixturePass, login, newSessionAs,
} = require('./helpers');
const { withRemoteNode } = require('./e547-remote-stub');

const REMOTE = '/adminPage/remote';
const CONF = '/adminPage/conf';
const LOGIN = '/adminPage/login';
const NO_SERVER = '/adminPage/login/noServer';
const MONITOR = '/adminPage/monitor';
const NAMES = { zh: 'Nginx 主备配置', zh_TW: 'Nginx 主備設定', en_US: 'Nginx Failover' };
const CJK = /[㐀-鿿]/;
const RAW_KEY = /\b[a-z]\w*Str\.\w/;
/** 一對正常的主備，從主機看；superAdmin 用後端回的值 */
const ENABLED = {
  enabled: true, role: 'master', vip: '192.0.2.100', peerId: 'e1019', peerIp: '192.0.2.11', selfIp: '192.0.2.10', mailMissing: false,
  state: 'MASTER', hostFresh: true, vipHere: true, configSame: 'same', certPushPending: false, firstCertPending: false,
  applyPending: [], changed: [], localChanged: false,
  peer: { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: true },
};

const atPath = (pathname) => (url) => url.pathname === pathname;
const action = (page, name) => page.locator(`[data-action="${name}"]`);
const dictionary = async (page) => (await (await page.request.get('/adminPage/i18n')).json()).obj;
const panelOf = (page, messages) => page.getByRole('region', { name: messages['remoteStr.haStatus'], exact: true });

/** 主備狀態改成 enabled；其餘欄位照後端的 */
async function mockStatus(page, enabled) {
  await page.route('**/adminPage/remote/ha/status', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    Object.assign(json.obj, enabled ? ENABLED : { enabled: false });
    await route.fulfill({ response, json });
  });
}

/** 依序換成三種語言執行 body，最後還原成原本的語言 */
async function inEachLanguage(page, body) {
  const setLang = async (lang) => {
    const response = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
    expect((await response.json()).success).toBe(true);
  };
  const { lang: original } = await dictionary(page);
  try {
    for (const lang of Object.keys(NAMES)) {
      await setLang(lang);
      await test.step(lang, async () => body(lang, (await dictionary(page)).messages));
    }
  } finally {
    await setLang(original);
  }
}

/** 開主備頁，等第一次狀態讀完 */
async function openRemote(page, messages) {
  const read = page.waitForResponse('**/adminPage/remote/ha/status');
  await page.goto(REMOTE);
  await read;
  await expect(page.locator('#app h1')).toHaveText(messages['menuStr.remote']);
}

/** 缺字時前端會直接顯示鍵名；英文畫面另外不可以有中文 */
async function expectTranslated(scope, lang, where) {
  await expect(scope).toBeVisible();
  const text = await scope.evaluate((root) => [
    root.innerText,
    ...[...root.querySelectorAll('[aria-label], [placeholder], [title]')]
      .flatMap((el) => ['aria-label', 'placeholder', 'title'].map((name) => el.getAttribute(name) ?? '')),
  ].join('\n'));
  expect(text, `${lang} ${where}`).not.toMatch(RAW_KEY);
  if (lang === 'en_US') expect(text, `${lang} ${where}`).not.toMatch(CJK);
}

/** 停用的確認視窗；按取消關掉，不送出 */
async function withDisableDialog(page, body) {
  await action(page, 'ha-disable').click();
  const dialog = page.getByRole('dialog').filter({ has: page.locator('#ha-disable-impact') });
  await expect(dialog).toBeVisible();
  await body(dialog);
  await page.locator('#ha-disable-cancel').click();
  await expect(dialog).toBeHidden();
}

/** 進入編輯模式、改主檔內容、按「替換文件」，回傳確認視窗。設定內容都是假的，不會寫檔 */
async function openReplaceDialog(page) {
  const conf = (text) => (route) => route.fulfill({ json: { success: true, obj: { conf: text, fileList: [] } } });
  await page.route('**/adminPage/conf/loadOrg', conf('events {}\n'));
  await page.route('**/adminPage/conf/loadConf', conf('events {}\n'));
  await page.route('**/adminPage/conf/replace', (route) => route.abort());
  await page.route('**/adminPage/conf/pageData', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.obj.nginxPath = '/e1019/nginx.conf';
    await route.fulfill({ response, json });
  });
  await page.goto(CONF);
  const confirm = page.locator('.ant-modal-confirm:visible');
  await action(page, 'edit-mode').click();
  await confirm.locator('.ant-btn-primary').click();
  await expect(action(page, 'exit-edit')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await page.locator('.generated-main .CodeMirror').evaluate((el) => el.CodeMirror.setValue('events {}\n# e1019\n'));
  await action(page, 'replace').click();
  await expect(confirm).toBeVisible();
  return confirm;
}

test.describe('failover page', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page);
  });

  test('menu, title and breadcrumb use the new name at the same address', async ({ page }) => {
    await inEachLanguage(page, async (lang, messages) => {
      await openRemote(page, messages);
      const name = NAMES[lang];
      await expect(page.locator(`#adminShellApp nav a[href="${REMOTE}"]`)).toHaveText(name);
      await expect(page.locator('#app h1')).toHaveText(name);
      await expect(page.locator('.spa-breadcrumb .ant-breadcrumb-link')).toHaveText([messages['commonStr.home'], name]);
      await expect(page).toHaveURL(atPath(REMOTE));
    });
  });

  for (const enabled of [false, true]) {
    test(`no node list and no manual sync when ${enabled ? 'enabled' : 'standalone'}`, async ({ page }) => {
      const asked = [];
      page.on('request', (request) => {
        const { pathname } = new URL(request.url());
        if (/^\/adminPage\/remote\/(allTable|getCmdRemote|pageData|asyc|cmdOver)$/.test(pathname)) asked.push(pathname);
      });
      const { messages } = await dictionary(page);
      await mockStatus(page, enabled);
      await openRemote(page, messages);
      const panel = panelOf(page, messages);
      if (enabled) {
        await expect(panel.locator('[data-field="vip"]')).toHaveText(ENABLED.vip);
        await expect(panel.locator('[data-field="primary"]')).toHaveText(ENABLED.selfIp);
        await expect(panel.locator('[data-field="standby"]')).toHaveText(ENABLED.peerIp);
      } else {
        await expect(panel).toHaveCount(0);
      }
      await expect(page.locator('#app table, #app [data-row-id]')).toHaveCount(0);
      for (const name of ['add-remote', 'add-group', 'cmd', 'asyc']) await expect(action(page, name), name).toHaveCount(0);
      expect(asked).toEqual([]);
    });
  }

  test('a limited account sees the status without any button', async ({ page, browser }) => {
    const account = { name: `e1019limited${Date.now()}`, pass: fixturePass('limited1234') };
    const id = await createLimitedAdmin(page.request, account);
    let context;
    try {
      context = await newSessionAs(browser, account.name, account.pass);
      const limited = await context.newPage();
      const { messages } = await dictionary(limited);
      await mockStatus(limited, true);
      await openRemote(limited, messages);
      await expect(panelOf(limited, messages).locator('[data-field="vip"]')).toHaveText(ENABLED.vip);
      await expect(limited.locator('#app').getByRole('button')).toHaveCount(0);
    } finally {
      await context?.close();
      expect((await (await apiPost(page.request, '/adminPage/admin/del', { form: { id } })).json()).success).toBe(true);
    }
  });

  test('no raw keys in three languages', async ({ page }) => {
    test.setTimeout(120_000);
    await mockStatus(page, true);
    await inEachLanguage(page, async (lang, messages) => {
      await openRemote(page, messages);
      await expect(panelOf(page, messages)).toBeVisible();
      await expectTranslated(page.locator('#app'), lang, 'failover page');
      await withDisableDialog(page, (dialog) => expectTranslated(dialog, lang, 'disable dialog'));
      await expectTranslated(await openReplaceDialog(page), lang, 'replace dialog');
    });
  });

  test('nothing overflows at 360px', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 800 });
    await mockStatus(page, true);
    const expectFits = (where) => expect.poll(
      () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: where },
    ).toBeLessThanOrEqual(0);
    await inEachLanguage(page, async (lang, messages) => {
      await openRemote(page, messages);
      await expect(panelOf(page, messages)).toBeVisible();
      await expectFits(`${lang} failover page`);
      await withDisableDialog(page, async (dialog) => {
        await expectFits(`${lang} disable dialog`);
        // 視窗開啟時頁面會鎖捲動，量不到視窗本身超出
        await expect.poll(() => dialog.evaluate((el) => {
          const { left, right } = el.getBoundingClientRect();
          return left >= 0 && right <= window.innerWidth;
        }), { message: `${lang} disable dialog inside the screen` }).toBe(true);
      });
    });
  });
});

test.describe('replacing an edited file', () => {
  for (const enabled of [true, false]) {
    test(`${enabled ? 'warns that the edit is not synced' : 'has no sync warning'} when failover is ${enabled ? 'on' : 'off'}`, async ({ page }) => {
      await login(page);
      const { messages } = await dictionary(page);
      await mockStatus(page, enabled);
      const dialog = await openReplaceDialog(page);
      await expect(dialog).toContainText(messages['confStr.replaceConfirm']);
      if (enabled) await expect(dialog).toContainText(messages['confStr.replaceNoSync']);
      else await expect(dialog).not.toContainText(messages['confStr.replaceNoSync']);
    });
  }
});

test.describe('old noServer address still works', () => {
  /** 記下舊頁的資源與讀不到的 JS、CSS */
  function watchAssets(page) {
    const bad = [];
    page.on('request', (request) => {
      if (request.url().includes('/js/spa/noServer')) bad.push(`old page asset: ${request.url()}`);
    });
    page.on('response', (response) => {
      if (response.status() === 404 && /\.(js|css)$/.test(new URL(response.url()).pathname)) bad.push(`404: ${response.url()}`);
    });
    return bad;
  }

  for (const query of ['', '?legacy=1']) {
    test(`goes back to this node${query && ` with ${query}`}`, async ({ page }) => {
      await login(page);
      await withRemoteNode(page, async ({ stub, current }) => {
        await stub.close();
        const bad = watchAssets(page);
        await page.goto(NO_SERVER + query, { waitUntil: 'commit' });
        await expect(page).toHaveURL(atPath(MONITOR), { timeout: 15_000 });
        await expect(page.locator('#app h1')).toBeVisible();
        expect((await current()).kind).toBe('local');
        await page.reload();
        await expect(page).toHaveURL(atPath(MONITOR));
        await expect(page.locator('#app h1')).toBeVisible();
        expect(bad).toEqual([]);
      });
    });
  }

  test('asks an anonymous visitor to log in', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      const bad = watchAssets(page);
      await page.goto(NO_SERVER);
      await expect(page).toHaveURL(atPath(LOGIN));
      await expect(page.locator('#name')).toBeVisible();
      expect(bad).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('logout works after coming from it', async ({ browser }) => {
    // 登出會讓 session 失效，所以用自己的登入
    const context = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
    try {
      const page = await context.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(NO_SERVER, { waitUntil: 'commit' });
      await expect(page).toHaveURL(atPath(MONITOR), { timeout: 15_000 });
      await closeNginxGuide(page);
      const { messages } = await dictionary(page);
      // antd 會在兩個中文字的按鈕裡插空白
      const label = (key) => new RegExp(`^${[...messages[key]].join('\\s*')}$`);
      await page.locator('#adminShellApp header').getByRole('button', { name: label('commonStr.exit') }).click();
      await page.getByRole('dialog').getByRole('button', { name: label('commonStr.submit') }).click();
      await expect(page).toHaveURL(atPath(LOGIN));
      await page.goto(MONITOR);
      await expect(page).toHaveURL(atPath(LOGIN));
    } finally {
      await context.close();
    }
  });
});
