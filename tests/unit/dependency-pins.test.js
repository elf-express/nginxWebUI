'use strict';
// bouncer 新版的判斷與改檔（E-984）。
// Dockerfile 與修補腳本的版本一律固定成 v1.2.3，不讀倉庫裡的現值：
// 自動開的更新 PR 會改掉現值，讀現值的話那張 PR 自己的 CI 就會紅。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { compareVersions, bouncerPlan, patchApplies, applyBouncer, taken, crsPlan } = require('../../scripts/dependency-pins');

const root = path.resolve(__dirname, '../..');
const cli = path.join(root, 'scripts/dependency-pins.js');
const fixtures = path.join(__dirname, 'fixtures/dependency-pins');
const releaseFile = path.join(fixtures, 'release-latest.json');
const streamFile = path.join(fixtures, 'stream-v1.2.3.lua');

const OLD_SHA = '1'.repeat(64);
const NEW_SHA = 'ab'.repeat(32);
const BRANCH = 'chore/e-984-bouncer-v1.2.6';
const REPO = 'example/project';
const DELETE_LINE = '        self:delete(key)\n';

function dockerfile(version = 'v1.2.3', sha256 = OLD_SHA) {
  return `FROM alpine:3.22
ARG CS_NGINX_BOUNCER_VERSION=${version}
ARG CS_NGINX_BOUNCER_SHA256=${sha256}
RUN echo "\${CS_NGINX_BOUNCER_SHA256}  \${CS_NGINX_BOUNCER_VERSION}"
ARG ALTCHA_VERSION=2.3.0
`;
}

// 真的修補腳本，只把 EXPECTED_VERSION 換成指定的版本
function patchScript(version = 'v1.2.3') {
  return fs.readFileSync(path.join(root, 'docker/lua/patches/cs-stream-delete-by-type.sh'), 'utf8')
    .replace(/^EXPECTED_VERSION=.*$/m, `EXPECTED_VERSION=${version}`);
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-pins-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(dir, name, content, mode = 0o644) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, { mode });
  return file;
}

// PATH 最前面放假指令：{ 名稱: sh 內容 }
function envWith(t, commands) {
  const bin = tempDir(t);
  for (const [name, body] of Object.entries(commands)) write(bin, name, `#!/bin/sh\n${body}\n`, 0o755);
  return { ...process.env, GITHUB_REPOSITORY: REPO, PATH: bin + path.delimiter + process.env.PATH };
}

// PATH 只有一個空目錄：luajit 一定啟動不了，測試機器裝了也一樣
function envWithoutCommands(t) {
  return { ...process.env, PATH: tempDir(t) };
}

function runCli(args, env = process.env) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 30000, env });
}

function assertPrints(result, expected) {
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^[^\n]+\n$/, '只印一行');
  assert.deepEqual(JSON.parse(result.stdout), expected);
}

// 無法判斷：exit 2、原因在 stderr、stdout 不印結果
function assertUndecided(result) {
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.notEqual(result.stderr, '');
}

// bouncer-apply 的輸入檔；回傳各檔路徑與指令參數
function applyInput(t, streamLua) {
  const dir = tempDir(t);
  const files = {
    dockerfile: write(dir, 'Dockerfile', dockerfile()),
    patch: write(dir, 'patch.sh', patchScript()),
    stream: write(dir, 'stream.lua', streamLua),
  };
  const args = ['bouncer-apply', '--dockerfile', files.dockerfile, '--patch', files.patch,
    '--version', 'v1.2.6', '--sha256', NEW_SHA, '--stream', files.stream];
  return { files, args };
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

test('bouncer newer release gives the update branch', t => {
  const expected = { action: 'update', version: 'v1.2.6', branch: BRANCH };
  assert.deepEqual(bouncerPlan(JSON.parse(read(releaseFile)), dockerfile()), expected);

  const dir = tempDir(t);
  const file = write(dir, 'Dockerfile', dockerfile());
  assertPrints(runCli(['bouncer-plan', '--release', releaseFile, '--dockerfile', file]), expected);

  // 去掉點的話這兩版會變成同一個分支名稱，後出的那版就開不了 PR
  for (const [version, branch] of [
    ['v1.2.10', 'chore/e-984-bouncer-v1.2.10'], ['v1.21.0', 'chore/e-984-bouncer-v1.21.0'],
  ]) {
    assert.deepEqual(bouncerPlan({ tag_name: version }, dockerfile()), { action: 'update', version, branch });
  }

  // 讀不到或不是 JSON：不可當成「沒有新版」
  const broken = write(dir, 'broken.json', '<html>502</html>');
  for (const release of [broken, path.join(dir, 'missing.json')]) {
    assertUndecided(runCli(['bouncer-plan', '--release', release, '--dockerfile', file]));
  }
});

test('bouncer same release gives nothing', () => {
  assert.deepEqual(bouncerPlan({ tag_name: 'v1.2.3' }, dockerfile()), { action: 'none' });
  assert.deepEqual(bouncerPlan({ tag_name: 'v1.2.3' }, dockerfile('v1.2.4')), { action: 'none' }, '不可降版');

  // tag 會寫進分支名稱與檔案，只收 vN.N.N
  for (const tag of [undefined, null, '', '1.2.6', 'v1.2', 'v1.2.6-rc1', 'v1.2.6\nRUN id', 'v1.2.6;id']) {
    assert.throws(() => bouncerPlan({ tag_name: tag }, dockerfile()), `tag ${JSON.stringify(tag)}`);
  }
  assert.throws(() => bouncerPlan(null, dockerfile()));

  // 版本那一行要剛好一行
  assert.throws(() => bouncerPlan({ tag_name: 'v1.2.6' }, 'FROM alpine:3.22\n'));
  assert.throws(() => bouncerPlan({ tag_name: 'v1.2.6' }, dockerfile() + dockerfile()));
});

test('versions compare by number', () => {
  for (const [newer, older] of [['v1.2.10', 'v1.2.9'], ['v1.10.0', 'v1.9.9'], ['v2.0.0', 'v1.99.99'], ['4.31', '4.4']]) {
    assert.equal(compareVersions(newer, older), 1, `${newer} > ${older}`);
    assert.equal(compareVersions(older, newer), -1, `${older} < ${newer}`);
    assert.equal(compareVersions(newer, newer), 0, `${newer} = ${newer}`);
  }
});

test('patch that applies updates version, checksum and expected version', t => {
  const env = envWith(t, { luajit: 'exit 0' });
  const original = read(streamFile);
  const { files, args } = applyInput(t, original);

  assert.equal(patchApplies({ script: files.patch, streamLua: files.stream, expectedVersion: 'v1.2.3', env }), true);
  assert.equal(read(files.stream), original, '只可在副本上試套');

  const result = applyBouncer({
    dockerfile: dockerfile(), patchScript: patchScript(), version: 'v1.2.6', sha256: NEW_SHA, patched: true,
  });
  assert.equal(result.dockerfile, dockerfile('v1.2.6', NEW_SHA));
  assert.equal(result.patchScript, patchScript('v1.2.6'));
  assert.equal(result.draft, false);
  assert.match(result.title, /^chore\(deps\): .*v1\.2\.6/);
  for (const text of ['v1.2.3', 'v1.2.6', NEW_SHA]) assert.ok(result.body.includes(text), `說明要有 ${text}`);
  assert.ok(!result.body.includes('修補套不上'));

  assertPrints(runCli(args, env), { version: 'v1.2.6', draft: false, title: result.title, body: result.body });
  assert.equal(read(files.dockerfile), result.dockerfile);
  assert.equal(read(files.patch), result.patchScript);
  assert.equal(read(files.stream), original);

  // 校驗碼只收 64 個小寫十六進位；要改的行都要剛好一行
  const input = { dockerfile: dockerfile(), patchScript: patchScript(), version: 'v1.2.6', sha256: NEW_SHA, patched: true };
  for (const bad of [
    { sha256: NEW_SHA.toUpperCase() }, { sha256: NEW_SHA.slice(1) }, { sha256: `${NEW_SHA}\n` }, { version: '1.2.6' },
    { dockerfile: 'FROM alpine:3.22\n' }, { dockerfile: `${dockerfile()}ARG CS_NGINX_BOUNCER_SHA256=${OLD_SHA}\n` },
    { patchScript: '#!/bin/sh\n' }, { patchScript: `${patchScript()}EXPECTED_VERSION=v1.2.3\n` },
  ]) {
    assert.throws(() => applyBouncer({ ...input, ...bad }), JSON.stringify(Object.keys(bad)));
  }
});

test('patch that does not apply opens a draft with version and checksum only', t => {
  const env = envWith(t, { luajit: 'exit 0' });
  const original = read(streamFile);
  assert.equal(original.split(DELETE_LINE).length, 2, 'fixture 要剛好有一行 self:delete(key)');
  const { files, args } = applyInput(t, original.replace(DELETE_LINE, ''));
  const input = { script: files.patch, streamLua: files.stream, expectedVersion: 'v1.2.3', env };

  assert.equal(patchApplies(input), false);

  const result = applyBouncer({
    dockerfile: dockerfile(), patchScript: patchScript(), version: 'v1.2.6', sha256: NEW_SHA, patched: false,
  });
  assert.equal(result.dockerfile, dockerfile('v1.2.6', NEW_SHA));
  assert.equal(result.patchScript, patchScript());
  assert.equal(result.draft, true);
  assert.match(result.title, /^chore\(deps\): .*v1\.2\.6/);
  for (const text of ['v1.2.3', 'v1.2.6', NEW_SHA, '修補套不上，需要人工改']) {
    assert.ok(result.body.includes(text), `說明要有 ${text}`);
  }

  // 腳本缺 luajit 或缺檔時也是 exit 1，不可當成「套不上」
  const noLuajit = envWithoutCommands(t);
  assert.throws(() => patchApplies({ ...input, env: noLuajit }), /luajit/);
  assert.throws(() => patchApplies({ ...input, streamLua: `${files.stream}.missing` }), /stream\.lua/);
  // 0 與 1 以外的結束碼（例如 sh 讀不到腳本是 2）也是無法判斷
  const oddExit = write(tempDir(t), 'patch.sh', 'exit 2\n');
  assert.throws(() => patchApplies({ ...input, script: oddExit }), /exit 2/);
  assertUndecided(runCli(args, noLuajit));
  assert.equal(read(files.dockerfile), dockerfile(), '無法判斷時兩個檔都不可動');
  assert.equal(read(files.patch), patchScript());

  assertPrints(runCli(args, env), { version: 'v1.2.6', draft: true, title: result.title, body: result.body });
  assert.equal(read(files.dockerfile), result.dockerfile);
  assert.equal(read(files.patch), patchScript());
});

test('taken treats only exit 2 as no branch', t => {
  const before = process.env.GITHUB_REPOSITORY;
  t.after(() => {
    if (before === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = before;
  });
  process.env.GITHUB_REPOSITORY = REPO;

  // 依指令名稱回固定結果，並記下呼叫
  const calls = [];
  const fake = (git, gh) => (cmd, args) => {
    calls.push([cmd, ...args]);
    const reply = { git, gh }[cmd];
    assert.ok(reply, `不該呼叫 ${cmd}`);
    return { status: 0, stdout: '', stderr: '', ...reply };
  };
  // 假 PR 沒有 state 欄位，因為程式不讀它；已關閉的也算，由下面檢查 --state all 參數那段把關
  const pull = fields => ({ number: 7, headRefName: BRANCH, isCrossRepository: false, ...fields });
  const fork = pull({ number: 8, isCrossRepository: true });
  const takenWith = pulls => taken(BRANCH, fake({ status: 2 }, { stdout: JSON.stringify(pulls) }));

  assert.equal(taken(BRANCH, fake({ status: 0 })), true);
  assert.equal(taken(BRANCH, fake({ status: 2 }, { stdout: '[]\n' })), false);
  assert.equal(takenWith([pull()]), true, '分支刪了、PR 關了也算');
  assert.throws(() => taken(BRANCH, fake({ status: 128, stderr: 'fatal: unable to access' })), /unable to access/);
  assert.throws(() => taken(BRANCH, fake({ status: null })));

  // 任何人都能從 fork 開同名分支的 PR，算進去的話別人就能擋掉更新
  assert.equal(takenWith([fork]), false, '只有 fork 的 PR');
  assert.equal(takenWith([fork, pull()]), true, 'fork 與本倉庫的 PR 都有');
  assert.equal(takenWith([pull({ headRefName: `${BRANCH}0` })]), false, '別的分支的 PR');

  // 只給短名稱會連 refs/heads/x/<branch> 也算中
  const git = calls.find(([cmd]) => cmd === 'git');
  assert.equal(git[1], 'ls-remote');
  assert.ok(git.includes('--exit-code'));
  assert.equal(git.at(-1), `refs/heads/${BRANCH}`);
  const gh = calls.find(([cmd]) => cmd === 'gh');
  assert.deepEqual(gh.slice(1, 3), ['pr', 'list']);
  for (const [flag, value] of [['--repo', REPO], ['--state', 'all'], ['--head', BRANCH],
    ['--limit', '1000'], ['--json', 'number,headRefName,isCrossRepository']]) {
    assert.equal(gh[gh.indexOf(flag) + 1], value, flag);
  }

  // 缺欄位就分不出是不是 fork；一頁滿了代表後面可能還有：都不可當成「沒有 PR」
  for (const broken of [pull({ headRefName: undefined }), pull({ isCrossRepository: undefined }), null]) {
    assert.throws(() => takenWith([broken]), JSON.stringify(broken));
    assert.throws(() => takenWith([pull(), broken]), `前面有一筆正常的：${JSON.stringify(broken)}`);
  }
  assert.equal(takenWith(Array(999).fill(fork)), false);
  assert.throws(() => takenWith(Array(1000).fill(fork)), '一頁滿了');

  // 舊版 v1.2.10 留著分支與 PR 時，不可擋住 v1.21.0；依被問到的分支名稱回答
  const branchOf = version => bouncerPlan({ tag_name: version }, dockerfile()).branch;
  const old = branchOf('v1.2.10');
  for (const branchExists of [true, false]) {
    const remote = (cmd, args) => {
      if (cmd === 'git') return { status: branchExists && args.at(-1) === `refs/heads/${old}` ? 0 : 2, stdout: '', stderr: '' };
      const pulls = args[args.indexOf('--head') + 1] === old ? [pull({ headRefName: old })] : [];
      return { status: 0, stdout: JSON.stringify(pulls), stderr: '' };
    };
    assert.equal(taken(old, remote), true, `v1.2.10，分支${branchExists ? '還在' : '已刪'}`);
    assert.equal(taken(branchOf('v1.21.0'), remote), false, `v1.21.0，舊分支${branchExists ? '還在' : '已刪'}`);
  }

  // gh 失敗、回傳看不懂、不知道是哪個倉庫：都不可當成「沒有 PR」
  for (const reply of [{ status: 1, stderr: 'HTTP 502' }, { stdout: '' }, { stdout: '{}' }]) {
    assert.throws(() => taken(BRANCH, fake({ status: 2 }, reply)), JSON.stringify(reply));
  }
  delete process.env.GITHUB_REPOSITORY;
  assert.throws(() => taken(BRANCH, fake({ status: 2 }, { stdout: '[]' })), /GITHUB_REPOSITORY/);

  const args = ['taken', '--branch', BRANCH];
  assertPrints(runCli(args, envWith(t, { git: 'exit 2', gh: "echo '[]'" })), { taken: false });
  assertPrints(runCli(args, envWith(t, { git: 'exit 0', gh: 'exit 1' })), { taken: true });
  assertUndecided(runCli(args, envWith(t, { git: 'echo "fatal: no network" >&2; exit 128', gh: "echo '[]'" })));
});

// CRS 提醒：hub 索引的 fixture 是官方索引的節錄，每次重新讀一份，在記憶體裡改
const hubFile = path.join(fixtures, 'hub-index.json');
const CRS = 'crowdsecurity/crs-4.31';

// added：{ collection 名稱: hub 版本 }，接在官方的後面
function hubIndex({ removed = [], added = {} } = {}) {
  const index = JSON.parse(read(hubFile));
  for (const name of removed) {
    assert.ok(Object.hasOwn(index.collections, name), `fixture 要有 ${name}`);
    delete index.collections[name];
  }
  for (const [name, version] of Object.entries(added)) index.collections[name] = { version };
  return index;
}

test('crs newer collection gives a draft reminder', () => {
  const { title, body, ...plan } = crsPlan(hubIndex());
  assert.deepEqual(plan, {
    action: 'remind', name: CRS, hubVersion: '0.1', branch: 'chore/e-984-crs-4.31', file: `${CRS} 0.1\n`,
  });
  assert.match(title, /^chore\(deps\): .*crowdsecurity\/crs-4\.31/);
  assert.ok(body.includes(`官方出了新的 CRS：${CRS}。要人工改過、測過才能換，這張 PR 不能直接合併`), body);

  // hub 版本會寫進檔案與 PR，只收數字與點
  for (const version of [undefined, null, 0.1, '', 'latest', ' 0.1', '0.1\n', '0.1\nRUN id', '0.1;id', '$(id)']) {
    assert.throws(() => crsPlan(hubIndex({ added: { [CRS]: version } })), `hub 版本 ${JSON.stringify(version)}`);
  }
  const empty = hubIndex();
  empty.collections[CRS] = null;
  assert.throws(() => crsPlan(empty));
});

test('crs inband suffix only gives nothing', () => {
  const index = hubIndex({ removed: [CRS] });
  assert.ok(Object.hasOwn(index.collections, `${CRS}-inband`), 'fixture 要留著 -inband');
  assert.deepEqual(crsPlan(index), { action: 'none' });

  // 全名要整個符合：別的作者、少一段、多一段、尾巴有換行都不算
  const added = {
    'someone/crs-9.9': '0.1', 'crowdsecurity/crs-9': '0.1', 'crowdsecurity/crs-9.9.9': '0.1', 'crowdsecurity/crs-9.9\n': '0.1',
  };
  assert.deepEqual(crsPlan(hubIndex({ removed: [CRS], added })), { action: 'none' });
});

test('crs nothing newer than 4.0 gives nothing', () => {
  const removed = [CRS, `${CRS}-inband`];
  assert.deepEqual(crsPlan(hubIndex({ removed, added: { 'crowdsecurity/crs-4.0': '0.1' } })), { action: 'none' });
  assert.deepEqual(crsPlan(hubIndex({ removed, added: { 'crowdsecurity/crs-3.3': '0.1' } })), { action: 'none' }, '不可降版');
  assert.deepEqual(crsPlan(hubIndex({ removed })), { action: 'none' });
  assert.deepEqual(crsPlan({ collections: {} }), { action: 'none' }, '格式正確、只是沒有項目');

  // 沒有 collections 的索引是壞的，不可當成「沒有新版」
  for (const index of [null, [], {}, { collections: null }, { collections: [] }, { collections: 'x' }]) {
    assert.throws(() => crsPlan(index), JSON.stringify(index));
  }
});

test('crs picks the highest by number', () => {
  // 4.4 排在 4.31 後面與前面各試一次，才不會剛好是「取第一支」或「取最後一支」
  const after = hubIndex({ added: { 'crowdsecurity/crs-4.4': '0.7' } });
  const before = { collections: { 'crowdsecurity/crs-4.4': { version: '0.7' }, ...hubIndex().collections } };
  for (const index of [after, before]) {
    const { name, hubVersion, branch } = crsPlan(index);
    assert.deepEqual({ name, hubVersion, branch }, { name: CRS, hubVersion: '0.1', branch: 'chore/e-984-crs-4.31' });
  }

  // 去掉點的話 4.31 與 43.1 會是同一個分支名稱，後出的那支就開不了 PR
  const later = crsPlan(hubIndex({ added: { 'crowdsecurity/crs-4.4': '0.7', 'crowdsecurity/crs-43.1': '0.1' } }));
  assert.equal(later.branch, 'chore/e-984-crs-43.1');
  assert.notEqual(later.branch, crsPlan(after).branch);

  // 主版號先比；名稱、hub 版本與檔案都要跟著選到的那一支
  const { name, branch, file } = crsPlan(hubIndex({ added: { 'crowdsecurity/crs-5.0': '1.10' } }));
  assert.deepEqual({ name, branch, file }, {
    name: 'crowdsecurity/crs-5.0', branch: 'chore/e-984-crs-5.0', file: 'crowdsecurity/crs-5.0 1.10\n',
  });
});

test('crs-plan cli prints the plan and exits 2 on bad input', t => {
  // 先驗 fixture 印得出來：不認得的子指令也是 exit 2、stdout 空，只驗壞輸入會碰巧通過
  const result = runCli(['crs-plan', '--index', hubFile]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).action, 'remind');
  assertPrints(result, crsPlan(hubIndex()));

  const dir = tempDir(t);
  const files = [write(dir, 'text.json', 'not json'), write(dir, 'empty.json', '{}'), path.join(dir, 'missing.json')];
  for (const file of files) assertUndecided(runCli(['crs-plan', '--index', file]));
});
