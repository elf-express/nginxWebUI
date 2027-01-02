// E-1003 試車套件的參數層測試（CI 用；仿閘道 deploy.test.mjs 的作法）。
// 只測「不連任何主機就能驗」的部分：參數解析負例、防誤連守衛、dry-run 版面；
// 涉及 ssh／docker daemon 的行為由本地沙箱測試（見工作單紀錄）覆蓋，不進 CI。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const trialDir = path.resolve(__dirname, '..');
const deploy = path.join(trialDir, 'deploy.sh');
const block = path.join(trialDir, 'block.sh');
const unblock = path.join(trialDir, 'unblock.sh');
const checkEnv = path.join(trialDir, 'check-env.sh');

function sh(script, args, opts = {}) {
  const { env, ...rest } = opts;
  return spawnSync('sh', [script, ...args], {
    encoding: 'utf8',
    ...rest,
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
}

function runCase(name, script, args, expect) {
  test(name, () => {
    const r = sh(script, args, expect.env ? { env: expect.env } : {});
    assert.notStrictEqual(r.status, null, `sh 沒跑起來：${r.error}`);
    if (expect.status !== undefined) {
      assert.strictEqual(r.status, expect.status, `exit=${r.status}（stdout=${r.stdout} stderr=${r.stderr}）`);
    }
    for (const pat of expect.stderr || []) {
      assert.match(r.stderr, pat, `stderr 缺「${pat}」：${r.stderr}`);
    }
    for (const pat of expect.stdout || []) {
      assert.match(r.stdout, pat, `stdout 缺「${pat}」：${r.stdout}`);
    }
  });
}

// noSshCase：跑不帶 --dry-run 的守衛負例，PATH 前端放「會記錄呼叫並 exit 99」的
// ssh 替身——拒絕必須發生在任何 ssh 之前（紀錄檔不存在＝零連線），不是靠位址連不上
function noSshCase(name, script, args, expect) {
  test(name, () => {
    const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-kit-nossh-'));
    const marker = path.join(stubDir, 'ssh-called');
    fs.writeFileSync(path.join(stubDir, 'ssh'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${marker}'\nexit 99\n`);
    fs.chmodSync(path.join(stubDir, 'ssh'), 0o755);
    try {
      const r = sh(script, args, { env: { PATH: `${stubDir}:${process.env.PATH}` } });
      assert.notStrictEqual(r.status, null, `sh 沒跑起來：${r.error}`);
      assert.strictEqual(r.status, expect.status, `exit=${r.status}（stderr=${r.stderr}）`);
      assert.match(r.stderr, expect.stderr, `stderr 缺「${expect.stderr}」：${r.stderr}`);
      assert.strictEqual(fs.existsSync(marker), false,
        '守衛未先擋下：替身 ssh 被呼叫了（＝發起連線）');
    } finally {
      fs.rmSync(stubDir, { recursive: true, force: true });
    }
  });
}

// 臨時 .env（每筆測試自寫自清；不碰真實 .env）
let envTmpDir;
function writeEnv(name, lines) {
  if (!envTmpDir) envTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-kit-'));
  const p = path.join(envTmpDir, name);
  fs.writeFileSync(p, lines.join('\n') + '\n');
  return p;
}
test.after(() => {
  if (envTmpDir) fs.rmSync(envTmpDir, { recursive: true, force: true });
});

// ── deploy.sh：模式與旗標的參數解析負例（全部在發任何 ssh 之前擋下）──────────
runCase('deploy.sh --help 印用法（exit 0）', deploy, ['--help'], {
  status: 0, stdout: [/用法/, /cleanup/],
});
runCase('deploy.sh 未知模式 → exit 2', deploy, ['nonsense-mode'], {
  status: 2, stderr: [/未知模式/],
});
runCase('deploy.sh --apply 只能用於 cleanup → exit 2', deploy, ['load', '--apply'], {
  status: 2, stderr: [/--apply 只能用於 cleanup/],
});
runCase('deploy.sh --volumes 要與 --apply 併用 → exit 2', deploy, ['cleanup', '--volumes'], {
  status: 2, stderr: [/--volumes 要與 --apply 併用/],
});
runCase('deploy.sh --new-image 只能用於 load → exit 2', deploy, ['verify', '--new-image'], {
  status: 2, stderr: [/--new-image 只能用於 load/],
});
runCase('deploy.sh 多餘的位置參數 → exit 2', deploy, ['load', 'a.env', 'b.env'], {
  status: 2, stderr: [/多餘的參數/],
});
runCase('deploy.sh env 檔不存在 → exit 2（不 fallback、不 ssh）', deploy, ['load', '/nonexistent-e1003.env'], {
  status: 2, stderr: [/找不到 .*nonexistent-e1003\.env/],
});

// ── deploy.sh：.env 值的參數層驗證（在發任何 ssh 之前擋下）────────────────────
runCase('deploy.sh TRIAL_BATCH 字元不合法（tst1_x）→ exit 2', deploy,
  ['load', writeEnv('bad-batch.env', ['TRIAL_NODES="t@192.0.2.11 t@192.0.2.12"', 'TRIAL_BATCH=tst1_x'])],
  { status: 2, stderr: [/TRIAL_BATCH 只接受 1～16 個小寫英數與連字號/] });
runCase('deploy.sh TRIAL_BATCH 不可用產品卷名關鍵字（data）→ exit 2', deploy,
  ['load', writeEnv('kw-batch.env', ['TRIAL_NODES="t@192.0.2.11 t@192.0.2.12"', 'TRIAL_BATCH=data'])],
  { status: 2, stderr: [/不可用產品卷名關鍵字/] });
runCase('deploy.sh 防誤連：目標非 TEST-NET 且未放行 → exit 2（不發 ssh）', deploy,
  ['load', writeEnv('real-ip.env', ['TRIAL_NODES="t@172.16.9.9"', 'TRIAL_BATCH=tst1'])],
  { status: 2, stderr: [/拒絕執行——目標 t@172\.16\.9\.9 不是 TEST-NET/] });
runCase('deploy.sh 防誤連：建置機非 TEST-NET → exit 2（不發 ssh）', deploy,
  ['load', writeEnv('real-src.env', [
    'TRIAL_NODES="t@192.0.2.11 t@192.0.2.12"', 'TRIAL_BATCH=tst1', 'TRIAL_SRC_HOST=t@172.16.9.9',
  ])],
  { status: 2, stderr: [/建置機 t@172\.16\.9\.9 不是 TEST-NET/] });
runCase('deploy.sh 防誤連：192.0.2.attacker.example（glob 會放過的網域名）→ exit 2', deploy,
  ['load', writeEnv('attacker.env', ['TRIAL_NODES="t@192.0.2.attacker.example"', 'TRIAL_BATCH=tst1'])],
  { status: 2, stderr: [/目標 t@192\.0\.2\.attacker\.example 不是 TEST-NET/] });

// ── block.sh：必填／埠／計時分鐘的參數層負例 ────────────────────────────────
const TOOL_ID = '4444444444444444444444444444444444444444444444444444444444444444';
// blockCommon：不含 --host 的完整必填組（缺 --host 的負例直接用它）
const blockCommon = ['--peer', '192.0.2.11', '--batch', 'tst1', '--tool-image', 'e1003-iptables:1', '--tool-image-id', TOOL_ID];
const blockArgs = ['--host', 't@192.0.2.12', ...blockCommon];
runCase('block.sh 缺 --host → exit 2', block, blockCommon, { status: 2, stderr: [/--host 必填/] });
runCase('block.sh 缺 --tool-image-id → exit 2', block,
  ['--host', 't@192.0.2.12', '--peer', '192.0.2.11', '--batch', 'tst1', '--tool-image', 'e1003-iptables:1'],
  { status: 2, stderr: [/--tool-image-id 必填/] });
runCase('block.sh 未知參數 → exit 2', block, [...blockArgs, '--nonsense'], {
  status: 2, stderr: [/未知參數/],
});
runCase('block.sh --minutes 08（前導零）→ exit 2', block, [...blockArgs, '--minutes', '08', '--dry-run'], {
  status: 2, stderr: [/--minutes 要是 1～15 的十進位整數/],
});
runCase('block.sh --minutes 16（超上限）→ exit 2', block, [...blockArgs, '--minutes', '16', '--dry-run'], {
  status: 2, stderr: [/--minutes 要是 1～15 的十進位整數/],
});
runCase('block.sh --minutes 超大數（999…）→ exit 2', block, [...blockArgs, '--minutes', '99999999999999999999', '--dry-run'], {
  status: 2, stderr: [/--minutes 要是 1～15 的十進位整數/],
});
runCase('block.sh 不可擋 22 → exit 2（SSH 管理連線）', block, [...blockArgs, '--ports', '22', '--dry-run'], {
  status: 2, stderr: [/不可擋 22/],
});
runCase('block.sh --ports 非數字 → exit 2', block, [...blockArgs, '--ports', 'abc', '--dry-run'], {
  status: 2, stderr: [/--ports 含非數字/],
});
runCase('block.sh 批次讓鏈名超過 28 字 → exit 2', block,
  ['--host', 't@192.0.2.12', '--peer', '192.0.2.11', '--batch', 'this-batch-name-is-way-too-long',
    '--tool-image', 'e1003-iptables:1', '--tool-image-id', TOOL_ID],
  { status: 2, stderr: [/超過 28 字/] });

// ── block.sh／unblock.sh：dry-run 版面（E：conntrack；F：OUTPUT 兩向；不 ssh）──
runCase('block.sh dry-run：規則含 conntrack 原始目的埠與 VRRP 兩向、先建計時器',
  block, [...blockArgs, '--ports', '12300', '--minutes', '5', '--dry-run'],
  {
    status: 0,
    stdout: [
      /【dry-run：不套用】/,
      /--ctorigdstport 12300/,                       // E：DOCKER-USER 在 DNAT 之後
      /-I OUTPUT 1 -j NWU_TRIAL_TST1/,               // F：OUTPUT 掛鉤
      /-p 112 -s 192\.0\.2\.11 -j DROP/,            // F：VRRP 入站
      /-p 112 -d 192\.0\.2\.11 -j DROP/,             // F：VRRP 出站
    ],
  });
runCase('unblock.sh dry-run：印移除流程（不套用、不 ssh）',
  unblock, ['--host', 't@192.0.2.12', '--peer', '192.0.2.11', '--batch', 'tst1', '--tool-image', 'e1003-iptables:1', '--dry-run'],
  {
    status: 0,
    stdout: [/【dry-run：不套用】/, /iptables -D/, /nwu-trial-block-tst1/],
  });
runCase('unblock.sh 缺 --host → exit 2', unblock, ['--peer', '192.0.2.11', '--batch', 'tst1'], {
  status: 2, stderr: [/--host 必填/],
});

// ── block.sh／unblock.sh：防誤連守衛（與 deploy.sh 同一規則；--dry-run 也先驗、不發 ssh）──
runCase('block.sh --host 非 TEST-NET → exit 2（dry-run 也擋）', block,
  ['--host', 't@172.16.9.9', ...blockCommon, '--dry-run'], {
    status: 2, stderr: [/拒絕執行——目標 t@172\.16\.9\.9 不是 TEST-NET\/loopback/],
  });
runCase('block.sh --peer 非 TEST-NET → exit 2', block,
  ['--host', 't@192.0.2.12', '--peer', '172.16.9.9', '--batch', 'tst1', '--tool-image', 'e1003-iptables:1', '--tool-image-id', TOOL_ID, '--dry-run'], {
    status: 2, stderr: [/拒絕執行——目標 172\.16\.9\.9 不是 TEST-NET\/loopback/],
  });
runCase('unblock.sh --host 非 TEST-NET → exit 2（dry-run 也擋）', unblock,
  ['--host', 't@172.16.9.9', '--peer', '192.0.2.11', '--batch', 'tst1', '--tool-image', 'e1003-iptables:1', '--dry-run'], {
    status: 2, stderr: [/拒絕執行——目標 t@172\.16\.9\.9 不是 TEST-NET\/loopback/],
  });
// 嚴格 IPv4 守衛（第五輪複查 5122449862）：先驗成四段 0–255 數字再比保留網段——
// 192.0.2.attacker.example 會被 ssh 當網域名解析、192.0.2.999 是無效位址，glob 都會放過
runCase('block.sh --host 192.0.2.attacker.example → exit 2（網域名不算 TEST-NET）', block,
  ['--host', 't@192.0.2.attacker.example', ...blockCommon, '--dry-run'], {
    status: 2, stderr: [/拒絕執行——目標 t@192\.0\.2\.attacker\.example 不是 TEST-NET\/loopback/],
  });
runCase('block.sh --peer 192.0.2.999 → exit 2（段值超過 255 不算 TEST-NET）', block,
  ['--host', 't@192.0.2.12', '--peer', '192.0.2.999', '--batch', 'tst1', '--tool-image', 'e1003-iptables:1', '--tool-image-id', TOOL_ID, '--dry-run'], {
    status: 2, stderr: [/拒絕執行——目標 192\.0\.2\.999 不是 TEST-NET\/loopback/],
  });
runCase('unblock.sh --host 192.0.2.attacker.example → exit 2', unblock,
  ['--host', 't@192.0.2.attacker.example', '--peer', '192.0.2.11', '--batch', 'tst1', '--tool-image', 'e1003-iptables:1', '--dry-run'], {
    status: 2, stderr: [/拒絕執行——目標 t@192\.0\.2\.attacker\.example 不是 TEST-NET\/loopback/],
  });
// ── 守衛嚴格化（第五輪複查）：@ 提取／埠後綴／偽裝網域名——替身 ssh 證明零連線 ──
noSshCase('block.sh --host x@192.0.2.5@192.168.25.153 → exit 2（取最後一個 @＝ssh 的實際目標）',
  block, ['--host', 'x@192.0.2.5@192.168.25.153', ...blockCommon, '--ports', '12300'],
  { status: 2, stderr: /目標 x@192\.0\.2\.5@192\.168\.25\.153 不是 TEST-NET\/loopback/ });
noSshCase('block.sh --host 192.0.2.5:22 → exit 2（埠後綴不是嚴格 IPv4）',
  block, ['--host', 't@192.0.2.5:22', ...blockCommon, '--ports', '12300'],
  { status: 2, stderr: /目標 t@192\.0\.2\.5:22 不是 TEST-NET\/loopback/ });
noSshCase('block.sh --peer 192.0.2.1.evil.example → exit 2（偽裝網域名）',
  block, ['--host', 't@192.0.2.12', '--peer', '192.0.2.1.evil.example',
    '--batch', 'tst1', '--tool-image', 'e1003-iptables:1', '--tool-image-id', TOOL_ID, '--ports', '12300'],
  { status: 2, stderr: /目標 192\.0\.2\.1\.evil\.example 不是 TEST-NET\/loopback/ });
noSshCase('unblock.sh --host x@192.0.2.5@192.168.25.153 → exit 2（同款取最後 @）',
  unblock, ['--host', 'x@192.0.2.5@192.168.25.153', '--peer', '192.0.2.11',
    '--batch', 'tst1', '--tool-image', 'e1003-iptables:1'],
  { status: 2, stderr: /目標 x@192\.0\.2\.5@192\.168\.25\.153 不是 TEST-NET\/loopback/ });
noSshCase('deploy.sh TRIAL_NODES 帶雙 @（末段真實位址）→ exit 2（host_of 取最後 @；不發 ssh）',
  deploy, ['load', writeEnv('double-at.env', ['TRIAL_NODES="t@192.0.2.5@192.168.25.153"', 'TRIAL_BATCH=tst1'])],
  { status: 2, stderr: /目標 t@192\.0\.2\.5@192\.168\.25\.153 不是 TEST-NET/ });
runCase('block.sh 防誤連放行：TRIAL_ALLOW_REAL_NODES=1 過守衛（dry-run 正常印版面）', block,
  ['--host', 't@172.16.9.9', ...blockCommon, '--dry-run'], {
    status: 0,
    stdout: [/【dry-run：不套用】/],
    env: { TRIAL_ALLOW_REAL_NODES: '1' },
  });

// ── check-env.sh：--restrict-chain 參數層先驗（I 點定案；與 deploy.sh up 的鏈同名規則）──
runCase('check-env.sh --restrict-chain 名稱形狀不對（小寫）→ exit 2', checkEnv,
  ['--restrict-chain', 'nwu_tsrc_tst1', '--tool-image', 'e1003-iptables:1'], {
    status: 2, stderr: [/--restrict-chain 要是 NWU_TSRC_<批次>/],
  });
runCase('check-env.sh --restrict-chain 非 NWU_TSRC 前綴 → exit 2', checkEnv,
  ['--restrict-chain', 'NWU_TRIAL_TST1', '--tool-image', 'e1003-iptables:1'], {
    status: 2, stderr: [/--restrict-chain 要是 NWU_TSRC_<批次>/],
  });
runCase('check-env.sh --restrict-chain 沒併 --tool-image → exit 2', checkEnv,
  ['--restrict-chain', 'NWU_TSRC_TST1'], {
    status: 2, stderr: [/--restrict-chain 要併 --tool-image/],
  });
runCase('check-env.sh --help 印用法（exit 0）', checkEnv, ['--help'], {
  status: 0, stdout: [/--phase host\|post\|all/, /--restrict-chain/],
});
