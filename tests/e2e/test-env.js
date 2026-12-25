/**
 * E-775：測試用帳密從 .env.test 讀（沒有就讀 .env.test.example），環境變數優先。
 * 測試程式不再寫死密碼字面值。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function parse(file) {
  const vars = {};
  if (!fs.existsSync(file)) return vars;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    vars[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return vars;
}

const fileVars = { ...parse(path.join(ROOT, '.env.test.example')), ...parse(path.join(ROOT, '.env.test')) };

function testEnv(key) {
  const value = process.env[key] || fileVars[key];
  if (!value) throw new Error(`缺少測試變數 ${key}：請設定環境變數，或寫進 .env.test（範例見 .env.test.example）`);
  return value;
}

/** 測試臨時帳號、遠端節點等的密碼：同一個標籤每次都得到同一個值 */
function fixturePass(label) {
  return `${testEnv('NWU_TEST_FIXTURE_PASS')}-${label}`;
}

module.exports = { testEnv, fixturePass };
