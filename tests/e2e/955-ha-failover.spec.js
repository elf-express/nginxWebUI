/**
 * E-963（Spec E-955）：主備切換的端對端測試，主機與備機是兩個真的 nginxWebUI。
 * 保護的是跨兩台的結果：主機的一個操作在備機上留下什麼、被擋下時兩端是不是都沒寫入。
 * 單元測試抓不到：它的對方節點是假的，兩端的資料庫、ha/ 檔案與節點間的請求從不會同時是真的。
 * 沒有真的 keepalived 與 nginx：前者由 haService 代寫 ha/ 的檔案，備機的後者是 fixtures/e955-nginx/nginx。
 */
const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { adminIdByName, apiPost, createLimitedAdmin, fixturePass, login, loginAs } = require('./helpers');
const { VIP, startPair, settingsBoth, counts, withDb } = require('./e955-ha-helpers');

const HA = '/adminPage/remote/ha/';
const NO_CALLS = { apply: 0, release: 0, applyConf: 0 };

test.skip(process.platform === 'win32', '假 nginx 用 sh 腳本');

/** startPair() 的結果；beforeAll 失敗時是 undefined */
let pair;
/** 還原用的函式，後進先出。案例自己會呼叫 undoAll；中途失敗時剩下的由 afterEach 做完 */
const undo = [];

test.beforeAll(async () => {
  // 備機要啟動一個 JVM，預設的 60 秒在冷啟動時不夠
  test.setTimeout(180_000);
  pair = await startPair();
});

test.afterEach(undoAll);

test.afterAll(async () => {
  test.setTimeout(60_000);
  await pair?.stop();
});

/** 一步失敗仍做完其餘的，下一案才不會接到上一案的狀態 */
async function undoAll() {
  const errors = [];
  while (undo.length > 0) {
    try {
      await undo.pop()();
    } catch (err) {
      errors.push(err);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, `undo failed: ${errors.map((err) => err.message).join('; ')}`);
}

async function hostInfo(node) {
  const body = await node.post(`${HA}host`);
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

/** 主機現在語言的 remoteStr 訊息；{0} 的代入方式和產品相同 */
function text(key, ...args) {
  const template = pair.a.messages[`remoteStr.${key}`];
  if (template === undefined) throw new Error(`no message remoteStr.${key}`);
  return template.replace(/\{(\d+)\}/g, (whole, index) => args[index] ?? whole);
}

/** before 之後主機經代理多呼叫備機幾次 */
function added(before) {
  return Object.fromEntries(Object.entries(counts(pair)).map(([action, count]) => [action, count - before[action]]));
}

/** 開遠端節點頁，回傳備機那一列的啟用鈕。每一案登入後先呼叫它：沒有主備畫面的版本要失敗在這裡，不是別的地方 */
async function openRemotePage(page) {
  await page.goto('/adminPage/remote');
  const button = page.locator(`button[data-action="ha-enable"][data-row-id="${pair.b.remoteId}"]`);
  await expect(button, `${test.info().title}: the standby row needs a remoteStr.haEnable button (data-action="ha-enable")`)
    .toBeVisible({ timeout: 15_000 });
  await expect(button).toHaveText(text('haEnable'));
  return button;
}

async function openEnableDialog(page, button) {
  await button.click();
  const dialog = page.getByRole('dialog').filter({ has: page.locator('#ha-vip') });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function submitVip(dialog, vip) {
  await dialog.locator('#ha-vip').fill(vip);
  await dialog.getByRole('button', { name: text('haEnable'), exact: true }).click();
}

async function syncAll() {
  const body = await pair.a.post('/adminPage/remote/asyc', { fromId: 'local', remoteId: pair.b.remoteId, asycData: 'all' });
  expect(body.success, `sync everything to the standby: ${body.msg}`).toBe(true);
}

/** 先停主機，它會連備機一起解除；再停備機一次，只有備機寫成的時候也收得乾淨。沒有啟用時呼叫也會成功 */
async function disableBoth() {
  const failed = [];
  for (const node of [pair.a, pair.b]) {
    // 主機失敗時備機仍要停用，所以兩台都呼叫完才斷言
    const { success, msg } = await node.post(`${HA}disable`).catch((err) => ({ success: false, msg: err.message }));
    if (success !== true) failed.push(`${node.address}: ${msg}`);
  }
  expect(failed, 'ha/disable').toEqual([]);
}

/** 不經畫面啟用，給只需要「已啟用」當前置的地方 */
async function enable() {
  undo.push(disableBoth);
  const body = await pair.a.post(`${HA}enable`, { remoteId: pair.b.remoteId, vip: VIP });
  expect(body.success, `ha/enable: ${body.msg}`).toBe(true);
  const { a, b } = settingsBoth(pair);
  // 沒有設定檔的話，之後比對修改時間都是空的
  expect([a.conf.exists, b.conf.exists]).toEqual([true, true]);
}

test('pair starts and both report host info', async () => {
  const countsBefore = counts(pair);
  const settingsBefore = settingsBoth(pair);

  const hostA = await hostInfo(pair.a);
  const hostB = await hostInfo(pair.b);
  expect(hostA.hostFresh).toBe(true);
  expect(hostB.hostFresh).toBe(true);
  expect(hostA.interfaces).toEqual([{ name: 'lo', address: '127.0.0.1', prefix: 8 }]);
  expect(hostB.interfaces).toEqual([{ name: 'lo', address: '127.0.0.2', prefix: 8 }]);

  expect(settingsBoth(pair)).toEqual(settingsBefore);
  expect(counts(pair)).toEqual(countsBefore);
});

test('enables failover with only a VIP', async ({ page }) => {
  await login(page);
  const button = await openRemotePage(page);
  await syncAll();
  const before = settingsBoth(pair);
  const callsBefore = counts(pair);
  expect([before.a.conf.exists, before.b.conf.exists]).toEqual([false, false]);

  const dialog = await openEnableDialog(page, button);
  await expect(dialog.locator('input, select, textarea')).toHaveCount(1);
  await expect(dialog.getByLabel(text('haVip'), { exact: true })).toHaveAttribute('id', 'ha-vip');
  undo.push(disableBoth);
  await submitVip(dialog, VIP);
  await expect(dialog).toBeHidden({ timeout: 30_000 });

  const status = page.getByRole('region', { name: text('haStatus'), exact: true });
  const field = (name) => status.locator(`[data-field="${name}"]`);
  await expect(status).toContainText(text('haEnabled'));
  await expect(field('vip')).toHaveText(VIP);
  await expect(field('primary')).toHaveText(pair.a.address);
  await expect(field('standby')).toHaveText(pair.b.address);
  await expect(button).toBeDisabled();

  const after = settingsBoth(pair);
  expect(after.a).toMatchObject({ settings: { 'ha.enabled': 'true', 'ha.role': 'master', 'ha.vip': VIP }, conf: { exists: true } });
  expect(after.b).toMatchObject({ settings: { 'ha.enabled': 'true', 'ha.role': 'backup', 'ha.vip': VIP }, conf: { exists: true } });
  expect(added(callsBefore)).toEqual({ apply: 1, release: 0, applyConf: 1 });

  // 啟用後才選出持有者，和真的 keepalived 一樣。重新啟動服務會清掉 state.json，不留給下一案
  for (const { ha } of [pair.a, pair.b]) {
    undo.push(() => {
      // stop 會丟出服務先前的錯誤，這時也要重新啟動，之後的停用才等得到回執
      try {
        ha.stop();
      } finally {
        ha.start();
      }
    });
  }
  pair.a.ha.setState('MASTER');
  pair.b.ha.setState('BACKUP');
  // 頁面 30 秒才重讀一次，不等它
  await page.reload();
  await expect(field('holder')).toHaveText(`${text('haPrimary')} ${pair.a.address}`, { timeout: 15_000 });
});

test('blocks each of the ten checks and writes nothing', async ({ page }) => {
  // 十項各重開一次頁面並還原，另外完整啟用與停用兩次；冷啟動時預設的 60 秒不夠
  test.setTimeout(240_000);
  await login(page);
  await openRemotePage(page);
  await syncAll();
  const idle = settingsBoth(pair);
  expect([idle.a.conf.exists, idle.b.conf.exists]).toEqual([false, false]);
  /** 訊息裡的 {0}：備機是節點的位址與埠，主機是「本機」 */
  const peer = new URL(pair.proxy.url).host;

  /** 還原之後：沒有主備、兩端的服務都有新的回報、主機經代理連得到原本位址的備機 */
  async function expectIdle() {
    expect(settingsBoth(pair)).toEqual(idle);
    for (const node of [pair.a, pair.b]) {
      expect(await hostInfo(node)).toMatchObject({ hostFresh: true, enabled: false, releasePending: false });
    }
    await expect.poll(async () => {
      const { data } = await (await pair.a.root.get('/adminPage/remote/allTable')).json();
      const row = data.find(({ id }) => id === pair.b.remoteId);
      return { ip: row?.ip, status: row?.status };
    }, { timeout: 15_000 }).toEqual({ ip: pair.b.address, status: 1 });
  }

  /** attempt 送出一次並斷言訊息；兩端都不可以寫入，計數只准多出 calls。接著還原，確認回到 idle 才做下一項 */
  const blocked = (check, attempt, calls = {}) => test.step(`check ${check}`, async () => {
    const before = settingsBoth(pair);
    const callsBefore = counts(pair);
    await attempt();
    expect(settingsBoth(pair), `check ${check}: neither node may write`).toEqual(before);
    expect(added(callsBefore), `check ${check}: calls to the standby`).toEqual({ ...NO_CALLS, ...calls });
    await undoAll();
    await expectIdle();
  });

  const viaPage = (vip, message) => async () => {
    const dialog = await openEnableDialog(page, await openRemotePage(page));
    await submitVip(dialog, vip);
    await expect(dialog.getByRole('alert')).toHaveText(message, { timeout: 30_000 });
  };

  const viaPost = (api, message) => async () => {
    const res = await apiPost(api, `${HA}enable`, { form: { remoteId: pair.b.remoteId, vip: VIP }, timeout: 60_000 });
    expect(await res.json()).toMatchObject({ success: false, msg: message });
  };

  // 1 操作者不是超管。找不到節點也是同一個訊息，但第 2 項用同一個節點與 VIP 啟用成功，所以只可能是帳號
  const account = { name: `e955limited${Date.now()}`, pass: fixturePass('limited1234') };
  // 建立分成幾個請求，做到一半失敗時帳號也可能已經在了，所以先登記、還原時才查 id
  undo.push(async () => {
    const id = await adminIdByName(pair.a.root, account.name);
    if (!id) return;
    const deleted = await pair.a.post('/adminPage/admin/del', { id });
    expect(deleted.success, `delete the limited account: ${deleted.msg}`).toBe(true);
  });
  await createLimitedAdmin(pair.a.root, account);
  const limited = await loginAs(account.name, account.pass);
  expect(limited, 'login as the limited account').not.toBeNull();
  undo.push(() => limited.dispose());
  await blocked(1, viaPost(limited, text('noPermission')));

  // 2 已有一組主備。入口已停用，所以直接 POST；比的是「已啟用的設定沒被改」，還原就是停用
  await enable();
  await blocked(2, viaPost(pair.a.root, text('haExists')));

  // 3 VIP 等於主機自己的位址
  await blocked(3, viaPage(pair.a.address, text('haSamePrimary')));

  // 第 4、5 項的計數一定是 0（節點位址不指向代理、代理沒在聽），擋不住多呼叫；這兩項靠訊息與兩端快照把關
  // 4 節點登記的是網域。改位址要重新向節點授權，代理只聽 127.0.0.2，所以直接改資料列
  const setNodeIp = (ip) => withDb(pair.a.dataDir, (db) => db.prepare('UPDATE remote SET ip = ? WHERE id = ?')
    .run(ip, pair.b.remoteId));
  undo.push(() => setNodeIp(pair.b.address));
  setNodeIp('localhost');
  await blocked(4, viaPage(VIP, text('haDomain')));

  // 5 備機連不到
  undo.push(() => pair.proxy.down(false));
  await pair.proxy.down(true);
  await blocked(5, viaPage(VIP, text('haUnreachable', peer)));

  // 6 備機沒有 keepalived 服務。同一個訊息在第 10 項之後還會再查一次，applyConf 沒有增加就不是那一次
  undo.push(() => pair.b.ha.start());
  pair.b.ha.stop();
  fs.rmSync(path.join(pair.b.ha.dir, 'host.json'));
  await blocked(6, viaPage(VIP, text('haMissing', peer)));

  // 7 沒有和 VIP 同網段的網卡，主機先查；也會在第 10 項之後再查一次，區分方式同第 6 項
  await blocked(7, viaPage('192.0.2.100', text('haInterface', text('local'))));

  // 8 VIP 有人用。只讓備機那端回有人用：主機自己查到沒有，也要再問備機
  undo.push(() => pair.b.ha.setInUse(false));
  pair.b.ha.setInUse(true);
  await blocked(8, viaPage(VIP, text('haUsed')));

  // 9 全部同步之後主機又改過。套用之後也會用這個訊息，applyConf 沒有增加就不是那一次。刪掉這一筆就和同步時相同，不必重新同步
  const rule = `e955-check-9-${Date.now()}`;
  undo.push(async () => {
    const row = withDb(pair.a.dataDir, (db) => db.prepare('SELECT id FROM deny_allow WHERE name = ?').get(rule));
    // 新增失敗時沒有這一筆
    if (!row) return;
    const deleted = await pair.a.post('/adminPage/denyAllow/del', { id: row.id });
    expect(deleted.success, `delete the added rule: ${deleted.msg}`).toBe(true);
  });
  const saved = await pair.a.post('/adminPage/denyAllow/addOver', { name: rule, ip: '192.0.2.9', type: 'deny' });
  expect(saved.success, `add a rule on the primary: ${saved.msg}`).toBe(true);
  await blocked(9, viaPage(VIP, text('haSyncFirst')));

  // 10 備機重新載入 nginx 失敗。走到這裡也證明第 9 項已還原；原因要是備機回的「重新載入」那一步，不是檢查或替換
  undo.push(() => pair.b.nginx.fail('reload', false));
  pair.b.nginx.fail('reload');
  const escape = (literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const [head, tail] = text('haPreflight', pair.b.messages['remoteStr.haReload']).split('{0}').map(escape);
  await blocked(10, viaPage(VIP, new RegExp(`^${head}.*\\[emerg\\] e955 forced failure at reload.*${tail}$`)), { applyConf: 1 });

  // 十項都還原後，同一個節點與 VIP 要能啟用：前面每一次都是被那一項擋下的，也證明第 10 項已還原
  await enable();
});

test('snapshot catches a write and an extra call', async ({ page }) => {
  await login(page);
  await openRemotePage(page);
  await syncAll();
  await enable();

  for (const side of ['a', 'b']) {
    const before = settingsBoth(pair);
    const file = path.join(pair[side].ha.dir, 'keepalived.conf');
    const { atime, mtimeMs } = fs.statSync(file);
    // 只動修改時間：把同樣的內容再寫一次也要看得出來
    fs.utimesSync(file, atime, (mtimeMs + 1) / 1000);
    const after = settingsBoth(pair);
    expect(after, `a write on node ${side} must show`).not.toEqual(before);
    after[side].conf.mtimeNs = before[side].conf.mtimeNs;
    expect(after, `only the time on node ${side} changed`).toEqual(before);
  }

  // 和主機一樣用節點的 creditKey 經代理呼叫；設定沒有變，只有計數看得出來
  const before = settingsBoth(pair);
  const callsBefore = counts(pair);
  const { credit_key: creditKey } = withDb(pair.a.dataDir, (db) => db.prepare('SELECT credit_key FROM remote WHERE id = ?')
    .get(pair.b.remoteId));
  const res = await fetch(`${pair.proxy.url}${HA}applyConf`, { method: 'POST', body: new URLSearchParams({ creditKey }) });
  expect(await res.json()).toMatchObject({ success: true, obj: { ok: true } });
  expect(added(callsBefore)).toEqual({ ...NO_CALLS, applyConf: 1 });
  expect(settingsBoth(pair)).toEqual(before);
});
