#!/usr/bin/env node
/**
 * E-1003 主備組 雙機黑箱整合測試。
 *
 * 用法：
 *   node tests/integration/e-1003-ha/run.mjs              # 先環境檢查，通過才跑功能
 *   node tests/integration/e-1003-ha/run.mjs --env-only   # 只驗環境
 *   node tests/integration/e-1003-ha/run.mjs --list       # 列出情境
 *   ... --only=enable-and-initial-sync[,id]  或 --from=<id>
 *   ... --continue-on-failure
 *
 * 設定放在環境變數（見 README.md），密碼不寫入日誌或證據。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assertConfig, loadConfig } from './lib/config.mjs';
import { Harness } from './lib/harness.mjs';
import { NodeClient } from './lib/node-agent.mjs';
import { runEnvCheck } from './env-check.mjs';
import { SCENARIOS } from './scenarios.mjs';

function parseArgs(argv) {
  const args = {
    envOnly: false,
    skipEnv: false,
    list: false,
    continueOnFailure: false,
    only: null,
    from: null,
  };
  for (const arg of argv) {
    if (arg === '--env-only') args.envOnly = true;
    else if (arg === '--skip-env') args.skipEnv = true;
    else if (arg === '--list') args.list = true;
    else if (arg === '--continue-on-failure') args.continueOnFailure = true;
    else if (arg.startsWith('--only=')) args.only = arg.slice('--only='.length).split(',').filter(Boolean);
    else if (arg.startsWith('--from=')) args.from = arg.slice('--from='.length);
    else throw new Error(`未知參數 ${arg}`);
  }
  return args;
}

function chooseScenarios(args) {
  let list = SCENARIOS;
  if (args.only) list = list.filter((s) => args.only.includes(s.id));
  if (args.from) {
    const idx = list.findIndex((s) => s.id === args.from);
    if (idx < 0) throw new Error(`--from 找不到情境 ${args.from}`);
    list = list.slice(idx);
  }
  return list;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    for (const s of SCENARIOS) console.log(`${s.id}\t${s.title}`);
    return 0;
  }

  const cfg = loadConfig();
  fs.mkdirSync(cfg.evidenceDir, { recursive: true });
  const t = new Harness({ evidenceDir: cfg.evidenceDir, title: 'E-1003 主備組雙機整合測試' });
  t.log(`受測主機 ${cfg.primary}（主） / ${cfg.standby}（備），VIP ${cfg.vip}，SSH ${cfg.sshUser}`);
  t.log(`證據目錄 ${cfg.evidenceDir}`);

  try {
    assertConfig(cfg);
  } catch (err) {
    t.log(`設定錯誤：${err.message}`);
    return 2;
  }

  const primary = new NodeClient(cfg, cfg.primary, { label: '主機' });
  const standby = new NodeClient(cfg, cfg.standby, { label: '備機' });
  const ctx = { t, cfg, primary, standby, state: {} };

  const summaryFile = path.join(cfg.evidenceDir, 'summary.json');
  let envFailed = false;
  if (!args.skipEnv) {
    t.log('=== 第一步：環境檢查');
    try {
      await runEnvCheck(t, cfg, { primary, standby });
      t.log('環境檢查通過，開始功能測試');
    } catch (err) {
      envFailed = true;
      t.log(`環境檢查未過，不往下跑功能測試：${err.message}`);
    }
  }

  if (!envFailed && !args.envOnly) {
    const selected = chooseScenarios(args);
    for (const scenario of selected) {
      t.log(`=== 情境 ${scenario.id}：${scenario.title}`);
      t.event('scenario-start', { id: scenario.id });
      try {
        await scenario.run(ctx);
        t.log(`=== 情境完成 ${scenario.id}`);
        t.event('scenario-done', { id: scenario.id, ok: true });
      } catch (err) {
        if (!err?.__counted) {
          t.failed += 1;
          const result = {
            name: `scenario:${scenario.id}`,
            ok: false,
            error: err?.message || String(err),
            detail: err?.detail,
          };
          t.results.push(result);
          t.event('check', result);
          t.log(`FAIL ${result.name} — ${result.error}${err?.detail ? ` | ${JSON.stringify(err.detail)}` : ''}`);
        }
        t.event('scenario-done', { id: scenario.id, ok: false, error: err?.message });
        t.log(`=== 情境失敗 ${scenario.id}：${err?.message}`);
        if (!args.continueOnFailure) {
          t.log('預設遇第一個失敗情境就停止（可加 --continue-on-failure 繼續）');
          break;
        }
      }
    }
  }

  const summary = t.summary();
  summary.envFailed = envFailed;
  summary.scenarios = SCENARIOS.map((s) => s.id);
  fs.writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
  t.log(`摘要：${summaryFile}`);
  return summary.ok && !envFailed ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(err?.stack || String(err));
    process.exitCode = 1;
  });
