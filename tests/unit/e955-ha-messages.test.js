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
  // 手動替換不會同步的提醒（E-1019）
  'confStr.replaceNoSync',
];

// E-1019 新增或改寫的文字，照文案表 v5.1；順序同 MESSAGE_FILES（簡、繁、英）
const COPY = {
  'confStr.replaceNoSync': [
    '直接写入这个文件的内容不会同步到备节点',
    '直接寫進這個檔案的內容不會同步到備節點',
    'Content written directly to this file is not synced to the standby node',
  ],
  'menuStr.remote': ['Nginx 主备配置', 'Nginx 主備設定', 'Nginx Failover'],
};

/** 依出現順序的 [鍵, 值]，重複的鍵都留著 */
function parseEntries(text) {
  return text.split(/\r?\n/)
    .map(line => /^\s*([^#!\s=:][^\s=:]*)\s*[=:](.*)$/.exec(line))
    .filter(Boolean)
    .map(([, key, value]) => [key, value.trim()]);
}

const readEntries = file => parseEntries(fs.readFileSync(path.join(messagesDir, file), 'latin1'));

/** 鍵 → 值；同一個鍵出現兩次時後面的有效，和 Java 的 Properties 相同 */
function readMessages(file) {
  return new Map(readEntries(file));
}

const decode = value => value.replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

/** 對照文案表的問題清單；entries 是三份語系檔各自的 [鍵, 值]，順序同 MESSAGE_FILES */
function copyProblems(entries) {
  return Object.entries(COPY).flatMap(([key, texts]) => MESSAGE_FILES.flatMap((file, i) => {
    const values = entries[i].filter(([name]) => name === key).map(([, value]) => decode(value));
    if (values.length !== 1) return [`${file}: ${key} appears ${values.length} times`];
    return values[0] === texts[i] ? [] : [`${file}: ${key} is "${values[0]}"`];
  }));
}

const placeholders = value => (value.match(/\{\d+\}/g) || []).sort().join(' ');

test('lists 99 different failover keys', () => {
  assert.equal(HA_KEYS.length, 99);
  assert.equal(new Set(HA_KEYS).size, 99);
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

test('E-1019 texts appear once and match the copy table in every language', () => {
  assert.deepEqual(copyProblems(MESSAGE_FILES.map(readEntries)), []);
});

test('the copy table check reports a repeated key and a single wrong character', () => {
  const escape = text => text.replace(/[^\x20-\x7e]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  const files = MESSAGE_FILES.map((_, i) => Object.entries(COPY).map(([key, texts]) => `${key} = ${escape(texts[i])}`));
  const problems = lines => copyProblems(lines.map(file => parseEntries(file.join('\n'))));
  const replaced = (i, lines) => files.map((file, n) => (n === i ? lines : file));
  assert.deepEqual(problems(files), []);

  Object.entries(COPY).forEach(([key, texts], row) => MESSAGE_FILES.forEach((file, i) => {
    assert.deepEqual(problems(replaced(i, [...files[i], files[i][row]])), [`${file}: ${key} appears 2 times`]);
    const typo = texts[i].slice(0, -1) + 'X';
    assert.deepEqual(problems(replaced(i, files[i].with(row, `${key} = ${escape(typo)}`))), [`${file}: ${key} is "${typo}"`]);
  }));
});
