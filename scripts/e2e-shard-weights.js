#!/usr/bin/env node
/**
 * e2e-shard-weights.js — 從 CI 紀錄產生 E2E 分片用的耗時表 tests/e2e/shard-weights.json（E-861）。
 *
 * 每則測試的耗時用相鄰結果行的時間戳相減，不用 reporter 印的耗時，
 * 這樣才算得到 hook 與測試檔自己起站台的時間。
 */
'use strict';

const fs = require('node:fs');

const USAGE = 'node scripts/e2e-shard-weights.js <一次 CI 的紀錄檔>... > tests/e2e/shard-weights.json（紀錄檔用 gh run view <id> --log 取得）';

// <job>\t<step>\t<時間>Z <內容>；只收 SQLite 的分片，E2E (pg) 與 Image tests 也會跑同名的檔，不能算進來
const LINE_RE = /^(E2E \(\d+\/\d+\))\t[^\t]*\t(\S+Z) (.*)$/;
const START_RE = /^Running \d+ tests? using/;
const RESULT_RE = /^\s*[✓✘-]\s+\d+\s+tests\/e2e\/([^\s:]+):\d+:\d+/;

// 一次 CI 的紀錄 → 每檔秒數（未取整）
function parseRunLog(text) {
  const seconds = {};
  const previous = new Map(); // 每個 job 前一行結果（或起點）的時間；各 job 的行可能交錯
  for (const line of text.split(/\r?\n/)) {
    const [, job, timestamp, content] = LINE_RE.exec(line) ?? [];
    if (!job) continue;
    const file = RESULT_RE.exec(content)?.[1];
    if (!file && !START_RE.test(content)) continue;
    const time = Date.parse(timestamp);
    if (file) {
      if (!previous.has(job)) throw new Error(`${job} 的結果行之前沒有「Running N tests using」，算不出耗時`);
      seconds[file] = (seconds[file] ?? 0) + (time - previous.get(job)) / 1000;
    }
    previous.set(job, time);
  }
  return seconds;
}

// 每檔只平均有出現的那幾次，取整數秒，依檔名排序
function averageRuns(runs) {
  const files = [...new Set(runs.flatMap(run => Object.keys(run)))].sort();
  return Object.fromEntries(files.map(file => {
    const values = runs.filter(run => Object.hasOwn(run, file)).map(run => run[file]);
    return [file, Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)];
  }));
}

function main(paths) {
  if (paths.length === 0) throw new Error('沒有指定紀錄檔');
  const runs = paths.map(path => {
    const run = parseRunLog(fs.readFileSync(path, 'utf8'));
    if (Object.keys(run).length === 0) throw new Error(`${path} 裡沒有 SQLite E2E 的測試結果`);
    return run;
  });
  process.stdout.write(`${JSON.stringify(averageRuns(runs), null, 2)}\n`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`錯誤：${error.message}\n用法：${USAGE}`);
    process.exit(1);
  }
}

module.exports = { parseRunLog, averageRuns };
