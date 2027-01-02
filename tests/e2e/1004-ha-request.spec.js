/**
 * E-1004（Spec E-1003）：兩台各自輸入相同的三個 IP 就啟用主備，不必先登記伺服器。只用 API，畫面由 E-1005 測。
 * 主機與備機是兩個真的 nginxWebUI，保護的是跨兩台的結果：授權、來源位址與背景啟用都是真的經過 HTTP。
 * 單元測試抓不到：那裡沒有 AppFilter、Solon 的注入與排程，來源位址也是替身給的。
 * 整支共用一對實例；每一案自己送出要求，結束時兩台都停用，所以不依賴順序，也可以單獨跑。
 */
const { test, expect } = require('@playwright/test');
const {
  VIP, HA_PATH, startPair, startPairProxies, newCreditKey, observed, pairingOf, sameKey, withDb,
} = require('./e955-ha-helpers');

const WRONG_VIP = '127.0.0.101';
/** 沒有啟用、也沒有留下授權的樣子 */
const NOT_PAIRED = {
  enabled: false, role: null, vip: null, selfIp: null, peerIp: null, peerProtocol: null, peerPort: null,
  pairKey: false, incomingKey: false, conf: false,
};

// 登入的請求帶有密碼，失敗時也不可以留在 trace 裡
test.use({ trace: 'off' });

test.skip(process.platform !== 'linux',
  '只在 Linux 跑：代理聽 127.0.0.2 與 127.0.0.3，需要整段 127/8 都在 loopback（macOS 預設只有 127.0.0.1）；假 nginx 是 sh 腳本');

/** beforeAll 中途失敗時是 undefined */
let pair;
let proxies;
/** 經代理操作的兩台 */
let primary;
let standby;

test.beforeAll(async () => {
  // 備機要啟動一個 JVM，預設的 60 秒在冷啟動時不夠
  test.setTimeout(180_000);
  pair = await startPair();
  proxies = await startPairProxies(pair);
  ({ primary, standby } = proxies);
});

test.beforeEach(() => {
  // 背景啟用要兩台互相呼叫好幾次，結束時還要停用兩台；冷啟動時預設的 60 秒不夠
  test.setTimeout(180_000);
});

test.afterEach(async ({}, testInfo) => {
  if (!proxies) return;
  // 要在還原之前讀，還原後就不是失敗當時的樣子
  if (testInfo.status !== testInfo.expectedStatus) {
    try {
      const pairing = { primary: pairingOrError(primary), standby: pairingOrError(standby) };
      await testInfo.attach('ha-observed', {
        body: JSON.stringify({ ...await observed(pair), pairing }, null, 2),
        contentType: 'application/json',
      });
    } catch (err) {
      // 診斷只是附帶的：不可以多報一個錯，也不可以擋住下面的停用
      console.warn(`cannot attach ha-observed: ${firstLine(err)}`);
    }
  }
  await disableBoth();
});

test.afterAll(async () => {
  test.setTimeout(60_000);
  try {
    await proxies?.close();
  } finally {
    await pair?.stop();
  }
});

/** 第二行起可能是請求紀錄，裡面有 cookie */
const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

/** 只給診斷用：讀不到的那一台放 error，另一台照樣留著 */
function pairingOrError(node) {
  try {
    return pairingOf(node);
  } catch (err) {
    return { error: firstLine(err) };
  }
}

/** 送出一個動作並回傳 JSON；沒有這個端點的版本要失敗在這裡（HTTP 404） */
async function call(node, action, form) {
  const res = await node.send(action, form);
  expect(res.status(), `ha/${action} on ${node.address}: HTTP status`).toBe(200);
  return res.json();
}

async function statusOf(node) {
  const body = await call(node, 'status');
  expect(body.success, `ha/status on ${node.address}: ${body.msg}`).toBe(true);
  return body.obj;
}

/** 變成 off 時帶上原因，等不到「已啟用」的失敗訊息才看得出停在哪一步 */
async function phaseOf(node) {
  const { phase, lastResult } = await statusOf(node);
  return phase === 'off' && lastResult ? `off ${JSON.stringify(lastResult)}` : phase;
}

/** 一台現在語言的 remoteStr 訊息 */
function text(node, key) {
  const message = node.messages[`remoteStr.${key}`];
  if (message === undefined) throw new Error(`no message remoteStr.${key}`);
  return message;
}

/** 管理者在一台上填的三個 IP */
const entered = (vip = VIP) => ({ primaryIp: primary.address, standbyIp: standby.address, vip });

/** 在主機送出要求；每一案都從這裡開始 */
async function sendRequest() {
  const body = await call(primary, 'request', entered());
  expect(body.success, `ha/request: ${body.msg}`).toBe(true);
  expect(body.obj).toEqual({ fields: {}, phase: 'pending' });
}

async function expectPhases(onPrimary, onStandby) {
  expect({ primary: (await statusOf(primary)).phase, standby: (await statusOf(standby)).phase })
    .toEqual({ primary: onPrimary, standby: onStandby });
}

function expectNotPaired() {
  expect({ primary: pairingOf(primary), standby: pairingOf(standby) }).toEqual({ primary: NOT_PAIRED, standby: NOT_PAIRED });
}

/** 停用會一起清掉還沒完成的要求；沒有啟用時呼叫也會成功。啟用中不能停用，所以先等它收尾 */
async function disableBoth() {
  const failed = [];
  // 主機等不到收尾或停用失敗時備機仍要停用，所以兩台都呼叫完才斷言
  try {
    await expect.poll(async () => (await statusOf(primary)).phase, { message: 'the primary must stop enabling', timeout: 60_000 })
      .not.toBe('enabling');
  } catch (err) {
    failed.push(`${primary.address}: ${firstLine(err)}`);
  }
  for (const node of [primary, standby]) {
    try {
      const { success, msg } = await call(node, 'disable');
      if (success !== true) failed.push(`${node.address}: ${msg}`);
    } catch (err) {
      failed.push(`${node.address}: ${firstLine(err)}`);
    }
  }
  expect(failed, 'ha/disable').toEqual([]);
}

test('matching addresses enable both nodes without registering one', async () => {
  const registered = withDb(primary.dataDir, (db) => db.prepare('SELECT COUNT(*) AS n FROM remote WHERE ip = ?').get(standby.address).n);
  expect(Number(registered), 'the standby is not a registered node').toBe(0);
  const reloads = () => pair.b.nginx.calls().filter(({ step }) => step === 'reload');
  const reloadsBefore = reloads().length;
  const callsBefore = standby.counts();

  await sendRequest();
  expect(await statusOf(primary)).toMatchObject({
    phase: 'pending', enabled: false, candidates: [{ address: primary.address, prefix: 8 }],
  });
  // 備機只知道是誰送來的；備 IP 與 VIP 要由它的管理者再輸入一次
  const incoming = await statusOf(standby);
  expect(incoming).toMatchObject({ phase: 'incoming', enabled: false, candidates: [{ address: standby.address, prefix: 8 }] });
  expect(incoming.request).toEqual({ requesterIp: primary.address, remainingSeconds: expect.any(Number) });
  expectNotPaired();

  const confirmed = await call(standby, 'confirm', entered());
  expect(confirmed.success, `ha/confirm: ${confirmed.msg}`).toBe(true);
  // 主機收下就回覆，在背景啟用
  await expect.poll(() => phaseOf(primary), { message: 'the primary must finish enabling', timeout: 90_000 }).toBe('enabled');
  expect(await phaseOf(standby)).toBe('enabled');

  const shared = { enabled: true, vip: VIP, peerProtocol: 'http', peerPort: new URL(primary.url).port, pairKey: true, incomingKey: false, conf: true };
  // 主機先存設定才寫設定檔，所以變成「已啟用」之後檔案可能晚一點才出現
  await expect.poll(() => pairingOf(primary), { timeout: 15_000 })
    .toEqual({ ...shared, role: 'master', selfIp: primary.address, peerIp: standby.address });
  expect(pairingOf(standby)).toEqual({ ...shared, role: 'backup', selfIp: standby.address, peerIp: primary.address });
  expect(sameKey(primary, standby), 'both nodes keep the same key').toBe(true);
  // 備機真的套用過一次 nginx 設定，寫入也只有一次
  expect(reloads().slice(reloadsBefore)).toEqual([{ step: 'reload', ok: true }]);
  const callsAfter = standby.counts();
  expect(Object.fromEntries(Object.entries(callsAfter).map(([action, count]) => [action, count - callsBefore[action]])))
    .toEqual({ apply: 1, release: 0, applyConf: 1 });

  // 啟用之後主機仍用這把授權問得到備機
  expect(await statusOf(primary)).toMatchObject({ role: 'master', lastResult: null, peer: { reachable: true, enabled: true, role: 'backup' } });

  // 停用也用它請備機解除，兩台都不留下授權
  const disabled = await call(primary, 'disable');
  expect(disabled.success, `ha/disable: ${disabled.msg}`).toBe(true);
  expect(disabled.obj).toEqual({ partial: false });
  expectNotPaired();
  await expectPhases('off', 'off');
});

test('a different VIP enables neither node', async () => {
  await sendRequest();
  const callsBefore = standby.counts();

  const refused = await call(standby, 'confirm', entered(WRONG_VIP));
  expect(refused).toMatchObject({ success: false, msg: text(standby, 'haMismatchSummary') });
  // 只指出哪一欄，要求留著可以改好再確認
  expect(refused.obj).toEqual({ fields: { vip: text(standby, 'haMismatchField') }, phase: 'incoming' });

  await expectPhases('pending', 'incoming');
  expectNotPaired();
  expect(standby.counts(), 'the primary must not start enabling').toEqual(callsBefore);
});

test('a cancelled request cannot be confirmed', async () => {
  await sendRequest();
  const callsBefore = standby.counts();

  const cancelled = await call(primary, 'cancelRequest');
  expect(cancelled.success, `ha/cancelRequest: ${cancelled.msg}`).toBe(true);
  expect(cancelled.obj).toEqual({ fields: {}, phase: 'off' });
  await expectPhases('off', 'off');
  expect((await statusOf(primary)).lastResult).toEqual({ type: 'cancelled', cause: null, reason: null, standbyWritten: false });

  const refused = await call(standby, 'confirm', entered());
  expect(refused).toMatchObject({ success: false, msg: text(standby, 'haRequestCancelled') });
  expect(refused.obj).toEqual({ fields: {}, phase: 'off' });
  await expectPhases('off', 'off');
  expectNotPaired();
  expect(standby.counts(), 'the primary must not start enabling').toEqual(callsBefore);
});

test('a creditKey cannot confirm a request', async () => {
  await sendRequest();
  const callsBefore = standby.counts();
  // 備機以前發的可能已經被前面案例的帳號同步清掉，所以現在才要一把
  const creditKey = await newCreditKey(pair);

  // 沒有登入，只帶備機自己發的有效 creditKey；無效的會被轉到登入頁，不是 200。不用 Playwright 送，它的紀錄會留下參數
  const res = await fetch(`${standby.url}${HA_PATH}confirm`, {
    method: 'POST', body: new URLSearchParams({ ...entered(), creditKey }), redirect: 'manual',
  });
  expect(res.status, 'ha/confirm with a creditKey: HTTP status').toBe(200);
  expect(await res.json()).toMatchObject({ success: false, msg: text(standby, 'haConfirmPermission') });

  await expectPhases('pending', 'incoming');
  expectNotPaired();
  expect(standby.counts(), 'the primary must not start enabling').toEqual(callsBefore);
});
