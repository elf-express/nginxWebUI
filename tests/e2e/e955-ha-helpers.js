/**
 * E-963：主備切換 E2E 的一對實例，給 955-ha-failover.spec.js 用。
 * 主機是 helpers.js 的共用實例（18080），其他 spec 也在用，所以 stop() 會把它的 ha.* 設定、節點與 ha/ 資料夾還原；
 * 備機是自己起的實例（18091），主機經計數代理（127.0.0.2:18092）連到它。
 * 兩台都沒有 keepalived 容器，由 haService 照 docker/keepalived/nwu-keepalived.sh 的檔案格式代替它。
 * 只能在 Linux 跑：要能綁 127.0.0.2（整段 127/8 都在 loopback），假 nginx 是 sh 腳本。
 * startPairProxies() 給 1004-ha-request.spec.js 用，另外聽 127.0.0.2 與 127.0.0.3 的 18095。
 * 18091、18092 和 100-config-pages-readonly-role.spec.js 共用。workers: 1 只保證單次執行內循序，
 * 同一個網路命名空間不要同時跑兩份：啟動前發現埠被占用會明確失敗，不終止別人的行程；
 * 檢查後、備機綁埠前才被另一份搶走時，可能由 startInstance 先報出不明確的錯誤。
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { pipeline } = require('node:stream');
const { DatabaseSync } = require('node:sqlite');
const { request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_CAPTCHA, TEST_DATA_DIR, TEST_PASS, apiPost, loginAs,
} = require('./helpers');
const { PREFIX: INSTANCE_PREFIX, startInstance } = require('./fixtures/e647-instance');

const PRIMARY_ADDRESS = '127.0.0.1';
const STANDBY_ADDRESS = '127.0.0.2';
const STANDBY_PORT = 18091;
const PROXY_PORT = 18092;
/** startPairProxies() 用：主機換成這個位址，兩台的代理聽同一個埠，和正式環境一樣 */
const PAIR_PRIMARY_ADDRESS = '127.0.0.3';
const PAIR_PROXY_PORT = 18095;
const VIP = '127.0.0.100';
const NIC = 'lo';
const PREFIX_LENGTH = 8;

const HA_PATH = '/adminPage/remote/ha/';
/** 比產品的上限（30 秒）短得多，晚一兩次也不會被當成過期 */
const HOST_INTERVAL_MS = 5_000;
/** 產品每 200 毫秒看一次答案 */
const ANSWER_INTERVAL_MS = 200;
const STATES = ['MASTER', 'BACKUP', 'FAULT'];
/** 一組配對的設定；只有啟用與停用可以改它們 */
const PAIR_KEYS = [
  'ha.enabled', 'ha.role', 'ha.vip', 'ha.peerId', 'ha.peerIp', 'ha.selfIp', 'ha.interface', 'ha.routerId', 'ha.authPass',
  'ha.peerNodeId',
];
/** 帶有兩台互相呼叫的授權（E-1004）：不可以進報告，要看就用 pairingOf、sameKey */
const KEYED_SETTINGS = ['ha.pairKey', 'ha.request', 'ha.incoming'];

/**
 * dataDir 是哪一台的資料夾：node.dataDir。產品的欄位都是 TEXT，參數一律給字串：
 * node:sqlite 把 JS 的 number 綁成 REAL，18092 會變成 '18092.0'，查不到也會寫錯。
 */
function withDb(dataDir, fn) {
  const db = new DatabaseSync(path.join(dataDir, 'sqlite.db'), { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 檔案不存在回 null，其他錯誤照丟：把讀取失敗也當成沒有檔案的話，比對會失去作用 */
function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * 代替一台的 keepalived 服務。不模擬選舉：VIP 在哪一台由測試用 setState 決定，停用時也不會自己改狀態。
 * 計時器裡的錯誤先記著，由 stop() 丟出。
 */
function haService(dataDir, address) {
  const dir = path.join(dataDir, 'ha');
  let timers = [];
  let failure = null;
  let inUse = false;
  let held = false;
  let sequence = 0;

  // 和正本一樣，事件的暫存檔不放在 events/，nginxWebUI 才不會讀到寫一半的內容
  function write(name, value) {
    const temp = path.join(dir, `.${path.basename(name)}.${process.pid}`);
    fs.writeFileSync(temp, `${JSON.stringify(value)}\n`);
    fs.renameSync(temp, path.join(dir, name));
  }

  function readJson(name) {
    const text = readIfExists(path.join(dir, name));
    return text === null ? null : JSON.parse(text);
  }

  function writeHost() {
    write('host.json', { time: Date.now(), interfaces: [{ name: NIC, address, prefix: PREFIX_LENGTH }] });
  }

  function answerProbes() {
    for (const name of fs.readdirSync(path.join(dir, 'probe')).filter((file) => file.endsWith('.req'))) {
      const id = name.slice(0, -'.req'.length);
      const taken = path.join(dir, 'probe', `.${id}.taken`);
      try {
        fs.renameSync(path.join(dir, 'probe', name), taken);
      } catch (err) {
        // 產品等不到答案時會自己刪掉請求
        if (err.code === 'ENOENT') continue;
        throw err;
      }
      const request = JSON.parse(fs.readFileSync(taken, 'utf8'));
      // 正本拒絕的請求沒有答案，不是回 false
      if (net.isIPv4(request.ip) && request.interface === NIC) write(`probe/${id}.res`, { inUse });
      fs.rmSync(taken, { force: true });
    }
  }

  function answerRelease() {
    if (held || fs.existsSync(path.join(dir, 'keepalived.conf'))) return;
    const request = readJson('release.req');
    if (!request) return;
    const receipt = readJson('released.json');
    if (receipt && receipt.id === request.id && receipt.vip === request.vip && receipt.held === false
      && receipt.time >= request.time) return;
    write('released.json', { id: request.id, vip: request.vip, time: Math.max(Date.now(), request.time), held: false });
  }

  function every(ms, job) {
    timers.push(setInterval(() => {
      try {
        job();
      } catch (err) {
        if (!failure) console.error(`haService ${address}: ${err.message}`);
        failure ??= err;
      }
    }, ms));
  }

  return {
    dir,
    /** 可重複呼叫；停過再啟動時和正本一樣，不留上一次的狀態與回執 */
    start() {
      if (timers.length > 0) return;
      for (const name of ['events', 'probe']) fs.mkdirSync(path.join(dir, name), { recursive: true });
      for (const name of ['state.json', 'released.json']) fs.rmSync(path.join(dir, name), { force: true });
      writeHost();
      every(HOST_INTERVAL_MS, writeHost);
      every(ANSWER_INTERVAL_MS, answerProbes);
      every(ANSWER_INTERVAL_MS, answerRelease);
    },
    /** host.json 留著，30 秒後才算過期；要立刻變成沒有服務就再刪掉 dir 裡的 host.json */
    stop() {
      timers.forEach(clearInterval);
      timers = [];
      const err = failure;
      failure = null;
      if (err) throw err;
    },
    /** 換這一台網卡的位址，啟動中就立刻重寫 host.json */
    setAddress(value) {
      address = value;
      if (timers.length > 0) writeHost();
    },
    /** 產品會在 5 秒內把事件檔處理掉並刪除 */
    setState(state) {
      if (!STATES.includes(state)) throw new Error(`unknown state: ${state}`);
      const conf = readIfExists(path.join(dir, 'keepalived.conf')) ?? '';
      const time = Date.now();
      sequence += 1;
      write(`events/${time}-${String(sequence).padStart(8, '0')}.json`, {
        time,
        from: readJson('state.json')?.state ?? null,
        to: state,
        vip: /virtual_ipaddress\s*\{\s*([\d.]+)/.exec(conf)?.[1] ?? null,
        address: /unicast_src_ip\s+([\d.]+)/.exec(conf)?.[1] ?? null,
      });
      write('state.json', { time, state });
    },
    /** 之後的位址探測都回 value；預設沒有人在用 */
    setInUse(value) {
      inUse = value;
    },
    /** true 時不寫釋放回執：連得到這一台，但沒有放掉 VIP */
    holdVip(value) {
      held = value;
    },
  };
}

/**
 * 在 127.0.0.2:18092 轉送到 target，並數 ha/apply、ha/release、ha/applyConf 收到幾次。標頭照原樣轉，包含 Host。
 * address、port 換聽的位址；localAddress 是連到 target 時綁的來源位址，也就是 target 看到的 remoteIp。
 */
async function countingProxy(target, { address = STANDBY_ADDRESS, port: listenPort = PROXY_PORT, localAddress } = {}) {
  const { hostname, port } = new URL(target);
  const counted = { apply: 0, release: 0, applyConf: 0 };

  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, target);
    const action = pathname.startsWith(HA_PATH) ? pathname.slice(HA_PATH.length) : '';
    if (Object.hasOwn(counted, action)) counted[action] += 1;

    const upstream = http.request({
      hostname, port, method: req.method, path: req.url, headers: { ...req.headers, connection: 'close' }, agent: false,
      localAddress,
    }, (reply) => {
      const headers = { ...reply.headers };
      delete headers['keep-alive'];
      // 不沿用連線：JDK 用到剛被關掉的舊連線時會自動重送 POST，次數就會多一
      headers.connection = 'close';
      res.writeHead(reply.statusCode, headers);
      // 失敗時 pipeline 已切斷兩邊，呼叫端會看到連線中斷，不必再處理
      pipeline(reply, res, () => {});
    });
    // 不回 502：產品把「有回應」與「連不到」當成兩回事
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });

  const listen = () => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, address, () => {
      server.off('error', reject);
      resolve();
    });
  });
  // 只停止接受新連線不夠：已建立的連線還能用，而且 close 會一直等它們
  const close = () => new Promise((resolve, reject) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });

  await listen();
  return {
    url: `http://${address}:${listenPort}`,
    counts: () => ({ ...counted }),
    /** true：連線會被拒絕，進行中的也切斷；false：恢復。要 await，完成後才生效 */
    async down(value) {
      if (value) await close();
      else if (!server.listening) await listen();
    },
    close,
  };
}

/** 測試用的一台；root 是超管的 APIRequestContext，post 直接打這一台，不經過計數代理 */
function makeNode({ address, baseURL, dataDir, root, messages }) {
  return {
    address,
    baseURL,
    dataDir,
    root,
    messages,
    ha: haService(dataDir, address),
    async post(url, form = {}, timeout = 60_000) {
      const res = await apiPost(root, url, { form, timeout, maxRedirects: 0 });
      if (res.status() !== 200) throw new Error(`${url} on ${address}: HTTP ${res.status()}`);
      return res.json();
    },
  };
}

/** Playwright 的錯誤從第二行起是請求紀錄，裡面有 cookie */
const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

/** 一台現在的 { lang, messages } */
async function readI18n(node) {
  try {
    const res = await node.root.get('/adminPage/i18n', { maxRedirects: 0 });
    if (res.status() !== 200) throw new Error(`HTTP ${res.status()}`);
    const { success, msg, obj } = await res.json();
    if (!success) throw new Error(msg);
    return obj;
  } catch (err) {
    throw new Error(`cannot read the language of ${node.address}: ${firstLine(err)}`);
  }
}

/** 換一台的語言，回傳換好之後的 { lang, messages }。不認得的語言產品也回成功，所以要讀回來確認 */
async function setLang(node, lang) {
  try {
    const { success, msg } = await node.post('/adminPage/login/changeLang', { lang });
    if (!success) throw new Error(msg);
    const current = await readI18n(node);
    if (current.lang !== lang) throw new Error(`it is still ${current.lang}`);
    return current;
  } catch (err) {
    throw new Error(`cannot change the language of ${node.address} to ${lang}: ${firstLine(err)}`);
  }
}

/** 回傳還原用的函式；共用實例只還原主備會動到的：ha.* 設定，以及這段期間新增的節點 */
function keepPrimaryRows() {
  const before = withDb(TEST_DATA_DIR, (db) => ({
    settings: db.prepare("SELECT * FROM setting WHERE key LIKE 'ha.%'").all(),
    nodeIds: db.prepare('SELECT id FROM remote').all().map((row) => row.id),
  }));
  return () => withDb(TEST_DATA_DIR, (db) => {
    db.exec('BEGIN IMMEDIATE');
    db.exec("DELETE FROM setting WHERE key LIKE 'ha.%'");
    for (const row of before.settings) {
      const columns = Object.keys(row);
      db.prepare(`INSERT INTO setting(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`)
        .run(...Object.values(row));
    }
    db.prepare(`DELETE FROM remote WHERE id NOT IN (${before.nodeIds.map(() => '?').join(',')})`).run(...before.nodeIds);
    db.exec('COMMIT');
  });
}

/** 把主機原有的 ha/ 移開，回傳移回來的函式 */
function keepPrimaryFiles() {
  const dir = path.join(TEST_DATA_DIR, 'ha');
  const aside = `${dir}.e955-${Date.now()}`;
  const existed = fs.existsSync(dir);
  if (existed) fs.renameSync(dir, aside);
  return () => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    if (existed) fs.renameSync(aside, dir);
  };
}

/** 執行的是備機資料夾裡的副本：假 nginx 會在自己旁邊寫檔，不可弄髒工作樹 */
async function installFakeNginx(node) {
  const dir = path.join(node.dataDir, 'e955-nginx');
  const exe = path.join(dir, 'nginx');
  fs.mkdirSync(dir);
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'e955-nginx', 'nginx'), exe);
  fs.chmodSync(exe, 0o755);
  const saved = await node.post('/adminPage/conf/saveCmd', { nginxExe: exe });
  if (!saved.success) throw new Error(`cannot set nginxExe on the standby: ${saved.msg}`);
  return {
    dir,
    /** 讓一個步驟（test、reload…）失敗，或恢復 */
    fail(step, on = true) {
      const flag = path.join(dir, `fail-${step}`);
      if (on) fs.writeFileSync(flag, '');
      else fs.rmSync(flag, { force: true });
    },
    /** 到現在為止的每次呼叫，依先後：{ step, ok } */
    calls() {
      return (readIfExists(path.join(dir, 'calls.log')) ?? '').split('\n').filter(Boolean).map((line) => {
        const [step, result] = line.split(' ');
        return { step, ok: result === 'ok' };
      });
    },
  };
}

/** 在主機把備機登記成節點，回傳節點的 id */
async function registerStandby(a, b) {
  // 測試模式的遠端驗證碼是固定的，但要先請備機產生一次
  const code = await b.root.get('/adminPage/login/getRemoteCode');
  if (!code.ok()) throw new Error(`getRemoteCode on the standby: HTTP ${code.status()}`);
  const added = await a.post('/adminPage/remote/addOver', {
    protocol: 'http', ip: STANDBY_ADDRESS, port: String(PROXY_PORT), descr: 'e955-standby', parentId: '',
    name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA, auth: '', monitor: '0',
  });
  if (!added.success) throw new Error(`cannot register the standby: ${added.msg}`);
  const row = withDb(a.dataDir, (db) => db.prepare('SELECT id FROM remote WHERE ip = ? AND port = ?')
    .get(STANDBY_ADDRESS, String(PROXY_PORT)));
  if (!row) throw new Error('the registered standby is not in the remote table');
  return row.id;
}

/** 綁一次就關掉；綁不了就丟原本的錯誤 */
function tryListen(port, host) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen({ port, host }, () => probe.close((err) => (err ? reject(err) : resolve())));
  });
}

/** 兩個埠都沒有人在聽才能開始。只看不動：占用的可能是另一份正在跑的測試 */
async function assertPortsFree() {
  const probes = [
    // 備機綁所有位址，測試經 localhost 連它：0.0.0.0 抓得到任何 IPv4 上的監聽，:: 再抓只聽 IPv6 的
    [STANDBY_PORT, '0.0.0.0'],
    [STANDBY_PORT, '::'],
    [PROXY_PORT, STANDBY_ADDRESS],
  ];
  for (const [port, host] of probes) {
    try {
      await tryListen(port, host);
    } catch (err) {
      // 沒有 IPv6 的環境，也就不會有人在 :: 上聽
      if (host === '::' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(err.code)) continue;
      if (err.code !== 'EADDRINUSE') throw err;
      throw new Error(`port ${port} is already in use (checked on ${host}). 100-config-pages-readonly-role.spec.js uses the same port: `
        + 'two test runs cannot share one network namespace. Nothing was stopped or changed.', { cause: err });
    }
  }
}

/** 兩個代理要聽的位址都沒有人在聽才能開始；和 assertPortsFree 一樣只看不動，只有 startPairProxies 用到這個埠 */
async function assertPairPortFree() {
  for (const host of [PAIR_PRIMARY_ADDRESS, STANDBY_ADDRESS]) {
    try {
      await tryListen(PAIR_PROXY_PORT, host);
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
      throw new Error(`port ${PAIR_PROXY_PORT} is already in use (checked on ${host}), so the pair proxies were not started: `
        + 'two test runs cannot share one network namespace. Whatever is using the port was not stopped.', { cause: err });
    }
  }
}

/**
 * 檢查埠之後、備機起來之前，埠仍可能被搶走；startInstance 只要有人回應就當成就緒。
 * 自己的行程還活著不代表回應的是它，所以再看 startInstance 經 HTTP 建的帳號有沒有落在自己的資料庫。
 */
function assertOwnInstance({ proc, dataDir }) {
  const taken = `port ${STANDBY_PORT} was taken by another process while the standby was starting`;
  if (proc.exitCode !== null || proc.signalCode !== null) {
    throw new Error(`the standby has ended (exit code ${proc.exitCode}, signal ${proc.signalCode}): ${taken}?`);
  }
  let account;
  try {
    account = withDb(dataDir, (db) => db.prepare('SELECT id FROM admin WHERE name = ?').get(`${INSTANCE_PREFIX}limited`));
  } catch (err) {
    throw new Error(`cannot read the standby database (${err.message}): ${taken}?`, { cause: err });
  }
  if (!account) throw new Error(`the server that answered is not the standby: ${taken}`);
}

/**
 * 起一對實例，還沒有啟用主備；放在 beforeAll，整支 spec 共用。中途失敗時先收掉已經起來的，再丟原本的錯誤。
 * a、b 各有 address、baseURL、dataDir、root、messages、ha（haService）、post(path, form, timeout)；
 * b 另有 instance（startInstance 的結果）、nginx（假 nginx：dir、fail、calls）、remoteId（在主機登記的節點 id）。
 * 主機的語言是整台共用的設定，前一支 spec 可能留下別的語言；測試拿 messages 當預期文案，955 也會把語言切回 zh，
 * 所以開始時固定成 zh，stop() 再還原成原本的語言。
 */
async function startPair() {
  await assertPortsFree();
  const undo = [];
  /** 倒著收，一步失敗仍做完其餘的；可重複呼叫 */
  async function stop() {
    const errors = [];
    while (undo.length > 0) {
      try {
        await undo.pop()();
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, `e955 pair cleanup failed: ${errors.map((err) => err.message).join('; ')}`);
    }
  }

  try {
    const root = await loginAs(TEST_ADMIN, TEST_PASS);
    if (!root) throw new Error('login on the primary failed');
    undo.push(() => root.dispose());
    const a = makeNode({ address: PRIMARY_ADDRESS, baseURL: BASE_URL, dataDir: TEST_DATA_DIR, root });
    const { lang } = await readI18n(a);
    // 先登記再設定，設定途中失敗也會還原；收的時候在設定表與 ha/ 還原之後、root 關閉之前
    undo.push(() => setLang(a, lang));
    a.messages = (await setLang(a, 'zh')).messages;
    undo.push(keepPrimaryRows());
    undo.push(keepPrimaryFiles());

    const instance = await startInstance(STANDBY_PORT);
    undo.push(() => instance.stop());
    assertOwnInstance(instance);

    const b = makeNode({
      address: STANDBY_ADDRESS, baseURL: instance.baseURL, dataDir: instance.dataDir, root: instance.root,
      messages: instance.messages,
    });
    b.instance = instance;
    b.nginx = await installFakeNginx(b);

    // 沒有 host.json 之後主機才不再寫 heartbeat.json；先刪它再等備機結束，移除 ha/ 時才不會又被寫回一個
    undo.push(() => fs.rmSync(path.join(a.ha.dir, 'host.json'), { force: true }));
    for (const node of [b, a]) {
      undo.push(() => node.ha.stop());
      node.ha.start();
    }

    const proxy = await countingProxy(`http://${PRIMARY_ADDRESS}:${STANDBY_PORT}`);
    undo.push(() => proxy.close());
    b.remoteId = await registerStandby(a, b);
    return { a, b, proxy, stop };
  } catch (err) {
    await stop().catch((cleanupErr) => console.warn(cleanupErr.message));
    throw err;
  }
}

/** 經 baseURL 以超管登入；和 loginAs 相同，只是位址不固定。session 只屬於這個位址 */
async function loginVia(baseURL) {
  const b64 = (value) => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
  const api = await request.newContext({ baseURL });
  try {
    await api.get('/adminPage/login/getCode');
    const res = await api.post('/adminPage/login/login', {
      form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), authCode: b64('') },
    });
    const body = await res.json();
    if (!body.success) throw new Error(`login via ${baseURL} failed: ${body.msg}`);
    return api;
  } catch (err) {
    await api.dispose();
    throw err;
  }
}

/**
 * 給「兩台各自輸入 IP」的流程（E-1004）：pair 是 startPair() 的結果。兩台各有一個代理，聽同一個埠：
 *   主機 http://127.0.0.3:18095 → 18080，來源綁 127.0.0.2：備機呼叫主機時，主機看到的是備機的位址；
 *   備機 http://127.0.0.2:18095 → 18091，來源綁 127.0.0.3：主機呼叫備機時，備機看到的是主機的位址。
 * 不綁的話，連到 127/8 的來源都是 127.0.0.1，兩台會因為來源不符互相拒絕。管理者也經代理操作，產品從網址取得協定與埠。
 * 主機的 host.json 改成 127.0.0.3（備機原本就是 127.0.0.2）；startPair 登記的節點會刪掉，這個流程不需要它。
 * 回傳 primary、standby（address、url、dataDir、messages、counts、send）、creditKey（備機發的，不可以印出來）、close。
 * close 要在 pair.stop() 之前呼叫。
 */
async function startPairProxies(pair) {
  await assertPairPortFree();
  const { a, b } = pair;
  const closers = [];
  /** 倒著收，一步失敗仍做完其餘的；可重複呼叫 */
  async function close() {
    const errors = [];
    while (closers.length > 0) {
      try {
        await closers.pop()();
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, `pair proxies cleanup failed: ${errors.map((err) => err.message).join('; ')}`);
  }

  async function open(node, address, localAddress) {
    // 來源綁 IPv4，目標也要是 IPv4：localhost 可能先解析成 ::1
    const target = new URL(node.baseURL);
    target.hostname = PRIMARY_ADDRESS;
    const proxy = await countingProxy(target.origin, { address, port: PAIR_PROXY_PORT, localAddress });
    closers.push(() => proxy.close());
    const api = await loginVia(proxy.url);
    closers.push(() => api.dispose());
    return {
      address,
      url: proxy.url,
      dataDir: node.dataDir,
      messages: node.messages,
      counts: proxy.counts,
      /** 以超管送出 ha/ 底下的一個動作；不檢查狀態碼，由測試斷言 */
      send: (action, form = {}, timeout = 90_000) => apiPost(api, `${HA_PATH}${action}`, { form, timeout, maxRedirects: 0 }),
    };
  }

  try {
    const primary = await open(a, PAIR_PRIMARY_ADDRESS, STANDBY_ADDRESS);
    const standby = await open(b, STANDBY_ADDRESS, PAIR_PRIMARY_ADDRESS);
    closers.push(() => a.ha.setAddress(PRIMARY_ADDRESS));
    a.ha.setAddress(PAIR_PRIMARY_ADDRESS);
    const creditKey = withDb(a.dataDir, (db) => {
      const row = db.prepare('SELECT credit_key FROM remote WHERE id = ?').get(b.remoteId);
      db.prepare('DELETE FROM remote WHERE id = ?').run(b.remoteId);
      return row?.credit_key;
    });
    if (!creditKey) throw new Error('the registered standby has no creditKey');
    return { primary, standby, creditKey, close };
  } catch (err) {
    await close().catch((cleanupErr) => console.warn(cleanupErr.message));
    throw err;
  }
}

/**
 * 收到的要求裡有沒有授權；沒有要求是 false。內容讀不懂時回 'unreadable'，才不會被斷言當成沒有授權。
 * 不把例外往外丟：它的訊息帶有內容的片段。
 */
function hasIncomingKey(json) {
  if (json === null) return false;
  try {
    const incoming = JSON.parse(json);
    if (incoming !== null && typeof incoming === 'object' && !Array.isArray(incoming)) return Boolean(incoming.key);
  } catch {
    // 和不是物件的內容一樣處理
  }
  return 'unreadable';
}

/** 一台的配對；授權只回有沒有。incomingKey 見 hasIncomingKey */
function pairingOf(node) {
  return withDb(node.dataDir, (db) => {
    const get = (key) => db.prepare('SELECT value FROM setting WHERE key = ?').get(key)?.value ?? null;
    return {
      enabled: get('ha.enabled') === 'true',
      role: get('ha.role'),
      vip: get('ha.vip'),
      selfIp: get('ha.selfIp'),
      peerIp: get('ha.peerIp'),
      peerProtocol: get('ha.peerProtocol'),
      peerPort: get('ha.peerPort'),
      pairKey: Boolean(get('ha.pairKey')),
      incomingKey: hasIncomingKey(get('ha.incoming')),
      conf: fs.existsSync(path.join(node.dataDir, 'ha', 'keepalived.conf')),
    };
  });
}

/** 兩台存的授權是不是同一把，而且是 32 位元組的十六進位；只回布林 */
function sameKey(one, other) {
  const [first, second] = [one, other].map((node) => withDb(node.dataDir, (db) => db
    .prepare("SELECT value FROM setting WHERE key = 'ha.pairKey'").get())?.value);
  return /^[0-9a-f]{64}$/.test(first ?? '') && first === second;
}

/** 快照會印在失敗訊息裡，密碼只放雜湊 */
const digest = (text) => `sha256:${crypto.createHash('sha256').update(text).digest('hex')}`;

function confSnapshot(node) {
  let fd;
  try {
    fd = fs.openSync(path.join(node.dataDir, 'ha', 'keepalived.conf'), 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return { exists: false };
    throw err;
  }
  try {
    // 從同一個 fd 讀，內容與修改時間才屬於同一份檔案；毫秒分不出很快的重寫，所以用奈秒
    const { mtimeNs } = fs.fstatSync(fd, { bigint: true });
    const content = fs.readFileSync(fd, 'utf8').replace(/(auth_pass\s+)(\S+)/g, (_, head, pass) => head + digest(pass));
    return { exists: true, content, mtimeNs: String(mtimeNs) };
  } finally {
    fs.closeSync(fd);
  }
}

function pairSettings(node) {
  const rows = withDb(node.dataDir, (db) => db
    .prepare(`SELECT key, value FROM setting WHERE key IN (${PAIR_KEYS.map(() => '?').join(',')})`).all(...PAIR_KEYS));
  // null 是沒有這一列；讀不到設定表時上面已經丟錯
  const settings = Object.fromEntries(PAIR_KEYS.map((key) => [key, null]));
  for (const { key, value } of rows) settings[key] = key === 'ha.authPass' ? digest(String(value)) : value;
  return { settings, conf: confSnapshot(node) };
}

/**
 * 兩端不該變的部分：配對設定與 keepalived.conf（內容與修改時間）。同步執行，不必 await。
 * mtimeNs 是奈秒的十進位字串：BigInt 不能 JSON.stringify，會蓋掉真正的失敗原因。
 */
function settingsBoth(pair) {
  return { a: pairSettings(pair.a), b: pairSettings(pair.b) };
}

/** 主機經代理呼叫備機的次數：{ apply, release, applyConf }；從開始累計，要比增量 */
function counts(pair) {
  return pair.proxy.counts();
}

/**
 * 兩端會自己變的值，只記進報告，不拿來比相等。密碼不在裡面：ha.authPass 屬於 PAIR_KEYS，
 * 其餘的 ha.* 是識別碼、同步編號與指紋、時間與旗標。
 * 案例失敗後才讀，所以不丟錯也不久等：讀不到的那一台放 error，另一台照樣留著。
 */
async function observed(pair) {
  const read = async (node) => {
    const { success, msg, obj } = await node.post(`${HA_PATH}status`, {}, 15_000);
    if (!success) throw new Error(`ha/status on ${node.address}: ${msg}`);
    const rows = withDb(node.dataDir, (db) => db.prepare("SELECT key, value FROM setting WHERE key LIKE 'ha.%' ORDER BY key").all());
    return {
      state: obj.state,
      hostFresh: obj.hostFresh,
      configSame: obj.configSame,
      applyPending: obj.applyPending,
      settings: Object.fromEntries(rows.filter((row) => !PAIR_KEYS.includes(row.key) && !KEYED_SETTINGS.includes(row.key))
        .map((row) => [row.key, row.value])),
    };
  };
  const settle = (node) => read(node).catch((err) => ({ error: firstLine(err) }));
  const [a, b] = await Promise.all([settle(pair.a), settle(pair.b)]);
  return { a, b };
}

module.exports = {
  VIP, HA_PATH, startPair, startPairProxies, haService, countingProxy, settingsBoth, counts, observed, pairingOf, sameKey, withDb,
  readIfExists,
};
