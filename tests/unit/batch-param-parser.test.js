'use strict';
// E-535：批量輸入解析，大括號區塊合併成一筆參數
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBatchParams } = require('../../src/main/resources/static/js/adminPage/common/batchParamParser.js');

test('if 區塊合併成一筆，值含整段區塊', () => {
  const r = parseBatchParams('if ($http_authorization !~ "^Bearer (xxx|yyy)$") {\n    return 401;\n}');
  assert.equal(r.unbalanced, false);
  assert.deepEqual(r.items, [
    { name: 'if', value: '($http_authorization !~ "^Bearer (xxx|yyy)$") {\n    return 401;\n}' },
  ]);
});

test('一般行沿用舊規則：去行尾分號、第一個空格切名稱與值', () => {
  const r = parseBatchParams('proxy_set_header X-Real-IP $remote_addr;\n\nclient_max_body_size 100m\nproxy_buffering');
  assert.deepEqual(r.items, [
    { name: 'proxy_set_header', value: 'X-Real-IP $remote_addr' },
    { name: 'client_max_body_size', value: '100m' },
    { name: 'proxy_buffering', value: '' },
  ]);
});

test('區塊前後的一般行與註解各自成筆', () => {
  const r = parseBatchParams('# auth\nproxy_read_timeout 600s;\nif ($a = 1) {\nreturn 401;\n};\nadd_header X-A b;');
  assert.deepEqual(r.items, [
    { name: '#', value: 'auth' },
    { name: 'proxy_read_timeout', value: '600s' },
    { name: 'if', value: '($a = 1) {\n    return 401;\n}' },
    { name: 'add_header', value: 'X-A b' },
  ]);
});

test('巢狀區塊到最外層的 } 才結束', () => {
  const r = parseBatchParams('location /a {\nif ($x) {\nreturn 403;\n}\n}');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].name, 'location');
  assert.equal(r.items[0].value, '/a {\n    if ($x) {\n        return 403;\n    }\n}');
});

test('引號、${var}、# 註解裡的大括號不計入', () => {
  const r = parseBatchParams('set $x "a{b";\nreturn 200 "${host}{";\nadd_header X y; # {');
  assert.equal(r.unbalanced, false);
  assert.deepEqual(r.items.map(i => i.name), ['set', 'return', 'add_header']);
});

test('同一行開又關的區塊視為一般行', () => {
  const r = parseBatchParams('if ($a) { return 403; }');
  assert.deepEqual(r.items, [{ name: 'if', value: '($a) { return 403; }' }]);
});

test('大括號不成對時逐行處理並標記 unbalanced', () => {
  const open = parseBatchParams('if ($a) {\nreturn 401;');
  assert.equal(open.unbalanced, true);
  assert.deepEqual(open.items, [{ name: 'if', value: '($a) {' }, { name: 'return', value: '401' }]);
  const close = parseBatchParams('return 401;\n}');
  assert.equal(close.unbalanced, true);
  assert.equal(close.items.length, 2);
});

test('空字串與 CRLF', () => {
  assert.deepEqual(parseBatchParams('').items, []);
  assert.deepEqual(parseBatchParams(null).items, []);
  const r = parseBatchParams('if ($a) {\r\nreturn 401;\r\n}\r\n');
  assert.equal(r.items[0].value, '($a) {\n    return 401;\n}');
});

// E-542：nginx 在詞首遇到 # 就是註解（行首、空白後，或緊接 ; { } 之後）；夾在詞中間的 # 是一般字元
test('分號後緊接的 # 註解裡的大括號不計入（E-542）', () => {
  const r = parseBatchParams('add_header X y;#{\nproxy_read_timeout 600s;');
  assert.equal(r.unbalanced, false);
  assert.deepEqual(r.items.map(i => i.name), ['add_header', 'proxy_read_timeout']);
});

test('{ 或 } 後緊接的 # 註解不影響區塊合併（E-542）', () => {
  const r = parseBatchParams('if ($a) {#}\nreturn 401;\n}#{');
  assert.equal(r.unbalanced, false);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].name, 'if');
});

test('夾在詞中間的 # 是一般字元（E-542）', () => {
  const r = parseBatchParams('return 200 a#b;\nif ($a) {\nset $x a#{;\n}');
  // a#{ 的 # 在詞中間，{ 照樣計入：區塊不成對
  assert.equal(r.unbalanced, true);
  assert.deepEqual(parseBatchParams('return 200 a#b;').items, [{ name: 'return', value: '200 a#b' }]);
  // ${host} 後面的 # 也在詞中間
  assert.equal(parseBatchParams('if ($a) {\nreturn 200 ${host}#{;\n}').unbalanced, true);
});
