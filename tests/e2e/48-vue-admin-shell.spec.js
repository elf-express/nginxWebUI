/**
 * E-379：後台 Vue 外框（header／左選單／右側 AI 預留區）在真實頁面上的接入、版面、權限，以及載入失敗時的訊息。
 * 遠端節點用本機 loopback stub，不連任何實際節點。
 */
const { test, expect } = require('@playwright/test');
const http = require('http');
const { TEST_CAPTCHA, login, closeNginxGuide, csrfPost, adminIdByName, projectVersion } = require('./helpers');
const { fixturePass } = require('./test-env');
const { dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const SHELL_PAGES = [
  'admin', 'basic', 'conf', 'crowdsecGuard', 'export', 'http', 'log', 'monitor', 'operateLog',
  'protectionCert', 'remote', 'server', 'siteResource', 'sso', 'stream', 'template', 'upstream',
].map((name) => `/adminPage/${name}`);
/** 舊頁首、舊選單、base.js 與頁面種子在 HTML 裡的字樣 */
const LEGACY_MARKS = ['layui-header', 'layui-side', '/js/adminPage/', 'adminShellSeed'];
const AI_REQUEST = /\/(ai|chat|llm|openai|anthropic|completions?)(\/|\?|$)/i;
const WIDTHS = [1440, 1280, 900, 360];
const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');
const startsWith = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

async function shellReady(page) {
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
  await expect(page.locator('#adminShellApp header')).toBeVisible();
}

/** 外框與 Vue 頁內容都畫好、表格讀完：量版面或往 #app 塞東西之前要等，掛載會清空 #app */
async function pageReady(page) {
  await shellReady(page);
  await expect(page.locator('#app h1')).toBeVisible();
  await expect(page.locator('#app table').first()).toBeVisible();
  await expect(page.locator('#app .ant-spin-spinning')).toHaveCount(0);
}

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

async function setLang(page, lang) {
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await res.json()).success).toBe(true);
}

function expectedLayout(width, collapsed) {
  return {
    left: width < 768 || collapsed ? 0 : 200,
    right: width < 1280 || collapsed ? 0 : 300,
  };
}

async function bodyBox(page) {
  return page.locator('.page-shell-body').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right), pageWidth: document.documentElement.scrollWidth };
  });
}

/** header 內可見項目與浮動量測按鈕之間互相重疊、或超出視窗右緣的項目 */
async function headerCollisions(page) {
  await page.locator('#specsnap-fab').waitFor({ state: 'attached' });
  return page.evaluate(() => {
    const header = document.querySelector('#adminShellApp header');
    const items = [...header.children].flatMap((el) => (el.classList.contains('shell-header-details') ? [...el.children] : [el]));
    items.push(document.getElementById('specsnap-fab'));
    const boxes = items.filter((el) => el.getClientRects().length > 0).map((el) => ({
      name: el.id || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 24) || el.tagName,
      r: el.getBoundingClientRect(),
    }));
    const hits = [];
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i];
      if (a.r.right > window.innerWidth + 1) hits.push(`${a.name} overflows`);
      for (let j = i + 1; j < boxes.length; j++) {
        const b = boxes[j];
        if (a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && a.r.top < b.r.bottom - 1 && b.r.top < a.r.bottom - 1) hits.push(`${a.name} x ${b.name}`);
      }
    }
    return hits;
  });
}

/** 外框自身（header、側欄、Drawer）最右緣，不含頁面內容 */
async function shellRight(page) {
  return page.locator('#adminShellApp').evaluate((root) => Math.max(0, ...Array.from(root.querySelectorAll('*'))
    .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
    .map((el) => Math.round(el.getBoundingClientRect().right))));
}

async function setCollapsed(page, collapsed) {
  await page.evaluate((value) => {
    localStorage.setItem('nwu.shell.leftCollapsed', String(value));
    localStorage.setItem('nwu.shell.rightCollapsed', String(value));
  }, collapsed);
}

/** 伺服器允許這個帳號看到的選單網址 */
async function allowedHrefs(page) {
  const { menu } = (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj;
  return [menu.home, ...menu.groups.flatMap((group) => group.items)].map((item) => item.path).sort();
}

async function vueHrefs(page) {
  return page.locator('#adminShellApp nav a').evaluateAll((anchors) => anchors
    .map((a) => { const url = new URL(a.getAttribute('href'), location.href); return url.pathname + url.search; }).sort());
}

async function newSession(browser, baseURL, name, pass) {
  const context = await browser.newContext({ baseURL });
  const api = context.request;
  await api.get('/adminPage/login/getCode');
  const res = await api.post('/adminPage/login/login', {
    form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA), authCode: b64('') },
  });
  expect((await res.json()).success).toBe(true);
  return context;
}

test.describe('Vue 後台外框', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    // 登入後落在 Vue 版監控首頁，要用 closeNginxGuide 才關得到它的初始化引導
    await closeNginxGuide(page);
  });

  for (const route of SHELL_PAGES) {
    test(`${route}: 外框接管可見導覽，只呈現伺服器允許的連結`, async ({ page }) => {
      const shellErrors = [];
      page.on('pageerror', (error) => { if (/\/js\/spa\//.test(error.stack || '')) shellErrors.push(error.message); });
      await page.setViewportSize({ width: 1440, height: 900 });
      const response = await page.goto(route);
      expect(response.status()).toBe(200);
      const html = await response.text();
      // 只列出找到的字樣，失敗時不把整頁 HTML 印進輸出
      expect(LEGACY_MARKS.filter((mark) => html.includes(mark))).toEqual([]);
      if (route === '/adminPage/crowdsecGuard') await expect(page.locator('#crowdsecGuardApp')).toHaveCount(1);
      await shellReady(page);
      const { menu } = (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj;
      const allowed = [menu.home, ...menu.groups.flatMap((group) => group.items)].map((item) => item.path).sort();
      expect(await vueHrefs(page)).toEqual(allowed);
      const box = await bodyBox(page);
      expect(box).toMatchObject({ top: 60, left: 200, right: 1440 - 300 });
      expect(box.pageWidth).toBeLessThanOrEqual(1440);
      expect(shellErrors).toEqual([]);
    });
  }

  test('every menu item has an icon', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/adminPage/monitor');
    await shellReady(page);
    const rows = await page.locator('#adminShellApp nav li.ant-menu-item').evaluateAll((items) => items.map((li) => ({
      text: li.textContent.trim(), icons: li.querySelectorAll('svg').length,
      hidden: li.querySelector('.anticon')?.getAttribute('aria-hidden'),
    })));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row, row.text).toMatchObject({ icons: 1, hidden: 'true' });
  });

  test('menu icons persist after collapse and navigation', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/adminPage/monitor');
    await shellReady(page);
    await closeNginxGuide(page);
    const count = await page.locator('#adminShellApp nav li.ant-menu-item').count();
    const iconCount = () => page.locator('#adminShellApp nav li.ant-menu-item svg').count();
    expect(await iconCount()).toBe(count);
    const toggle = page.locator('#adminShellApp header button[aria-expanded]').first();
    await toggle.click();
    await expect(page.locator('#adminShellApp nav')).toHaveCount(0);
    await toggle.click();
    await expect(page.locator('#adminShellApp nav li.ant-menu-item')).toHaveCount(count);
    expect(await iconCount()).toBe(count);
    await page.goto('/adminPage/crowdsecGuard');
    await shellReady(page);
    expect(await iconCount()).toBe(count);
    await expect(page.locator('#adminShellApp nav a[aria-current="page"]')).toHaveCount(1);
  });

  test('menu item accessible name is only its label', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/adminPage/monitor');
    await shellReady(page);
    // 新頁不延續 beforeEach 的清場：nginx 路徑未設定時會再開引導，遮罩會擋住點群組標題
    await closeNginxGuide(page);
    const links = page.locator('#adminShellApp nav li.ant-menu-item a');
    const n = await links.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      const link = links.nth(i);
      // 收合群組的項目是 display:none，可存取名稱為空；所屬群組收合時才展開（首頁沒有父組）
      const title = link.locator('xpath=ancestor::li[contains(concat(" ", normalize-space(@class), " "), " ant-menu-submenu ")][1]/div[contains(@class, "ant-menu-submenu-title")]');
      if ((await title.count()) > 0 && (await title.getAttribute('aria-expanded')) === 'false') await title.click();
      const text = (await link.textContent()).trim();
      await expect(link).toHaveAccessibleName(text);
      await expect(link.locator('svg')).toHaveCount(0);
    }
  });

  for (const lang of ['zh', 'zh_TW', 'en_US']) {
    test(`${lang}：四種寬度 × 左右展開／收合的版面與文字`, async ({ page }) => {
      await setLang(page, lang);
      try {
        const m = await messages(page);
        for (const width of WIDTHS) {
          for (const collapsed of [false, true]) {
            await page.setViewportSize({ width, height: 800 });
            await page.goto('/adminPage/server');
            await setCollapsed(page, collapsed);
            await page.reload();
            await pageReady(page);
            const label = `${lang} ${width} ${collapsed ? 'collapsed' : 'expanded'}`;
            const expected = expectedLayout(width, collapsed);
            const box = await bodyBox(page);
            expect(box, label).toMatchObject({ top: 60, left: expected.left, right: width - expected.right });
            expect(await shellRight(page), label).toBeLessThanOrEqual(width);
            // 比內容區寬的頁面內容在 .page-shell-body 內捲動，文件本身不會左右捲動
            expect(box.pageWidth, label).toBeLessThanOrEqual(width);
            const header = page.locator('#adminShellApp header');
            expect(Math.round((await header.boundingBox()).height), label).toBe(60);
            expect(await headerCollisions(page), label).toEqual([]);
            await expect(header.getByRole('button', { name: m['shellStr.toggleLeft'], exact: true }), label).toBeVisible();
            await expect(header.getByRole('button', { name: m['shellStr.toggleRight'], exact: true }), label).toBeVisible();
            await expect(header.getByRole('button', { name: startsWith(m['commonStr.changeLang']) }), label).toBeVisible();
            if (width < 1280) await expect(header.getByRole('button', { name: m['shellStr.more'], exact: true }), label).toBeVisible();
            const nav = page.locator('#adminShellApp nav');
            if (width >= 768 && !collapsed) {
              await expect(nav, label).toHaveAttribute('aria-label', m['commonStr.mainNav']);
            } else {
              await expect(nav, label).toBeHidden();
            }
            const panel = page.locator('#adminShellApp .shell-ai');
            if (width >= 1280 && !collapsed) {
              await expect(panel, label).toContainText(m['shellStr.aiUnavailable']);
              await expect(panel.locator('textarea'), label).toBeDisabled();
              expect(Math.round((await panel.boundingBox()).width), label).toBeLessThanOrEqual(300);
            } else {
              await expect(panel, label).toHaveCount(0);
            }
          }
        }
      } finally {
        await setLang(page, 'zh');
      }
    });
  }

  test('切換左右兩側不重掛頁面內容：未存欄位與捲動位置', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 500 });
    await page.goto('/adminPage/server');
    await setCollapsed(page, false);
    await page.reload();
    await pageReady(page);
    const field = page.locator('#app input[type="text"]').first();
    await field.fill('unsaved-e379');
    const handle = await field.elementHandle();
    // 直向由文件捲動；把內容拉長後捲到中段
    await page.locator('.page-shell-body').evaluate((el) => { el.firstElementChild.style.minHeight = '2000px'; });
    await page.evaluate(() => window.scrollTo(0, 120));
    const scrollBefore = await page.evaluate(() => window.scrollY);
    expect(scrollBefore).toBeGreaterThan(0);
    const m = await messages(page);
    const header = page.locator('#adminShellApp header');
    await header.getByRole('button', { name: m['shellStr.toggleLeft'], exact: true }).click();
    await header.getByRole('button', { name: m['shellStr.toggleRight'], exact: true }).click();
    expect(await bodyBox(page)).toMatchObject({ left: 0, right: 1440 });
    expect(await handle.evaluate((el) => el.isConnected && el.value)).toBe('unsaved-e379');
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    await header.getByRole('button', { name: m['shellStr.toggleLeft'], exact: true }).click();
    await header.getByRole('button', { name: m['shellStr.toggleRight'], exact: true }).click();
    expect(await bodyBox(page)).toMatchObject({ left: 200, right: 1140 });
  });

  test('比內容區寬的內容在內容區內左右捲動；文件仍可用鍵盤直向捲動', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto('/adminPage/server');
    await setCollapsed(page, false);
    await page.reload();
    await pageReady(page);
    const content = page.locator('.page-shell-body > *').first();
    await content.evaluate((el) => {
      const wide = document.createElement('div');
      wide.id = 'e379-wide';
      wide.style.cssText = 'width:2000px;height:1500px';
      el.append(wide);
    });
    // 內容區第一層可左右捲動，文件不會左右捲動，內容也不會被推到外框底下
    expect(await content.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await content.evaluate((el) => { el.scrollLeft = 500; });
    expect(await content.evaluate((el) => el.scrollLeft)).toBe(500);
    expect(await bodyBox(page)).toMatchObject({ left: 200, right: 980 });
    expect((await bodyBox(page)).pageWidth).toBeLessThanOrEqual(1280);
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
    // 焦點在文件上時 PageDown 直接捲動文件
    await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
    await page.keyboard.press('PageDown');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  });

  test('內容區靠視窗底部展開的浮層不被內容區截掉', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/adminPage/basic');
    await setCollapsed(page, false);
    await page.reload();
    await pageReady(page);
    const content = page.locator('.page-shell-body > *').first();
    // basic 的模組表比視窗長；藏起頁面內容，才驗得到內容短時容器仍撐到視窗底部
    await content.evaluate((el) => { for (const child of el.children) child.style.display = 'none'; });
    // 單一內容容器至少撐到視窗底部
    const layout = await content.evaluate((el) => ({
      only: el.parentElement.children.length === 1,
      bottom: Math.round(el.getBoundingClientRect().bottom),
    }));
    expect(layout.only).toBe(true);
    expect(layout.bottom).toBeGreaterThanOrEqual(800 - 1);
    // 模擬下拉選單：相對定位的錨點下方絕對定位的浮層，底緣貼近視窗底部
    const hit = await content.evaluate((el) => {
      window.scrollTo(0, 0);
      const anchor = document.createElement('div');
      anchor.style.cssText = 'position:relative;height:0';
      el.append(anchor);
      const popup = document.createElement('div');
      popup.id = 'e379-popup';
      popup.style.cssText = `position:absolute;left:20px;width:120px;height:60px;top:${window.innerHeight - 70 - anchor.getBoundingClientRect().top}px`;
      anchor.append(popup);
      const r = popup.getBoundingClientRect();
      return document.elementFromPoint(r.left + 10, r.bottom - 5)?.id;
    });
    expect(hit).toBe('e379-popup');
  });

  test('窄畫面 Drawer：焦點陷阱、Esc 關閉並回到觸發鈕，不改桌面偏好', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await page.goto('/adminPage/server');
    await setCollapsed(page, true);
    await page.reload();
    await shellReady(page);
    const m = await messages(page);
    for (const name of [m['shellStr.toggleLeft'], m['shellStr.toggleRight']]) {
      const trigger = page.locator('#adminShellApp header').getByRole('button', { name, exact: true });
      await trigger.click();
      const drawer = page.locator('#adminShellApp .ant-drawer-open');
      await expect(drawer).toHaveCount(1);
      const width = Math.round((await drawer.locator('.ant-drawer-content-wrapper').boundingBox()).width);
      expect(width).toBeLessThanOrEqual(300);
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press(i % 2 ? 'Shift+Tab' : 'Tab');
        expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(await bodyBox(page)).toMatchObject({ left: 0, right: 360 });
    }
    expect(await page.evaluate(() => [localStorage.getItem('nwu.shell.leftCollapsed'), localStorage.getItem('nwu.shell.rightCollapsed')])).toEqual(['true', 'true']);
  });

  test('header 動作、品牌與節點名稱都可用', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/adminPage/server');
    await shellReady(page);
    const m = await messages(page);
    const header = page.locator('#adminShellApp header');
    await expect(header).toContainText('Nginx Web UI');
    await expect(header.locator('img[alt]:not([alt=""])')).toHaveCount(0);
    const { node } = (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj;
    expect(node.label).toEqual(expect.stringMatching(/\S/));
    await expect(header.locator('.shell-node-name')).toHaveText(node.label.trim());
    await header.getByRole('button', { name: m['commonStr.userTutorial'], exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('img[src="/img/help/zh.svg"]')).toBeVisible();
    // antd 等進場動畫結束才把焦點移進對話框，之前按 Esc 收不到
    await expect(dialog.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // antd 會在兩個中文字的按鈕文字間插入空白
    const close = new RegExp(`^${[...m['commonStr.close']].join('\\s*')}$`);
    await header.getByRole('button', { name: startsWith(m['commonStr.changeLang']) }).click();
    const language = page.getByRole('dialog', { name: m['commonStr.changeLang'] });
    await expect(language).toBeVisible();
    await language.getByRole('radio', { name: 'English' }).click();
    await expect(language.getByRole('radio', { name: 'English' })).toBeChecked();
    await language.locator('.ant-modal-footer').getByRole('button', { name: close }).click();
    await expect(language).toBeHidden();
    await header.getByRole('button', { name: m['commonStr.exit'], exact: true }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: m['baseStr.exit'] });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: close }).click();
    await expect(confirm).toBeHidden();
    await expect(page).toHaveURL(/\/adminPage\/server/);
  });


  test('遠端描述只當文字呈現（本機 loopback stub）', async ({ page }) => {
    const descr = 'remote <b>e379</b> "quoted"';
    const dictionary = await (await page.request.get('/adminPage/i18n')).text();
    const stub = http.createServer(async (req, res) => {
      for await (const chunk of req) void chunk;
      const url = new URL(req.url, 'http://127.0.0.1');
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname.endsWith('/getCredit')) res.end(JSON.stringify({ success: true, obj: { creditKey: 'e379-loopback-only', system: 'Linux' } }));
      else if (url.pathname.endsWith('/version')) res.end(JSON.stringify({ version: projectVersion(), nginx: 0 }));
      else if (url.pathname.endsWith('/i18n')) res.end(dictionary);
      else if (url.pathname.endsWith('/nginxInfo')) res.end(JSON.stringify({ success: false }));
      else res.end(JSON.stringify({ success: true, obj: null }));
    });
    await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
    let remoteId;
    try {
      const port = stub.address().port;
      const saved = await (await csrfPost(page, '/adminPage/remote/addOver', { form: { ip: '127.0.0.1', port, protocol: 'http', name: 'e379-stub', pass: fixturePass('stub'), code: '', auth: '', descr } })).json();
      expect(saved.success).toBe(true);
      const remotes = await (await page.request.get('/adminPage/remote/allTable')).json();
      remoteId = remotes.data.find((remote) => remote.ip === '127.0.0.1' && remote.port === port).id;
      await csrfPost(page, '/adminPage/remote/change', { form: { id: remoteId } });
      await page.goto('/adminPage/remote');
      await shellReady(page);
      const title = page.locator('#adminShellApp header .shell-node-name');
      await expect(title).toHaveText(descr);
      await expect(page.locator('#adminShellApp b')).toHaveCount(0);
    } finally {
      await csrfPost(page, '/adminPage/remote/change', { form: { id: 'local' } });
      if (remoteId) await csrfPost(page, '/adminPage/remote/del', { form: { id: remoteId } });
      await new Promise((resolve) => stub.close(resolve));
    }
  });

  test('受限管理員看不到管理員／SSO 連結，超管看得到', async ({ page, browser, baseURL }) => {
    const name = `e379-limited-${Date.now()}`;
    const pass = fixturePass('e379-limited-pass');
    const added = await (await csrfPost(page, '/adminPage/admin/addOver', { form: { name, api: 'false', type: '1' } })).json();
    expect(added.success).toBe(true);
    let id;
    let limited;
    try {
      id = await adminIdByName(page, name);
      expect(id, `admin id for ${name}`).toBeTruthy();
      expect((await (await csrfPost(page, '/adminPage/admin/changePassOver', { form: { id, pass, auth: 'false' } })).json()).success).toBe(true);
      await page.goto('/adminPage/server');
      await shellReady(page);
      const superHrefs = await vueHrefs(page);
      expect(superHrefs).toEqual(await allowedHrefs(page));
      expect(superHrefs).toEqual(expect.arrayContaining([expect.stringMatching(/\/adminPage\/admin$/), expect.stringMatching(/\/adminPage\/sso$/)]));

      limited = await newSession(browser, baseURL, name, pass);
      const limitedPage = await limited.newPage();
      await limitedPage.goto('/adminPage/server');
      await shellReady(limitedPage);
      const hrefs = await vueHrefs(limitedPage);
      expect(hrefs).toEqual(await allowedHrefs(limitedPage));
      expect(hrefs.some((href) => /\/adminPage\/(admin|sso)$/.test(href))).toBe(false);
    } finally {
      if (limited) await limited.close();
      if (id) await csrfPost(page, '/adminPage/admin/del', { form: { id } });
    }
  });

  test('basic 頁：basic entry shows load failure', async ({ page }) => {
    const text = await dictionaryText(page);
    await page.route('**/js/spa/basic.js*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/javascript', body: 'throw new Error("basic boom")' }));
    await expectStaysOnLoadFailure(page, '/adminPage/basic?tab=e379', text, 'table.layui-table');
  });

  test('shell stylesheet failure shows the message', async ({ page }) => {
    // 英文句子最長，窄螢幕最容易擠出去；外框失敗時內容區貼齊左緣
    await setLang(page, 'en_US');
    try {
      const dictionary = (await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj.messages;
      expect(dictionary['shellStr.shellLoadFailed']).toEqual(expect.stringMatching(/\S/));
      const { reload } = await dictionaryText(page);
      await page.route('**/js/spa/adminShell.css*', (route) => route.fulfill({ status: 404, body: '' }));
      const documents = [];
      page.on('request', (r) => { if (r.resourceType() === 'document') documents.push(r.url()); });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/adminPage/server?e379=1');
      const failure = page.locator('#adminShellApp [data-load-failed]');
      const button = failure.locator('button');
      await expect(failure).toBeVisible();
      await expect(failure.locator('p')).toHaveText(dictionary['shellStr.shellLoadFailed']);
      await expect(button).toHaveText(reload);
      await expect(page.locator('#app h1')).toBeVisible();
      await page.waitForTimeout(500);
      expect(documents.length).toBe(1);
      await expect(page.locator('body[data-admin-shell]')).toHaveCount(0);
      await expect(page).toHaveURL('/adminPage/server?e379=1');

      await page.keyboard.press('Tab');
      await expect(button).toBeFocused();
      expect(await button.evaluate((el) => getComputedStyle(el).outlineStyle), 'focus outline').not.toBe('none');

      await page.locator('#specsnap-fab').waitFor({ state: 'attached' });
      const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      for (const width of [1440, 360]) {
        await page.setViewportSize({ width, height: 900 });
        const [bar, text, action, body, fab, block] = await page.evaluate(() => (
          ['#adminShellApp', '#adminShellApp [data-load-failed] p', '#adminShellApp [data-load-failed] button', '.page-shell-body', '#specsnap-fab', '#adminShellApp [data-load-failed]'].map((selector) => {
            const { top, right, bottom, left } = document.querySelector(selector).getBoundingClientRect();
            return { top, right, bottom, left };
          })));
        for (const box of [bar, text, action, body, fab]) {
          expect(box.right - box.left, `width at ${width}`).toBeGreaterThan(0);
          expect(box.bottom - box.top, `height at ${width}`).toBeGreaterThan(0);
        }
        expect(action.bottom - action.top, `button height at ${width}`).toBeGreaterThanOrEqual(24);
        expect(overlaps(text, action), `button covers the message at ${width}`).toBe(false);
        for (const box of [bar, text, action]) {
          expect(box.top, `top at ${width}`).toBeGreaterThanOrEqual(Math.max(0, bar.top));
          expect(box.bottom, `bottom at ${width}`).toBeLessThanOrEqual(Math.min(60, bar.bottom));
          expect(box.left, `left at ${width}`).toBeGreaterThanOrEqual(Math.max(0, bar.left));
          expect(box.right, `right at ${width}`).toBeLessThanOrEqual(Math.min(width, bar.right));
          expect(overlaps(box, body), `message covers the content at ${width}`).toBe(false);
          expect(overlaps(box, fab), `specsnap button covers the message at ${width}`).toBe(false);
        }
        // 訊息區塊本身也要留在外框列內
        expect(block.right - block.left, `block width at ${width}`).toBeGreaterThan(0);
        expect(block.bottom - block.top, `block height at ${width}`).toBeGreaterThan(0);
        expect(block.top, `block top at ${width}`).toBeGreaterThanOrEqual(0);
        expect(block.bottom, `block bottom at ${width}`).toBeLessThanOrEqual(60);
        expect(block.left, `block left at ${width}`).toBeGreaterThanOrEqual(0);
        expect(block.right, `block right at ${width}`).toBeLessThanOrEqual(width);
        expect(overlaps(block, body), `message block covers the content at ${width}`).toBe(false);
        expect(overlaps(block, fab), `specsnap button covers the message block at ${width}`).toBe(false);
        expect(body.left, `content left at ${width}`).toBe(0);
        expect(body.right, `content right at ${width}`).toBe(width);
        if (width === 360) {
          expect(await page.evaluate(() => !!document.elementFromPoint(100, 300)?.closest('.page-shell-body')),
            'content reachable at 360').toBe(true);
        }

        // 內容往下捲之後，訊息與按鈕仍在內容上層；兩端也量，免得只有一部分被蓋住
        const scrolled = await page.evaluate(() => {
          document.querySelector('#app').style.minHeight = '2000px';
          window.scrollTo(0, 800);
          const root = document.querySelector('#adminShellApp');
          const covered = ['p', 'button'].flatMap((tag) => {
            const { left, right, top, bottom } = root.querySelector(tag).getBoundingClientRect();
            return [['left', left + 1], ['center', (left + right) / 2], ['right', right - 1]]
              .filter(([, x]) => !root.contains(document.elementFromPoint(x, (top + bottom) / 2)))
              .map(([at]) => `${tag} ${at}`);
          });
          const y = window.scrollY;
          document.querySelector('#app').style.minHeight = '';
          window.scrollTo(0, 0);
          return { y, covered };
        });
        expect(scrolled.y, `scrolled at ${width}`).toBeGreaterThan(0);
        expect(scrolled.covered, `covered after scrolling at ${width}`).toEqual([]);
      }

      // 同層就算有舊側欄的元素，內容區仍貼齊左緣，不讓出位置
      const contentLeft = () => page.locator('.page-shell-body').evaluate((el) => getComputedStyle(el).left);
      await page.evaluate(() => {
        const side = document.createElement('div');
        side.className = 'layui-side';
        document.querySelector('.page-shell-body').before(side);
      });
      expect(await contentLeft(), 'content left ignores a legacy sidebar').toBe('0px');
      await page.evaluate(() => document.querySelector('.layui-side').remove());
      expect(await contentLeft(), 'content left without the sidebar').toBe('0px');
    } finally {
      await setLang(page, 'zh');
    }
  });

  test('crowdsecGuard 與 log 頁：頁面 Vue 內容與外框並存', async ({ page }) => {
    await page.goto('/adminPage/crowdsecGuard');
    await shellReady(page);
    await expect(page.locator('h1')).toHaveText(/CrowdSec/);
    await expect(page.locator('#adminShellApp nav a[aria-current="page"]')).toHaveAttribute('href', /\/adminPage\/crowdsecGuard$/);
    await page.goto('/adminPage/log');
    await expect(page.locator('#app h1')).toBeVisible();
    await shellReady(page);
    await expect(page.locator('#adminShellApp nav a[aria-current="page"]')).toHaveAttribute('href', /\/adminPage\/log$/);
  });

  test('登入、noServer 與 tail iframe 不載外框入口', async ({ page }) => {
    await page.goto('about:blank');
    const shellRequests = [];
    page.on('request', (r) => { if (r.url().includes('/js/spa/adminShell')) shellRequests.push(`${r.frame().url()} -> ${r.url()}`); });
    await page.goto('/adminPage/log/tail?id=e379-missing');
    // noServer 自己不載外框，一開就切回本機，到了監控頁才載（E-1010）；它會自己離開，不等它載完
    await page.goto('/adminPage/login/noServer', { waitUntil: 'commit' });
    await page.waitForURL((url) => url.pathname === '/adminPage/monitor');
    await shellReady(page);
    expect((await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj.node.kind).toBe('local');
    await page.goto('/adminPage/login');
    await page.waitForSelector('#name');
    const monitor = new URL('/adminPage/monitor', page.url()).href;
    expect(shellRequests.filter((entry) => !entry.startsWith(`${monitor} -> `))).toEqual([]);
  });

  test('每頁只取一次 Nginx 版本資訊；外框失敗時不取', async ({ page }) => {
    await page.goto('about:blank');
    const calls = [];
    page.on('request', (r) => { if (r.url().includes('/adminPage/monitor/nginxInfo')) calls.push(`${r.frame().url()} ${r.method()}`); });
    await page.goto('/adminPage/server');
    await shellReady(page);
    await page.waitForLoadState('load');
    await page.waitForTimeout(1000);
    expect(calls).toHaveLength(1);

    calls.length = 0;
    await page.route('**/js/spa/adminShell.css*', (route) => route.fulfill({ status: 404, body: '' }));
    await page.goto('/adminPage/server?e379=nginx');
    await expect(page.locator('#adminShellApp [data-load-failed]')).toBeVisible();
    await page.waitForLoadState('load');
    await page.waitForTimeout(1000);
    expect(calls.length).toBe(0);
  });

  test('外框不發出任何 AI 請求或 WebSocket', async ({ page }) => {
    const aiRequests = [];
    const sockets = [];
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname;
      // /adminPage/ai/status 只讀本機 AI 設定、不連 AI 服務（E-383）
      if (AI_REQUEST.test(p) && !p.endsWith('/adminPage/ai/status')) aiRequests.push(r.url());
    });
    page.on('websocket', (ws) => sockets.push(ws.url()));
    for (const width of [1440, 900]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/adminPage/server');
      await pageReady(page);
      const m = await messages(page);
      await page.locator('#adminShellApp header').getByRole('button', { name: m['shellStr.toggleRight'], exact: true }).click();
      await page.waitForTimeout(300);
    }
    expect(aiRequests).toEqual([]);
    expect(sockets).toEqual([]);
  });
});

