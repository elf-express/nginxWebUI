// E-821、E-822、E-823、E-824：頁面進入點一律回 Vue 殼，legacy=1 與舊頁的分頁表單 POST 不再打開舊頁。
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect } = require('@playwright/test');
const { login, apiPost, createLimitedAdmin, csrfHeaders, fixturePass, newSessionAs, TEST_DATA_DIR } = require('./helpers');

const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');

// 有一則會讓兩步驗證金鑰進到畫面：整檔不留 trace、錄影與原始截圖，失敗時改存遮住金鑰的截圖（同 89）。
// trace、video 是 worker 層選項，不能只放在 describe 裡。
const SECRET_MASKS = ['.totp-qr', '.totp-secret', '#qrImg', '#qrKey', '[data-e613-mask]'];
test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  try {
    // 等對話框動畫結束，遮罩位置才對得上
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) if (/[A-Z2-7]{32}/.test(n.nodeValue) && n.parentElement) n.parentElement.setAttribute('data-e613-mask', '');
    });
    const mask = SECRET_MASKS.map((s) => page.locator(s));
    const boxes = [];
    for (const sel of SECRET_MASKS) for (const el of await page.locator(sel).all()) { const b = await el.boundingBox(); if (b) boxes.push({ sel, ...b }); }
    const png = testInfo.outputPath('e613-masked-failure.png');
    const json = testInfo.outputPath('e613-mask-boxes.json');
    await page.screenshot({ path: png, mask, maskColor: '#FF00FF', scale: 'css', animations: 'disabled' });
    fs.writeFileSync(json, JSON.stringify(boxes));
    await testInfo.attach('e613-masked-failure', { path: png, contentType: 'image/png' });
    await testInfo.attach('e613-mask-boxes', { path: json, contentType: 'application/json' });
  } catch (e) {
    await testInfo.attach('e613-masked-failure-error', { body: String(e && e.name), contentType: 'text/plain' });
  }
});

function withDb(fn) {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 記下 setting 表裡指定鍵的原列（沒有就記 null），供 restoreSettings 還原。 */
function snapshotSettings(keys) {
  return withDb((db) => keys.map((key) => ({
    key,
    row: db.prepare('SELECT id, key, value FROM setting WHERE key = ?').get(key) || null,
  })));
}

function restoreSettings(snapshot) {
  withDb((db) => {
    for (const { key, row } of snapshot) {
      if (!row) {
        db.prepare('DELETE FROM setting WHERE key = ?').run(key);
      } else if (db.prepare('UPDATE setting SET value = ? WHERE id = ?').run(row.value, row.id).changes === 0) {
        const now = String(Date.now());
        db.prepare('INSERT INTO setting(id,key,value,create_time,update_time) VALUES(?,?,?,?,?)').run(row.id, row.key, row.value, now, now);
      }
    }
  });
}

function readSetting(key) {
  return withDb((db) => db.prepare('SELECT value FROM setting WHERE key = ?').get(key)?.value);
}

/** 直接寫資料表，繞過 conf/saveCmd 的路徑檢查 */
function writeSetting(key, value) {
  withDb((db) => {
    if (db.prepare('UPDATE setting SET value = ? WHERE key = ?').run(value, key).changes === 0) {
      const now = String(Date.now());
      db.prepare('INSERT INTO setting(id,key,value,create_time,update_time) VALUES(?,?,?,?,?)').run('e821-' + key, key, value, now, now);
    }
  });
}

/** 照舊頁的表單送出：token 放在 _csrf 欄位，不帶 header */
async function formPost(page, url, form) {
  const token = (await csrfHeaders(page))['X-CSRF-Token'];
  return page.request.post(url, { form: { ...form, _csrf: token } });
}

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

/** 切到防護與憑證的指定分頁，等它的內容出現 */
async function openProtectionTab(page, title, content) {
  const tab = page.locator('#app').getByRole('tab', { name: title, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(content).filter({ visible: true })).toHaveCount(1);
}

/** page 同時是網址、入口檔與選單字典鍵的名稱；legacyOnly 是只有舊頁才有的元素；breadcrumb 有列才驗，內容是字典鍵；after(page, dictionary) 有列才跑，做該頁自己的後續檢查 */
const PAGES = [
  { page: 'server', legacyOnly: '#searchForm, #windowDiv, .layui-table, #certId, #pemPath, #keyPath' },
  { page: 'conf', legacyOnly: '#cmdForm, #nginxContent' },
  { page: 'http', legacyOnly: '.layui-collapse, #windowDiv, #guideDiv', breadcrumb: ['commonStr.home', 'menuStr.http'] },
  {
    page: 'protectionCert',
    legacyOnly: '.layui-tab',
    after: async (page, dictionary) => {
      const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/adminPage/protectionCert/certPage');
      await openProtectionTab(page, dictionary['menuStr.cert'], '#app .cert-tab');
      expect((await loaded).ok()).toBe(true);
      await expect(page.locator('#certCloneFrom')).toHaveCount(0);
    },
  },
  {
    page: 'monitor',
    legacyOnly: '#netDiv, #nginxGuideDiv, .layui-progress',
    after: async (page, dictionary) => {
      await expect(page.locator('#app #dashboardApp h2').getByText(dictionary['dashboardStr.title'], { exact: true })).toBeVisible();
      await expect(page.locator('h1')).toHaveCount(1);
    },
  },
  { page: 'export', legacyOnly: 'iframe[name=uploadTarget], button#dataExport' },
  { page: 'remote', legacyOnly: '#tree-table, #windowDiv' },
  { page: 'siteResource', legacyOnly: '.layui-tab' },
  { page: 'sso', legacyOnly: '#addForm' },
  { page: 'log', legacyOnly: '.layui-body .layui-table, .page-shell-body .layui-table' },
  { page: 'operateLog', legacyOnly: '.layui-body .layui-table, .page-shell-body .layui-table' },
  { page: 'upstream', legacyOnly: '#windowDiv, .layui-table' },
  { page: 'stream', legacyOnly: '#windowDiv, .layui-table' },
  { page: 'basic', legacyOnly: '#windowDiv, .layui-table' },
  { page: 'template', legacyOnly: '.layui-collapse' },
  { page: 'admin', legacyOnly: '.layui-body .layui-table, .page-shell-body .layui-table' },
];

for (const row of PAGES) {
  test(`legacy flag shows vue page: ${row.page}`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await login(page);
    const url = `/adminPage/${row.page}?legacy=1`;

    const response = await page.request.get(url);
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).toContain(`/js/spa/${row.page}.js`);
    expect(html).toContain('id="app"');
    expect(html).not.toContain('/js/adminPage/');

    await page.goto(url);
    const dictionary = await messages(page);
    await expect(page.locator('#app h1')).toHaveText(dictionary[`menuStr.${row.page}`]);
    if (row.breadcrumb) {
      await expect(page.locator('#app .spa-breadcrumb .ant-breadcrumb-link')).toHaveText(row.breadcrumb.map((key) => dictionary[key]));
    }
    await expect(page.locator(row.legacyOnly)).toHaveCount(0);
    if (row.after) await row.after(page, dictionary);
    expect(errors).toEqual([]);
  });
}

test('server ignores legacy paging form and keywords', async ({ page }) => {
  await login(page);

  const response = await formPost(page, '/adminPage/server', { curr: '2', limit: '10' });
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('/js/spa/server.js');
  expect(html).not.toContain('id="searchForm"');

  const keywords = '"><img src=x onerror=window.__x=1>';
  await page.goto('/adminPage/server?legacy=1&keywords=' + encodeURIComponent(keywords));
  await expect(page.locator('#app .ant-table')).toBeVisible();
  await expect(page.locator('#searchForm')).toHaveCount(0);
  await expect(page.locator('#server-keywords')).toHaveValue('');
  expect(await page.evaluate(() => typeof window.__x)).toBe('undefined');

  const templateId = 'e821-template';
  const now = String(Date.now());
  try {
    withDb((db) => db.prepare('INSERT INTO template(id,name,def,group_name,create_time,update_time) VALUES(?,?,?,?,?,?)')
      .run(templateId, '</option><img src=x onerror=window.__x=1>', '', 'server', now, now));
    const pickerRequests = [];
    page.on('request', (request) => {
      if (request.url().includes('select_template')) pickerRequests.push(request.url());
    });
    await page.goto('/adminPage/server?legacy=1');
    await expect(page.locator('#app .ant-table')).toBeVisible();
    expect(pickerRequests).toEqual([]);
    expect(await page.evaluate(() => typeof window.__x)).toBe('undefined');
  } finally {
    withDb((db) => db.prepare('DELETE FROM template WHERE id = ?').run(templateId));
  }
});

test('conf legacy flag keeps vue behaviour', async ({ page }) => {
  await login(page);
  const url = '/adminPage/conf?legacy=1';
  const dir = path.join(TEST_DATA_DIR, 'e821-conf');
  const openedFile = path.join(dir, 'opened.conf');
  const confFile = path.join(dir, 'nginx.conf');
  const settings = snapshotSettings(['nginxPath', 'nginxExe', 'nginxDir']);
  try {
    // 開頁不把整理後的路徑寫回設定
    const rawPath = '/tmp/conf};/nginx.conf';
    writeSetting('nginxPath', rawPath);
    await page.goto(url);
    await expect(page.locator('input#conf-nginxPath')).toBeVisible();
    await expect(page.locator('#cmdForm')).toHaveCount(0);
    expect(readSetting('nginxPath')).toBe(rawPath);

    // 路徑照字面顯示
    const evil = '"><i id=p1>';
    writeSetting('nginxDir', evil);
    await page.goto(url);
    await expect(page.locator('input#conf-nginxDir')).toHaveValue(evil);
    await expect(page.locator('#p1')).toHaveCount(0);

    // 逐字輸入，停約 500 毫秒才存一次
    writeSetting('nginxDir', '');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(confFile, 'events {}\n');
    // 開頁時的路徑要存在，否則載入會跳錯誤視窗，輸入途中搶走焦點
    fs.writeFileSync(openedFile, 'events {}\n');
    writeSetting('nginxPath', openedFile);
    let saves = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/conf/saveCmd')) saves++;
    });
    await page.goto(url);
    const field = page.locator('input#conf-nginxPath');
    await expect(field).toBeEnabled();
    await expect(page.locator('#cmdForm')).toHaveCount(0);
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await field.fill('');
    await field.pressSequentially(confFile);
    await page.clock.runFor(499);
    expect(saves).toBe(0);
    await page.clock.runFor(1);
    await expect.poll(() => readSetting('nginxPath')).toBe(confFile);
    await page.clock.runFor(1000);
    expect(saves).toBe(1);
  } finally {
    restoreSettings(settings);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('http legacy flag keeps vue behaviour', async ({ page }) => {
  await login(page);
  const url = '/adminPage/http?legacy=1';
  const rows = [
    { id: 'e773a"><img src=x onerror=window.__e773a=1>', name: 'e821-markup' },
    { id: "e773q');window.__e773q=1;('", name: 'e821-quote' },
  ];
  const templateRequests = [];
  page.on('request', (request) => {
    if (/template\/getTemplate|select_template/.test(request.url())) templateRequests.push(request.url());
  });
  const settings = snapshotSettings(['lang']);
  const originalLang = (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
  const setLang = async (lang) => {
    const changed = await page.request.post('/adminPage/login/changeLang', { headers: await csrfHeaders(page), form: { lang } });
    expect((await changed.json()).success).toBe(true);
  };
  try {
    // 參數的 id 只當成文字
    withDb((db) => {
      const now = String(Date.now());
      const insert = db.prepare('INSERT INTO http(id,name,value,seq,group_name,enable,config_mode,create_time,update_time)'
        + " VALUES(?,?,'1',?,NULL,'1','legacy',?,?)");
      rows.forEach(({ id, name }, i) => insert.run(id, name, String(920000 + i), now, now));
    });
    await page.goto(url);
    for (const { id, name } of rows) {
      const row = page.locator('#app tr[data-http-id]').filter({ has: page.getByText(name, { exact: true }) });
      await expect(row).toHaveAttribute('data-http-id', id);
    }
    await expect(page.locator('.layui-collapse')).toHaveCount(0);
    expect(await page.evaluate(() => [typeof window.__e773a, typeof window.__e773q])).toEqual(['undefined', 'undefined']);

    // 工具列只有 4 顆，沒有批量刪除
    await setLang('en_US');
    const dictionary = await messages(page);
    await page.goto(url);
    await expect(page.locator('#app .spa-toolbar button')).toHaveText(
      ['httpStr.add', 'httpStr.guide', 'serverStr.httpParm', 'commonStr.preview'].map((key) => dictionary[key]));
    await expect(page.getByRole('button', { name: dictionary['commonStr.delAll'] })).toHaveCount(0);
    await expect(page.locator('#app tr[data-http-id]').first()).toBeVisible();

    // 兩次開頁都不載入模板選擇元件
    expect(templateRequests).toEqual([]);
  } finally {
    withDb((db) => {
      for (const { id } of rows) db.prepare('DELETE FROM http WHERE id = ?').run(id);
    });
    // 後端快取語系，只改資料表不會生效：先經 changeLang 換回，再還原原列
    try {
      await setLang(originalLang);
    } finally {
      restoreSettings(settings);
    }
  }
});

test('protectionCert ignores legacy flag and certKeywords', async ({ page }) => {
  await login(page);
  const url = '/adminPage/protectionCert';
  const responses = {
    'POST certKeywords=a': await formPost(page, url, { certKeywords: 'a' }),
    'POST certKeywords=': await formPost(page, url, { certKeywords: '' }),
    'GET certKeywords=': await page.request.get(url + '?certKeywords='),
  };
  for (const [name, response] of Object.entries(responses)) {
    expect(response.status(), name).toBe(200);
    const html = await response.text();
    expect(html, name).toContain('/js/spa/protectionCert.js');
    expect(html, name).toContain('id="app"');
    expect(html, name).not.toContain('layui-tab');
  }

  // 名單名稱照字面顯示
  const denyId = 'e822-deny';
  const name = '<img src=x onerror=window.__x=1>';
  const now = String(Date.now());
  try {
    withDb((db) => db.prepare("INSERT INTO deny_allow(id,name,ip,type,create_time,update_time) VALUES(?,?,?,'deny',?,?)")
      .run(denyId, name, '192.0.2.1', now, now));
    await page.goto(url + '?legacy=1');
    await expect(page.locator('#app h1')).toBeVisible();
    const dictionary = await messages(page);
    await openProtectionTab(page, dictionary['denyAllowStr.blackTab'], '#app .deny-allow-tab');
    await expect(page.locator('#app .deny-allow-tab').getByText(name, { exact: true })).toBeVisible();
    await expect(page.locator('.layui-table')).toHaveCount(0);
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => typeof window.__x)).toBe('undefined');
  } finally {
    withDb((db) => db.prepare('DELETE FROM deny_allow WHERE id = ?').run(denyId));
  }
});

test('monitor legacy flag keeps vue behaviour', async ({ page, browser }) => {
  await login(page);
  const url = '/adminPage/monitor?legacy=1';
  const dictionary = await messages(page);
  const limited = { name: 'e822-limited', pass: fixturePass('e822-limited') };
  const settings = snapshotSettings(['nginxExe', 'nginxDir']);
  let limitedId;
  let limitedContext;
  try {
    // 超管：未設定 nginx 路徑時開的是 Vue 引導，nginxDir 照字面帶進欄位
    const evil = '"><img src=x onerror=window.__x=1>';
    writeSetting('nginxExe', '');
    writeSetting('nginxDir', evil);
    await page.goto(url);
    await expect(page.locator('#app h1')).toHaveText(dictionary['menuStr.monitor']);
    const guide = page.locator('.ant-modal').filter({ has: page.locator('[data-testid^="guide-step"]') });
    await guide.getByRole('radio', { name: dictionary['monitorStr.install1'], exact: true }).check();
    await guide.getByTestId('guide-next').click();
    await expect(guide.locator('#guide-dir')).toHaveValue(evil);
    await expect(page.locator('#nginxGuideDiv')).toHaveCount(0);
    expect(await page.evaluate(() => typeof window.__x)).toBe('undefined');

    // 受限帳號：只看到提示，不彈引導
    limitedId = await createLimitedAdmin(page.request, limited);
    limitedContext = await newSessionAs(browser, limited.name, limited.pass);
    const limitedPage = await limitedContext.newPage();
    await limitedPage.goto(url);
    await expect(limitedPage.getByTestId('init-notice')).toHaveText(dictionary['monitorStr.initPendingReadOnly']);
    await expect(limitedPage.locator('#nginxGuideDiv')).toHaveCount(0);
    await expect(limitedPage.locator('.ant-modal, .layui-layer')).toHaveCount(0);

    // 監聽先掛好再開頁；basic 等內容畫出來
    for (const [target, ready] of [
      ['/adminPage/basic?legacy=1', '#app h1, .layui-body .layui-table'],
      [url, '#app [data-testid="stat-cpu"]'],
    ]) {
      const tab = await page.context().newPage();
      const echarts = [];
      tab.on('request', (request) => {
        if (request.url().includes('echarts.min.js')) echarts.push(request.url());
      });
      await tab.goto(target);
      await expect(tab.locator(ready).first(), target).toBeVisible();
      expect(echarts, target).toEqual([]);
      await tab.close();
    }
  } finally {
    restoreSettings(settings);
    try {
      await limitedContext?.close();
    } finally {
      if (limitedId) {
        const deleted = await (await apiPost(page.request, '/adminPage/admin/del', { form: { id: limitedId } })).json();
        expect(deleted.success).toBe(true);
      }
    }
  }
});

test('limited account gets read-only vue page with legacy flag', async ({ page, browser }) => {
  await login(page);
  const url = '/adminPage/basic?legacy=1';
  const dictionary = await messages(page);
  const limited = { name: 'e824-limited', pass: fixturePass('e824-limited') };
  const modules = ['ngx_stream_module.so', 'ngx_stream_geoip2_module.so'];
  // 測試機磁碟上可能沒有模組，改寫 pageData 讓開關出現
  const showModules = (target) => target.route('**/adminPage/basic/pageData*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.obj.isLinux = true;
    json.obj.modulesOnDisk = modules;
    await route.fulfill({ response, json });
  });
  const writeButtons = ['basicStr.add', 'commonStr.delAll'].map((key) => dictionary[key]);
  let limitedId;
  let limitedContext;
  try {
    limitedId = await createLimitedAdmin(page.request, limited);
    limitedContext = await newSessionAs(browser, limited.name, limited.pass);
    const limitedPage = await limitedContext.newPage();
    await showModules(limitedPage);
    await limitedPage.goto(url);
    await expect(limitedPage.locator('#app')).toHaveCount(1);
    // 提示要等角色回應才出現，出現後「0 個按鈕」才算數
    const notice = limitedPage.locator('#app .config-pages-readonly');
    await expect(notice).toHaveCount(1);
    await expect(notice).toHaveText(dictionary['spaStr.readOnlyConfigPages']);
    for (const name of writeButtons) {
      await expect(limitedPage.getByRole('button', { name }), name).toHaveCount(0);
    }
    await expect(limitedPage.getByRole('switch')).toHaveCount(2);
    for (const name of modules) {
      await expect(limitedPage.getByRole('switch', { name, exact: true }), name).toBeDisabled();
    }

    // 對照：同樣的按鈕名稱在超管頁找得到，開關可以按
    await showModules(page);
    await page.goto(url);
    for (const name of writeButtons) {
      await expect(page.getByRole('button', { name }), name).toHaveCount(1);
    }
    for (const name of modules) {
      await expect(page.getByRole('switch', { name, exact: true }), name).toBeEnabled();
    }
  } finally {
    try {
      await limitedContext?.close();
    } finally {
      if (limitedId) {
        const deleted = await (await apiPost(page.request, '/adminPage/admin/del', { form: { id: limitedId } })).json();
        expect(deleted.success).toBe(true);
      }
    }
  }
});

test('paging form post returns vue page: log', async ({ page }) => {
  await login(page);
  const response = await formPost(page, '/adminPage/log', { curr: '2', limit: '10' });
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('/js/spa/log.js');
  expect(html).not.toContain('layui-table');
});

test('paging form post returns vue page: operateLog', async ({ page }) => {
  await login(page);
  const response = await formPost(page, '/adminPage/operateLog', { curr: '2', limit: '10' });
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('/js/spa/operateLog.js');
  expect(html).not.toContain('layui-table');
});

test('paging form post returns vue page: admin', async ({ page }) => {
  await login(page);
  const response = await formPost(page, '/adminPage/admin', { curr: '2', limit: '10' });
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('/js/spa/admin.js');
  expect(html).not.toContain('layui-table');
});

test.describe('admin totp secret', () => {
  // 失敗時不讓 Playwright 把頁面內容（含金鑰）寫進 error-context
  const previousNoCopyPrompt = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  test.beforeAll(() => { process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1'; });
  test.afterAll(() => {
    if (previousNoCopyPrompt === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
    else process.env.PLAYWRIGHT_NO_COPY_PROMPT = previousNoCopyPrompt;
  });

  test('admin legacy flag hides totp secret', async ({ page }) => {
    await login(page);
    const url = '/adminPage/admin';
    const account = { name: 'e824-totp-a', pass: fixturePass('e824-totp-a') };
    let id;
    try {
      id = await createLimitedAdmin(page.request, account);
      const enabled = await (await apiPost(page.request, url + '/changePassOver', { form: { id, pass: '', auth: 'true' } })).json();
      expect(enabled.success).toBe(true);
      const K = (await (await apiPost(page.request, url + '/totpSecret', { form: { id } })).json()).obj?.key;
      expect(Boolean(K)).toBe(true);

      // 一律比布林，失敗訊息才不會印出頁面內容
      const response = await page.request.get(url + '?legacy=1');
      expect(response.status()).toBe(200);
      const html = await response.text();
      expect(html.includes('id="app"'), 'vue mount point').toBe(true);
      expect(html.includes(K), 'secret in html').toBe(false);
      expect(html.includes('onclick="qr('), 'legacy qr button').toBe(false);
      expect(html.includes('onclick="test('), 'legacy test button').toBe(false);

      const requestedIds = [];
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === url + '/totpSecret') requestedIds.push(new URLSearchParams(request.postData() || '').get('id'));
      });
      await page.goto(url + '?legacy=1');
      const dictionary = await messages(page);
      const row = page.locator('#account-panel').getByRole('row')
        .filter({ has: page.getByRole('cell', { name: account.name, exact: true }) });
      await row.getByRole('button', { name: dictionary['adminStr.qr'], exact: true }).click();
      await expect(page.getByRole('dialog').locator('.totp-qr')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      expect(requestedIds).toEqual([id]);
      await expect(page.locator('#qrImg')).toHaveCount(0);
      await expect(page.locator('#qrKey')).toHaveCount(0);
    } finally {
      if (id) {
        const deleted = await (await apiPost(page.request, url + '/del', { form: { id } })).json();
        expect(deleted.success).toBe(true);
      }
    }
  });
});

test('log tail keeps id with legacy flag', async ({ page }) => {
  await login(page);
  // 進入點不查資料庫，id 不必存在。&amp; 在少跳脫或多跳脫一次時都會還原成別的字；引號在沒跳脫時會截斷屬性
  const id = 'e823-"<&amp;>+\'';
  const url = '/adminPage/log/tail?id=' + encodeURIComponent(id) + '&legacy=1';

  const response = await page.request.get(url);
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('/js/spa/logTail.js');
  expect(html).toContain('id="logTailApp"');
  expect(html).not.toContain('/js/adminPage/');

  await page.goto(url);
  await expect(page.locator('#logTailApp')).toHaveAttribute('data-log-id', id);
});

test('login and noServer ignore legacy flag', async ({ page, request }) => {
  // request 沒有登入 cookie
  const response = await request.get('/adminPage/login?legacy=1');
  expect(response.status()).toBe(200);
  expect(new URL(response.url()).pathname).toBe('/adminPage/login');
  const html = await response.text();
  expect(html).toContain('id="app"');
  expect(html).toContain('/js/spa/login.js');
  expect(html).not.toContain('id="windowDiv"');
  expect(html).not.toContain('/js/adminPage/');

  await login(page);
  // noServer 一開就切回本機再到監控頁（E-1010），不等它載完
  await page.goto('/adminPage/login/noServer?legacy=1', { waitUntil: 'commit' });
  await page.waitForURL((url) => url.pathname === '/adminPage/monitor' && !url.searchParams.has('legacy'));
  await expect(page.locator('#app h1').first()).toBeVisible();
  expect((await (await page.request.get('/adminPage/shell/bootstrap')).json()).obj.node.kind).toBe('local');
  await expect(page.locator('.layui-header')).toHaveCount(0);
  await expect(page.locator('.layui-side')).toHaveCount(0);
});

test('paging form post without token is rejected', async ({ page }) => {
  await login(page);
  const response = await page.request.post('/adminPage/server', { form: { curr: '2', limit: '10' } });
  expect(response.status()).toBe(403);
});

test('anonymous legacy flag still redirects to login', async ({ page }) => {
  await page.goto('/adminPage/server?legacy=1');
  expect(new URL(page.url()).pathname).toBe('/adminPage/login');
});

test('all seventeen pages answer the vue shell with legacy flag', async ({ page }) => {
  await login(page);
  // 清單寫死、不從 PAGES 推：表裡漏列的頁才驗得到
  const pages = [
    ['/adminPage/admin', 'admin', 'app'],
    ['/adminPage/basic', 'basic', 'app'],
    ['/adminPage/conf', 'conf', 'app'],
    ['/adminPage/export', 'export', 'app'],
    ['/adminPage/http', 'http', 'app'],
    ['/adminPage/log', 'log', 'app'],
    ['/adminPage/log/tail', 'logTail', 'logTailApp'],
    ['/adminPage/monitor', 'monitor', 'app'],
    ['/adminPage/operateLog', 'operateLog', 'app'],
    ['/adminPage/protectionCert', 'protectionCert', 'app'],
    ['/adminPage/remote', 'remote', 'app'],
    ['/adminPage/server', 'server', 'app'],
    ['/adminPage/siteResource', 'siteResource', 'app'],
    ['/adminPage/sso', 'sso', 'app'],
    ['/adminPage/stream', 'stream', 'app'],
    ['/adminPage/template', 'template', 'app'],
    ['/adminPage/upstream', 'upstream', 'app'],
  ];
  for (const [pathname, entry, mountId] of pages) {
    const url = pathname + '?legacy=1';
    const response = await page.request.get(url);
    const html = await response.text();
    // 比布林值：失敗時不把整頁 HTML（含 token）印進 log
    expect({
      status: response.status(),
      entry: html.includes(`/js/spa/${entry}.js`),
      mount: html.includes(`id="${mountId}"`),
      legacyScript: html.includes('/js/adminPage/'),
    }, url).toEqual({ status: 200, entry: true, mount: true, legacyScript: false });
  }

  // 等資料列出來才數連結，畫面還沒畫好時 0 個不算數
  await page.goto('/adminPage/basic?legacy=1');
  await expect(page.locator('#app .basic-table .ant-table-row').first()).toBeVisible();
  await expect(page.locator('a[href*="legacy=1"]')).toHaveCount(0);
});
