const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** 產生一對只供測試的自簽憑證與私鑰，讀進記憶體後就刪掉檔案：私鑰不進版本庫 */
function generatePair() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e553-pem-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-subj', '/CN=e553.invalid', '-keyout', 'test.key', '-out', 'test.pem',
    ], { cwd: dir, stdio: 'pipe' });
    return ['test.pem', 'test.key'].map((name) => fs.readFileSync(path.join(dir, name), 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 每個 worker 行程各有一對；要比對內容或到期日就用這裡匯出的值，不要寫死
const [PEM_CERT, PEM_KEY] = generatePair();

/** 在 dir（不存在就建立）寫入一對可以存成手動憑證的檔案，回傳完整路徑 */
function copyPemPair(dir, pemName, keyName) {
  fs.mkdirSync(dir, { recursive: true });
  const pem = path.join(dir, pemName);
  const key = path.join(dir, keyName);
  fs.writeFileSync(pem, PEM_CERT);
  fs.writeFileSync(key, PEM_KEY);
  return { pem, key };
}

module.exports = { PEM_CERT, PEM_KEY, copyPemPair };
