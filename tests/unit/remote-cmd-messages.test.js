// E-999：批量命令結果步驟用的字串鍵，三份語系檔都要有。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const messagesDir = path.resolve(__dirname, '../../src/main/resources');

const EXPECTED = {
  'messages.properties': {
    'remoteStr.cmdResult': '执行结果',
    'remoteStr.runAgain': '再执行一次',
    'remoteStr.resultRejected': '整批被拒绝，没有执行：{0}',
    'remoteStr.resultReceived': '已收到输出，请看下方原文。',
    'remoteStr.resultUnknown': '请求失败，无法确认是否已执行：{0}',
    'remoteStr.resultRejectedPlain': '整批被拒绝，没有执行。',
    'remoteStr.resultUnknownPlain': '请求失败，无法确认是否已执行。',
  },
  'messages_zh_TW.properties': {
    'remoteStr.cmdResult': '執行結果',
    'remoteStr.runAgain': '再執行一次',
    'remoteStr.resultRejected': '整批被拒絕，沒有執行：{0}',
    'remoteStr.resultReceived': '已收到輸出，請看下方原文。',
    'remoteStr.resultUnknown': '請求失敗，無法確認是否已執行：{0}',
    'remoteStr.resultRejectedPlain': '整批被拒絕，沒有執行。',
    'remoteStr.resultUnknownPlain': '請求失敗，無法確認是否已執行。',
  },
  'messages_en_US.properties': {
    'remoteStr.cmdResult': 'Command result',
    'remoteStr.runAgain': 'Run another',
    'remoteStr.resultRejected': 'The whole batch was rejected; nothing ran: {0}',
    'remoteStr.resultReceived': 'Output received. Read the raw text below.',
    'remoteStr.resultUnknown': 'The request failed; whether it ran cannot be confirmed: {0}',
    'remoteStr.resultRejectedPlain': 'The whole batch was rejected; nothing ran.',
    'remoteStr.resultUnknownPlain': 'The request failed; whether it ran cannot be confirmed.',
  },
};

const unescape = value => value.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

for (const [file, expected] of Object.entries(EXPECTED)) {
  test(`${file} has each batch result key once, ASCII only`, () => {
    const lines = fs.readFileSync(path.join(messagesDir, file), 'latin1').split(/\r?\n/);
    for (const [key, value] of Object.entries(expected)) {
      const found = lines.map(line => /^\s*([^#!\s=:][^\s=:]*)\s*[=:](.*)$/.exec(line))
        .filter(entry => entry && entry[1] === key);
      assert.equal(found.length, 1, `${file}: ${key} appears ${found.length} times`);
      assert.match(found[0][0], /^[\x20-\x7e]*$/, `${file}: ${key} is not ASCII`);
      assert.equal(unescape(found[0][2].trim()), value, `${file}: ${key}`);
    }
  });
}
