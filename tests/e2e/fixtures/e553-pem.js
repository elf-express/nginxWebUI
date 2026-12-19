const fs = require('node:fs');
const path = require('node:path');

// e553-test.* 是只供測試的自簽金鑰對，內容與 src/test/resources/cert/ 那一對相同。
const PEM_CERT = fs.readFileSync(path.join(__dirname, 'e553-test.pem'), 'utf8');
const PEM_KEY = fs.readFileSync(path.join(__dirname, 'e553-test.key'), 'utf8');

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
