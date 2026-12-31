#!/usr/bin/env node
/**
 * dependency-pins.js — 檢查釘住的上游版本有沒有新版，並算出更新 PR 的內容（E-984）。
 *
 * 由每週的 workflow 呼叫；下載、commit、開 PR 都在 workflow，這裡只判斷與改檔。
 * 判斷完成 exit 0，stdout 印一行 JSON；讀不到、格式錯、查詢失敗 exit 2，stdout 不印東西，
 * 呼叫的一方才不會把「查不到」當成「沒有新版」或「沒有 PR」。
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const VERSION_LINE = 'ARG CS_NGINX_BOUNCER_VERSION=';
const SHA256_LINE = 'ARG CS_NGINX_BOUNCER_SHA256=';
const EXPECTED_LINE = 'EXPECTED_VERSION=';
const PULL_LIMIT = 1000;
// 映像裝的 crowdsecurity/crs 當作 4.0；映像換成較新的 CRS collection 時，這個值要人工跟著調高
const CURRENT_CRS = '4.0';

function versionParts(version) {
  const [, digits] = /^\D*(\d+(?:\.\d+)*)$/.exec(version) ?? [];
  if (!digits) throw new Error(`看不懂的版本：${JSON.stringify(version)}`);
  return digits.split('.').map(Number);
}

// 逐段比數字：v1.2.10 比 v1.2.9 新
function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

// 版本會寫進分支名稱、Dockerfile 與 PR，只收 vN.N.N
function checkVersion(value, source) {
  if (typeof value !== 'string' || !/^v\d+\.\d+\.\d+$/.test(value)) {
    throw new Error(`${source}不是 vN.N.N：${JSON.stringify(value)}`);
  }
  return value;
}

// 以 prefix 開頭的行要剛好一行，否則不知道該讀、該改哪一行
function onlyLine(text, prefix) {
  const lines = text.match(new RegExp(`^${prefix}.*$`, 'gm')) ?? [];
  if (lines.length !== 1) throw new Error(`「${prefix}」應該剛好一行，實際 ${lines.length} 行`);
  return lines[0];
}

function readValue(text, prefix) {
  return onlyLine(text, prefix).slice(prefix.length);
}

function replaceValue(text, prefix, value) {
  onlyLine(text, prefix);
  return text.replace(new RegExp(`^${prefix}.*$`, 'm'), `${prefix}${value}`);
}

// release：GitHub releases/latest 的內容；dockerfile：根目錄 Dockerfile 的內容
function bouncerPlan(release, dockerfile) {
  const version = checkVersion(release?.tag_name, 'release 的 tag_name ');
  const current = checkVersion(readValue(dockerfile, VERSION_LINE), 'Dockerfile 的 bouncer 版本');
  if (compareVersions(version, current) <= 0) return { action: 'none' };
  // 版本的點要留著：去掉的話 v1.2.10 與 v1.21.0 會是同一個分支
  return { action: 'update', version, branch: `chore/e-984-bouncer-${version}` };
}

function failure(result) {
  return result.error?.message ?? `exit ${result.status}：${(result.stderr ?? '').trim()}`;
}

// 修補腳本套不套得上新的 stream.lua（script、streamLua 是路徑）。腳本會直接改檔，所以只在副本上跑。
function patchApplies({ script, streamLua, expectedVersion, env }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-pins-'));
  try {
    const copy = path.join(dir, 'stream.lua');
    fs.writeFileSync(copy, fs.readFileSync(streamLua));

    // 腳本缺 luajit 時也是 exit 1，跟「套不上」分不出來，所以先用同樣的編譯指令確認 luajit 能用
    const probe = path.join(dir, 'probe.lua');
    fs.writeFileSync(probe, 'return\n');
    const luajit = spawnSync('luajit', ['-b', probe, '/dev/null'], { env, encoding: 'utf8' });
    if (luajit.status !== 0) throw new Error(`luajit 不能用，無法試套修補（${failure(luajit)}）`);

    const result = spawnSync('sh', [script, expectedVersion, copy], { env, encoding: 'utf8' });
    if (result.status === 0) return true;
    if (result.status === 1) return false;
    throw new Error(`無法判斷修補套不套得上（${failure(result)}）`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// dockerfile、patchScript 是檔案內容；patched 是 patchApplies 的結果
function applyBouncer({ dockerfile, patchScript, version, sha256, patched }) {
  checkVersion(version, '新版本');
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`SHA-256 不是 64 個小寫十六進位字元：${JSON.stringify(sha256)}`);
  const current = checkVersion(readValue(dockerfile, VERSION_LINE), 'Dockerfile 的 bouncer 版本');
  const expected = readValue(patchScript, EXPECTED_LINE);

  const patchNote = patched
    ? `修補 \`cs-stream-delete-by-type.sh\` 在新版的 \`stream.lua\` 套得上，\`EXPECTED_VERSION\` 已改成 ${version}。`
    : `修補套不上，需要人工改。\`cs-stream-delete-by-type.sh\` 的 \`EXPECTED_VERSION\` 還是 ${expected}，改好之前映像建不起來。`;
  return {
    dockerfile: replaceValue(replaceValue(dockerfile, VERSION_LINE, version), SHA256_LINE, sha256),
    patchScript: patched ? replaceValue(patchScript, EXPECTED_LINE, version) : patchScript,
    draft: !patched,
    title: `chore(deps): bump cs-nginx-bouncer from ${current} to ${version}`,
    body: [
      `cs-nginx-bouncer 從 ${current} 更新到 ${version}。`,
      `新的 SHA-256：\`${sha256}\``,
      patchNote,
      `上游說明：https://github.com/crowdsecurity/cs-nginx-bouncer/releases/tag/${version}`,
    ].join('\n\n'),
  };
}

// index：CrowdSec hub 的 .index.json。官方每出一版 CRS 就另開一支 collection，換過去要人工改，所以只提醒。
function crsPlan(index) {
  const collections = index?.collections;
  if (collections === null || typeof collections !== 'object' || Array.isArray(collections)) {
    throw new Error('hub 索引沒有 collections');
  }
  // 名稱要整個符合：-inband 是同一版 CRS 的另一種裝法，不另外提醒
  const [newest] = Object.keys(collections)
    .map(name => /^crowdsecurity\/crs-(\d+\.\d+)$/.exec(name))
    .filter(Boolean)
    .sort((a, b) => compareVersions(b[1], a[1]));
  if (!newest || compareVersions(newest[1], CURRENT_CRS) <= 0) return { action: 'none' };

  const [name, version] = newest;
  const hubVersion = collections[name]?.version;
  // hub 版本會寫進檔案與 PR，只收數字與點
  if (typeof hubVersion !== 'string' || !/^\d+(\.\d+)*$/.test(hubVersion)) {
    throw new Error(`${name} 的 hub 版本不對：${JSON.stringify(hubVersion)}`);
  }
  return {
    action: 'remind',
    name,
    hubVersion,
    branch: `chore/e-984-crs-${version}`,
    file: `${name} ${hubVersion}\n`,
    title: `chore(deps): remind about ${name}`,
    body: [
      `官方出了新的 CRS：${name}。要人工改過、測過才能換，這張 PR 不能直接合併。`,
      `這張 PR 只在 \`docker/crowdsec/crs-upstream.txt\` 記下名稱與 hub 版本（${hubVersion}），沒有換 CRS。`,
    ].join('\n\n'),
  };
}

function runCommand(cmd, args) {
  return spawnSync(cmd, args, { encoding: 'utf8' });
}

// 這個分支是不是已經有了，或從本倉庫開過 PR（含已關閉的）。查詢失敗一律丟錯，不可當成「沒有」，否則會重複開 PR。
function taken(branch, run) {
  // 分支名稱會當成 ls-remote 的樣式，不收萬用字元與空字串
  if (!/^\w[\w./-]*$/.test(branch)) throw new Error(`分支名稱不對：${JSON.stringify(branch)}`);
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('沒有設定 GITHUB_REPOSITORY');

  // 要給完整的 ref：只給分支名稱的話，結尾相同的其他 ref 也會算中
  const remote = run('git', ['ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`]);
  if (remote.status === 0) return true;
  if (remote.status !== 2) throw new Error(`查遠端分支失敗（${failure(remote)}）`);

  const list = run('gh', ['pr', 'list', '--repo', repo, '--state', 'all', '--head', branch,
    '--limit', String(PULL_LIMIT), '--json', 'number,headRefName,isCrossRepository']);
  if (list.status !== 0) throw new Error(`查 PR 失敗（${failure(list)}）`);
  const pulls = JSON.parse(list.stdout);
  if (!Array.isArray(pulls)) throw new Error('gh pr list 的結果不是清單');
  if (pulls.length >= PULL_LIMIT) throw new Error(`gh pr list 回傳滿 ${PULL_LIMIT} 筆，可能沒有列完`);
  if (!pulls.every(pull => typeof pull?.headRefName === 'string' && typeof pull.isCrossRepository === 'boolean')) {
    throw new Error('gh pr list 的結果缺少 headRefName 或 isCrossRepository');
  }
  // --head 只比分支名稱，fork 的同名分支也會列出來；任何人都開得了，所以不算
  return pulls.some(pull => !pull.isCrossRepository && pull.headRefName === branch);
}

function readFile(file) {
  return fs.readFileSync(file, 'utf8');
}

// 子指令 → 必填參數與做法；回傳值就是要印的 JSON
const COMMANDS = {
  'bouncer-plan': {
    flags: ['release', 'dockerfile'],
    run: ({ release, dockerfile }) => bouncerPlan(JSON.parse(readFile(release)), readFile(dockerfile)),
  },
  'bouncer-apply': {
    flags: ['dockerfile', 'patch', 'version', 'sha256', 'stream'],
    run({ dockerfile, patch, version, sha256, stream }) {
      const patchScript = readFile(patch);
      const patched = patchApplies({
        script: patch, streamLua: stream, expectedVersion: readValue(patchScript, EXPECTED_LINE), env: process.env,
      });
      // 兩個檔的新內容都算好才寫，中途丟錯時兩個檔都沒動
      const result = applyBouncer({ dockerfile: readFile(dockerfile), patchScript, version, sha256, patched });
      fs.writeFileSync(dockerfile, result.dockerfile);
      fs.writeFileSync(patch, result.patchScript);
      return { version, draft: result.draft, title: result.title, body: result.body };
    },
  },
  'crs-plan': {
    flags: ['index'],
    run: ({ index }) => crsPlan(JSON.parse(readFile(index))),
  },
  taken: {
    flags: ['branch'],
    run: ({ branch }) => ({ taken: taken(branch, runCommand) }),
  },
};

function main([name, ...args]) {
  if (!Object.hasOwn(COMMANDS, name ?? '')) throw new Error(`子指令只有 ${Object.keys(COMMANDS).join('、')}`);
  const { flags, run } = COMMANDS[name];
  const { values } = parseArgs({ args, options: Object.fromEntries(flags.map(flag => [flag, { type: 'string' }])) });
  const missing = flags.filter(flag => !values[flag]);
  if (missing.length > 0) throw new Error(`${name} 缺少 ${missing.map(flag => `--${flag}`).join('、')}`);
  process.stdout.write(`${JSON.stringify(run(values))}\n`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`錯誤：${error.message}`);
    process.exitCode = 2;
  }
}

module.exports = { compareVersions, bouncerPlan, patchApplies, applyBouncer, crsPlan, taken };
