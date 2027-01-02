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
  const evidenceDir =
    env.HA_EVIDENCE_DIR ||
    path.join(os.tmpdir(), 'td-e1003', `run-${stamp}`);
  const passwordFile =
    env.HA_PASSWORD_FILE || path.join(os.tmpdir(), 'td-e1003', '.admin-pass');
  const captchaFile =
    env.HA_CAPTCHA_FILE || path.join(path.dirname(passwordFile), '.captcha');

  const cfg = {
    primary: env.HA_PRIMARY || '192.168.25.153',
    standby: env.HA_STANDBY || '192.168.25.154',
    vip: env.HA_VIP || '192.168.25.155',
    sshUser: env.HA_SSH_USER || 'elf',
    nic: env.HA_NIC || 'ens18',
    mgmtPort: Number(env.HA_PORT || 12300),
    sitePort: Number(env.HA_SITE_PORT || 80),
    adminUser: env.HA_ADMIN_USER || 'admin',
    adminPass: env.HA_ADMIN_PASS || readSecret(passwordFile),
    // 測試用固定驗證碼只在受限檔案（不從命令列或環境變數傳值，不寫在 repo、工作單或聊天）。
    captcha: readSecret(captchaFile),
    limitedUser: env.HA_LIMITED_USER || 'tdlim',
    evidenceDir,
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
  if (!cfg.adminPass) missing.push('HA_ADMIN_PASS 或 HA_PASSWORD_FILE');
  if (!cfg.captcha) missing.push('HA_CAPTCHA_FILE（只在受限檔案）');
  if (!fs.existsSync(cfg.composeFile)) missing.push(`compose 檔 ${cfg.composeFile}`);
  if (missing.length) {
    throw new Error(`缺少設定：${missing.join('、')}`);
  }
  return cfg;
}
