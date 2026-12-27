// E2E 依耗時表分片（E-861）：分配規則在 tests/e2e/shard-plan.js，先用假的檔名與耗時驗規則，
// 最後三則驗快速設定接上分片後，實際的測試檔有沒有漏跑或重複。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseShard, assignShards, listSpecFiles, shardFiles } = require('../e2e/shard-plan');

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

// 腳本在測試裡才載入，載入失敗時只影響這幾則
const loadGenerator = () => require('../../scripts/e2e-shard-weights');

// 照 `gh run view --log` 的格式組一行：<job>\t<step>\t<時間>Z <內容>
const logLine = (job, second, content) =>
  `${job}\tUNKNOWN STEP\t2026-12-27T00:00:${String(second).padStart(2, '0')}.0000000Z ${content}`;

const SHARD_LOG = [
  logLine('E2E (1/8)', 0, 'Running 3 tests using 1 worker, shard 1 of 8'),
  logLine('E2E (1/8)', 5, '  ✓    1 tests/e2e/a:35:3 › 第一則 (4.0s)'),
  logLine('E2E (1/8)', 7, '  ✘    2 tests/e2e/a:43:3 › 第二則 (797ms)'),
  logLine('E2E (1/8)', 20, '  -    3 tests/e2e/b:9:1 › 第三則'),
  // 結尾的失敗明細也有檔名，但不是結果行
  logLine('E2E (1/8)', 30, '  1) tests/e2e/a:43:3 › 第二則 ───'),
];

test('weights from timestamps', () => {
  const { parseRunLog } = loadGenerator();
  // 用時間戳相減，不用行尾印的耗時
  assert.deepEqual(parseRunLog(SHARD_LOG.join('\n')), { a: 7, b: 13 });
  // 兩片的行交錯時各自計時；同一個檔分在兩片就加總
  const other = [
    logLine('E2E (2/8)', 1, 'Running 1 test using 1 worker, shard 2 of 8'),
    logLine('E2E (2/8)', 6, '  ✓    1 tests/e2e/b:20:1 › 另一片 (5.0s)'),
  ];
  const interleaved = [SHARD_LOG[0], other[0], SHARD_LOG[1], other[1], ...SHARD_LOG.slice(2)];
  assert.deepEqual(parseRunLog(interleaved.join('\n')), { a: 7, b: 18 });
});

test('only SQLite shard jobs', () => {
  const { parseRunLog } = loadGenerator();
  const others = ['E2E (pg)', 'Image tests (Lua + realip)'].flatMap(job => [
    logLine(job, 0, 'Running 1 test using 1 worker'),
    logLine(job, 40, '  ✓    1 tests/e2e/a:35:3 › 別的 job (40.0s)'),
  ]);
  assert.deepEqual(parseRunLog([...SHARD_LOG, ...others].join('\n')), { a: 7, b: 13 });
});

test('average over runs present', () => {
  const { averageRuns } = loadGenerator();
  // b 只出現一次，不除以 2
  assert.deepEqual(averageRuns([{ a: 10, b: 4 }, { a: 20 }]), { a: 15, b: 4 });
  // 取整數，並依檔名排序
  assert.deepEqual(Object.entries(averageRuns([{ b: 1.2, a: 2 }, { a: 3.4 }])), [['a', 3], ['b', 1]]);
});

const E2E_DIR = path.join(__dirname, '../e2e');

// 用指定的 E2E_SHARD 重新載入快速設定（undefined＝不設），不受執行環境原有的值影響
function loadFastConfig(shard) {
  const configPath = require.resolve('../e2e/playwright.fast.config.js');
  const original = process.env.E2E_SHARD;
  const setShard = value => {
    if (value === undefined) delete process.env.E2E_SHARD;
    else process.env.E2E_SHARD = value;
  };
  setShard(shard);
  delete require.cache[configPath];
  try {
    return require(configPath);
  } finally {
    delete require.cache[configPath];
    setShard(original);
  }
}

test('real folder in 12 shards', () => {
  const { testIgnore } = loadFastConfig();
  const shards = Array.from({ length: 12 }, (_, i) => loadFastConfig(`${i + 1}/12`).testMatch);
  assertPartition(shards, listSpecFiles(E2E_DIR, testIgnore), 12);
  // 分片只列第一層；放進子目錄的測試檔不會被任何一片跑到，CI 卻仍是綠燈
  const nested = fs.readdirSync(E2E_DIR, { recursive: true })
    .filter(file => file.endsWith('.spec.js') && path.dirname(file) !== '.');
  assert.deepEqual(nested, [], '測試檔要直接放在 tests/e2e/ 底下');
});

test('fast config unchanged without E2E_SHARD', () => {
  for (const value of [undefined, '']) {
    const config = loadFastConfig(value);
    assert.equal(config.testMatch, '*.spec.js');
    assert.deepEqual(config.testIgnore, ['09-realip.spec.js']);
  }
});

test('fast config rejects invalid E2E_SHARD', () => {
  assert.throws(() => loadFastConfig('0/12'), /0\/12/);
});
