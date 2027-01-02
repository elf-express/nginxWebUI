/**
 * E-963（Spec E-955）：主備切換的端對端測試，主機與備機是兩個真的 nginxWebUI。
 * 保護的是跨兩台的結果：主機的一個操作在備機上留下什麼、被擋下時兩端是不是都沒寫入。
 * 單元測試抓不到：它的對方節點是假的，兩端的資料庫、ha/ 檔案與節點間的請求從不會同時是真的。
 * 沒有真的 keepalived 與 nginx：前者由 haService 代寫 ha/ 的檔案，備機的後者是 fixtures/e955-nginx/nginx。
 */
const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const {
  adminIdByName, apiPost, createLimitedAdmin, csrfPost, fixturePass, login, loginAs, newSessionAs,
} = require('./helpers');
const {
  VIP, startPair, startPairProxies, settingsBoth, counts, observed, withDb, readIfExists, applyNginx, settingOf, reregisterStandby,
  statusVia, enableByRequest,
} = require('./e955-ha-helpers');
const { copyPemPair } = require('./fixtures/e553-pem');

const HA = '/adminPage/remote/ha/';
const NO_CALLS = { apply: 0, release: 0, applyConf: 0 };

// 登入與登記節點的請求帶有密碼，失敗時也不可以留在 trace 裡；截圖與錄影看不到密碼，照樣保留
test.use({ trace: 'off' });

test.skip(process.platform !== 'linux',
  '只在 Linux 跑：計數代理聽 127.0.0.2，需要整段 127/8 都在 loopback（macOS 預設只有 127.0.0.1）；假 nginx 是 sh 腳本');

/** startPair() 的結果；beforeAll 失敗時是 undefined */
let pair;
/** 還原用的函式，後進先出。案例自己會呼叫 undoAll；中途失敗時剩下的由 afterEach 做完 */
const undo = [];

test.beforeAll(async () => {
  // 備機要啟動一個 JVM，預設的 60 秒在冷啟動時不夠
  test.setTimeout(180_000);
  pair = await startPair();
});

test.afterEach(async ({}, testInfo) => {
  try {
    // 要在還原之前讀，還原後就不是失敗當時的樣子
    if (pair && testInfo.status !== testInfo.expectedStatus) {
      await testInfo.attach('ha-observed', {
        body: JSON.stringify(await observed(pair), null, 2), contentType: 'application/json',
      });
    }
  } finally {
    await undoAll();
  }
});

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

const statusRegion = (page) => page.getByRole('region', { name: text('haStatus'), exact: true });
/** 狀態區裡一欄的值：vip、holder、primary、standby、config */
const statusField = (page, name) => statusRegion(page).locator(`[data-field="${name}"]`);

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

/** 還原時重新啟動兩端的 keepalived 服務，會清掉 state.json，持有者不留給下一案。用 setState 之前呼叫 */
function resetStatesOnUndo() {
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
}

/** 在主機建一個受限帳號，回傳 { id, name, pass } */
async function limitedAccount() {
  const account = { name: `e955limited${Date.now()}`, pass: fixturePass('limited1234') };
  // 建立分成幾個請求，做到一半失敗時帳號也可能已經在了，所以先登記、還原時才查 id
  undo.push(async () => {
    const id = await adminIdByName(pair.a.root, account.name);
    if (!id) return;
    const deleted = await pair.a.post('/adminPage/admin/del', { id });
    expect(deleted.success, `delete the limited account: ${deleted.msg}`).toBe(true);
  });
  return { ...account, id: await createLimitedAdmin(pair.a.root, account) };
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

  await expect(statusRegion(page)).toContainText(text('haEnabled'));
  await expect(statusField(page, 'vip')).toHaveText(VIP);
  await expect(statusField(page, 'primary')).toHaveText(pair.a.address);
  await expect(statusField(page, 'standby')).toHaveText(pair.b.address);
  await expect(button).toBeDisabled();

  const after = settingsBoth(pair);
  expect(after.a).toMatchObject({ settings: { 'ha.enabled': 'true', 'ha.role': 'master', 'ha.vip': VIP }, conf: { exists: true } });
  expect(after.b).toMatchObject({ settings: { 'ha.enabled': 'true', 'ha.role': 'backup', 'ha.vip': VIP }, conf: { exists: true } });
  expect(added(callsBefore)).toEqual({ apply: 1, release: 0, applyConf: 1 });

  // 啟用後才選出持有者，和真的 keepalived 一樣
  resetStatesOnUndo();
  pair.a.ha.setState('MASTER');
  pair.b.ha.setState('BACKUP');
  // 頁面 30 秒才重讀一次，不等它
  await page.reload();
  await expect(statusField(page, 'holder')).toHaveText(`${text('haPrimary')} ${pair.a.address}`, { timeout: 15_000 });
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
  const account = await limitedAccount();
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

test('shows holder and config states', async ({ page }) => {
  // 開頁四次，另外完整啟用、從畫面同步與停用各一次；冷啟動時預設的 60 秒不夠
  test.setTimeout(120_000);
  await login(page);
  await openRemotePage(page);
  await syncAll();
  await enable();
  const before = settingsBoth(pair);
  const callsBefore = counts(pair);

  // 頁面 30 秒才重讀一次，每次改完都重新載入，不等它
  resetStatesOnUndo();
  pair.a.ha.setState('MASTER');
  pair.b.ha.setState('BACKUP');
  await page.reload();
  await expect(statusField(page, 'holder')).toHaveText(`${text('haPrimary')} ${pair.a.address}`, { timeout: 15_000 });
  await expect(statusField(page, 'config')).toHaveText(text('haMatch'));

  pair.a.ha.setState('BACKUP');
  pair.b.ha.setState('MASTER');
  await page.reload();
  await expect(statusField(page, 'holder')).toHaveText(`${text('haStandby')} ${pair.b.address}`, { timeout: 15_000 });

  const serverName = `e955-${Date.now()}.invalid`;
  const serverIn = (node) => withDb(node.dataDir, (db) => db.prepare('SELECT id FROM server WHERE server_name = ?').get(serverName));
  undo.push(async () => {
    const row = serverIn(pair.a);
    // 新增失敗時沒有這一筆
    if (!row) return;
    const deleted = await pair.a.post('/adminPage/server/del', { id: row.id });
    expect(deleted.success, `delete the added reverse proxy: ${deleted.msg}`).toBe(true);
  });
  const saved = await pair.a.post('/adminPage/server/addOver', {
    serverJson: JSON.stringify({ proxyType: 0, serverName, listen: '18993', enable: true }), serverParamJson: '[]', locationJson: '[]',
  });
  expect(saved.success, `add a reverse proxy on the primary: ${saved.msg}`).toBe(true);
  // 從這次載入起不排頁面的 30 秒定期重讀（RemotePage.vue 的 HA_POLL_MS），之後狀態區只能靠同步完的那次重讀更新
  await page.addInitScript(() => {
    const { setInterval } = window;
    window.e955SkippedPolls = 0;
    window.setInterval = (handler, ms, ...args) => {
      if (ms !== 30_000) return setInterval.call(window, handler, ms, ...args);
      window.e955SkippedPolls += 1;
      return 0;
    };
  });
  await page.reload();
  const hint = text('haSync', text('asycSelect'));
  await expect(statusField(page, 'config')).toHaveText(text('haDifferent'), { timeout: 15_000 });
  await expect(statusRegion(page)).toContainText(hint);
  expect(await page.evaluate(() => window.e955SkippedPolls), 'the 30-second status poll must be off').toBe(1);
  expect(serverIn(pair.b), 'the standby does not have it yet').toBeUndefined();

  // 只同步反向代理那一類，由本機到備機
  await page.locator('.spa-toolbar [data-action="asyc"]').click();
  const dialog = page.locator('.ant-modal-content:visible').filter({ has: page.locator('#asyc-from') });
  const dropdown = page.locator('.ant-select-dropdown:visible');
  await dialog.locator('.ant-select:has(#asyc-from) .ant-select-selector').click();
  await dropdown.getByText(text('local'), { exact: true }).click();
  await expect(dropdown).toHaveCount(0);
  await dialog.locator('.ant-select:has(#asyc-to) .ant-select-selector').click();
  await dropdown.locator('.ant-select-tree-treenode').filter({ hasText: pair.b.address }).locator('.ant-select-tree-checkbox').click();
  // 多選的下拉選完不會自己收起來
  await dialog.locator('.ant-modal-title').click();
  await expect(dropdown).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: text('dataServer'), exact: true }).check();
  await dialog.locator('.ant-modal-footer .ant-btn-primary').click();
  await page.locator('.ant-modal-confirm:visible .ant-btn-primary').click();

  // 同步視窗還開著，沒有重新載入，定期重讀也關了：同步完狀態區要自己更新
  await expect(statusField(page, 'config')).toHaveText(text('haMatch'), { timeout: 15_000 });
  await expect(statusRegion(page)).not.toContainText(hint);
  await expect(dialog).toBeVisible();
  expect(serverIn(pair.b), 'the standby received it').toBeDefined();

  // 切換持有者與同步都不可以動到配對
  expect(settingsBoth(pair)).toEqual(before);
  expect(added(callsBefore)).toEqual(NO_CALLS);
});

test('names the standby node in zh-TW sync hints', async ({ page }) => {
  // 完整啟用、切換語言、開頁與從畫面同步各一次；冷啟動時預設的 60 秒不夠
  test.setTimeout(120_000);
  await login(page);
  await openRemotePage(page);
  await syncAll();
  await enable();

  // 語言是整台主機的設定，其他案例讀的是簡中訊息，一定要切回
  undo.push(async () => {
    const restored = await pair.a.post('/adminPage/login/changeLang', { lang: 'zh' });
    expect(restored.success, `restore the language: ${restored.msg}`).toBe(true);
  });
  await page.getByRole('button', { name: /^(切换语言|切換語言|Change language)/ }).click();
  const langDialog = page.getByRole('dialog', { name: /^(切换语言|切換語言|Change language)$/ });
  await langDialog.locator('label').filter({ has: page.getByRole('radio', { name: '繁體中文' }) }).click();
  // antd 會在兩個中文字的按鈕文字間插入空白
  await langDialog.getByRole('button', { name: /^(提\s*交|Submit)$/ }).click();
  const region = page.getByRole('region', { name: '主備狀態', exact: true });
  await expect(region).toBeVisible({ timeout: 15_000 });

  const serverName = `e972-${Date.now()}.invalid`;
  const serverIn = (node) => withDb(node.dataDir, (db) => db.prepare('SELECT id FROM server WHERE server_name = ?').get(serverName));
  undo.push(async () => {
    const row = serverIn(pair.a);
    // 新增失敗時沒有這一筆
    if (!row) return;
    const deleted = await pair.a.post('/adminPage/server/del', { id: row.id });
    expect(deleted.success, `delete the added reverse proxy: ${deleted.msg}`).toBe(true);
  });
  const saved = await pair.a.post('/adminPage/server/addOver', {
    serverJson: JSON.stringify({ proxyType: 0, serverName, listen: '18994', enable: true }), serverParamJson: '[]', locationJson: '[]',
  });
  expect(saved.success, `add a reverse proxy on the primary: ${saved.msg}`).toBe(true);
  await page.reload();
  await expect(region).toContainText('把有差異的項目同步到備機節點', { timeout: 15_000 });
  await expect(region).not.toContainText('這台節點');

  // 只同步沒有差異的 upstream：兩台仍不一致，提示改成部分同步那一句
  await page.locator('.spa-toolbar [data-action="asyc"]').click();
  const dialog = page.locator('.ant-modal-content:visible').filter({ has: page.locator('#asyc-from') });
  const dropdown = page.locator('.ant-select-dropdown:visible');
  await dialog.locator('.ant-select:has(#asyc-from) .ant-select-selector').click();
  await dropdown.getByText('本地', { exact: true }).click();
  await expect(dropdown).toHaveCount(0);
  await dialog.locator('.ant-select:has(#asyc-to) .ant-select-selector').click();
  await dropdown.locator('.ant-select-tree-treenode').filter({ hasText: pair.b.address }).locator('.ant-select-tree-checkbox').click();
  // 多選的下拉選完不會自己收起來
  await dialog.locator('.ant-modal-title').click();
  await expect(dropdown).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: '負載均衡upstream', exact: true }).check();
  await dialog.locator('.ant-modal-footer .ant-btn-primary').click();
  await page.locator('.ant-modal-confirm:visible .ant-btn-primary').click();

  await expect(region).toContainText('仍有項目不一致', { timeout: 15_000 });
  await expect(region).toContainText('同步到備機節點');
  await expect(region).not.toContainText('這台節點');
  await expect(dialog).toBeVisible();
});

test('retries a pending certificate push', async ({ page }) => {
  // 等失敗、等提示、等重試、等提示消失各可能跨過一輪 30 秒的排程或頁面重讀，再加啟用與兩次登記節點
  test.setTimeout(300_000);
  await login(page);
  await openRemotePage(page);

  // 續期的憑證只推給用專用授權配對的備機，所以兩台走 request、confirm 啟用，主機經 standby 的代理連備機。
  // 畫面的啟用鈕要有節點列，所以另外登記一個；其他案例也要用它，結束時再登記一次（帳號同步會讓 creditKey 失效）
  undo.push(() => reregisterStandby(pair));
  const proxies = await startPairProxies(pair);
  undo.push(() => proxies.close());
  const { primary, standby } = proxies;
  await reregisterStandby(pair);

  // 先把舊的檔案同步給備機，再把主機的換成新的，路徑不變，和續期之後一樣
  const certId = `e955cert${Date.now()}`;
  const domain = `${certId}.invalid`;
  const names = ['e955.pem', 'e955.key'];
  const certRoot = path.join(pair.a.dataDir, 'cert');
  const dir = path.join(certRoot, domain);
  // 主機原本沒有 cert/ 就整個刪掉
  const leftover = fs.existsSync(certRoot) ? dir : certRoot;
  undo.push(() => fs.rmSync(leftover, { recursive: true, force: true }));
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) fs.writeFileSync(path.join(dir, name), `e955 old ${name}\n`);
  undo.push(() => withDb(pair.a.dataDir, (db) => db.prepare('DELETE FROM cert WHERE id = ?').run(certId)));
  const now = String(Date.now());
  // type 1 是手動上傳：續期排程只看 0 與 2，不會動到它
  withDb(pair.a.dataDir, (db) => db.prepare(`INSERT INTO cert(id, domain, pem, key, type, encryption, auto_renew, create_time, update_time)
    VALUES(?, ?, ?, ?, '1', 'RSA', '0', ?, ?)`).run(certId, domain, ...names.map((name) => path.join(dir, name)), now, now));
  // 啟用時送的是已經套用的那一份
  await applyNginx(pair.a);
  undo.push(disableBoth);
  await enableByRequest(proxies);

  /** 一台在同一個相對路徑的 pem 與 key；都是 ASCII，字串相同就是位元組相同。備機換檔時會先刪目錄，讀不到的是 null */
  const certFiles = (node) => JSON.stringify(names.map((name) => readIfExists(path.join(node.dataDir, 'cert', domain, name))));
  const oldFiles = certFiles(pair.b);
  expect(oldFiles).toBe(JSON.stringify(names.map((name) => `e955 old ${name}\n`)));
  copyPemPair(dir, ...names);
  const newFiles = certFiles(pair.a);
  expect(newFiles === oldFiles, 'the primary must have other files than the standby').toBe(false);
  /** 只回哪一份，失敗訊息才不會印出私鑰 */
  const standbyFiles = () => {
    const files = certFiles(pair.b);
    if (files === oldFiles) return 'old';
    return files === newFiles ? 'new' : 'other';
  };

  /** 兩端 cert 的同步編號；基準的值是 <編號>:<指紋>。備機的由它自己在套用成功後寫入，就是對端的回執 */
  const syncIds = () => ({
    a: settingOf(pair.a, `ha.sync.${settingOf(pair.a, 'ha.peerId')}.cert`)?.split(':')[0],
    b: settingOf(pair.b, 'ha.sync.self.cert')?.split(':')[0],
  });
  const reloads = () => pair.b.nginx.calls().filter(({ step }) => step === 'reload');

  // 頁面讀到已啟用才會開始每 30 秒重讀，所以啟用後重開一次；之後都不重新整理
  await openRemotePage(page);
  await expect(statusField(page, 'config')).toHaveText(text('haMatch'), { timeout: 15_000 });
  const before = settingsBoth(pair);
  const callsBefore = standby.counts();
  const pushesBefore = standby.pushes();
  const applyPending = async () => (await statusVia(primary)).applyPending;
  expect(await applyPending()).toEqual([]);

  undo.push(() => standby.down(false));
  await standby.down(true);
  // 產品也是在同一個交易寫這兩鍵；停用時會清掉，不必另外還原
  withDb(pair.a.dataDir, (db) => {
    const insert = db.prepare('INSERT INTO setting(id, key, value, create_time, update_time) VALUES(?, ?, ?, ?, ?)');
    db.exec('BEGIN IMMEDIATE');
    insert.run(`${certId}-ids`, 'ha.certPushIds', certId, now, now);
    insert.run(`${certId}-pending`, 'ha.certPushPending', 'true', now, now);
    db.exec('COMMIT');
  });
  await expect(statusRegion(page)).toContainText(text('haCertPending'), { timeout: 90_000 });
  await expect(statusField(page, 'config')).toHaveText(text('haDifferent'));
  await expect(statusRegion(page)).not.toContainText(text('haUndetermined'));
  // 上面的提示只看清單；排程真的推過而且失敗，才會把 cert 記成還沒確認套用
  await expect.poll(applyPending, { message: 'the push must fail while the standby is unreachable', timeout: 75_000 })
    .toEqual(['cert']);
  expect(standby.pushes(), 'nothing may reach the standby').toBe(pushesBefore);

  // 恢復連線之前的樣子；舊編號與舊檔要真的在，之後的「換成新的」才有意義
  const oldIds = syncIds();
  expect(oldIds.b).toMatch(/^[0-9a-f-]{36}$/);
  expect(oldIds.a).toBe(oldIds.b);
  expect(standbyFiles()).toBe('old');
  const reloadsBefore = reloads().length;

  await standby.down(false);

  // 1 備機有新的回執。逾時的訊息會帶出最後一次看到的編號與檔案，沒有重試時兩個都是 old
  const receipt = () => {
    const id = syncIds().b;
    if (!id) return 'no';
    return id === oldIds.b ? 'old' : 'new';
  };
  await expect.poll(() => `${receipt()} receipt, ${standbyFiles()} files`, {
    message: 'the standby must confirm the retried push with a new sync id', timeout: 90_000,
  }).toMatch(/^new receipt/);
  // 2 備機的檔案和主機的相同
  expect(standbyFiles()).toBe('new');
  // 3 剛好重新載入一次，而且成功；主機也只重送一次
  expect(reloads().slice(reloadsBefore)).toEqual([{ step: 'reload', ok: true }]);
  expect(standby.pushes() - pushesBefore, 'the retried push').toBe(1);
  // 4 主機收到回執之後才清，比備機晚一點；基準也換成新的編號
  await expect.poll(() => [settingOf(pair.a, 'ha.certPushIds'), settingOf(pair.a, 'ha.certPushPending')], { timeout: 15_000 })
    .toEqual([null, null]);
  const newIds = syncIds();
  expect(newIds.a).toBe(newIds.b);
  expect(newIds.a).not.toBe(oldIds.a);
  expect(await applyPending()).toEqual([]);
  // 5 頁面自己重讀之後提示消失；同時要是一致，才不是因為讀取失敗而沒有提示
  await expect(statusField(page, 'config')).toHaveText(text('haMatch'), { timeout: 45_000 });
  await expect(statusRegion(page)).not.toContainText(text('haCertPending'));

  // 推送不可以動到配對，也不走啟用與解除的端點
  expect(settingsBoth(pair)).toEqual(before);
  expect(standby.counts()).toEqual(callsBefore);
});

test('disables on both nodes', async ({ page }) => {
  // 啟用與停用各三次，其中一次要等滿備機 10 秒的回執上限；預設的 60 秒不夠
  test.setTimeout(150_000);
  await login(page);
  await openRemotePage(page);
  await syncAll();
  const idle = settingsBoth(pair);
  expect([idle.a.conf.exists, idle.b.conf.exists]).toEqual([false, false]);
  const results = { haDisabled: text('haDisabled'), haPrimaryOnly: text('haPrimaryOnly', pair.b.address), haPartial: text('haPartial') };

  /**
   * 從已啟用開始，arrange 造好備機的狀況後從畫面停用；shown 是要顯示的結果，沒列的不可以出現。
   * 主機每次都要解除。standby 是備機停用後的樣子：left 還在配對裡、releasePending 還沒確認放掉 VIP
   */
  const disables = (title, { arrange, shown, calls, standby }) => test.step(title, async () => {
    await enable();
    const start = await openRemotePage(page);
    const stop = page.locator('button[data-action="ha-disable"]');
    await expect(stop).toBeVisible({ timeout: 15_000 });
    await expect(start, `${title}: already enabled`).toBeDisabled();
    const enabled = settingsBoth(pair);
    const callsBefore = counts(pair);
    await arrange?.();

    await stop.click();
    const dialog = page.getByRole('dialog').filter({ has: page.locator('#ha-disable-impact') });
    await dialog.getByRole('button', { name: text('haDisable'), exact: true }).click();
    // 結果和關窗是同一次更新，視窗關了就看得到全部的結果
    await expect(dialog).toBeHidden({ timeout: 40_000 });
    for (const [key, message] of Object.entries(results)) {
      await expect(page.getByText(message, { exact: true }), `${title}: remoteStr.${key}`).toHaveCount(shown.includes(key) ? 1 : 0);
    }
    await expect(statusRegion(page), `${title}: the status region goes away`).toHaveCount(0, { timeout: 15_000 });
    // 同一頁、不重新載入。備機沒解除或沒放掉 VIP 時也可以按：Spec 是由啟用前檢查擋下並說明原因，不是讓按鈕失效
    await expect(start, `${title}: can be enabled again`).toBeEnabled();

    expect(settingsBoth(pair), title).toEqual({ a: idle.a, b: standby.left ? enabled.b : idle.b });
    expect(added(callsBefore), title).toEqual({ ...NO_CALLS, ...calls });
    expect((await hostInfo(pair.a)).releasePending, title).toBe(false);
    expect((await hostInfo(pair.b)).releasePending, title).toBe(standby.releasePending);

    // 還原之後兩端都要真的回到未啟用，下一種情形才是從頭開始
    await undoAll();
    expect(settingsBoth(pair), `${title}: undone`).toEqual(idle);
    for (const node of [pair.a, pair.b]) {
      expect(await hostInfo(node), `${title}: undone`).toMatchObject({ enabled: false, releasePending: false });
    }
  });

  await disables('both nodes confirm', {
    shown: ['haDisabled'], calls: { release: 1 }, standby: { left: false, releasePending: false },
  });

  await disables('the standby answers but keeps the VIP', {
    arrange: () => {
      undo.push(async () => {
        pair.b.ha.holdVip(false);
        // 要等到回執確認，之後的停用才會成功
        await expect.poll(async () => (await hostInfo(pair.b)).releasePending, { timeout: 15_000 }).toBe(false);
      });
      pair.b.ha.holdVip(true);
    },
    shown: ['haPartial'], calls: { release: 1 }, standby: { left: false, releasePending: true },
  });

  // 代理沒在聽，計數一定是 0；沒有碰到備機是靠它的設定與設定檔都沒變來確認
  await disables('the standby is unreachable', {
    arrange: async () => {
      undo.push(() => pair.proxy.down(false));
      await pair.proxy.down(true);
    },
    shown: ['haPrimaryOnly', 'haPartial'], calls: {}, standby: { left: true, releasePending: false },
  });
});

test('limited admin reads status but cannot operate', async ({ browser }) => {
  // 要建帳號與群組、全部同步、啟用，再另開一個登入；光是啟用一個請求的上限就有 60 秒，和預設相同
  test.setTimeout(120_000);
  // 受限帳號只看得到自己群組的節點：把備機放進它的群組，那一列有出現，「沒有啟用鈕」才有意義
  const account = await limitedAccount();
  const groupName = `e955-group-${Date.now()}`;
  const groupId = async () => {
    const { data } = await (await pair.a.root.get('/adminPage/remote/allTable')).json();
    return data.find(({ type, descr }) => type === 1 && descr === groupName)?.id;
  };
  undo.push(async () => {
    const id = await groupId();
    if (!id) return;
    // 刪群組時產品會把裡面的節點移回未分組
    const deleted = await pair.a.post('/adminPage/remote/delGroup', { id });
    expect(deleted.success, `delete the group: ${deleted.msg}`).toBe(true);
  });
  const grouped = await pair.a.post('/adminPage/remote/addGroupOver', { name: groupName, parentId: '' });
  expect(grouped.success, `add a group: ${grouped.msg}`).toBe(true);
  const parentId = await groupId();
  expect(parentId, 'the added group').toBeTruthy();
  const assigned = await pair.a.post('/adminPage/admin/addOver', { id: account.id, name: account.name, api: 'false', type: '1', parentId });
  expect(assigned.success, `assign the group: ${assigned.msg}`).toBe(true);
  // 從端點改節點要重新授權，所以直接改資料列
  withDb(pair.a.dataDir, (db) => db.prepare('UPDATE remote SET parent_id = ? WHERE id = ?').run(parentId, pair.b.remoteId));

  await syncAll();
  await enable();
  const before = settingsBoth(pair);
  const callsBefore = counts(pair);

  const context = await newSessionAs(browser, account.name, account.pass);
  undo.push(() => context.close());
  const page = await context.newPage();
  await page.goto('/adminPage/remote');
  await expect(statusRegion(page), `${test.info().title}: the page needs the failover status region (remoteStr.haStatus)`)
    .toBeVisible({ timeout: 15_000 });
  await expect(statusRegion(page)).toContainText(text('haEnabled'));
  await expect(statusField(page, 'vip')).toHaveText(VIP);
  await expect(statusField(page, 'primary')).toHaveText(pair.a.address);
  await expect(statusField(page, 'standby')).toHaveText(pair.b.address);
  await expect(statusField(page, 'config')).toHaveText(text('haMatch'));

  await expect(page.locator(`button[data-action="edit"][data-row-id="${pair.b.remoteId}"]`), 'the standby row').toBeVisible();
  await expect(page.locator('[data-action="ha-enable"], [data-action="ha-disable"]')).toHaveCount(0);

  for (const [action, form] of [['enable', { remoteId: pair.b.remoteId, vip: VIP }], ['disable', {}]]) {
    const res = await csrfPost(page, `${HA}${action}`, { form, timeout: 60_000 });
    expect(await res.json(), `ha/${action}`).toMatchObject({ success: false, msg: text('noPermission') });
  }
  expect(settingsBoth(pair)).toEqual(before);
  expect(added(callsBefore)).toEqual(NO_CALLS);
});
