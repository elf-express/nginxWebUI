import { expect, it } from 'vitest'
import { parseBatchParams } from './batchParams'

const inputs = {
  bearer: 'if ($http_authorization !~ "^Bearer (xxx|yyy)$") {\n    return 401;\n}',
  directives: 'proxy_set_header X-Real-IP $remote_addr;\n\nclient_max_body_size 100m\nproxy_buffering',
  mixed: '# auth\nproxy_read_timeout 600s;\nif ($a = 1) {\nreturn 401;\n};\nadd_header X-A b;',
  nested: 'location /a {\nif ($x) {\nreturn 403;\n}\n}',
  quotes: 'set $x "a{b";\nreturn 200 "${host}{";\nadd_header X y; # {',
  inline: 'if ($a) { return 403; }',
  open: 'if ($a) {\nreturn 401;',
  close: 'return 401;\n}',
  empty: '',
  nothing: null,
  crlf: 'if ($a) {\r\nreturn 401;\r\n}\r\n',
  semicolon: 'add_header X y;#{\nproxy_read_timeout 600s;',
  braces: 'if ($a) {#}\nreturn 401;\n}#{',
  hash: 'return 200 a#b;\nif ($a) {\nset $x a#{;\n}',
  word: 'return 200 a#b;',
  variable: 'if ($a) {\nreturn 200 ${host}#{;\n}',
}

// 舊解析器對每個輸入的結果
const legacyResults = {
  bearer: {
    items: [
      { name: 'if', value: '($http_authorization !~ "^Bearer (xxx|yyy)$") {\n    return 401;\n}' },
    ],
    unbalanced: false,
  },
  directives: {
    items: [
      { name: 'proxy_set_header', value: 'X-Real-IP $remote_addr' },
      { name: 'client_max_body_size', value: '100m' },
      { name: 'proxy_buffering', value: '' },
    ],
    unbalanced: false,
  },
  mixed: {
    items: [
      { name: '#', value: 'auth' },
      { name: 'proxy_read_timeout', value: '600s' },
      { name: 'if', value: '($a = 1) {\n    return 401;\n}' },
      { name: 'add_header', value: 'X-A b' },
    ],
    unbalanced: false,
  },
  nested: {
    items: [
      { name: 'location', value: '/a {\n    if ($x) {\n        return 403;\n    }\n}' },
    ],
    unbalanced: false,
  },
  quotes: {
    items: [
      { name: 'set', value: '$x "a{b"' },
      { name: 'return', value: '200 "${host}{"' },
      { name: 'add_header', value: 'X y; # {' },
    ],
    unbalanced: false,
  },
  inline: {
    items: [
      { name: 'if', value: '($a) { return 403; }' },
    ],
    unbalanced: false,
  },
  open: {
    items: [
      { name: 'if', value: '($a) {' },
      { name: 'return', value: '401' },
    ],
    unbalanced: true,
  },
  close: {
    items: [
      { name: 'return', value: '401' },
      { name: '}', value: '' },
    ],
    unbalanced: true,
  },
  empty: { items: [], unbalanced: false },
  nothing: { items: [], unbalanced: false },
  crlf: {
    items: [
      { name: 'if', value: '($a) {\n    return 401;\n}' },
    ],
    unbalanced: false,
  },
  semicolon: {
    items: [
      { name: 'add_header', value: 'X y;#{' },
      { name: 'proxy_read_timeout', value: '600s' },
    ],
    unbalanced: false,
  },
  braces: {
    items: [
      { name: 'if', value: '($a) {#}\n    return 401;\n}#{' },
    ],
    unbalanced: false,
  },
  hash: {
    items: [
      { name: 'return', value: '200 a#b' },
      { name: 'if', value: '($a) {' },
      { name: 'set', value: '$x a#{' },
      { name: '}', value: '' },
    ],
    unbalanced: true,
  },
  word: {
    items: [
      { name: 'return', value: '200 a#b' },
    ],
    unbalanced: false,
  },
  variable: {
    items: [
      { name: 'if', value: '($a) {' },
      { name: 'return', value: '200 ${host}#{' },
      { name: '}', value: '' },
    ],
    unbalanced: true,
  },
}

it('if 區塊合併成一筆，值含整段區塊', () => {
  const r = parseBatchParams(inputs.bearer)
  expect(r.unbalanced).toEqual(false)
  expect(r.items).toEqual([
    { name: 'if', value: '($http_authorization !~ "^Bearer (xxx|yyy)$") {\n    return 401;\n}' },
  ])
})

it('一般行沿用舊規則：去行尾分號、第一個空格切名稱與值', () => {
  const r = parseBatchParams(inputs.directives)
  expect(r.items).toEqual([
    { name: 'proxy_set_header', value: 'X-Real-IP $remote_addr' },
    { name: 'client_max_body_size', value: '100m' },
    { name: 'proxy_buffering', value: '' },
  ])
})

it('區塊前後的一般行與註解各自成筆', () => {
  const r = parseBatchParams(inputs.mixed)
  expect(r.items).toEqual([
    { name: '#', value: 'auth' },
    { name: 'proxy_read_timeout', value: '600s' },
    { name: 'if', value: '($a = 1) {\n    return 401;\n}' },
    { name: 'add_header', value: 'X-A b' },
  ])
})

it('巢狀區塊到最外層的 } 才結束', () => {
  const r = parseBatchParams(inputs.nested)
  expect(r.items.length).toEqual(1)
  expect(r.items[0].name).toEqual('location')
  expect(r.items[0].value).toEqual('/a {\n    if ($x) {\n        return 403;\n    }\n}')
})

it('引號、${var}、# 註解裡的大括號不計入', () => {
  const r = parseBatchParams(inputs.quotes)
  expect(r.unbalanced).toEqual(false)
  expect(r.items.map(i => i.name)).toEqual(['set', 'return', 'add_header'])
})

it('同一行開又關的區塊視為一般行', () => {
  const r = parseBatchParams(inputs.inline)
  expect(r.items).toEqual([{ name: 'if', value: '($a) { return 403; }' }])
})

it('大括號不成對時逐行處理並標記 unbalanced', () => {
  const open = parseBatchParams(inputs.open)
  expect(open.unbalanced).toEqual(true)
  expect(open.items).toEqual([{ name: 'if', value: '($a) {' }, { name: 'return', value: '401' }])
  const close = parseBatchParams(inputs.close)
  expect(close.unbalanced).toEqual(true)
  expect(close.items.length).toEqual(2)
})

it('空字串與 CRLF', () => {
  expect(parseBatchParams(inputs.empty).items).toEqual([])
  expect(parseBatchParams(inputs.nothing).items).toEqual([])
  const r = parseBatchParams(inputs.crlf)
  expect(r.items[0].value).toEqual('($a) {\n    return 401;\n}')
})

// E-542：nginx 在詞首遇到 # 就是註解（行首、空白後，或緊接 ; { } 之後）；夾在詞中間的 # 是一般字元
it('分號後緊接的 # 註解裡的大括號不計入（E-542）', () => {
  const r = parseBatchParams(inputs.semicolon)
  expect(r.unbalanced).toEqual(false)
  expect(r.items.map(i => i.name)).toEqual(['add_header', 'proxy_read_timeout'])
})

it('{ 或 } 後緊接的 # 註解不影響區塊合併（E-542）', () => {
  const r = parseBatchParams(inputs.braces)
  expect(r.unbalanced).toEqual(false)
  expect(r.items.length).toEqual(1)
  expect(r.items[0].name).toEqual('if')
})

it('夾在詞中間的 # 是一般字元（E-542）', () => {
  const r = parseBatchParams(inputs.hash)
  // a#{ 的 # 在詞中間，{ 照樣計入：區塊不成對
  expect(r.unbalanced).toEqual(true)
  expect(parseBatchParams(inputs.word).items).toEqual([{ name: 'return', value: '200 a#b' }])
  // ${host} 後面的 # 也在詞中間
  expect(parseBatchParams(inputs.variable).unbalanced).toEqual(true)
})

it('matches stored results on every case', () => {
  expect(Object.keys(legacyResults)).toEqual(Object.keys(inputs))
  for (const [name, input] of Object.entries(inputs)) {
    expect(parseBatchParams(input), name).toEqual(legacyResults[name as keyof typeof inputs])
  }
})
