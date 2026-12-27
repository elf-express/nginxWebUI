// E2E 依耗時表分片（E-861）：分配規則在 tests/e2e/shard-plan.js，這裡用假的檔名與耗時驗規則。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { parseShard, assignShards, shardFiles } = require('../e2e/shard-plan');

// 各片合起來每個檔剛好一次，而且沒有空片
function assertPartition(shards, files, total) {
  assert.equal(shards.length, total);
  assert.deepEqual(shards.flat().sort(), [...files].sort());
  for (const shard of shards) assert.notEqual(shard.length, 0);
}

test('each file in one shard', () => {
  const weights = { a: 50, b: 40, c: 30, d: 20, e: 10, f: 10 };
  const files = Object.keys(weights);
  const shards = assignShards(files, weights, 3);
  assertPartition(shards, files, 3);
  // e 放進來時三片合計是 50、40、50；f 放進來時三片都是 50，取編號最小的
  assert.deepEqual(shards, [['a', 'f'], ['b', 'e'], ['c', 'd']]);
});

test('order independent', () => {
  // 耗時相同時依字元碼排序：大寫 B 在小寫 a 前面（localeCompare 會相反）
  const weights = { a: 10, B: 10, c: 10 };
  for (const files of [['a', 'B', 'c'], ['c', 'B', 'a'], ['B', 'c', 'a']]) {
    const input = [...files];
    const shards = assignShards(files, weights, 2);
    assertPartition(shards, files, 2);
    assert.deepEqual(shards, [['B', 'c'], ['a']]);
    assert.deepEqual(files, input, '不可改動傳入的清單');
  }
});

test('unknown file uses median', () => {
  const files = ['a', 'b', 'c', 'd', 'e'];
  // 偶數筆：中位數是 (10 + 20) / 2 = 15，只有 d 計 15 才會分成這樣
  const shards = assignShards(files, { a: 30, b: 20, c: 10, e: 5 }, 2);
  assertPartition(shards, files, 2);
  assert.deepEqual(shards, [['a', 'c'], ['b', 'd', 'e']]);
  // 奇數筆：取正中間的 20
  assert.deepEqual(assignShards(['a', 'b', 'c', 'd'], { a: 30, b: 20, c: 10 }, 2), [['a', 'c'], ['b', 'd']]);
  // 空表：每檔計 1，仍會分散到各片
  assert.deepEqual(assignShards(['a', 'b', 'c'], {}, 2), [['a', 'c'], ['b']]);
});

test('missing files ignored', () => {
  const weights = { a: 30, b: 20, c: 10, d: 5 };
  const files = Object.keys(weights);
  const shards = assignShards(files, { ...weights, zz: 1000 }, 2);
  assertPartition(shards, files, 2);
  assert.deepEqual(shards, assignShards(files, weights, 2));
});

test('zero seconds kept', () => {
  // a 計 0 時最後才放，兩片合計 5 對 5；誤用中位數 5 會變成 [a, c]、[b]
  assert.deepEqual(assignShards(['a', 'b', 'c'], { a: 0, b: 5, c: 5 }, 2), [['a', 'b'], ['c']]);
});

test('too few files', () => {
  assert.throws(() => assignShards(['a', 'b'], { a: 1, b: 1 }, 3), /2.*3/);
  // 檔數夠，但 0 秒的檔都疊在第 2 片，第 3 片沒有檔：不可讓空片顯示綠燈
  assert.throws(() => assignShards(['a', 'b', 'c'], { a: 5, b: 0, c: 0 }, 3), /第 3 片沒有/);
});

test('invalid E2E_SHARD', () => {
  assert.deepEqual(parseShard('1/12'), { current: 1, total: 12 });
  assert.deepEqual(parseShard('12/12'), { current: 12, total: 12 });
  for (const value of ['', '3', '0/12', '13/12', 'a/b', '1/0']) {
    assert.throws(() => parseShard(value), error =>
      error.message.includes(JSON.stringify(value)) && error.message.includes('<k>/<n>'), `值 ${JSON.stringify(value)}`);
  }
});

test('invalid weights', () => {
  for (const weights of [null, undefined, 'a', 5, [1]]) {
    assert.throws(() => assignShards(['a'], weights, 1), /耗時表/);
  }
  for (const seconds of [-1, NaN, Infinity, '5', null]) {
    assert.throws(() => assignShards(['a'], { a: 1, bad: seconds }, 1), /耗時表.*bad/);
  }
  // 讀不到檔、內容不是 JSON（拿這支測試檔充當）都要指出是哪個檔
  for (const weightsPath of [path.join(__dirname, 'no-such-weights.json'), __filename]) {
    assert.throws(() => shardFiles('1/1', { dir: __dirname, ignore: [], weightsPath }),
      error => error.message.includes(weightsPath));
  }
});
