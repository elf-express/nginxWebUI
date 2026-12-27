const { readFileSync } = require('node:fs');
const path = require('node:path');

const expected = JSON.parse(readFileSync(path.join(__dirname, 'e558-expected.json'), 'utf8'));

/** 取出存好的固定期望值；鍵為 <檔案編號>:<代號>，打錯鍵要直接失敗，不能拿 undefined 去比 */
function expectedOf(key) {
  if (!Object.hasOwn(expected, key)) throw new Error('e558-expected.json 沒有這個鍵：' + key);
  return expected[key];
}

/** 把 text 裡執行期才知道的值換成 {名稱}。長的值先換，避免短的值先吃掉長的值的一部分；一次換完，換好的佔位字不會再被換 */
function mask(text, pairs) {
  const entries = Object.entries(pairs);
  for (const [name, value] of entries) if (!value) throw new Error('佔位字沒有對應的值：' + name);
  entries.sort(([, a], [, b]) => b.length - a.length);
  const names = new Map(entries.map(([name, value]) => [value, name]));
  const pattern = entries.map(([, value]) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return pattern ? text.replace(new RegExp(pattern, 'g'), value => '{' + names.get(value) + '}') : text;
}

module.exports = { expectedOf, mask };
