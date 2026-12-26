const { createHmac } = require('node:crypto');

/** 目前時間窗的兩步驗證碼；step 是往後（負數往前）幾窗 */
function totpNow(base32Key, step = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...base32Key.toUpperCase().replace(/=+$/, '')]
    .map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + step));
  const hash = createHmac('sha1', key).update(counter).digest();
  const offset = hash[hash.length - 1] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

/** 等到比 window 晚的時間窗：同一帳號同一窗的碼只收一次 */
async function waitForWindowAfter(window) {
  while (Math.floor(Date.now() / 30000) <= window) {
    await new Promise((resolve) => setTimeout(resolve, (window + 1) * 30000 - Date.now() + 200));
  }
}

module.exports = { totpNow, waitForWindowAfter };
