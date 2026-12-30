/**
 * E-963（Spec E-955）：主備切換的端對端測試，主機與備機是兩個真的 nginxWebUI。
 * 保護的是跨兩台的結果：主機的一個操作在備機上留下什麼、被擋下時兩端是不是都沒寫入。
 * 單元測試抓不到：它的對方節點是假的，兩端的資料庫、ha/ 檔案與節點間的請求從不會同時是真的。
 * 沒有真的 keepalived 與 nginx：前者由 haService 代寫 ha/ 的檔案，備機的後者是 fixtures/e955-nginx/nginx。
 */
const { test, expect } = require('@playwright/test');
const { startPair, settingsBoth, counts } = require('./e955-ha-helpers');

test.skip(process.platform === 'win32', '假 nginx 用 sh 腳本');

/** startPair() 的結果；beforeAll 失敗時是 undefined */
let pair;

test.beforeAll(async () => {
  // 備機要啟動一個 JVM，預設的 60 秒在冷啟動時不夠
  test.setTimeout(180_000);
  pair = await startPair();
});

test.afterAll(async () => {
  test.setTimeout(60_000);
  await pair?.stop();
});

async function hostInfo(node) {
  const body = await node.post('/adminPage/remote/ha/host');
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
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
