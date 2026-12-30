const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const { PROJECT_ROOT, JAR_PATH, TEST_DATA_DIR, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, csrfPost, syncWafEvents, pageRecords } = require('./helpers');
const { startFakeLapi: startSharedFakeLapi } = require('./fixtures/fake-lapi');

// 「CrowdSec 防護 → WAF 規則」分頁（E-395，Vue）：
//   1) 共用測試 server（18080）沒有 crowdsec 容器：規則目錄直接寫進 <home>/crowdsec-waf/catalog/，
//      套用結果由測試寫 result.json，模擬 crowdsec 容器內的監看程式
//   2) 本檔另起一個 server（18084），CROWDSEC_LAPI_URL 指向本檔的假 LAPI（回一筆命中 CRS 942100 的 WAF alert）→
//      WAF 事件分頁的「誤判？調整規則」跳到 WAF 規則分頁的那條規則

const CDN = /esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/;
const LOG_ONLY = /只記錄|仅记录|Log only/;
// 類別的白話名稱（簡／繁／英，取自三份 messages*.properties）：共用 server 的語系不固定
const SQLI_NAME = /^(篡改数据库查询|竄改資料庫查詢|Tampering with database queries)$/;
const XSS_NAME = /^(在浏览器执行脚本|在瀏覽器執行指令碼|Running scripts in a browser)$/;
const EMPTY_HITS = /近 7 天没有命中的规则，可开启“显示全部规则”。|近 7 天沒有命中的規則，可開啟「顯示全部規則」。|No rules were hit in the last 7 days\. Turn on "Show all rules" to see them\./;
const WAF_DIR = path.join(TEST_DATA_DIR, 'crowdsec-waf');
const CATALOG = path.join(WAF_DIR, 'catalog');

function writeCatalog(dir = CATALOG) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'vpatch.json'), JSON.stringify([
    { name: 'crowdsecurity/vpatch-CVE-2017-9841', description: 'PHPUnit RCE', label: 'PHPUnit - RCE', cves: ['CVE-2017-9841'] },
    { name: 'crowdsecurity/vpatch-env-access', description: 'env', label: 'Generic .env access', cves: [] },
  ]));
  fs.writeFileSync(path.join(dir, 'crs.tsv'), '942100\t1\tSQL Injection Attack Detected via libinjection\n941100\t1\tXSS Attack Detected via libinjection\n');
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ generatedAt: '2026-10-24T00:00:00Z', crowdsec: 'v1.8.1' }));
}

// 模擬監看程式：讀 nginxWebUI 寫的套用編號，回報結果；成功時像監看程式一樣把生效的設定存成 last-good.yaml
function writeResult(status, message) {
  const id = fs.readFileSync(path.join(WAF_DIR, 'request'), 'utf8').trim();
  if (status === 'ok') {
    fs.copyFileSync(path.join(WAF_DIR, 'custom.yaml'), path.join(WAF_DIR, 'last-good.yaml'));
  }
  fs.writeFileSync(path.join(WAF_DIR, 'result.json'), JSON.stringify({ id, status, message, at: '2026-10-24T01:00:00Z' }));
  return id;
}

async function pickOption(page, name) {
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: name }).click();
}

// 用類別名稱找類別列；展開後的規則列也有英文原文與類別名稱，不能用整列文字找
function crsCategoryRow(page, name) {
  return page.locator('.waf-section[data-source="crs"] .ant-table-row')
    .filter({ has: page.locator('.waf-cat-name', { hasText: name }) });
}

// ---------- 白話名稱與英文原文（E-949）：list API 回固定資料 ----------

const PHPUNIT = 'crowdsecurity/vpatch-CVE-2017-9841';
const ENV_ACCESS = 'crowdsecurity/vpatch-env-access';
const NO_ORIGINAL = 'crowdsecurity/vpatch-no-original';

// 格式同 CrowdSecWafController.rules()；ENV_ACCESS 近 7 天沒有命中，切到顯示全部才會列出
function plainRulesList() {
  const row = (key, source, action, hits, extra) => ({ key, source, hits, action, excludedServerIds: [], ...extra });
  return {
    available: true,
    last: { state: 'none' },
    generatedAt: '2026-10-24T00:00:00Z',
    crowdsec: 'v1.8.1',
    rules: [
      row(PHPUNIT, 'vpatch', 'block', 2, { category: 'vpatch:PHPUnit', label: 'PHPUnit - RCE', description: 'PHPUnit RCE', cves: ['CVE-2017-9841'] }),
      row(ENV_ACCESS, 'vpatch', 'block', 0, { category: 'vpatch:_other', label: 'Generic .env access', description: 'env', cves: [] }),
      row(NO_ORIGINAL, 'vpatch', 'block', 1, { category: 'vpatch:_other', label: '', description: '', cves: [] }),
      row('942100', 'crs', 'count', 3, { category: 'crs-sqli', label: 'SQL Injection Attack Detected via libinjection', description: '', cves: [] }),
    ],
    categories: [
      row('vpatch:PHPUnit', 'vpatch', 'block', 2, { ruleCount: 1 }),
      row('vpatch:_other', 'vpatch', 'block', 1, { ruleCount: 2 }),
      row('crs-sqli', 'crs', 'count', 3, { ruleCount: 1 }),
    ],
    skippedNames: {},
    inSync: true,
  };
}

const fulfillRules = (route) => route.fulfill({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ success: true, status: '200', obj: plainRulesList() }),
});

/** 以繁中介面、由 handler 回應 list API 執行 run；語系是共用 server 的設定，成功或失敗都還原 */
async function withPlainRules(page, handler, run) {
  const currentLang = async () => (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
  const setLang = async (lang) => {
    expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
    expect(await currentLang()).toBe(lang);
  };
  const original = await currentLang();
  try {
    await setLang('zh_TW');
    await page.route('**/adminPage/crowdsecGuard/wafRules/list', handler);
    await run();
  } finally {
    await setLang(original);
  }
}

const section = (page, source) => page.locator(`.waf-section[data-source="${source}"]`);
const categoryRow = (page, source, key) => section(page, source).locator(`tr.ant-table-row[data-row-key="${key}"]`);
const ruleRow = (page, key) => page.locator(`.waf-rule-table tr.ant-table-row[data-row-key="${key}"]`);
async function expandCategory(page, source, key) {
  const icon = categoryRow(page, source, key).locator('.ant-table-row-expand-icon');
  // 先確認類別列在，不在時 5 秒內就失敗；直接點會等到整支測試逾時，語系來不及還原
  await expect(icon, `類別 ${key} 的展開鈕`).toBeVisible();
  await icon.click();
}

/** 開啟分頁並停在請求失敗的畫面（list API 第一次回 500，之後回固定資料），回傳重試鈕 */
async function withFailedRules(page, run) {
  let calls = 0;
  const handler = async (route) => {
    calls += 1;
    await (calls > 1 ? fulfillRules(route) : route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  };
  await withPlainRules(page, handler, async () => {
    await page.goto('/adminPage/crowdsecGuard#rules');
    const retry = page.locator('.waf-error button.waf-retry');
    await expect(retry, '請求失敗的重試鈕').toBeVisible();
    await run(retry);
  });
}

/** 重試成功：錯誤區消失、規則列出、讀屏宣布，焦點在分頁本身 */
async function expectRecovered(page) {
  await expect(page.locator('.waf-error'), '重試後錯誤區消失').toHaveCount(0);
  await expect(categoryRow(page, 'crs', 'crs-sqli'), '重試後 CRS 區的類別列').toBeVisible();
  await expect(page.locator('.waf-live'), '重試成功的讀屏宣布').toHaveText('WAF 規則已載入');
  await expect(page.locator('.waf-rules'), '重試後焦點在分頁本身').toBeFocused();
}

/** 外框真的畫在畫面上：分頁上緣同一小條，有外框和拿掉外框的截圖必須不同（被外層 overflow 裁掉時會相同） */
async function expectRingPainted(page, root) {
  const shoot = async () => {
    const box = await root.boundingBox();
    // 左右各內縮 20px，只看上緣，不會拍到左右兩邊的外框
    const clip = { x: Math.ceil(box.x) + 20, y: Math.floor(box.y) - 4, width: Math.floor(box.width) - 40, height: 6 };
    return (await page.screenshot({ clip, animations: 'disabled' })).toString('base64');
  };
  // 連續兩張相同才算版面穩定
  let ring = await shoot();
  await expect.poll(async () => {
    const previous = ring;
    ring = await shoot();
    return ring === previous;
  }, { message: '截圖前版面要先穩定' }).toBe(true);

  await root.evaluate((el) => { el.style.outline = 'none'; });
  const plain = await shoot();
  await root.evaluate((el) => { el.style.outline = ''; });
  expect(await shoot(), '還原外框後畫面和原本相同，差異只來自外框').toBe(ring);
  expect(plain === ring, '分頁上緣拿掉外框後畫面沒有變化，外框沒有畫出來').toBe(false);
}

// 操作日誌列表只有按鈕，內容要逐筆讀 detail
async function operateLogHas(page, text) {
  for (const { id } of await pageRecords(page, '/adminPage/operateLog')) {
    const detail = await (await csrfPost(page, `/adminPage/operateLog/detail`, { form: { id } })).text();
    if (detail.includes(text)) {
      return true;
    }
  }
  return false;
}

test.describe.serial('WAF 規則分頁（共用 server，規則目錄與結果以檔案模擬）', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test.afterAll(async ({ browser }) => {
    // 把這組測試存的設定還原成預設，再清掉模擬的共用目錄
    const context = await browser.newContext({ baseURL: 'http://localhost:18080' });
    try {
      const page = await context.newPage();
      await login(page);
      writeCatalog();
      await csrfPost(page, '/adminPage/crowdsecGuard/wafRules/apply', {
        form: {
          changes: JSON.stringify([
            { scope: 'category', ruleKey: 'crs-sqli', action: 'count', excludedServerIds: '' },
            { scope: 'category', ruleKey: 'crs-xss', action: 'count', excludedServerIds: '' },
            { scope: 'rule', ruleKey: '942100', action: 'inherit', excludedServerIds: '' },
          ]),
        },
      });
    } finally {
      await context.close();
      fs.rmSync(WAF_DIR, { recursive: true, force: true });
    }
  });

  test('沒有規則目錄時顯示 CrowdSec 未提供規則清單', async ({ page }) => {
    fs.rmSync(WAF_DIR, { recursive: true, force: true });
    await page.goto('/adminPage/crowdsecGuard#rules');
    await expect(page.locator('.waf-no-catalog')).toBeVisible();
    const res = await csrfPost(page, '/adminPage/crowdsecGuard/wafRules/apply', { form: { changes: '[]' } });
    expect((await res.json()).success).toBe(false);
  });

  test('預設只列有命中的規則；顯示全部與搜尋 CVE；沒有 CDN；動作都是 button', async ({ page }) => {
    writeCatalog();
    const cdn = [];
    page.on('request', (r) => { if (CDN.test(r.url())) cdn.push(r.url()); });
    await page.goto('/adminPage/crowdsecGuard#rules');
    await expect(page.locator('.waf-only-hits')).toBeVisible();
    await expect(page.locator('.waf-section[data-source="crs"] .ant-table-row')).toHaveCount(0);
    // 近 7 天零命中：兩區都是「只列命中」的空表格，切到顯示全部才出現規則
    await expect(page.locator('.waf-section[data-source="vpatch"] .ant-table-row')).toHaveCount(0);
    await expect(section(page, 'crs')).toContainText(EMPTY_HITS);
    await expect(section(page, 'vpatch')).toContainText(EMPTY_HITS);
    await page.locator('.waf-show-all-switch').click();
    await expect(page.locator('.waf-section[data-source="crs"] .ant-table-row')).toHaveCount(2);
    await expect(page.locator('.waf-section[data-source="vpatch"] .ant-table-row')).toHaveCount(2);
    await expandCategory(page, 'crs', 'crs-sqli');
    await expect(ruleRow(page, '942100')).toBeVisible();
    await page.locator('.waf-search input').fill('CVE-2017-9841');
    await expect(page.locator('.waf-section[data-source="vpatch"] .ant-table-row')).toHaveCount(1);
    await expect(page.locator('.waf-section[data-source="crs"] .ant-table-row')).toHaveCount(0);
    expect(await page.locator('.waf-rules a[href^="javascript:"]').count()).toBe(0);
    await expect(page.locator('.waf-apply')).toHaveAttribute('type', 'button');
    expect(cdn).toEqual([]);
  });

  test('工具列和下一行說明不重疊', async ({ page }) => {
    writeCatalog();
    await page.goto('/adminPage/crowdsecGuard#rules');
    await expect(page.locator('.waf-catalog')).toBeVisible();
    const box = await page.evaluate(() => ({
      barBottom: document.querySelector('.waf-bar').getBoundingClientRect().bottom,
      catalogTop: document.querySelector('.waf-catalog').getBoundingClientRect().top,
    }));
    expect(box.barBottom).toBeLessThanOrEqual(box.catalogTop);
  });

  test('調整分類與單條、排除站台，套用後寫出設定與操作日誌，重新整理仍保留', async ({ page }) => {
    writeCatalog();
    const serverJson = JSON.stringify({ proxyType: 0, serverName: 'waf-e2e.test', listen: '18991', enable: true, def: 0 });
    await csrfPost(page, '/adminPage/server/addOver', { form: { serverJson, serverParamJson: '[]', locationJson: '[]' } });
    const servers = (await (await page.request.get('/adminPage/crowdsecGuard/servers')).json()).obj;
    const site = servers.find((s) => s.name === 'waf-e2e.test');
    expect(site, 'waf-e2e.test 站台建立失敗').toBeTruthy();
    try {
      await page.goto('/adminPage/crowdsecGuard#rules=942100');
      const sqli = crsCategoryRow(page, SQLI_NAME);
      await sqli.locator('.waf-cat-action').click();
      await pickOption(page, LOG_ONLY);
      const rule = page.locator('.waf-rule-table .ant-table-row').filter({ hasText: '942100' });
      await rule.locator('.waf-rule-exclude').click();
      await pickOption(page, 'waf-e2e.test');
      await page.keyboard.press('Escape');
      await expect(page.locator('.waf-changes')).toContainText('2');
      await page.locator('.waf-apply').click();
      await expect(page.locator('.waf-status')).toContainText(/等待|waiting/);
      const custom = fs.readFileSync(path.join(WAF_DIR, 'custom.yaml'), 'utf8');
      expect(custom).toContain('.id in [942100]');
      expect(custom).toContain('lower(split(req.Host, ":")[0]) in ["waf-e2e.test"]');
      expect(custom).toContain('RemoveOutBandRuleByID(942100)');
      writeResult('ok', '');
      await expect(page.locator('.waf-status')).toContainText(/套用成功|应用成功|Applied/, { timeout: 10000 });
      await page.reload();
      const sqli2 = crsCategoryRow(page, SQLI_NAME);
      await expect(sqli2.locator('.waf-cat-action')).toContainText(LOG_ONLY);
      await expect(page.locator('.waf-not-applied')).toHaveCount(0);
      expect(await operateLogHas(page, '[CrowdSec WAF] apply')).toBe(true);
    } finally {
      await csrfPost(page, '/adminPage/server/del', { form: { id: site.id } });
    }
  });

  test('套用失敗時顯示 CrowdSec 回報的原因', async ({ page }) => {
    writeCatalog();
    await page.goto('/adminPage/crowdsecGuard#rules');
    await page.locator('.waf-show-all-switch').click();
    const xss = crsCategoryRow(page, XSS_NAME);
    await xss.locator('.waf-cat-action').click();
    await pickOption(page, /停用|Disabled/);
    await page.locator('.waf-apply').click();
    // 上一支測試的成功結果在載入時就會顯示；等到「已送出」才代表這次的 request 檔已寫好
    await expect(page.locator('.waf-status')).toContainText(/等待|waiting/);
    writeResult('failed', 'yaml: line 3: did not find expected node content');
    await expect(page.locator('.waf-status')).toContainText('did not find expected node content', { timeout: 10000 });
  });

  test('站台網域改過後顯示尚未套用，沒有變更也能重新套用', async ({ page }) => {
    writeCatalog();
    const serverJson = (extra) => JSON.stringify({ proxyType: 0, serverName: 'waf-sync.test', listen: '18992', enable: true, def: 0, ...extra });
    await csrfPost(page, '/adminPage/server/addOver', { form: { serverJson: serverJson({}), serverParamJson: '[]', locationJson: '[]' } });
    const servers = (await (await page.request.get('/adminPage/crowdsecGuard/servers')).json()).obj;
    const site = servers.find((s) => s.name === 'waf-sync.test');
    expect(site, 'waf-sync.test 站台建立失敗').toBeTruthy();
    try {
      // 排除這個站台的 942100，並模擬監看程式套用成功（custom.yaml 同時存成 last-good.yaml）
      const res = await csrfPost(page, '/adminPage/crowdsecGuard/wafRules/apply', {
        form: { changes: JSON.stringify([{ scope: 'rule', ruleKey: '942100', action: 'inherit', excludedServerIds: site.id }]) },
      });
      expect((await res.json()).success).toBe(true);
      writeResult('ok', '');
      await page.goto('/adminPage/crowdsecGuard#rules');
      await expect(page.locator('.waf-apply')).toBeVisible();
      await expect(page.locator('.waf-not-applied')).toHaveCount(0);

      // 改掉被排除站台的 server_name：資料庫設定產生的設定和生效的不同了
      await csrfPost(page, '/adminPage/server/addOver', {
        form: { serverJson: serverJson({ id: site.id, serverName: 'waf-sync-renamed.test' }), serverParamJson: '[]', locationJson: '[]' },
      });
      await page.reload();
      await expect(page.locator('.waf-not-applied')).toBeVisible();
      // 尚未套用時不顯示上一次的「套用成功」，兩則訊息互相矛盾
      await expect(page.locator('.waf-status')).toHaveCount(0);

      // 不改任何規則直接套用：寫出新的套用編號，設定檔帶新的網域
      const before = fs.readFileSync(path.join(WAF_DIR, 'request'), 'utf8').trim();
      await page.locator('.waf-apply').click();
      await expect(page.locator('.waf-status')).toContainText(/等待|waiting/);
      expect(fs.readFileSync(path.join(WAF_DIR, 'request'), 'utf8').trim()).not.toBe(before);
      expect(fs.readFileSync(path.join(WAF_DIR, 'custom.yaml'), 'utf8')).toContain('"waf-sync-renamed.test"');
      writeResult('ok', '');
      await expect(page.locator('.waf-status')).toContainText(/套用成功|应用成功|Applied/, { timeout: 10000 });
      await expect(page.locator('.waf-not-applied')).toHaveCount(0);
    } finally {
      await csrfPost(page, '/adminPage/server/del', { form: { id: site.id } });
    }
  });

  test('分類列排除的站台有無法比對的網域時顯示提示（E-419）', async ({ page }) => {
    writeCatalog();
    const serverJson = JSON.stringify({ proxyType: 0, serverName: 'waf-skip.test ~^waf\\d+\\.test$', listen: '18993', enable: true, def: 0 });
    await csrfPost(page, '/adminPage/server/addOver', { form: { serverJson, serverParamJson: '[]', locationJson: '[]' } });
    const servers = (await (await page.request.get('/adminPage/crowdsecGuard/servers')).json()).obj;
    const site = servers.find((s) => String(s.name).startsWith('waf-skip.test'));
    expect(site, 'waf-skip.test 站台建立失敗').toBeTruthy();
    try {
      await page.goto('/adminPage/crowdsecGuard#rules');
      await page.locator('.waf-show-all-switch').click();
      const sqli = crsCategoryRow(page, SQLI_NAME);
      await expect(sqli.locator('.waf-skipped')).toHaveCount(0);
      await sqli.locator('.waf-cat-exclude').click();
      await pickOption(page, 'waf-skip.test');
      await page.keyboard.press('Escape');
      await expect(sqli.locator('.waf-skipped')).toBeVisible();
      await expect(sqli.locator('.waf-skipped')).toContainText('~^waf');
    } finally {
      await csrfPost(page, '/adminPage/server/del', { form: { id: site.id } });
    }
  });

  test('後端拒絕不合法的設定', async ({ page }) => {
    writeCatalog();
    const res = await csrfPost(page, '/adminPage/crowdsecGuard/wafRules/apply', {
      form: { changes: JSON.stringify([{ scope: 'rule', ruleKey: '942100', action: 'block', excludedServerIds: '' }]) },
    });
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.msg).toContain('942100');
  });

  test('shows plain category and rule text', async ({ page }) => {
    await withPlainRules(page, fulfillRules, async () => {
      await page.goto('/adminPage/crowdsecGuard#rules');

      // 類別白話名稱與解釋
      const sqli = categoryRow(page, 'crs', 'crs-sqli');
      const phpunit = categoryRow(page, 'vpatch', 'vpatch:PHPUnit');
      const other = categoryRow(page, 'vpatch', 'vpatch:_other');
      await expect(sqli).toBeVisible();
      await expect(sqli.locator('.waf-cat-name'), 'CRS 類別白話名稱').toHaveText('竄改資料庫查詢');
      await expect(sqli.locator('.waf-cat-help'), 'CRS 類別解釋').toHaveText('辨識可能改變網站讀寫資料庫內容的輸入');
      await expect(phpunit.locator('.waf-cat-name'), 'vpatch 類別保留產品名').toHaveText('PHPUnit');
      await expect(phpunit.locator('.waf-cat-help'), 'vpatch 類別解釋').toHaveText('辨識可能利用特定軟體已知缺陷的請求');
      await expect(other.locator('.waf-cat-name'), '沒有產品的 vpatch 類別').toHaveText('其他');
      await expect(other.locator('.waf-cat-help'), '沒有產品的 vpatch 類別解釋').toHaveText('辨識可能利用特定軟體已知缺陷的請求');

      // 規則白話名稱與一句說明
      await page.locator('.waf-show-all-switch').click();
      await expandCategory(page, 'crs', 'crs-sqli');
      await expandCategory(page, 'vpatch', 'vpatch:PHPUnit');
      await expandCategory(page, 'vpatch', 'vpatch:_other');
      const expected = [
        { key: '942100', title: '竄改資料庫查詢・CRS 942100', text: '這條規則會比對類似資料庫指令的輸入', cves: [] },
        { key: PHPUNIT, title: 'PHPUnit 的已知漏洞', text: '辨識可能利用 PHPUnit 漏洞 CVE-2017-9841 的請求', cves: ['CVE-2017-9841'] },
        { key: ENV_ACCESS, title: '已知漏洞', text: '辨識可能利用特定軟體已知缺陷的請求', cves: [] },
      ];
      for (const { key, title, text, cves } of expected) {
        const rule = ruleRow(page, key);
        await expect(rule.locator('.waf-rule-key'), `${key} 的規則編號`).toHaveText(key);
        await expect(rule.locator('.waf-rule-title'), `${key} 的白話名稱`).toHaveText(title);
        await expect(rule.locator('.waf-rule-text'), `${key} 的一句說明`).toHaveText(text);
        await expect(rule.locator('.waf-cve'), `${key} 的 CVE 標籤`).toHaveText(cves);
      }

      // 類別列與規則列都已顯示（上面逐一驗過），整個 CRS 區都沒有舊術語
      await expect(section(page, 'crs'), 'CRS 區不再顯示舊術語').not.toContainText('SQL 注入');
    });
  });

  test('shows the original English on demand', async ({ page }) => {
    await withPlainRules(page, fulfillRules, async () => {
      await page.goto('/adminPage/crowdsecGuard#rules');
      await expandCategory(page, 'crs', 'crs-sqli');
      await expandCategory(page, 'vpatch', 'vpatch:PHPUnit');
      await expandCategory(page, 'vpatch', 'vpatch:_other');

      // 展開前看不到原文，展開後回傳展開區
      const open = async (key) => {
        await expect(ruleRow(page, key)).toBeVisible();
        const original = ruleRow(page, key).locator('details.waf-rule-original');
        const summary = original.locator('summary');
        await expect(summary, `${key} 的展開鈕文字`).toHaveText('查看英文原文');
        await expect(summary, `${key} 的展開鈕讀屏名稱`).toHaveAttribute('aria-label', `查看 ${key} 的英文原文`);
        await expect(original.locator('dl, p'), `${key} 展開前不顯示原文`).toBeHidden();
        await summary.click();
        await expect(original.locator('dl, p'), `${key} 展開後顯示原文區`).toBeVisible();
        return original;
      };

      const sqli = await open('942100');
      await expect(sqli.locator('dt'), '942100 只有原文名稱，沒有原文說明').toHaveText(['原文名稱']);
      await expect(sqli.locator('dd'), '942100 的原文名稱').toHaveText(['SQL Injection Attack Detected via libinjection']);

      const phpunit = await open(PHPUNIT);
      await expect(phpunit.locator('dt'), 'PHPUnit 的原文欄位').toHaveText(['原文名稱', '原文說明']);
      await expect(phpunit.locator('dd'), 'PHPUnit 的原文內容').toHaveText(['PHPUnit - RCE', 'PHPUnit RCE']);

      // label 與 description 都空
      const none = await open(NO_ORIGINAL);
      await expect(none.locator('p'), '沒有原文時的說明').toHaveText('沒有可顯示的英文原文');
      await expect(none.locator('dt'), '沒有原文時不列欄位').toHaveCount(0);
    });
  });

  test('retries after the rules request fails', async ({ page }) => {
    let calls = 0;
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    // 第一次停在載入中，放行後回 500；之後回固定資料
    const handler = async (route) => {
      calls += 1;
      if (calls > 1) {
        await fulfillRules(route);
        return;
      }
      await held;
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
    };
    await withPlainRules(page, handler, async () => {
      const error = page.locator('.waf-error');
      const live = page.locator('.waf-live');
      try {
        await page.goto('/adminPage/crowdsecGuard#rules');
        await expect(page.locator('.waf-loading'), '載入中的文字').toHaveText('正在載入 WAF 規則…');
      } finally {
        release();
      }

      await expect(error, '請求失敗的訊息').toContainText('無法載入 WAF 規則');
      await expect(page.locator('.waf-loading')).toHaveCount(0);
      await expect(page.locator('.waf-section')).toHaveCount(0);
      await expect(live).toHaveAttribute('aria-live', 'polite');
      await expect(live, '重試前不宣布').toHaveText('');
      expect(calls).toBe(1);

      // ant 會在兩個中文字的按鈕中間加空白
      const retry = error.locator('button.waf-retry');
      await expect(retry, '重試鈕').toHaveText(/^重\s?試$/);
      await retry.click();

      await expandCategory(page, 'crs', 'crs-sqli');
      await expandCategory(page, 'vpatch', 'vpatch:PHPUnit');
      await expect(ruleRow(page, '942100'), '重試後 CRS 區的規則').toBeVisible();
      await expect(ruleRow(page, PHPUNIT), '重試後 vpatch 區的規則').toBeVisible();
      await expect(live, '重試成功的讀屏宣布').toHaveText('WAF 規則已載入');
      await expect(error).toHaveCount(0);
      expect(calls).toBe(2);

      // 不是「只列命中」模式時，各區空表格的文字
      await page.locator('.waf-search input').fill('no-such-rule');
      for (const source of ['crs', 'vpatch']) {
        await expect(section(page, source), `${source} 區的空表格`).toContainText('目前沒有符合顯示條件的規則');
      }
    });
  });

  for (const key of ['Enter', 'Space']) {
    test(`keeps a visible focus ring in the tab after retrying with ${key}`, async ({ page }) => {
      await withFailedRules(page, async (retry) => {
        // 用 Tab 移到重試鈕，瀏覽器才會當成鍵盤操作
        await retry.focus();
        await page.keyboard.press('Shift+Tab');
        await expect(retry, 'Shift+Tab 後離開重試鈕').not.toBeFocused();
        await page.keyboard.press('Tab');
        await expect(retry, 'Tab 回到重試鈕').toBeFocused();
        await page.keyboard.press(key);

        await expectRecovered(page);
        const root = page.locator('.waf-rules');
        await expect(root, '鍵盤重試後要有焦點外框').not.toHaveCSS('outline-style', 'none');
        expect(await root.evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth)), '焦點外框的寬度').toBeGreaterThan(0);
        await expectRingPainted(page, root);
      });
    });
  }

  test('hides the focus ring when retrying with the mouse', async ({ page }) => {
    await withFailedRules(page, async (retry) => {
      await retry.click();

      await expectRecovered(page);
      await expect(page.locator('.waf-rules'), '滑鼠重試後不顯示焦點外框').toHaveCSS('outline-style', 'none');
    });
  });
});

// ---------- 假 LAPI 的 server ----------

const ENV_PORT = 18084;
const ENV_BASE = `http://localhost:${ENV_PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下；helpers.cleanTestData() 只刪 test-data/sqlite.db
const ENV_DATA_DIR = path.join(__dirname, 'test-data', 'waf-rules').replace(/\\/g, '/');
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const IP_SQLI = '198.51.100.10';
const SQLI_URI = '/search?q=1%27%20UNION%20SELECT%20password%20FROM%20users--';

const list = (...v) => JSON.stringify(v);
const meta = (...kv) => {
  const a = [];
  for (let i = 0; i < kv.length; i += 2) {
    a.push({ key: kv[i], value: kv[i + 1] });
  }
  return a;
};

// 格式照 crowdsec v1.8.1 的 WAF alert（同 41 號）：CRS 942100 只記錄，SQL 注入
function fixtures() {
  const at = Date.now() - 2 * 60 * 1000;
  const iso = new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  return JSON.stringify([{
    id: 1,
    kind: 'waf',
    message: `WAF out-of-band match: anomaly score out-of-band: sql_injection: 10, anomaly: 10,  from ${IP_SQLI} (127.0.0.1)`,
    created_at: iso,
    start_at: iso,
    stop_at: iso,
    source: { ip: IP_SQLI, value: IP_SQLI, scope: 'Ip' },
    meta: meta('method', list('GET'), 'target_uri', list(SQLI_URI), 'name', list('native_rule:942100'), 'user_agent', list('Mozilla/5.0 e395-e2e')),
    events: [{
      meta: meta('rule_name', 'native_rule:942100', 'message', 'SQL Injection Attack Detected via libinjection', 'uri', SQLI_URI, 'target_fqdn', 'shop.e2e.test'),
    }],
  }]);
}

function startFakeLapi(alerts) {
  // 缺口探測（limit=1）回空陣列；其他回固定的 alert（重複拉取由 alert id 去重）
  return startSharedFakeLapi({ alerts: (url) => (url.searchParams.get('limit') === '1' ? '[]' : alerts) });
}

function waitForReady(base, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`WAF 規則測試 server 未在 ${timeoutMs}ms 內啟動`));
      }
      const req = http.get(base, () => resolve());
      req.on('error', () => setTimeout(check, 1000));
      req.end();
    };
    setTimeout(check, 3000);
  });
}

test.describe('WAF 事件的「誤判？調整規則」（假 LAPI）', () => {
  let lapi = null;
  let proc = null;
  let context = null;
  let page = null;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    lapi = await startFakeLapi(fixtures());
    fs.rmSync(ENV_DATA_DIR, { recursive: true, force: true });
    fs.mkdirSync(ENV_DATA_DIR, { recursive: true });
    writeCatalog(path.join(ENV_DATA_DIR, 'crowdsec-waf', 'catalog'));

    // PATH 上的 java 可能是 Java 8（跑不動 Java 17 jar）；優先用 JAVA_HOME（同 helpers.js）
    const javaBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
    proc = spawn(javaBin, [
      '-jar',
      '-Dfile.encoding=UTF-8',
      JAR_PATH,
      `--server.port=${ENV_PORT}`,
      `--project.home=${ENV_DATA_DIR}/`,
      `--init.admin=${TEST_ADMIN}`,
      `--init.pass=${TEST_PASS}`,
      `--project.testCaptcha=${TEST_CAPTCHA}`,
      '--project.skipSeedFetch=true',
      '--project.skipGeoipFetch=true',
      '--project.skipAsnMetaSync=true',
      // 不終止已在執行的共用 server
      '--project.skipKillSelf=true',
    ], {
      cwd: PROJECT_ROOT,
      stdio: 'pipe',
      env: {
        ...process.env,
        CROWDSEC_LAPI_URL: `http://127.0.0.1:${lapi.address().port}`,
        CROWDSEC_MACHINE_PASSWORD: MACHINE_PASSWORD,
        CROWDSEC_BOUNCER_KEY: BOUNCER_KEY,
      },
    });
    proc.stdout.on('data', () => {});
    proc.stderr.on('data', () => {});
    await waitForReady(ENV_BASE);

    context = await browser.newContext({ baseURL: ENV_BASE });
    page = await context.newPage();
    await login(page);
    // 先同步一次，不必等排程；排程在每分鐘第 30 秒可能正佔著同步鎖，回 busy 時 syncWafEvents 會重試
    expect(await syncWafEvents(page)).toBe('ok');
  });

  test.afterAll(async () => {
    if (context) {
      await context.close();
    }
    if (proc) {
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/F', '/PID', String(proc.pid), '/T'], { stdio: 'ignore' });
        } catch (e) {
          // 已經自己結束了
        }
      } else {
        proc.kill('SIGTERM');
      }
      proc = null;
    }
    if (lapi) {
      lapi.close();
    }
    try {
      fs.rmSync(ENV_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (e) {
      console.warn(`清除 ${ENV_DATA_DIR} 失敗（不影響測試結果）：${e.message}`);
    }
  });

  test('WAF 事件按「誤判？調整規則」跳到該規則', async () => {
    await page.goto(`/adminPage/crowdsecGuard?t=${Date.now()}#waf`);
    const row = page.locator('.waf-table tbody tr.ant-table-row', { hasText: IP_SQLI });
    await expect(row).toHaveCount(1);
    await row.locator('.ant-table-row-expand-icon').click();
    await page.locator('.waf-tune').first().click();
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#rules=942100');
    await expect(page.locator('.waf-search input')).toHaveValue('942100');
    await expect(page.locator('.waf-rule-table .ant-table-row').filter({ hasText: '942100' })).toBeVisible();
  });
});
