#!/usr/bin/env node
/**
 * 把受測映像部署到兩台主機（docker compose），或清理。
 *
 * 範例：
 *   HA_PASSWORD_FILE=/private/tmp/td-e1003/.admin-pass \
 *   node tests/integration/e-1003-ha/deploy.mjs \
 *     --image-tar /path/to/nginxwebui-e1003.tar.gz \
 *     --image-ref ghcr.io/elf-express/nginxwebui:e1003-abcdef0 \
 *     --compose /path/to/trial-head/docker/docker-compose.yml
 *
 *   node tests/integration/e-1003-ha/deploy.mjs --down
 *
 * 部署時會清空兩台 ~/e1003-ha 的 compose 與 volume（測試資料不留）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, SUITE_ROOT } from './lib/config.mjs';
import { execFileAsync, shq, sshExec } from './lib/hosts.mjs';
import { HttpSession } from './lib/http.mjs';

const REMOTE_DIR = '~/e1003-ha';

function parseArgs(argv) {
  const args = { down: false, imageTar: '', imageRef: '', compose: '', initAdmin: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--down') args.down = true;
    else if (a === '--init-admin') args.initAdmin = true;
    else if (a === '--image-tar') args.imageTar = argv[++i];
    else if (a === '--image-ref') args.imageRef = argv[++i];
    else if (a === '--compose') args.compose = argv[++i];
    else throw new Error(`未知參數 ${a}`);
  }
  return args;
}

function genPassword(tag) {
  return `Td-${tag}-${crypto.randomBytes(12).toString('base64url')}Aa1`;
}

function ensurePasswordFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(file), 0o700);
  if (fs.existsSync(file)) {
    fs.chmodSync(file, 0o600);
    const value = fs.readFileSync(file, 'utf8').trim();
    if (value) return value;
  }
  const pass = genPassword('Init');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${pass}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return pass;
}

async function waitAppUp(cfg, host, timeoutMs = 180000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await sshExec(
      cfg,
      host,
      'curl -sS -o /dev/null -w "%{http_code}" -m 3 http://127.0.0.1:12300/adminPage/login',
      { timeoutMs: 15000 },
    );
    if (res.code === 0 && /^(200|301|302)$/.test(res.out.trim())) return true;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function initAdmin(cfg, host) {
  const base = `http://${host}:${cfg.mgmtPort}`;
  const session = new HttpSession(base, { name: `init-admin-${host}`, defaultTimeoutMs: 30000 });
  try {
    await session.login(cfg.adminUser, cfg.adminPass, { captcha: cfg.captcha });
    return '已可登入（admin 已存在）';
  } catch {
    // 首次啟動：新增超管
  }
  await session.cookies.clear();
  await session.request('GET', '/adminPage/login/getCode', { csrf: false });
  const res = await session.request('POST', '/adminPage/login/addAdmin', {
    form: { name: cfg.adminUser, pass: cfg.adminPass, code: cfg.captcha },
    csrf: false,
  });
  if (!res.json?.success) {
    throw new Error(`addAdmin 失敗（${host}）：http=${res.status} msg=${res.json?.msg ?? res.text.slice(0, 200)}`);
  }
  return '首次啟動：已建立超管 admin';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig();
  // 測試密值只在證據根 private/（700、檔 600）內；只收路徑，不經 env／命令列傳值，內容不印。
  fs.mkdirSync(cfg.privateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(cfg.privateDir, 0o700);
  cfg.adminPass = ensurePasswordFile(cfg.passwordFile);
  console.log('密碼檔：已從 private 讀取（0600，內容不印）');
  console.log(`證據目錄：${cfg.evidenceDir}`);

  if (args.down) {
    for (const host of [cfg.primary, cfg.standby]) {
      const res = await sshExec(
        cfg,
        host,
        `cd ${REMOTE_DIR} 2>/dev/null && docker compose -f docker-compose.yml -f docker-compose.trial.yml down -v --remove-orphans || true; rm -rf ${REMOTE_DIR}`,
        { timeoutMs: 180000 },
      );
      console.log(`[${host}] 清理 exit=${res.code} ${res.combined.trim().slice(0, 300)}`);
    }
    // 試車清場由 Test driver 做：只刪本次證據根 private/ 下的測試密值，不動既有封存證據。
    const priv = path.resolve(cfg.privateDir);
    for (const file of [cfg.passwordFile, cfg.captchaFile]) {
      const resolved = path.resolve(file);
      if (resolved.startsWith(`${priv}${path.sep}`) && fs.existsSync(resolved)) {
        fs.rmSync(resolved, { force: true });
      }
    }
    try {
      if (fs.existsSync(priv) && fs.readdirSync(priv).length === 0) fs.rmdirSync(priv);
    } catch {
      // 目錄清理失敗不影響遠端清場結果，交由下一次檢查
    }
    console.log('本機 private 測試密值已移除（既有封存證據不動）。');
    console.log('已停止並刪除兩台的測試 compose、volume 與 ~/e1003-ha（映像未刪）。');
    return;
  }

  const composePath = args.compose || cfg.composeFile;
  const imageRef = args.imageRef || process.env.HA_IMAGE_REF || '';
  if (!imageRef) throw new Error('需要 --image-ref <ref>（或 HA_IMAGE_REF）');
  if (!imageRef.startsWith('ghcr.io/elf-express/nginxwebui:')) {
    throw new Error(`--image-ref 必須是 ghcr.io/elf-express/nginxwebui:<tag>，實際 ${imageRef}`);
  }
  const tag = imageRef.slice(imageRef.lastIndexOf(':') + 1);
  const composeText = fs.readFileSync(composePath, 'utf8');
  const trialComposeTemplate = fs.readFileSync(path.join(SUITE_ROOT, 'trial-compose.yml'), 'utf8');
  // 固定驗證碼只寫進測試覆寫檔與受限檔案，不進 .env、Ops 正式 compose 或輸出。
  // 每次部署產生新的一次性測試碼，只寫受限檔案與遠端測試覆寫檔。
  const captcha = String(crypto.randomInt(1000, 10000));
  fs.mkdirSync(path.dirname(cfg.captchaFile), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(cfg.captchaFile), 0o700);
  fs.writeFileSync(cfg.captchaFile, `${captcha}\n`, { mode: 0o600 });
  fs.chmodSync(cfg.captchaFile, 0o600);
  cfg.captcha = captcha;
  const trialCompose = trialComposeTemplate.replaceAll('__HA_CAPTCHA_FROM_OVERRIDE__', captcha);
  const pgPass = crypto.randomBytes(24).toString('hex');

  if (args.imageTar && !fs.existsSync(args.imageTar)) {
    throw new Error(`找不到映像檔 ${args.imageTar}`);
  }

  const nodeNames = { [cfg.primary]: 'e1003-primary', [cfg.standby]: 'e1003-standby' };
  for (const host of [cfg.primary, cfg.standby]) {
    console.log(`[${host}] 上傳 compose 與 .env`);
    const w = await sshExec(
      cfg,
      host,
      `mkdir -p ${REMOTE_DIR} && cat > ${REMOTE_DIR}/docker-compose.yml`,
      { input: composeText },
    );
    if (w.code !== 0) throw new Error(`[${host}] 寫 compose 失敗：${w.combined.slice(0, 300)}`);
    const w2 = await sshExec(
      cfg,
      host,
      `umask 077 && cat > ${REMOTE_DIR}/docker-compose.trial.yml`,
      { input: trialCompose },
    );
    if (w2.code !== 0) throw new Error(`[${host}] 寫 trial compose 失敗：${w2.combined.slice(0, 300)}`);
    const envText = [
      `POSTGRES_PASSWORD=${pgPass}`,
      `NGINX_WEBUI_VERSION=${tag}`,
      `HA_NODE_NAME=${nodeNames[host]}`,
      '',
    ].join('\n');
    const w3 = await sshExec(
      cfg,
      host,
      `umask 077 && cat > ${REMOTE_DIR}/.env`,
      { input: envText },
    );
    if (w3.code !== 0) throw new Error(`[${host}] 寫 .env 失敗：${w3.combined.slice(0, 300)}`);

    if (args.imageTar) {
      console.log(`[${host}] 上傳映像 ${args.imageTar}（可能較久）`);
      const scp = await execFileAsync('scp', ['-q', args.imageTar, `${cfg.sshUser}@${host}:${REMOTE_DIR}/image.tar.gz`], {
        timeout: 600000,
      });
      if (scp.code !== 0) throw new Error(`[${host}] scp 映像失敗：${scp.combined.slice(0, 400)}`);
      console.log(`[${host}] docker load`);
      const load = await sshExec(cfg, host, `docker load -i ${REMOTE_DIR}/image.tar.gz`, { timeoutMs: 600000 });
      if (load.code !== 0) throw new Error(`[${host}] docker load 失敗：${load.combined.slice(0, 400)}`);
      console.log(`[${host}] ${load.combined.trim().split('\n').slice(-2).join(' / ')}`);
    }
    const inspect = await sshExec(cfg, host, `docker image inspect -f '{{.Id}}' ${shq(imageRef)}`);
    if (inspect.code !== 0) throw new Error(`[${host}] 找不到映像 ${imageRef}：${inspect.combined.slice(0, 200)}`);
    console.log(`[${host}] image id ${inspect.out.trim().slice(0, 24)}…`);

    console.log(`[${host}] 清空舊 volume 並啟動（不帶 ha profile）`);
    const down = await sshExec(
      cfg,
      host,
      `cd ${REMOTE_DIR} && docker compose -f docker-compose.yml -f docker-compose.trial.yml down -v --remove-orphans`,
      { timeoutMs: 180000 },
    );
    if (down.code !== 0) console.log(`[${host}] down 警告（可忽略）：${down.combined.trim().slice(0, 200)}`);
    const up = await sshExec(
      cfg,
      host,
      `cd ${REMOTE_DIR} && docker compose -f docker-compose.yml -f docker-compose.trial.yml up -d 2>&1 | tail -8`,
      { timeoutMs: 300000 },
    );
    if (up.code !== 0) throw new Error(`[${host}] docker compose up 失敗：${up.combined.slice(0, 600)}`);
    console.log(`[${host}] ${up.combined.trim()}`);
    const ready = await waitAppUp(cfg, host);
    if (!ready) throw new Error(`[${host}] 120 秒內應用沒有起來（12300 /adminPage/login）`);
    const status = await sshExec(cfg, host, 'docker ps --format "{{.Names}} {{.Status}}"');
    console.log(`[${host}] ${status.out.trim().replace(/\n/g, ' | ')}`);
  }

  if (args.initAdmin || true) {
    for (const host of [cfg.primary, cfg.standby]) {
      const msg = await initAdmin(cfg, host);
      console.log(`[${host}] ${msg}`);
    }
  }
  console.log('部署完成。接著執行：node tests/integration/e-1003-ha/run.mjs');
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exitCode = 1;
});
