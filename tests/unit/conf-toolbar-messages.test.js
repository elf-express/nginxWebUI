// E-1000：啟用配置頁工具列分組名稱，三份語系檔都要有。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const messagesDir = path.resolve(__dirname, '../../src/main/resources');
const KEYS = ['confStr.groupView', 'confStr.groupEdit', 'confStr.groupService', 'confStr.groupFile'];
const EXPECTED = {
  'messages.properties': ['查看', '编辑', '服务', '文件'],
  'messages_zh_TW.properties': ['檢視', '編輯', '服務', '檔案'],
  'messages_en_US.properties': ['View', 'Edit', 'Service', 'File'],
};

const decode = value => value.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

test('every toolbar group has one ASCII line with the agreed value in all three message files', () => {
  for (const [file, values] of Object.entries(EXPECTED)) {
    const lines = fs.readFileSync(path.join(messagesDir, file), 'latin1').split(/\r?\n/);
    KEYS.forEach((key, index) => {
      const found = lines
        .map(line => ({ line, entry: /^\s*([^#!\s=:][^\s=:]*)\s*[=:](.*)$/.exec(line) }))
        .filter(({ entry }) => entry && entry[1] === key);

      assert.equal(found.length, 1, `${file}: ${key} must appear once`);
      assert.match(found[0].line, /^[\x20-\x7e]*$/, `${file}: ${key} must be ASCII`);
      assert.equal(decode(found[0].entry[2].trim()), values[index], `${file}: ${key}`);
    });
  }
});
