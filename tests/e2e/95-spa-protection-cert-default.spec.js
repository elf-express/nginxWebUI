/**
 * E-618：防護與憑證預設入口與舊頁。
 */
const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, login, csrfPost, apiPost, loginAs, newSessionAs, createLimitedAdmin, adminIdByName,
} = require('./helpers');
const { fixturePass } = require('./test-env');
const { builtInText, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

const DEFAULT = '/adminPage/protectionCert';
const LEGACY = DEFAULT + '?legacy=1';

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('standalone legacy pages still work', async ({ page }) => {
  for (const url of ['/adminPage/cert', '/adminPage/denyAllow']) {
    const response = await page.goto(url);
    expect(response.status(), url).toBe(200);
    expect(new URL(page.url()).pathname, url).toBe(url);
    await expect(page.locator('.layui-table').first(), url).toBeVisible();
    await expect(page.locator('#app'), url).toHaveCount(0);
  }
});

const tabs = (page) => page.locator('#app [role="tab"]');
const legacyTabs = (page) => page.locator('.layui-tab-title li');

test('default is Vue', async ({ page }) => {
  const texts = await messages(page);
  const bundle = page.waitForResponse((r) => new URL(r.url()).pathname === '/js/spa/protectionCert.js');
  await page.goto(DEFAULT);
  expect((await bundle).ok()).toBe(true);
  await expect(page.locator('#app h1')).toHaveText(texts['menuStr.protectionCert']);
  await expect(page.locator('#app .spa-breadcrumb .ant-breadcrumb-link')).toHaveText(
    [texts['commonStr.home'], texts['menuStr.protectionCert']]);
  await expect(tabs(page)).toHaveCount(6);
  await expect(page.locator('.layui-tab, #daWindowDiv, #certWindowDiv')).toHaveCount(0);
  await expect(page).toHaveURL(/\/adminPage\/protectionCert$/);
});

test('legacy=1 is legacy', async ({ page }) => {
  await page.goto(LEGACY);
  await expect(page.locator('.layui-tab').first()).toBeVisible();
  await expect(legacyTabs(page)).toHaveCount(6);
  await expect(page.locator('#app')).toHaveCount(0);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', 'e618-legacy.png'), fullPage: true });
});

test.describe('legacy search', () => {
  const domains = ['e618-search-a.example.com', 'e618-search-b.example.com'];
  const certIds = [];

  test.afterAll(async () => {
    if (!certIds.length) return;
    const root = await loginAs(TEST_ADMIN, TEST_PASS);
    try {
      const removed = await (await apiPost(root, '/adminPage/cert/del', { form: { id: certIds.join(',') } })).json();
      expect(removed.success).toBe(true);
    } finally {
      await root.dispose();
    }
  });

  test('legacy search form stays legacy', async ({ page }) => {
    for (const domain of domains) {
      const added = await (await csrfPost(page, '/adminPage/cert/addOver', {
        form: { type: '0', domain, dnsType: 'ali', encryption: 'RSA' },
      })).json();
      expect(added.success, JSON.stringify(added)).toBe(true);
      certIds.push(added.obj.id);
    }
    const texts = await messages(page);
    const certPane = page.locator('.layui-tab-item').nth(5);
    const rows = certPane.locator('tbody tr');

    await page.goto(LEGACY);
    await legacyTabs(page).nth(5).click();
    await expect(certPane).toBeVisible();
    for (const domain of domains) await expect(rows.filter({ hasText: domain })).toHaveCount(1);

    await certPane.locator('input[name="certKeywords"]').fill('e618-search-a');
    const sent = page.waitForRequest((r) => r.isNavigationRequest() && r.method() === 'POST');
    await certPane.getByRole('button', { name: texts['commonStr.search'], exact: true }).click();
    const request = await sent;
    expect(new URL(request.url()).pathname).toBe(DEFAULT);
    await expect(page).toHaveURL(/\/adminPage\/protectionCert$/);
    await expect(page.locator('.layui-tab').first()).toBeVisible();
    await expect(page.locator('#app')).toHaveCount(0);
    await legacyTabs(page).nth(5).click();
    await expect(certPane).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(domains[0]);

    // 關鍵字留空：Solon 要把它綁成空字串，綁成 null 就會被分到 Vue 版
    const empty = await csrfPost(page, DEFAULT, { form: { certKeywords: '' } });
    expect(empty.status()).toBe(200);
    const html = await empty.text();
    expect(html).toContain('layui-tab');
    expect(html).not.toContain('id="app"');
  });
});

for (const [name, url, status, textOf] of [
  ['bundle 404 shows load failure', '**/js/spa/protectionCert.js*', 404, dictionaryText],
  ['i18n 500 shows load failure', '**/adminPage/i18n*', 500, builtInText],
]) {
  test(name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(url, (route) => route.fulfill({ status }));
    await expectStaysOnLoadFailure(page, DEFAULT, text, '.layui-tab');
  });
}

for (const [name, url, status, hash] of [
  ['pageData 404 falls back to legacy', '**/protectionCert/pageData*', 404, ''],
  ['certPage 404 falls back to legacy', '**/protectionCert/certPage*', 404, '#cert'],
]) {
  test(name, async ({ page }) => {
    const navigations = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    await page.route(url, (route) => route.fulfill({ status }));
    await page.goto(DEFAULT + hash, { waitUntil: 'commit' });
    await expect(page).toHaveURL(/legacy=1/);
    await expect(page.locator('.layui-tab').first()).toBeVisible();
    expect(navigations.filter((href) => new URL(href).searchParams.get('legacy') === '1')).toHaveLength(1);
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const texts = await messages(page);
  const url = '**/protectionCert/pageData*';
  await page.route(url, (route) => route.fulfill({ status: 500 }));
  await page.goto(DEFAULT);
  const alert = page.locator('#app .ant-alert-error');
  await expect(alert).toContainText(texts['spaStr.loadFailed']);
  const reload = alert.getByRole('button');
  expect((await reload.innerText()).replace(/\s/g, '')).toBe(texts['spaStr.reload'].replace(/\s/g, ''));
  await page.unroute(url);
  await reload.click();
  await expect(tabs(page)).toHaveCount(6);
  await expect(alert).toHaveCount(0);
});

test('default requests no external host', async ({ page }) => {
  const appOrigin = new URL(BASE_URL).origin;
  const local = [];
  const external = [];
  await page.context().route('**/*', (route) => {
    const { protocol, origin, pathname } = new URL(route.request().url());
    if (/^https?:$/.test(protocol) && origin !== appOrigin) {
      external.push(origin);
      return route.abort();
    }
    local.push(pathname);
    return route.continue();
  });

  await page.goto(DEFAULT);
  await expect(tabs(page)).toHaveCount(6);
  const panel = page.locator('#app [role="tabpanel"]').filter({ visible: true });
  const contents = ['.geoip-tab', '.deny-allow-tab', '.deny-allow-tab', '.geo-tab', '.asn-catalog', '.cert-tab'];
  for (const [i, content] of contents.entries()) {
    await tabs(page).nth(i).click();
    await expect(tabs(page).nth(i)).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toHaveCount(1);
    await expect(panel.locator(content)).toBeVisible();
  }

  await page.waitForTimeout(600); // 同 26：給動態載入一點時間觸發

  // 對照：攔截器有看到本機請求，外部清單為空才有意義
  expect(local).toEqual(expect.arrayContaining(['/js/spa/protectionCert.js', '/adminPage/protectionCert/certPage']));
  expect(external).toEqual([]);
});

const X = '<img src=x onerror=window.__x=1>';

/** 資料裡的 HTML 沒有被執行，也沒有變成元素 */
async function expectInert(page) {
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
}

/** 把全域國家規則的 countries 直接改成指定值再跑；沒有全域規則就先建一筆，結束後還原或刪掉 */
async function withStoredCountries(page, countries, run) {
  const geoDetail = async () => {
    const body = await (await page.request.get('/adminPage/geo/detail')).json();
    expect(body.success, JSON.stringify(body)).toBe(true);
    return body.obj ?? null;
  };
  const dbFile = path.join(TEST_DATA_DIR, 'sqlite.db');
  let createdId;
  let originals = [];

  try {
    if (!(await geoDetail())) {
      const made = await (await csrfPost(page, '/adminPage/geo/addOver', {
        form: { id: '', mode: '0', countries: 'TW', enable: 'false' },
      })).json();
      expect(made.success, JSON.stringify(made)).toBe(true);
      createdId = (await geoDetail()).id;
    }
    // 端點會擋不合格的代碼，只能直接改測試資料庫
    const db = new DatabaseSync(dbFile, { timeout: 5000 });
    try {
      originals = db.prepare('SELECT id, countries FROM geo_rule WHERE server_id IS NULL').all();
      expect(originals.length).toBeGreaterThan(0);
      db.prepare('UPDATE geo_rule SET countries = ? WHERE server_id IS NULL').run(countries);
    } finally {
      db.close();
    }
    await run();
  } finally {
    try {
      const restore = new DatabaseSync(dbFile, { timeout: 5000 });
      try {
        const stmt = restore.prepare('UPDATE geo_rule SET countries = ? WHERE id = ?');
        for (const row of originals) stmt.run(row.countries, row.id);
      } finally {
        restore.close();
      }
    } finally {
      if (createdId) {
        const removed = await (await csrfPost(page, '/adminPage/geo/del', { form: { id: createdId } })).json();
        expect(removed.success, JSON.stringify(removed)).toBe(true);
      }
    }
  }
}

/** 開預設網址的國家分頁；E2E 的 nginx 沒有 geoip2 模組，攔成有才會顯示表單 */
async function openGeo(page) {
  await page.route('**/adminPage/geo/hasGeoIp2*', (route) => route.fulfill({ json: { success: true, obj: true } }));
  await page.goto(DEFAULT + '#geo');
  await expect(page.locator('#app .geo-form')).toBeVisible();
}

test('geo countries and dns records are literal', async ({ page }) => {
  const domain = 'e811-dns.example.com';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // type=2 的憑證才有「解析記錄」按鈕
  const added = await (await csrfPost(page, '/adminPage/cert/addOver', { form: { type: '2', domain } })).json();
  expect(added.success, JSON.stringify(added)).toBe(true);
  try {
    await withStoredCountries(page, `${X},x');window.__x=2;('`, async () => {
      await openGeo(page);
      const badges = page.locator('#app .geo-selected-box .geo-selected');
      await expect(badges).toHaveText([`${X} ×`, "x');window.__x=2;(' ×"]);
      await expectInert(page);
      await badges.nth(1).click();
      await expect(badges).toHaveText([`${X} ×`]);
      await expectInert(page);
    });

    await page.route('**/adminPage/cert/getTxtValue', (route) => route.fulfill({
      json: { success: true, obj: [{ domain: X, type: X, value: X }] },
    }));
    await tabs(page).nth(5).click();
    await page.locator('#app .cert-tab tr.ant-table-row').filter({ hasText: domain }).locator('[data-action="cert-records"]').click();
    await page.locator('.ant-modal-confirm:visible .ant-btn-primary').click();
    await expect(page.locator('.cert-txt-table tbody td')).toHaveText([X, X, X]);
    await expectInert(page);
    expect(errors).toEqual([]);
  } finally {
    const removed = await (await csrfPost(page, '/adminPage/cert/del', { form: { id: added.obj.id } })).json();
    expect(removed.success, JSON.stringify(removed)).toBe(true);
  }
});

test('geo submit error is literal', async ({ page }) => {
  const expected = (await messages(page))['geoStr.invalidCountries'].replace('{0}', () => X);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await withStoredCountries(page, `TW,${X}`, async () => {
    await openGeo(page);
    await expect(page.locator('#app .geo-selected-box .geo-selected')).toHaveCount(2);
    const saved = page.waitForResponse((r) => new URL(r.url()).pathname === '/adminPage/geo/addOver');
    await page.locator('#app [data-action="geo-submit"]').click();
    expect(await (await saved).json()).toMatchObject({ success: false, msg: expected });
    await expect(page.locator('.ant-message-notice')).toHaveText(expected);
    await expectInert(page);
    expect(errors).toEqual([]);
  });
});

// ---------- 以預設網址整頁再驗 ----------

test.describe('whole page', () => {
  const PREFIX = 'e618-';
  const IMG = '<img src=x onerror=window.__x=1>';
  const LIMITED = { name: 'e618-limited', pass: fixturePass('e618-limited-2026') };
  const TAB_KEYS = ['geoip', 'deny', 'allow', 'geo', 'asn', 'cert'];
  const TAB_CONTENT = {
    geoip: '.geoip-tab', deny: '.deny-allow-tab', allow: '.deny-allow-tab', geo: '.geo-tab', asn: '.asn-catalog', cert: '.cert-tab',
  };
  const RO_CERTS = Array.from({ length: 11 }, (_, i) => `e618-ro-${String(i + 1).padStart(2, '0')}.example.com`);
  const DNS_CERT = 'e618-dns.example.com';

  let root, texts;
  /** 開跑前的全域設定；undefined＝還沒讀到，不還原 */
  let geoBefore, profileBefore;

  async function read(url, params) {
    const body = await (await root.get(url, { params })).json();
    expect(body.success, JSON.stringify(body)).toBe(true);
    return body.obj;
  }

  async function write(url, form) {
    const body = await (await apiPost(root, url, { form })).json();
    expect(body.success, `${url} ${JSON.stringify(body)}`).toBe(true);
    return body.obj;
  }

  const geoDetail = async () => (await read('/adminPage/geo/detail')) ?? null;
  const setProfile = (profile) => write('/adminPage/asn/setProfile', { profile });
  const addCert = (form) => write('/adminPage/cert/addOver', { type: '0', dnsType: 'ali', encryption: 'RSA', ...form });
  const setRule = async (mode, countries) =>
    write('/adminPage/geo/addOver', { id: (await geoDetail())?.id ?? '', mode, countries, enable: 'true' });

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    texts = (await read('/adminPage/i18n')).messages;
    geoBefore = await geoDetail();
    profileBefore = (await read('/adminPage/asn/profile')).profile;
    expect(profileBefore).toBeTruthy();

    await createLimitedAdmin(root, LIMITED);
    await write('/adminPage/denyAllow/addOver', { name: 'e618-ro-deny', type: 'deny', ip: '192.0.2.81' });
    await write('/adminPage/denyAllow/addOver', { name: 'e618-ro-allow', type: 'allow', ip: '192.0.2.82' });
    await write('/adminPage/asn/addOver', { asn: '64681', orgName: 'e618-ro-rule', enable: 'true' });
    await setProfile('strict'); // 輕量檔位不能加意圖；嚴格檔位時超管的控制項最多
    await write('/adminPage/asn/addIntent', { asn: '64683', duration: '24h', note: 'e618-ro' });
    // type=2 且有路徑的憑證才有續簽、解析記錄、下載三顆按鈕
    await addCert({ type: '2', domain: DNS_CERT, pem: '/tmp/e618-dns.pem', key: '/tmp/e618-dns.key' });
    // 列表是新的在前：倒著建，第 11 筆才會落在第 2 頁
    for (const domain of [...RO_CERTS].reverse()) {
      await addCert({
        domain, autoRenew: domain === RO_CERTS[0] ? '1' : '0', aliKey: 'e618-secret-aliKey', aliSecret: 'e618-secret-aliSecret',
      });
    }
  });

  test.afterAll(async () => {
    if (!root) return;
    const own = (text) => text?.startsWith(PREFIX);
    const remove = async (url, rows) => {
      if (rows.length) await write(url, { id: rows.map((r) => r.id).join(',') });
    };
    const steps = [
      async () => {
        const { blackList, whiteList } = await read('/adminPage/protectionCert/pageData');
        await remove('/adminPage/denyAllow/del', [...blackList, ...whiteList].filter((r) => own(r.name) || r.name === IMG));
      },
      async () => remove('/adminPage/cert/del',
        (await read('/adminPage/protectionCert/certPage', { keywords: PREFIX, limit: 100 })).records.filter((r) => own(r.domain))),
      async () => remove('/adminPage/asn/del', (await read('/adminPage/asn/list')).filter((r) => own(r.orgName))),
      async () => {
        for (const row of await read('/adminPage/asn/intents')) {
          if (['64618', '64683'].includes(row.asn) && row.status !== 'revoked') await write('/adminPage/asn/revokeIntent', { id: row.id });
        }
      },
      async () => { if (profileBefore) await setProfile(profileBefore); },
      async () => {
        if (geoBefore === undefined) return;
        if (geoBefore) {
          await write('/adminPage/geo/addOver', {
            id: geoBefore.id, mode: String(geoBefore.mode ?? 0), countries: geoBefore.countries ?? '', enable: String(geoBefore.enable ?? true),
          });
          return;
        }
        const created = await geoDetail();
        if (created) await write('/adminPage/geo/del', { id: created.id });
      },
      async () => {
        const id = await adminIdByName(root, LIMITED.name);
        if (id) await write('/adminPage/admin/del', { id });
      },
    ];
    // 一步失敗，其餘仍要清完
    const failed = [];
    for (const step of steps) await step().catch((e) => failed.push(e));
    await root.dispose();
    if (failed.length) throw failed[0];
  });

  /** 整段文字相符；antd 會在兩個中文字的按鈕中間插空白 */
  const label = (text) => new RegExp(`^\\s*${[...text.replace(/\s/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('\\s*')}\\s*$`);
  const button = (scope, key) => scope.getByRole('button', { name: label(texts[key]) });
  const pane = (page) => page.locator('#app .ant-tabs-tabpane-active');
  const tableRows = (scope) => scope.locator('tr.ant-table-row');
  const rowOf = (scope, text) => tableRows(scope).filter({ has: scope.page().getByText(text, { exact: true }) });
  const certRow = (page, domain) => rowOf(pane(page), `${domain}(RSA)`);
  const intentRow = (page, asn) => rowOf(page.locator('#app .asn-intents'), asn).filter({ hasText: 'pending' });
  const toast = (page, text) => page.locator('.ant-message-notice').filter({ hasText: text }).last();
  const confirmOk = (page) => page.locator('.ant-modal-confirm:visible .ant-btn-primary');
  const dialogWith = (page, field) => page.getByRole('dialog').filter({ has: page.locator(field) });
  const listDialog = (page) => dialogWith(page, '#da-name');
  const ruleDialog = (page) => dialogWith(page, '#asn-rule-asn');
  const certDialog = (page) => dialogWith(page, '#cert-domain');
  const shot = (page, name) => page.screenshot({
    path: path.join(__dirname, 'screenshots', `e618-${name}.png`), fullPage: true, animations: 'disabled',
  });

  /** E2E 的 nginx 沒有 geoip2 模組：攔成有，國家分頁才會顯示表單 */
  async function openPage(page, hash = '') {
    await page.route('**/adminPage/geo/hasGeoIp2*', (route) => route.fulfill({ json: { success: true, obj: true } }));
    await page.goto(DEFAULT + hash);
    await expect(tabs(page)).toHaveCount(6);
  }

  async function openTab(page, key) {
    const one = tabs(page).nth(TAB_KEYS.indexOf(key));
    await one.click();
    await expect(one).toHaveAttribute('aria-selected', 'true');
    await expect(pane(page).locator(TAB_CONTENT[key])).toBeVisible();
  }

  /** 攔截名錄：25 筆、每頁 10 筆 */
  const fakeCatalog = (page) => page.route('**/adminPage/asn/catalog*', (route) => {
    const curr = Number(new URL(route.request().url()).searchParams.get('curr'));
    const all = Array.from({ length: 25 }, (_, i) => ({
      asn: String(64801 + i), handle: `E618-${i + 1}`, description: `e618 org ${i + 1}`, countryCode: 'TW', category: 'hosting',
    }));
    return route.fulfill({ json: { success: true, obj: { records: all.slice((curr - 1) * 10, curr * 10), count: 25, curr, limit: 10 } } });
  });

  async function searchCert(page, keywords) {
    await pane(page).getByRole('textbox', { name: texts['certStr.domain'], exact: true }).fill(keywords);
    const done = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return url.pathname === '/adminPage/protectionCert/certPage' && url.searchParams.get('keywords') === keywords;
    });
    await button(pane(page), 'commonStr.search').click();
    await done;
    await expect(pane(page).locator('.ant-spin-spinning')).toHaveCount(0);
  }

  /**
   * 切過 6 個分頁並檢查每個寫入用的控制項：受限帳號要沒有或停用，超管要都在而且可用。
   * 兩種帳號走同一段、用同一個定位器，超管那則就是「沒有某控制項」的正向對照。
   */
  async function checkTabs(page, superAdmin) {
    const who = superAdmin ? 'root' : 'limited';
    const writable = async (scope, keys) => {
      for (const key of keys) {
        if (superAdmin) await expect(button(scope, key).first(), key).toBeVisible();
        else await expect(button(scope, key), key).toHaveCount(0);
      }
    };
    const editable = async (controls, count) => {
      await expect(controls).toHaveCount(count);
      for (const one of await controls.all()) {
        if (superAdmin) await expect(one).toBeEnabled();
        else await expect(one).toBeDisabled();
      }
    };
    const rowCheckboxes = async (scope) => {
      if (superAdmin) await expect(scope.getByRole('checkbox').nth(1)).toBeEnabled(); // 全選之後的第一列
      else await expect(scope.getByRole('checkbox')).toHaveCount(0);
    };
    const closeDialog = async (dialog) => {
      await expect(dialog.locator('.ant-modal-footer button')).toHaveText(
        [...(superAdmin ? [label(texts['commonStr.submit'])] : []), label(texts['commonStr.close'])]);
      await dialog.locator('.ant-modal-footer button').last().click();
      await expect(dialog).toHaveCount(0);
    };

    await setRule('0', 'TW,JP');
    await setProfile('strict');
    await fakeCatalog(page);
    await openPage(page);
    const readOnly = page.locator('#app').getByText(texts['spaStr.readOnly'], { exact: true });
    if (superAdmin) await expect(readOnly).toHaveCount(0);
    else await expect(readOnly).toBeVisible();

    // IP 資料庫
    await openTab(page, 'geoip');
    await expect(tableRows(pane(page))).toHaveCount(4);
    await writable(pane(page), ['geoipStr.download']);
    const versions = page.waitForRequest((r) => new URL(r.url()).pathname === '/adminPage/geoip/versions');
    await button(pane(page), 'geoipStr.reverifyAll').click();
    expect((await versions).method()).toBe('GET');
    await shot(page, `${who}-geoip`);

    // 黑名單、白名單
    for (const [key, ip] of [['deny', '192.0.2.81'], ['allow', '192.0.2.82']]) {
      await openTab(page, key);
      const row = rowOf(pane(page), `e618-ro-${key}`);
      await expect(row).toHaveCount(1);
      await writable(pane(page), ['commonStr.add', 'commonStr.delAll', 'commonStr.del']);
      await rowCheckboxes(pane(page));
      await shot(page, `${who}-${key}`);

      await button(row, 'commonStr.edit').click();
      const dialog = listDialog(page);
      await expect(dialog.locator('#da-name')).toHaveValue(`e618-ro-${key}`);
      await expect(dialog.getByText(ip, { exact: true })).toBeVisible();
      await editable(dialog.locator('input, textarea'), 5);
      await expect(dialog.getByRole('button', { name: texts['denyAllowStr.removeIp'].replace('{0}', ip), exact: true }))
        .toHaveCount(superAdmin ? 1 : 0);
      await writable(dialog, ['denyAllowStr.batchImport', 'commonStr.submit']);
      await closeDialog(dialog);
    }

    // 國家存取控制
    await openTab(page, 'geo');
    const continents = pane(page).locator('.ant-collapse-item');
    await expect(continents).toHaveCount(6);
    await expect(pane(page).locator('.geo-selected-box')).toContainText(/TW.*JP/);
    await editable(pane(page).getByRole('radio'), 2);
    await writable(pane(page), ['geoStr.selectAll', 'commonStr.submit', 'geoStr.clearAll']);
    for (const code of ['TW', 'JP']) {
      await expect(pane(page).getByRole('button', { name: `${code} ×`, exact: true })).toHaveCount(superAdmin ? 1 : 0);
    }
    const search = pane(page).locator('#geo-search');
    await search.fill('japan');
    await expect(continents).toHaveCount(1);
    await search.fill('');
    await expect(continents).toHaveCount(6);
    await pane(page).getByText(texts['geoStr.asia'], { exact: true }).click();
    await expect(pane(page).locator('input[value="TW"]')).toBeChecked();
    await editable(pane(page).getByRole('checkbox'), 51);
    await shot(page, `${who}-geo`);

    // ASN
    await openTab(page, 'asn');
    const catalog = pane(page).locator('.asn-catalog');
    const intents = pane(page).locator('.asn-intents');
    const rules = pane(page).locator('.asn-legacy');
    await expect(tableRows(catalog)).toHaveCount(10);
    await expect(intentRow(page, '64683')).toHaveCount(1);
    await editable(pane(page).getByRole('radio'), 3);
    await writable(catalog, ['asnStr.syncMeta', 'asnStr.suggestHosting', 'asnStr.addIntent']);
    await writable(intents, ['asnStr.addIntent', 'asnStr.push', 'asnStr.revoke']);
    await catalog.getByRole('textbox', { name: texts['asnStr.searchPlaceholder'], exact: true }).fill('e618');
    const searched = page.waitForRequest((r) => new URL(r.url()).searchParams.get('q') === 'e618');
    await button(catalog, 'commonStr.search').click();
    await searched;
    const pageInfo = (curr) => texts['asnStr.pageInfo'].replace('{0}', curr).replace('{1}', '3').replace('{2}', '25');
    await expect(catalog.getByText(pageInfo('1'), { exact: true })).toBeVisible();
    await button(catalog, 'asnStr.nextPage').click();
    await expect(catalog.getByText(pageInfo('2'), { exact: true })).toBeVisible();

    await rules.getByText(texts['asnStr.legacyTitle'], { exact: true }).click();
    const rule = rowOf(rules, 'e618-ro-rule');
    await expect(rule).toBeVisible();
    await writable(rules, ['commonStr.add', 'commonStr.delAll', 'commonStr.del']);
    await rowCheckboxes(rules);
    await editable(rule.getByRole('switch'), 1);
    await shot(page, `${who}-asn`);
    await button(rule, 'commonStr.edit').click();
    await expect(ruleDialog(page).locator('#asn-rule-asn')).toHaveValue('64681');
    await editable(ruleDialog(page).locator('input'), 2);
    await closeDialog(ruleDialog(page));

    // 憑證
    await openTab(page, 'cert');
    await searchCert(page, DNS_CERT);
    await expect(tableRows(pane(page))).toHaveCount(1);
    await writable(certRow(page, DNS_CERT), ['certStr.renew', 'certStr.hostRecords', 'certStr.download']);
    await searchCert(page, 'e618-ro-');
    await expect(tableRows(pane(page))).toHaveCount(10);
    await writable(pane(page), ['certStr.add', 'commonStr.delAll', 'commonStr.apply', 'commonStr.clone', 'commonStr.del']);
    await rowCheckboxes(pane(page));
    await editable(pane(page).getByRole('switch'), 10);
    const first = certRow(page, RO_CERTS[0]);
    await expect(first.getByRole('switch')).toBeChecked();
    await shot(page, `${who}-cert`);

    await button(first, 'commonStr.edit').click();
    const form = certDialog(page);
    await expect(form.locator('#cert-domain')).toHaveValue(RO_CERTS[0]);
    if (!superAdmin) await editable(form.locator('input'), 6); // 超管編輯時網域本來就鎖住，只比下面三欄
    await editable(form.locator('#cert-dnsType, #cert-aliKey, #cert-aliSecret'), 3);
    for (const field of ['#cert-aliKey', '#cert-aliSecret']) await expect(form.locator(field)).toHaveValue('');
    await closeDialog(form);

    await pane(page).locator('.ant-pagination-item-2').click();
    await expect(tableRows(pane(page))).toHaveCount(1);
    await expect(certRow(page, RO_CERTS[10])).toBeVisible();
  }

  test('limited account is read only across tabs', async ({ browser }) => {
    const context = await newSessionAs(browser, LIMITED.name, LIMITED.pass);
    try {
      await checkTabs(await context.newPage(), false);
    } finally {
      await context.close();
    }
  });

  test('super admin sees all controls', async ({ page }) => {
    await checkTabs(page, true);
  });

  test('literal display across tabs', async ({ page }) => {
    await write('/adminPage/denyAllow/addOver', { name: IMG, type: 'deny', ip: '192.0.2.71' });
    await write('/adminPage/denyAllow/addOver', { name: 'e618-literal-allow', type: 'allow', ip: '"<b>"\n192.0.2.72' });
    const domain = 'e618-literal.example.com';
    await addCert({ domain, pem: '/tmp/e618-<i>x</i>.pem', key: '/tmp/e618-x.key' });
    const inert = async () => {
      expect(await page.evaluate(() => window.__x)).toBeUndefined();
      await expect(page.locator('img[src="x"]')).toHaveCount(0);
      await expect(page.locator(':is(#app, [role="dialog"]) :is(b, i)')).toHaveCount(0);
    };

    await openPage(page);
    for (const key of TAB_KEYS) {
      await openTab(page, key);
      if (key === 'deny') await expect(pane(page).getByText(IMG, { exact: true })).toBeVisible();
      if (key === 'allow') {
        await button(rowOf(pane(page), 'e618-literal-allow'), 'commonStr.edit').click();
        await expect(listDialog(page).locator('.ip-tag-text')).toHaveText(['"<b>"', '192.0.2.72']);
        await inert();
        await button(listDialog(page), 'commonStr.close').last().click();
        await expect(listDialog(page)).toHaveCount(0);
      }
      if (key === 'cert') {
        await searchCert(page, domain);
        await expect(certRow(page, domain).getByText('pem: /tmp/e618-<i>x</i>.pem', { exact: true })).toBeVisible();
      }
      await inert();
    }

    await openTab(page, 'deny');
    await button(pane(page), 'commonStr.add').click();
    const dialog = listDialog(page);
    await dialog.locator('#da-name').fill('e618-literal-conflict');
    await dialog.locator('.ip-tag-input').fill('"<b>"');
    await dialog.locator('.ip-tag-input').press('Enter');
    await expect(dialog.locator('.ip-tag-text')).toHaveText(['"<b>"']);
    await button(dialog, 'commonStr.submit').click();
    await confirmOk(page).click(); // 不是合法 IP，先問一次要不要照送
    await expect(toast(page, texts['denyAllowStr.typeConflict'].replace('{ips}', '"<b>"'))).toBeVisible();
    await expect(dialog).toBeVisible();
    await inert();
  });

  test('tabs stay after operations', async ({ page }) => {
    await setRule('0', 'JP'); // 先設成不含 TW 的已知狀態
    let loads = 0;
    page.on('load', () => { loads++; });
    const stays = async (key) => {
      await expect(page).toHaveURL(new RegExp(`/adminPage/protectionCert#${key}$`));
      await expect(tabs(page).nth(TAB_KEYS.indexOf(key))).toHaveAttribute('aria-selected', 'true');
      expect(loads).toBe(1);
    };

    await openPage(page, '#deny');
    await button(pane(page), 'commonStr.add').click();
    const dialog = listDialog(page);
    await dialog.locator('#da-name').fill('e618-stay-deny');
    await dialog.locator('.ip-tag-input').fill('192.0.2.91');
    await dialog.locator('.ip-tag-input').press('Enter');
    await button(dialog, 'commonStr.submit').click();
    await expect(dialog).toHaveCount(0);
    await expect(rowOf(pane(page), 'e618-stay-deny')).toBeVisible();
    await stays('deny');

    await openTab(page, 'geo');
    await pane(page).locator('#geo-search').fill('TW');
    const taiwan = pane(page).getByRole('checkbox', { name: /^TW / });
    await expect(taiwan).not.toBeChecked();
    await taiwan.check();
    await pane(page).getByRole('radio', { name: texts['geoStr.deny'], exact: true }).check();
    await button(pane(page), 'commonStr.submit').click();
    await expect(toast(page, texts['geoStr.saved'])).toBeVisible();
    expect(await geoDetail()).toMatchObject({ mode: 1, countries: 'JP,TW' });
    await stays('geo');

    await setProfile('manual');
    const before = (await read('/adminPage/asn/intents')).length;
    await openTab(page, 'asn');
    const intents = pane(page).locator('.asn-intents');
    await expect(tableRows(intents)).toHaveCount(before);
    await button(intents, 'asnStr.addIntent').click();
    const asnDialog = page.getByRole('dialog').filter({ hasText: texts['asnStr.addIntent'] });
    await asnDialog.getByRole('textbox').fill('64618');
    await asnDialog.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(asnDialog).toHaveCount(0);
    await expect(tableRows(intents)).toHaveCount(before + 1);
    await expect(intentRow(page, '64618')).toHaveCount(1);
    await stays('asn');

    const [first, second] = ['e618-stay-a.example.com', 'e618-stay-b.example.com'];
    for (const domain of [first, second]) await addCert({ domain });
    await openTab(page, 'cert');
    await expect(certRow(page, second)).toBeVisible();
    await button(certRow(page, first), 'commonStr.del').click();
    await confirmOk(page).click();
    await expect(certRow(page, first)).toHaveCount(0);
    await expect(certRow(page, second)).toBeVisible();
    await stays('cert');
    await searchCert(page, 'e618-stay-b');
    await expect(tableRows(pane(page))).toHaveCount(1);
    await expect(certRow(page, second)).toBeVisible();
    await stays('cert');
  });

  test('checkboxes and switches have accessible names', async ({ page }) => {
    await write('/adminPage/asn/addOver', { asn: '64682', orgName: 'e618-a11y-rule', enable: 'true' });
    await setProfile('manual');
    await fakeCatalog(page);
    /** 範圍內的勾選框、開關、按鈕都有名稱；各角色至少要有 min 個，免得在空畫面上通過 */
    const named = async (scope, min) => {
      for (const role of ['checkbox', 'switch', 'button']) {
        const found = await scope.getByRole(role).all();
        expect(found.length, role).toBeGreaterThanOrEqual(min[role] ?? 0);
        for (const one of found) await expect(one).toHaveAccessibleName(/\S/);
      }
    };
    const closeDialog = async (dialog) => {
      await button(dialog, 'commonStr.close').last().click();
      await expect(dialog).toHaveCount(0);
    };

    await openPage(page);
    await openTab(page, 'geoip');
    await expect(tableRows(pane(page))).toHaveCount(4);
    await named(pane(page), { button: 5 });

    for (const key of ['deny', 'allow']) {
      await openTab(page, key);
      await expect(rowOf(pane(page), `e618-ro-${key}`)).toBeVisible();
      await named(pane(page), { checkbox: 2, button: 4 });
      await button(pane(page), 'commonStr.add').click();
      await listDialog(page).locator('.ip-tag-input').fill('192.0.2.91');
      await listDialog(page).locator('.ip-tag-input').press('Enter');
      await expect(listDialog(page).locator('.ip-tag-text')).toHaveCount(1);
      await named(listDialog(page), { button: 5 }); // 右上角關閉、批量匯入、標籤 ×、提交、關閉
      await closeDialog(listDialog(page));
    }

    await openTab(page, 'geo');
    await pane(page).getByText(texts['geoStr.asia'], { exact: true }).click();
    await expect(pane(page).getByRole('checkbox')).toHaveCount(51);
    await named(pane(page), { checkbox: 51, button: 8 });

    await openTab(page, 'asn');
    await expect(tableRows(pane(page).locator('.asn-catalog'))).toHaveCount(10);
    await expect(intentRow(page, '64683')).toHaveCount(1);
    const rules = pane(page).locator('.asn-legacy');
    await rules.getByText(texts['asnStr.legacyTitle'], { exact: true }).click();
    const rule = rowOf(rules, 'e618-a11y-rule');
    await expect(rule).toBeVisible();
    await named(pane(page), { checkbox: 2, switch: 1, button: 15 });
    await button(rules, 'commonStr.add').click();
    await named(ruleDialog(page), { button: 3 });
    await closeDialog(ruleDialog(page));
    await button(rule, 'commonStr.edit').click();
    await expect(ruleDialog(page).locator('#asn-rule-asn')).toHaveValue('64682');
    await named(ruleDialog(page), { button: 3 });
    await closeDialog(ruleDialog(page));

    await openTab(page, 'cert');
    await searchCert(page, 'e618-ro-');
    await expect(tableRows(pane(page))).toHaveCount(10);
    await named(pane(page), { checkbox: 11, switch: 10, button: 43 });
    await button(pane(page), 'certStr.add').click();
    await named(certDialog(page), { button: 3 });
    await closeDialog(certDialog(page));
    await button(certRow(page, RO_CERTS[0]), 'commonStr.edit').click();
    await expect(certDialog(page).locator('#cert-domain')).toHaveValue(RO_CERTS[0]);
    await named(certDialog(page), { button: 3 });
    await closeDialog(certDialog(page));

    // 續簽、解析記錄、下載只出現在 type=2 且有路徑的那一列
    await searchCert(page, DNS_CERT);
    const dns = certRow(page, DNS_CERT);
    await expect(dns).toHaveCount(1);
    for (const key of ['certStr.renew', 'certStr.hostRecords', 'certStr.download']) {
      await expect(button(dns, key), key).toBeVisible();
    }
    await named(dns, { checkbox: 1, switch: 1, button: 6 });
  });
});
