// 依耗時表把 E2E 測試檔分成多片（E-861）。
// 每一片各自照同一個規則算出自己要跑的檔，所以同樣的輸入一定要得到同樣的結果。
const fs = require('node:fs');

// '3/12' → { current: 3, total: 12 }
function parseShard(value) {
  const [current, total] = /^\d+\/\d+$/.test(value) ? value.split('/').map(Number) : [];
  if (!(current >= 1 && current <= total)) {
    throw new Error(`E2E_SHARD 的值 ${JSON.stringify(value)} 不合法，格式是 <k>/<n>，而且 1 ≤ k ≤ n`);
  }
  return { current, total };
}

function checkWeights(weights) {
  if (weights === null || typeof weights !== 'object' || Array.isArray(weights)) {
    throw new Error('耗時表必須是「檔名 → 秒數」的物件');
  }
  for (const [file, seconds] of Object.entries(weights)) {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new Error(`耗時表的 ${file} 必須是有限的非負數，收到 ${seconds}`);
    }
  }
}

// 表空時回傳 1，讓各檔仍平均分散
function median(values) {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// 由重到輕，每個檔放進目前合計最小的片。回傳第 i 個元素是第 i+1 片的檔名。
function assignShards(files, weights, total) {
  checkWeights(weights);
  if (files.length < total) {
    throw new Error(`測試檔只有 ${files.length} 個，不夠分成 ${total} 片`);
  }
  const fallback = median(Object.values(weights));
  const shards = Array.from({ length: total }, () => ({ seconds: 0, files: [] }));
  // 先依檔名排序（字元碼順序，不受語系影響）；依耗時的排序是穩定的，相同耗時會維持檔名順序
  const queue = [...files].sort()
    .map(file => ({ file, seconds: Object.hasOwn(weights, file) ? weights[file] : fallback }))
    .sort((a, b) => b.seconds - a.seconds);
  for (const { file, seconds } of queue) {
    // 合計相同時保留編號小的片
    const lightest = shards.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best));
    lightest.files.push(file);
    lightest.seconds += seconds;
  }
  // 0 秒的檔會疊在同一片，檔數夠也可能有空片；空片什麼都沒測卻會顯示綠燈，所以丟錯
  const empty = shards.findIndex(shard => shard.files.length === 0);
  if (empty !== -1) {
    throw new Error(`分成 ${total} 片時，第 ${empty + 1} 片沒有測試檔，請檢查耗時表裡 0 秒的檔`);
  }
  return shards.map(shard => shard.files.sort());
}

// dir 第一層的 *.spec.js，扣掉 ignore
function listSpecFiles(dir, ignore) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.spec.js') && !ignore.includes(entry.name))
    .map(entry => entry.name)
    .sort();
}

function readWeights(weightsPath) {
  try {
    return JSON.parse(fs.readFileSync(weightsPath, 'utf8'));
  } catch (error) {
    throw new Error(`讀不到耗時表 ${weightsPath}：${error.message}`, { cause: error });
  }
}

// value 是 E2E_SHARD 的值，回傳這一片要跑的檔名
function shardFiles(value, { dir, ignore, weightsPath }) {
  const { current, total } = parseShard(value);
  return assignShards(listSpecFiles(dir, ignore), readWeights(weightsPath), total)[current - 1];
}

module.exports = { parseShard, assignShards, listSpecFiles, shardFiles };
