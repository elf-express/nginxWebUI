const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const { PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, syncWafEvents } = require('./helpers');
const { startFakeLapi: startSharedFakeLapi } = require('./fixtures/fake-lapi');

// E-947 WAF 事件 API 逐筆附處理提示（hints），規則附產品與 CVE；IP 查詢的最近事件不變。
// 要經過真的同步、資料庫計數、LAPI 封鎖名單、磁碟上的規則目錄與 JSON 輸出（預設會省略值為 null 的鍵），單元測試看不到最後回應裡有哪些鍵。
// 本檔另起一個 server（18104），CROWDSEC_LAPI_URL 指向本檔的假 LAPI（回固定的 WAF alert，格式照 crowdsec v1.8.1）。

const PORT = 18104;
const BASE = `http://localhost:${PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下
const DATA_DIR = path.join(__dirname, 'test-data', 'waf-hints').replace(/\\/g, '/');
const CATALOG = path.join(DATA_DIR, 'crowdsec-waf', 'catalog');
const CATALOG_AWAY = path.join(DATA_DIR, 'catalog-away');
// 每次執行隨機產生
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const IP_REPEAT = '198.51.100.24'; // 擋下 10 次，每次隔 1 分鐘
const IP_RULES = '203.0.113.24'; // 一次請求命中 3 條規則，不在封鎖名單的網段內
const RULE_VPATCH = 'crowdsecurity/vpatch-CVE-2017-9841';
const RULE_CRS = '942100';
const RULE_UNLISTED = 'crowdsecurity/vpatch-CVE-2099-0001'; // 目錄沒有這條
const LOCAL_BAN = {
  id: 1, origin: 'cscli', type: 'ban', scope: 'Range', value: '198.51.100.0/24', duration: '4h0m0s', scenario: 'e947-e2e',
};

// ---------- 規則目錄（格式同 42） ----------

function writeCatalog() {
  fs.mkdirSync(CATALOG, { recursive: true });
  fs.writeFileSync(path.join(CATALOG, 'vpatch.json'), JSON.stringify([
    { name: RULE_VPATCH, description: 'PHPUnit RCE', label: 'PHPUnit - RCE', cves: ['CVE-2017-9841'] },
  ]));
  fs.writeFileSync(path.join(CATALOG, 'crs.tsv'), `${RULE_CRS}\t1\tSQL Injection Attack Detected via libinjection\n`);
  fs.writeFileSync(path.join(CATALOG, 'meta.json'), JSON.stringify({ generatedAt: '2026-10-24T00:00:00Z', crowdsec: 'v1.8.1' }));
}

// ---------- 假 LAPI ----------

const meta = (o) => Object.entries(o).map(([key, value]) => ({ key, value }));

// 擋下的事件；rules 是 [規則名稱, 說明]
function blockAlert(id, ip, second, uri, rules) {
  const iso = new Date(second * 1000).toISOString().replace('.000Z', 'Z');
  return {
    id, kind: 'waf', message: `WAF block: ${rules[0][0]} from ${ip} (127.0.0.1)`, created_at: iso, start_at: iso, stop_at: iso,
    source: { ip, value: ip, scope: 'Ip' },
    meta: meta({
      method: JSON.stringify(['GET']), target_uri: JSON.stringify([uri]), name: JSON.stringify(rules.map(([name]) => name)),
    }),
    events: rules.map(([name, message]) => ({ meta: meta({ rule_name: name, message, uri, target_fqdn: 'shop.e2e.test' }) })),
  };
}

function alerts() {
  const last = Math.floor(Date.now() / 1000) - 120;
  const repeated = Array.from({ length: 10 }, (_, i) => blockAlert(10 - i, IP_REPEAT, last - i * 60, '/.env',
    [['crowdsecurity/vpatch-env-access', 'Detect access to .env files']]));
  // LAPI 由新到舊回
  return [...repeated, blockAlert(11, IP_RULES, last - 3600, '/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php', [
    [RULE_VPATCH, 'PHPUnit RCE'],
    [`native_rule:${RULE_CRS}`, 'SQL Injection Attack Detected'],
    [RULE_UNLISTED, 'Rule missing from the catalog'],
  ])];
}

function waitForReady(timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`WAF 提示測試 server 未在 ${timeoutMs}ms 內啟動`));
      }
      const req = http.get(BASE, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => setTimeout(check, 1000));
    };
    setTimeout(check, 3000);
  });
}

test.describe('WAF 事件的處理提示（假 LAPI）', () => {
  let lapi = null;
  let proc = null;
  let context = null;
  let page = null;
  let localBans = []; // 本機封鎖名單，測試中切換

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    const body = alerts();
    lapi = await startSharedFakeLapi({
      // 缺口探測（limit=1）回空陣列；其他回固定的 alert（重複拉取由 alert id 去重）
      alerts: (url) => (url.searchParams.get('limit') === '1' ? [] : body),
      // 只有查本機來源時回名單；社群名單（origins=CAPI,lists）與單一 IP 的查詢照舊回 null
      decisions: (url) => ((url.searchParams.get('origins') || '').split(',').includes('cscli') ? localBans : 'null'),
    });
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    writeCatalog();

    // PATH 上的 java 可能是 Java 8（跑不動 Java 17 jar）；優先用 JAVA_HOME（同 helpers.js）
    const javaBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
    proc = spawn(javaBin, [
      '-jar',
      '-Dfile.encoding=UTF-8',
      JAR_PATH,
      `--server.port=${PORT}`,
      `--project.home=${DATA_DIR}/`,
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
    await waitForReady();

    context = await browser.newContext({ baseURL: BASE });
    page = await context.newPage();
    await login(page);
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
      } else if (proc.exitCode === null && proc.signalCode === null) {
        // 等它結束（10 秒後強制）：測試失敗後 Playwright 會換 worker 重跑 beforeAll，用同一個埠與 DATA_DIR
        const exited = new Promise((resolve) => proc.once('exit', resolve));
        const timer = setTimeout(() => proc.kill('SIGKILL'), 10000);
        proc.kill('SIGTERM');
        await exited;
        clearTimeout(timer);
      }
      proc = null;
    }
    if (lapi) {
      lapi.close();
    }
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (e) {
      console.warn(`清除 ${DATA_DIR} 失敗（不影響測試結果）：${e.message}`);
    }
  });

  async function get(url) {
    const json = await (await page.request.get(url)).json();
    expect(json.success, JSON.stringify(json)).toBe(true);
    return json.obj;
  }

  // 這個 IP 的事件，由舊到新
  async function eventsOf(ip) {
    const obj = await get(`/adminPage/crowdsecGuard/waf/events?ip=${ip}&limit=200`);
    return { ...obj, records: [...obj.records].sort((a, b) => a.eventTime - b.eventTime) };
  }

  function expectFlagsKnown(obj) {
    expect(obj).toHaveProperty('hintsKnown', true);
    expect(obj).toHaveProperty('banStatusKnown', true);
  }

  test('hints for repeated blocks and blocklisted ranges', async () => {
    const before = await eventsOf(IP_REPEAT);
    expect(before.records.map((e) => e.action)).toEqual(Array(10).fill('block'));
    before.records.forEach((e) => expect(e).toHaveProperty('hints'));
    expect(before.records[8].hints).toEqual(['noAction']);
    expect(before.records[9].hints).toEqual(['suggestBan']);
    expectFlagsKnown(before);

    localBans = [LOCAL_BAN];
    try {
      const after = await eventsOf(IP_REPEAT);
      expect(after.records.map((e) => e.id)).toEqual(before.records.map((e) => e.id));
      expect(after.records[9].hints).toEqual(['alreadyBanned']);
      expectFlagsKnown(after);
    } finally {
      localBans = [];
    }
  });

  test('vpatch rules carry product and cves', async () => {
    // 只有一筆事件；回傳 { obj, event, rule(name) }
    async function load() {
      const obj = await eventsOf(IP_RULES);
      expect(obj.records).toHaveLength(1);
      const event = obj.records[0];
      expect(event.rules.map((r) => r.ruleName).sort()).toEqual([RULE_CRS, RULE_UNLISTED, RULE_VPATCH].sort());
      return { obj, event, rule: (name) => event.rules.find((r) => r.ruleName === name) };
    }
    // 缺 product 鍵也算失敗
    function expectNoProduct(rule) {
      expect(rule).toHaveProperty('product', null);
      expect(rule).toHaveProperty('cves', []);
    }

    const listed = await load();
    expect(listed.rule(RULE_VPATCH)).toHaveProperty('product', 'PHPUnit');
    expect(listed.rule(RULE_VPATCH)).toHaveProperty('cves', ['CVE-2017-9841']);
    expectNoProduct(listed.rule(RULE_CRS));
    expectNoProduct(listed.rule(RULE_UNLISTED));
    expectFlagsKnown(listed.obj);

    // server 每次查詢都重讀目錄，不需重啟
    fs.renameSync(CATALOG, CATALOG_AWAY);
    try {
      expect(fs.existsSync(path.join(CATALOG, 'vpatch.json'))).toBe(false);
      const missing = await load();
      expect(missing.event.id).toBe(listed.event.id);
      missing.event.rules.forEach(expectNoProduct);
      expectFlagsKnown(missing.obj);
    } finally {
      fs.renameSync(CATALOG_AWAY, CATALOG);
    }
  });

  test('ip lookup events have no hints', async () => {
    const { wafEvents } = await get(`/adminPage/crowdsecGuard/ipLookup?ip=${IP_RULES}`);
    expect(wafEvents).toHaveLength(1);
    for (const event of wafEvents) {
      expect(event.rules).toHaveLength(3);
      expect(event).not.toHaveProperty('hints');
      for (const rule of event.rules) {
        expect(rule).not.toHaveProperty('product');
        expect(rule).not.toHaveProperty('cves');
      }
    }
  });
});
