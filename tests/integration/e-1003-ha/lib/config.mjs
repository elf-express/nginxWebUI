import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SUITE_ROOT = path.resolve(HERE, '..');
export const REPO_ROOT = path.resolve(SUITE_ROOT, '..', '..', '..');
/** E-1003 主備組六張單；--upstream 預設全部視為已合併（整組試車） */
export const ALL_UPSTREAMS = ['E-1004', 'E-1010', 'E-1018', 'E-1005', 'E-1019', 'E-1020'];

export function parseTickets(value) {
  if (value === undefined || value === null) return null;
  const list = (Array.isArray(value) ? value : String(value).split(','))
    .map((s) => String(s).trim().toUpperCase())
    .filter(Boolean);
  return list.length ? list : null;
}

function readSecret(file) {
  try {
    // 私檔只放在證據根 private/（700、檔 600）；只讀路徑，不從 env／命令列收密值。
    const st = fs.statSync(file);
    if ((st.mode & 0o077) !== 0) {
      throw new Error(`私檔權限過寬（需 600）`);
    }
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * E-1003 主備組雙機整合測試的設定。
 * 預設值是試車環境（.153 主機、.154 備機、VIP .155）；可用環境變數覆寫。
 * 密碼一律不放進日誌或證據，只從環境變數或 0600 的暫存檔讀。
 */
export function loadConfig() {
  const env = process.env;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  // 證據根在 repo 外；private/ 只放本單測試密值（700、檔 600），不放 /tmp、工作樹或他人目錄。
  const evidenceDir =
    env.HA_EVIDENCE_DIR ||
    path.join(os.homedir(), 'Documents', 'orca-evidence', 'test-driver-2', 'evidence', 'e1003-ha-trial', `run-${stamp}`);
  const privateDir = env.HA_PRIVATE_DIR || path.join(evidenceDir, 'private');
  const passwordFile =
    env.HA_PASSWORD_FILE || path.join(privateDir, 'admin-pass');
  const captchaFile =
    env.HA_CAPTCHA_FILE || path.join(privateDir, 'captcha');

  const cfg = {
    primary: env.HA_PRIMARY || '192.168.25.153',
    standby: env.HA_STANDBY || '192.168.25.154',
    vip: env.HA_VIP || '192.168.25.155',
    sshUser: env.HA_SSH_USER || 'elf',
    nic: env.HA_NIC || 'ens18',
    mgmtPort: Number(env.HA_PORT || 12300),
    sitePort: Number(env.HA_SITE_PORT || 80),
    adminUser: env.HA_ADMIN_USER || 'admin',
    // 只收私檔路徑；不收環境變數或命令列傳來的密值。
    adminPass: readSecret(passwordFile),
    // 測試用固定驗證碼只在受限檔案（不從命令列或環境變數傳值，不寫在 repo、工作單或聊天）。
    captcha: readSecret(captchaFile),
    limitedUser: env.HA_LIMITED_USER || 'tdlim',
    evidenceDir,
    privateDir,
    passwordFile,
    captchaFile,
    expectedVersion: env.HA_EXPECTED_VERSION || null,
    expectedImageId: env.HA_EXPECTED_IMAGE_ID || null,
    // 目前受測版本已包含哪些上游單；CLI --upstream 會再覆寫。未提供的單，相關案例標成待上游並略過。
    upstreams: parseTickets(env.HA_UPSTREAM_TICKETS) || [...ALL_UPSTREAMS],
    composeFile:
      env.HA_COMPOSE_FILE ||
      path.join(REPO_ROOT, 'docker', 'docker-compose.yml'),
    containers: {
      app: env.HA_APP_CONTAINER || 'nginxwebui',
      postgres: env.HA_PG_CONTAINER || 'nginxwebui-postgres',
      keepalived: env.HA_KA_CONTAINER || 'nginxwebui-keepalived',
    },
    timeouts: {
      // 契約：request 現況可能約 1 分鐘、confirm 約 36 秒，保留餘裕。
      requestMs: Number(env.HA_REQUEST_TIMEOUT_MS || 200000),
      // E-1004 啟用最久約 6 分鐘（等備機套用 nginx），E-1010 先在啟用前同步與套用可能再加時間
      enableMs: Number(env.HA_ENABLE_TIMEOUT_MS || 420000),
      pollMs: Number(env.HA_POLL_TIMEOUT_MS || 120000),
      failoverMs: Number(env.HA_FAILOVER_TIMEOUT_MS || 40000),
    },
  };
  cfg.hosts = [cfg.primary, cfg.standby];
  return cfg;
}

export function assertConfig(cfg) {
  const missing = [];
  if (!cfg.adminPass) missing.push('private/admin-pass（600；HA_PASSWORD_FILE 路徑）');
  if (!cfg.captcha) missing.push('private/captcha（600；HA_CAPTCHA_FILE 路徑）');
  if (!fs.existsSync(cfg.composeFile)) missing.push(`compose 檔 ${cfg.composeFile}`);
  const evidence = path.resolve(cfg.evidenceDir);
  const repoRoot = path.resolve(REPO_ROOT);
  if (evidence === repoRoot || evidence.startsWith(`${repoRoot}${path.sep}`)) {
    missing.push('證據根需在 repo 外（private/ 不得進工作樹或版控）');
  }
  const priv = path.resolve(cfg.privateDir);
  for (const [name, file] of [['HA_PASSWORD_FILE', cfg.passwordFile], ['HA_CAPTCHA_FILE', cfg.captchaFile]]) {
    const resolved = path.resolve(file);
    if (resolved !== priv && !resolved.startsWith(`${priv}${path.sep}`)) {
      missing.push(`${name} 必須在證據根 private/ 下`);
    }
  }
  if (missing.length) {
    throw new Error(`缺少設定：${missing.join('、')}`);
  }
  return cfg;
}
