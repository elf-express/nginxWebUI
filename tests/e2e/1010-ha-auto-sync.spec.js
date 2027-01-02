/**
 * E-1010（Spec E-1003）：啟用主備時先把備機變成和主機一樣，之後主機套用成功就自動同步，失敗由定期檢查補送。只用 API。
 * 主機與備機是兩個真的 nginxWebUI，保護的是跨兩台的結果：備機的資料庫、線上設定檔與登入帳號真的跟著主機變。
 * 單元測試抓不到：那裡的備機是假的，也沒有排程、重新啟動與真的登入。
 * 測試只呼叫主機的儲存與套用，從不呼叫同步端點，所以備機有的都是產品自己送的。
 * 整支共用一對實例；每一案自己啟用、結束時停用並刪掉自己加的資料，不依賴順序，也可以單獨跑。
 */
const crypto = require('node:crypto');
const { test, expect } = require('@playwright/test');
const { adminIdByName, createLimitedAdmin } = require('./helpers');
const {
  startPair, startPairProxies, applyNginx, confOf, settingOf, canLogin, statusVia, enableByRequest, observed, withDb,
} = require('./e955-ha-helpers');

/** 補送由每 30 秒的定期檢查觸發，最多跨過兩輪 */
const RETRY_MS = 75_000;
/** 同步的帳號欄位；備機的其餘欄位（token 等）本來就不同 */
const ACCOUNT_COLUMNS = ['id', 'name', 'pass', 'key', 'auth', 'type', 'api'];

// 請求帶有執行時產生的密碼，失敗時也不可以留下紀錄；這支沒有畫面，截圖與錄影本來就沒有內容
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

test.skip(process.platform !== 'linux',
  '只在 Linux 跑：代理聽 127.0.0.2 與 127.0.0.3，需要整段 127/8 都在 loopback（macOS 預設只有 127.0.0.1）；假 nginx 是 sh 腳本');

/** beforeAll 中途失敗時是 undefined */
let pair;
let proxies;
/** 經代理操作的兩台 */
let primary;
let standby;
/** 還原用的函式，後進先出 */
const undo = [];

test.beforeAll(async () => {
  // 備機要啟動一個 JVM，預設的 60 秒在冷啟動時不夠
  test.setTimeout(180_000);
  pair = await startPair();
  proxies = await startPairProxies(pair);
  ({ primary, standby } = proxies);
});

test.beforeEach(() => {
  // 啟用、等定期檢查與重新啟動備機加起來要好幾分鐘
  test.setTimeout(420_000);
});

test.afterEach(async ({}, testInfo) => {
  if (!proxies) return;
  // 要在還原之前讀，還原後就不是失敗當時的樣子
  if (testInfo.status !== testInfo.expectedStatus) {
    try {
      await testInfo.attach('ha-observed', { body: JSON.stringify(await observed(pair), null, 2), contentType: 'application/json' });
    } catch (err) {
      // 診斷只是附帶的，不可以擋住下面的還原
      console.warn(`cannot attach ha-observed: ${firstLine(err)}`);
    }
  }
  const errors = [];
  while (undo.length > 0) {
    try {
      await undo.pop()();
    } catch (err) {
      errors.push(firstLine(err));
    }
  }
  expect(errors, 'undo').toEqual([]);
});

test.afterAll(async () => {
  test.setTimeout(60_000);
  try {
    await proxies?.close();
  } finally {
    await pair?.stop();
  }
});

/** 第二行起可能是請求紀錄，裡面有 cookie 與表單 */
const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

/** 每次都不同的名稱，和其他 spec 留下的資料分得開 */
const unique = (label) => `e1010-${label}-${crypto.randomBytes(4).toString('hex')}`;
const newPass = () => `E1010-${crypto.randomBytes(9).toString('hex')}`;

/** 先停主機，它會連備機一起解除；主機還在啟用時停不了，所以先等它收尾 */
async function disableBoth() {
  await expect.poll(async () => (await statusVia(primary)).phase, { message: 'the primary must stop enabling', timeout: 60_000 })
    .not.toBe('enabling');
  for (const node of [primary, standby]) {
    const { success, msg } = await (await node.send('disable')).json();
    expect(success, `ha/disable on ${node.address}: ${msg}`).toBe(true);
  }
}

/** 主機套用後啟用主備，並等到畫面會顯示一致 */
async function enable() {
  await applyNginx(pair.a);
  undo.push(disableBoth);
  await enableByRequest(proxies);
  await expectSame();
}

const sync = async () => (await statusVia(primary)).sync;

async function expectSame() {
  await expect.poll(async () => (await sync()).state, { message: 'both nodes must become the same', timeout: RETRY_MS }).toBe('same');
}

/** 在一台儲存一個反向代理，不套用；回傳它的網域 */
async function saveServer(node, label) {
  const name = `${unique(label)}.invalid`;
  undo.push(async () => {
    const row = withDb(node.dataDir, (db) => db.prepare('SELECT id FROM server WHERE server_name = ?').get(name));
    // 新增失敗，或備機的那一筆已經被主機的蓋掉
    if (!row) return;
    const deleted = await node.post('/adminPage/server/del', { id: row.id });
    expect(deleted.success, `delete the reverse proxy: ${deleted.msg}`).toBe(true);
  });
  const saved = await node.post('/adminPage/server/addOver', {
    serverJson: JSON.stringify({ proxyType: 0, serverName: name, listen: '18995', enable: true }), serverParamJson: '[]', locationJson: '[]',
  });
  expect(saved.success, `add a reverse proxy on ${node.address}: ${saved.msg}`).toBe(true);
  return name;
}

/** 在一台建一個受限帳號，密碼執行時產生；回傳 { id, name, pass } */
async function createAccount(node, label) {
  const account = { name: unique(label), pass: newPass() };
  undo.push(async () => {
    const id = await adminIdByName(node.root, account.name);
    if (!id) return;
    const deleted = await node.post('/adminPage/admin/del', { id });
    expect(deleted.success, `delete the account: ${deleted.msg}`).toBe(true);
  });
  return { ...account, id: await createLimitedAdmin(node.root, account) };
}

const servers = (node) => withDb(node.dataDir, (db) => db
  .prepare('SELECT server_name AS name, listen FROM server ORDER BY server_name, listen').all().map((row) => ({ ...row })));
const hasServer = (node, name) => servers(node).some((row) => row.name === name);
/** 線上的設定檔有沒有這個網域；只回布林，失敗訊息才不會印出整份設定 */
const isLive = (node, name) => confOf(node).includes(name);

/** 兩台哪些帳號欄位不同，'rows' 是帳號數不同；只回欄位名，不可以帶出密碼雜湊 */
function differentAccounts() {
  const [onPrimary, onStandby] = [pair.a, pair.b].map((node) => withDb(node.dataDir, (db) => db
    .prepare(`SELECT ${ACCOUNT_COLUMNS.join(',')} FROM admin ORDER BY id`).all()));
  if (onPrimary.length !== onStandby.length) return ['rows'];
  // 沒有設定過的開關是 null，送過去就是 false，意思相同
  const value = (row, column) => (['auth', 'api'].includes(column) ? row[column] === 'true' : row[column] ?? '');
  return ACCOUNT_COLUMNS.filter((column) => onPrimary.some((row, index) => value(row, column) !== value(onStandby[index], column)));
}

/** 備機存的密碼雜湊；只能拿來比布林，不可以放進 expect */
const standbyHash = ({ id }) => withDb(pair.b.dataDir, (db) => db.prepare('SELECT pass FROM admin WHERE id = ?').get(id))?.pass;

/** 等下一次定期檢查寫下結果；檢查之後才補送，所以要確定它沒有送，得再等一次 */
async function nextCheck() {
  const checkedAt = () => Number(settingOf(pair.a, 'ha.configCheckTime') ?? 0);
  const before = checkedAt();
  await expect.poll(checkedAt, { message: 'the periodic check must run again', timeout: RETRY_MS }).toBeGreaterThan(before);
}

async function haltStandby() {
  undo.push(() => pair.b.resume());
  await pair.b.halt();
}

test('enabling makes the reverse proxies and accounts of both nodes the same', async () => {
  const kept = await saveServer(pair.a, 'primary');
  const replaced = await saveServer(pair.b, 'standby');
  const account = await createAccount(pair.a, 'primary');
  const removed = await createAccount(pair.b, 'standby');
  // 兩台要先真的不同，之後的相同才有意義
  expect(servers(pair.b)).not.toEqual(servers(pair.a));
  expect(differentAccounts()).not.toEqual([]);
  expect(await canLogin(standby.url, removed), 'the standby account works before').toBe(true);

  await enable();

  expect(servers(pair.b)).toEqual(servers(pair.a));
  expect(hasServer(pair.b, kept)).toBe(true);
  expect(hasServer(pair.b, replaced)).toBe(false);
  // 不只寫進資料庫，備機線上的設定檔也換掉了
  expect(isLive(pair.b, kept), 'the standby serves the reverse proxy of the primary').toBe(true);
  expect(isLive(pair.b, replaced), 'the standby no longer serves its own').toBe(false);

  expect(differentAccounts(), 'account columns that differ').toEqual([]);
  expect(await canLogin(standby.url, account), 'the primary account logs in on the standby').toBe(true);
  expect(await canLogin(standby.url, removed), 'the old standby account no longer logs in').toBe(false);
});

test('an applied change reaches the standby without a manual sync', async () => {
  await enable();
  const callsBefore = standby.counts();
  const pushesBefore = standby.pushes();
  const reloads = () => pair.b.nginx.calls().filter(({ step, ok }) => step === 'reload' && ok).length;
  const reloadsBefore = reloads();

  const a = await saveServer(pair.a, 'a');
  expect(await sync()).toMatchObject({ state: 'pendingApply', reason: pair.a.messages['remoteStr.haSyncPendingApply'] });
  expect(standby.pushes(), 'saving alone must not send anything').toBe(pushesBefore);

  await applyNginx(pair.a);
  await expect.poll(() => isLive(pair.b, a), { message: 'the standby must serve the applied change', timeout: RETRY_MS }).toBe(true);
  await expectSame();
  expect(servers(pair.b)).toEqual(servers(pair.a));
  expect(standby.pushes()).toBeGreaterThan(pushesBefore);
  expect(reloads(), 'the standby reloaded nginx').toBeGreaterThan(reloadsBefore);
  // 不是靠重新啟用做到的
  expect(standby.counts()).toEqual(callsBefore);
});

test('a saved change that is not applied stays on the primary after the standby restarts', async () => {
  await enable();
  const pushesBefore = standby.pushes();
  const b = await saveServer(pair.a, 'b');
  expect((await sync()).state).toBe('pendingApply');

  await haltStandby();
  await nextCheck();
  await pair.b.resume();
  // 備機回來之後完整檢查過一次：第二次開始時，前一次的補送已經決定好了
  await nextCheck();
  await nextCheck();

  expect((await sync()).state).toBe('pendingApply');
  expect(hasServer(pair.b, b), 'the standby database must not have it').toBe(false);
  expect(isLive(pair.b, b), 'the standby must not serve it').toBe(false);
  expect(isLive(pair.a, b), 'the primary does not serve it yet either').toBe(false);
  expect(standby.pushes(), 'nothing may be sent').toBe(pushesBefore);

  // 套用之後就照常同步，擋住它的只是還沒套用
  await applyNginx(pair.a);
  await expect.poll(() => isLive(pair.b, b), { message: 'the standby must serve it once it is applied', timeout: RETRY_MS }).toBe(true);
  await expectSame();
});

test('a change applied while the standby is down arrives after it comes back', async () => {
  await enable();
  await haltStandby();

  // 主機照樣套用成功；applyNginx 沒有確認載入會丟錯
  const c = await saveServer(pair.a, 'c');
  await applyNginx(pair.a);
  expect(isLive(pair.a, c), 'the primary serves it').toBe(true);
  await expect.poll(async () => (await sync()).state, { message: 'the failed sync must show as retrying', timeout: RETRY_MS })
    .toBe('retrying');
  expect((await sync()).reason, 'the reason').toBeTruthy();
  expect(isLive(pair.b, c), 'the standby cannot have it yet').toBe(false);

  // 之後主機不再套用，只能是定期檢查補送的
  await pair.b.resume();
  await expect.poll(() => isLive(pair.b, c), { message: 'the periodic check must send it', timeout: RETRY_MS }).toBe(true);
  await expectSame();
  expect(servers(pair.b)).toEqual(servers(pair.a));
});

test('recipient and password changes reach the standby without applying', async () => {
  const account = await createAccount(pair.a, 'password');
  await enable();
  expect(await canLogin(standby.url, account), 'the first password works on the standby').toBe(true);
  const pushesBefore = standby.pushes();

  // 共用實例的收件人由 pair.stop() 還原
  const recipient = `${unique('mail')}@example.invalid`;
  const mailSaved = await pair.a.post('/adminPage/upstream/upstreamOver', { mail: recipient, upstreamMonitor: 'false' });
  expect(mailSaved.success, `save the recipient: ${mailSaved.msg}`).toBe(true);
  await expect.poll(() => settingOf(pair.b, 'mail') === recipient, { message: 'the standby must get the recipient', timeout: RETRY_MS })
    .toBe(true);

  const pass = newPass();
  const oldHash = standbyHash(account);
  const passSaved = await pair.a.post('/adminPage/admin/changePassOver', { id: account.id, pass, auth: 'false' });
  expect(passSaved.success, `change the password: ${passSaved.msg}`).toBe(true);
  await expect.poll(() => standbyHash(account) !== oldHash, { message: 'the standby must get the new password', timeout: RETRY_MS })
    .toBe(true);
  expect(differentAccounts(), 'account columns that differ').toEqual([]);
  expect(await canLogin(standby.url, account), 'the old password is refused on the standby').toBe(false);
  expect(await canLogin(standby.url, { ...account, pass }), 'the new password works on the standby').toBe(true);

  // 帳號與郵件設定不必套用，也不會重送 9 類
  await expect.poll(async () => (await sync()).mailPending, { timeout: RETRY_MS }).toBe(false);
  await expectSame();
  expect(standby.pushes()).toBe(pushesBefore);
});
