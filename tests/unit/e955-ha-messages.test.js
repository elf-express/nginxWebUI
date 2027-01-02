// E-961：主備畫面與通知信用的字串鍵，三份語系檔都要有。
// 紅燈驗證用 HA_MESSAGES_DIR 指到語系檔的暫存副本，不必改 repo 內的檔案。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const messagesDir = process.env.HA_MESSAGES_DIR || path.resolve(__dirname, '../../src/main/resources');
const BASE_FILE = 'messages.properties';
const MESSAGE_FILES = [BASE_FILE, 'messages_zh_TW.properties', 'messages_en_US.properties'];

const HA_KEYS = [
  // 設計稿 v2.3 文案表的新鍵（83 個）
  'remoteStr.haEnable', 'remoteStr.haEnableFor', 'remoteStr.haPrimary', 'remoteStr.haStandby', 'remoteStr.haVip',
  'remoteStr.haHint', 'remoteStr.haPlaceholder', 'remoteStr.haMail', 'remoteStr.haCancel', 'remoteStr.haChecking',
  'remoteStr.haPermission', 'remoteStr.haExists', 'remoteStr.haFormat', 'remoteStr.haSamePrimary',
  'remoteStr.haSameStandby', 'remoteStr.haDomain', 'remoteStr.haUnreachable', 'remoteStr.haVersion',
  'remoteStr.haMissing', 'remoteStr.haStale', 'remoteStr.haInterface', 'remoteStr.haSubnet', 'remoteStr.haUsed',
  'remoteStr.haSyncFirst', 'remoteStr.haCleared', 'remoteStr.haApply', 'remoteStr.haRollback', 'remoteStr.haFailed',
  'remoteStr.haEnabled', 'remoteStr.haStatus', 'remoteStr.haHolder', 'remoteStr.haConfig', 'remoteStr.haMatch',
  'remoteStr.haDifferent', 'remoteStr.haSync', 'remoteStr.haUnknown', 'remoteStr.haLost', 'remoteStr.haDual',
  'remoteStr.haLoading', 'remoteStr.haLoadError', 'remoteStr.haEmpty', 'remoteStr.haBlocked', 'remoteStr.haDisable',
  'remoteStr.haConfirm', 'remoteStr.haImpact', 'remoteStr.haLocalConfirm', 'remoteStr.haLocalImpact',
  'remoteStr.haDisabling', 'remoteStr.haPartial', 'remoteStr.haDisableError', 'remoteStr.haDisabled',
  'remoteStr.haLocalDone', 'remoteStr.haRestored', 'remoteStr.haPeerActive', 'remoteStr.haSyncUnknown',
  'remoteStr.haPartialSync', 'remoteStr.haUndetermined', 'remoteStr.haPeerOffline', 'remoteStr.haExpired',
  'remoteStr.haLocalError', 'remoteStr.haDetached', 'remoteStr.haDetachedConfirm', 'remoteStr.haDetachedImpact',
  'remoteStr.haFormer', 'remoteStr.haNotPaired', 'remoteStr.haRole', 'remoteStr.haHere', 'remoteStr.haChanged',
  'remoteStr.haYes', 'remoteStr.haNo', 'remoteStr.haPreflight', 'remoteStr.haSyncReason', 'remoteStr.haCertPending',
  'remoteStr.haPrimaryOnly', 'remoteStr.haCheck', 'remoteStr.haApplyStep', 'remoteStr.haReload',
  'remoteStr.haCheckUnknown', 'remoteStr.haApplyUnknown', 'remoteStr.haReloadUnknown', 'remoteStr.haApplyPending',
  'remoteStr.haRetryDiff', 'remoteStr.haFirstCert',
  // 同步項目名稱（E-959）與 VIP 通知信（E-960）
  'remoteStr.haFiles', 'remoteStr.haMailGain', 'remoteStr.haMailLoss', 'remoteStr.haMailBody',
  // 兩台確認相同的三個 IP（E-1004）
  'remoteStr.haPrimaryIpInvalid', 'remoteStr.haStandbyIpInvalid', 'remoteStr.haPrimaryIpSeen', 'remoteStr.haStandbyIpSeen',
  'remoteStr.haMismatchField', 'remoteStr.haMismatchSummary', 'remoteStr.haRequestCancelled', 'remoteStr.haRequestExpired',
  'remoteStr.haConfirmPermission', 'remoteStr.haCancelError', 'remoteStr.haStandbyIpLocal',
];

/** 鍵 → 值；同一個鍵出現兩次時後面的有效，和 Java 的 Properties 相同 */
function readMessages(file) {
  const lines = fs.readFileSync(path.join(messagesDir, file), 'latin1').split(/\r?\n/);
  const entries = lines.map(line => /^\s*([^#!\s=:][^\s=:]*)\s*[=:](.*)$/.exec(line)).filter(Boolean);
  return new Map(entries.map(([, key, value]) => [key, value.trim()]));
}

const placeholders = value => (value.match(/\{\d+\}/g) || []).sort().join(' ');

test('lists 98 different failover keys', () => {
  assert.equal(HA_KEYS.length, 98);
  assert.equal(new Set(HA_KEYS).size, 98);
});

test('every failover key has a value in all three message files', () => {
  const missing = MESSAGE_FILES.flatMap((file) => {
    const messages = readMessages(file);
    return HA_KEYS.filter(key => !messages.get(key)).map(key => `${file}: ${key}`);
  });

  assert.deepEqual(missing, []);
});

test('every failover key has the same placeholders in all three message files', () => {
  const base = readMessages(BASE_FILE);
  const mismatched = MESSAGE_FILES.filter(file => file !== BASE_FILE).flatMap((file) => {
    const messages = readMessages(file);
    return HA_KEYS
      .map(key => ({ key, expected: placeholders(base.get(key) || ''), actual: placeholders(messages.get(key) || '') }))
      .filter(({ expected, actual }) => expected !== actual)
      .map(({ key, expected, actual }) => `${file}: ${key} has "${actual}", ${BASE_FILE} has "${expected}"`);
  });

  assert.deepEqual(mismatched, []);
});
