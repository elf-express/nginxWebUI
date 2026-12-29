const { test, expect, request } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const {
  PROJECT_ROOT, JAR_PATH, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, fixturePass, createLimitedAdmin, apiCsrfHeaders, apiPost,
  csrfHeaders, syncWafEvents,
} = require('./helpers');
const { startFakeLapi } = require('./fixtures/fake-lapi');

// WAF 攔截量超過門檻時的 Webhook 通知（E-945）：
// 本檔另起一個 server（18110）、假 LAPI 與假收件端，走完「登入 → 存設定 → 同步 → 背景判斷 → 真的送出 HTTP」整條路。
// JUnit 自己組 service、直接呼叫，測不到：同步服務有沒有注入通知服務、三個端點的超管限制與 CSRF、真的 server 輸出有沒有寫出網址。
// 門檻與時間窗的邊界、冷卻到期、4 種失敗原因由 JUnit（WafWebhookThresholdTest 等）驗證。
//
// 背景排程每分鐘第 30 秒也會同步，隨時可能多一輪，所以：
// - 前 2 則存的設定都是關閉，第 3 則才開啟，開啟前不會有正式通知；
// - 成功後在冷卻中（時間窗 60 分鐘），多幾輪也不會再送，可以斷言固定則數；
// - 失敗不冷卻，多一輪就多一個請求，只斷言至少多 1 個。

const PORT = 18110;
const BASE = `http://localhost:${PORT}`;
// 放在已被 .gitignore 的 test-data/ 底下
const DATA_DIR = path.join(__dirname, 'test-data', 'waf-webhook').replace(/\\/g, '/');
// 每次執行隨機產生
const MACHINE_PASSWORD = crypto.randomBytes(16).toString('hex');
const BOUNCER_KEY = crypto.randomBytes(16).toString('hex');
const WEBHOOK = '/adminPage/crowdsecGuard/wafWebhook';
const URL_TOKEN = 's3cr3t-token'; // 收件端網址裡的權杖
const BODY_MARKER = 'b0dy-marker'; // 收件端回 500 時的本文
const HOOK_PATH = `/hook/${URL_TOKEN}`;
const IPS = ['203.0.113.21', '203.0.113.22', '203.0.113.23'];
const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const PAYLOAD_KEYS = ['blockedCount', 'event', 'sentAt', 'test', 'threshold', 'windowEnd', 'windowMinutes', 'windowStart'];

// ---------- 假 LAPI ----------

const meta = (o) => Object.entries(o).map(([key, value]) => ({ key, value }));

function vpatchAlert(id, ip, at) {
  const iso = new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  const rule = 'crowdsecurity/vpatch-env-access';
  const message = 'Detect access to .env files';
  return {
    id, kind: 'waf', message: `WAF block: ${rule} from ${ip} (127.0.0.1)`,
    created_at: iso, start_at: iso, stop_at: iso,
    source: { ip, value: ip, scope: 'Ip' },
    meta: meta({ msg: JSON.stringify([message]), method: '["GET"]', target_uri: '["/.env"]', name: JSON.stringify([rule]) }),
    events: [{ meta: meta({ rule_name: rule, message, uri: '/.env' }) }],
  };
}

// ---------- 假收件端 ----------

// status：接下來要回的狀態碼；requests：收到的每個請求，連同那一次回的狀態碼
async function startReceiver() {
  const state = { status: 200, requests: [], server: null, url: null };
  state.server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const { status } = state;
      state.requests.push({
        method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8'), status,
      });
      // 每次都關連線：不讓 server 重用剛好被這裡關掉的閒置連線，變成無法連線
      res.writeHead(status, { 'Content-Type': 'text/plain', Connection: 'close' });
      res.end(status === 200 ? 'ok' : BODY_MARKER);
    });
  });
  await new Promise((resolve) => state.server.listen(0, '127.0.0.1', resolve));
  state.url = `http://127.0.0.1:${state.server.address().port}${HOOK_PATH}`;
  return state;
}

// ---------- server 與登入 ----------

function waitForReady(base, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`WAF Webhook 測試 server 未在 ${timeoutMs}ms 內啟動`));
      }
      const req = http.get(base, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => setTimeout(check, 1000));
    };
    check();
  });
}

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

/** 以 API 登入本檔的 server（helpers 的 loginAs 固定連 18080），登入失敗回 null */
async function loginOn(name, pass) {
  const api = await request.newContext({ baseURL: BASE });
  await api.get('/adminPage/login/getCode');
  const res = await api.post('/adminPage/login/login', {
    form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA), authCode: b64('') },
  });
  const body = await res.json();
  if (!body.success) {
    await api.dispose();
    return null;
  }
  return api;
}

/** 刻意的靜候：確認這段時間內沒有多送 */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 2000));

test.describe.serial('WAF Webhook 通知（假 LAPI 與假收件端）', () => {
  let lapi = null;
  let receiver = null;
  let proc = null;
  let serverOutput = '';
  let root = null; // 超管的 APIRequestContext
  let limited = null; // 受限帳號的 APIRequestContext
  let context = null;
  let page = null; // 與 root 同一個 session，只給 syncWafEvents 用

  // 沒設定的欄位後端會省略，一律補成 null 再比
  async function settings() {
    const json = await (await root.get(`${WEBHOOK}/settings`)).json();
    expect(json.success, JSON.stringify(json)).toBe(true);
    const fields = ['enabled', 'url', 'windowMinutes', 'threshold', 'lastFailureAt', 'lastFailure', 'httpStatus'];
    return Object.fromEntries(fields.map((field) => [field, json.obj[field] ?? null]));
  }

  const post = async (action, form) => (await apiPost(root, `${WEBHOOK}/${action}`, { form })).json();

  async function save(form) {
    const json = await post('save', form);
    expect(json.success, JSON.stringify(json)).toBe(true);
  }

  // 每次重新解析：收件端隨時可能多一個請求
  const received = () => receiver.requests.map((r) => ({ ...r, json: JSON.parse(r.body) }));
  const formal = () => received().filter((r) => r.json.event === 'waf.threshold_exceeded');
  const accepted = () => formal().filter((r) => r.status === 200);

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    // 3 筆不同 IP 的擋下，都在 60 分鐘的時間窗內；重複拉取由 alert id 去重。缺口探測（limit=1）回空陣列
    const at = Date.now() - 2 * 60 * 1000;
    const alerts = IPS.map((ip, i) => vpatchAlert(IPS.length - i, ip, at - i * 10000));
    lapi = await startFakeLapi({ alerts: (url) => (url.searchParams.get('limit') === '1' ? '[]' : alerts) });
    receiver = await startReceiver();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    fs.mkdirSync(DATA_DIR, { recursive: true });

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
    for (const stream of [proc.stdout, proc.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (text) => { serverOutput += text; });
    }
    await waitForReady(BASE);

    root = await loginOn(TEST_ADMIN, TEST_PASS);
    expect(root, '超管登入 18110').not.toBeNull();
    context = await browser.newContext({ baseURL: BASE, storageState: await root.storageState() });
    page = await context.newPage();
    await page.goto('/adminPage/crowdsecGuard');
    expect(await csrfHeaders(page), '後台頁要有 CSRF token').toHaveProperty('X-CSRF-Token');
    // 先把 3 筆擋下存進來：之後每一則都是在「已超過門檻」的狀態下判斷
    expect(await syncWafEvents(page)).toBe('ok');
  });

  test.afterAll(async () => {
    if (context) {
      await context.close();
    }
    for (const api of [root, limited]) {
      if (api) {
        await api.dispose();
      }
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
    for (const server of [lapi, receiver && receiver.server]) {
      if (server) {
        server.close();
      }
    }
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (e) {
      console.warn(`清除 ${DATA_DIR} 失敗（不影響測試結果）：${e.message}`);
    }
  });

  test('off by default and super admins only', async () => {
    expect(await settings()).toEqual({
      enabled: false, url: null, windowMinutes: null, threshold: null, lastFailureAt: null, lastFailure: null, httpStatus: null,
    });
    // 時間窗與門檻都有效、攔截數也超過，不送只因為開關是關的
    await save({ enabled: 'false', url: receiver.url, windowMinutes: '30', threshold: '1' });
    const saved = await settings();
    expect(saved).toMatchObject({ enabled: false, url: receiver.url, windowMinutes: 30, threshold: 1 });

    const account = { name: 'e945limited', pass: fixturePass('E945-Limited') };
    await createLimitedAdmin(root, account);
    // 先確認帳號與 CSRF 都正常，下面的 401 才是權限擋的
    limited = await loginOn(account.name, account.pass);
    expect(limited, '受限帳號登入 18110').not.toBeNull();
    expect((await apiCsrfHeaders(limited))['X-CSRF-Token']).toBeTruthy();

    const form = { url: receiver.url, windowMinutes: '60', threshold: '2' };
    const calls = {
      settings: () => limited.get(`${WEBHOOK}/settings`),
      save: () => apiPost(limited, `${WEBHOOK}/save`, { form: { ...form, enabled: 'true' } }),
      test: () => apiPost(limited, `${WEBHOOK}/test`, { form }),
    };
    for (const [name, call] of Object.entries(calls)) {
      const res = await call();
      const text = await res.text();
      expect(res.status(), name).toBe(200);
      expect(JSON.parse(text), name).toMatchObject({ success: false, status: '401' });
      expect(text.includes(URL_TOKEN), `${name} 的回應含有網址`).toBe(false);
    }

    expect(await settings()).toEqual(saved);
    expect(await syncWafEvents(page)).toBe('ok');
    await quiet();
    expect(receiver.requests).toHaveLength(0);
  });

  test('save validates', async () => {
    const before = await settings();
    const rejected = await post('save', { enabled: 'true', url: 'ftp://x', windowMinutes: '60', threshold: '2' });
    expect(rejected).toMatchObject({ success: false, status: 'WAF_WEBHOOK_INVALID' });
    expect(await settings()).toEqual(before);

    // 仍存成關閉：開啟留給下一則，排程才不會先送出
    await save({ enabled: 'false', url: receiver.url, windowMinutes: '60', threshold: '2' });
    const saved = await settings();
    expect(saved).toMatchObject({ enabled: false, url: receiver.url, windowMinutes: 60, threshold: 2 });

    // 關閉時也能測試傳送，而且不會因此開啟
    const count = receiver.requests.length;
    const result = await post('test', { url: receiver.url, windowMinutes: '60', threshold: '2' });
    expect(result.obj?.ok, JSON.stringify(result)).toBe(true);
    expect(received().slice(count).map((r) => r.json.test)).toEqual([true]);
    expect(await settings()).toEqual(saved);
    expect(formal()).toHaveLength(0);
  });

  test('over threshold delivers one fixed JSON', async () => {
    expect(formal()).toHaveLength(0);
    await save({ enabled: 'true', url: receiver.url, windowMinutes: '60', threshold: '2' });
    expect(await syncWafEvents(page)).toBe('ok');
    // 開啟後不論是排程還是這次同步先判斷到，都只送 1 則
    await expect.poll(() => formal().length, { timeout: 10000, message: '同步回 ok 後 10 秒內，收件端要收到 1 則正式通知' }).toBe(1);

    const [{ method, path: requestPath, headers, json }] = formal();
    expect(method).toBe('POST');
    expect(requestPath).toBe(HOOK_PATH);
    expect(headers['content-type']).toBe('application/json; charset=utf-8');
    expect(headers['user-agent']).toBe('nginxWebUI/WAF-webhook');
    expect(Object.keys(json).sort()).toEqual(PAYLOAD_KEYS);
    expect(json).toMatchObject({
      event: 'waf.threshold_exceeded', test: false, blockedCount: 3, threshold: 2, windowMinutes: 60,
    });
    for (const key of ['windowStart', 'windowEnd', 'sentAt']) {
      expect(json[key], key).toMatch(ISO_SECONDS);
    }
    expect(Date.parse(json.windowEnd) - Date.parse(json.windowStart)).toBe(60 * 60 * 1000);

    // 仍超過門檻，但在冷卻中
    expect(await syncWafEvents(page)).toBe('ok');
    await quiet();
    expect(formal()).toHaveLength(1);
  });

  test('test send', async () => {
    const before = await settings();
    const count = receiver.requests.length;
    const result = await post('test', { url: receiver.url, windowMinutes: '10', threshold: '0' });
    expect(result.success, JSON.stringify(result)).toBe(true);
    expect(result.obj.ok).toBe(true);

    // 端點等收件端回應才回來；冷卻中不會有正式通知混進來
    const added = received().slice(count);
    expect(added).toHaveLength(1);
    expect(added[0].headers['content-type']).toBe('application/json; charset=utf-8');
    expect(added[0].json).toEqual({
      event: 'waf.test', test: true, blockedCount: 0, threshold: null, windowMinutes: 10,
      windowStart: null, windowEnd: null, sentAt: expect.stringMatching(ISO_SECONDS),
    });
    expect(await settings()).toEqual(before);
  });

  test('receiver 500 is recorded', async () => {
    const failure = async () => {
      const { lastFailure, httpStatus } = await settings();
      return { lastFailure, httpStatus };
    };
    const http500 = { lastFailure: 'http', httpStatus: 500 };

    // 先切成 500 再重存：重存清掉冷卻，之後每一輪同步都會送、都拿到 500
    const sentBefore = formal().length;
    const acceptedBefore = accepted().length;
    receiver.status = 500;
    await save({ enabled: 'true', url: receiver.url, windowMinutes: '60', threshold: '2' });
    expect(await syncWafEvents(page)).toBe('ok');
    await expect.poll(failure, { timeout: 10000, message: '設定要記下收件端回應 500' }).toEqual(http500);
    expect(formal().length).toBeGreaterThanOrEqual(sentBefore + 1);
    expect(accepted()).toHaveLength(acceptedBefore);

    // 失敗已寫入才切回 200、不重存。排程那一輪若還在送，它拿到 500 就不算在內，拿到 200 就是要等的那 1 個；
    // 它還沒結束時這次同步的判斷會被略過，所以沒等到就再同步一次。成功後進入冷卻，多同步也不會變成 2 個。
    // 「失敗後只同步一次就重送」由 JUnit WafWebhookThresholdTest.failureRetriesNextSyncWithoutCooldown 守
    receiver.status = 200;
    await expect(async () => {
      expect(await syncWafEvents(page)).toBe('ok');
      await expect.poll(() => accepted().length, { timeout: 3000, message: '失敗後的下一次同步要再送 1 則' }).toBe(acceptedBefore + 1);
    }).toPass({ timeout: 15000 });

    expect(await syncWafEvents(page)).toBe('ok');
    await quiet();
    expect(accepted()).toHaveLength(acceptedBefore + 1);
    // 成功不清掉舊的失敗紀錄
    expect(await failure()).toEqual(http500);

    // 測試傳送成功也不動失敗紀錄（連同失敗時間）
    const before = await settings();
    const result = await post('test', { url: receiver.url, windowMinutes: '60', threshold: '2' });
    expect(result.obj?.ok, JSON.stringify(result)).toBe(true);
    expect(await settings()).toEqual(before);
    expect(await failure()).toEqual(http500);

    // 先確認真的收得到這次失敗的日誌，下面的「不含」才有意義；只列出現的字串，不印整段輸出
    expect(serverOutput.includes('WAF webhook delivery failed: reason=http, httpStatus=500'), 'server 輸出要有失敗日誌').toBe(true);
    expect([URL_TOKEN, BODY_MARKER].filter((text) => serverOutput.includes(text)), 'server 輸出不可含這些字串').toEqual([]);
  });
});
