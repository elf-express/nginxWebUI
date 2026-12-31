// E-994：外框與頁面範本只能用設計稿 v3.3 §2「Claude 色系」欄的色值。
// 為什麼掃原始碼：E2E 只量得到畫得出來的狀態，寫死在少見狀態（hover、失敗畫面）的舊色抓不到。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const VIEWS = 'src/main/resources/WEB-INF/view/adminPage';
const FILES = [
  'frontend/src/shell/ShellMenu.vue',
  'frontend/src/shell/ShellHeader.vue',
  'frontend/src/shell/shell.css',
  `${VIEWS}/common.html`,
  `${VIEWS}/shell.html`,
  'src/main/resources/static/css/adminPage/page-shell.css',
  'src/main/resources/static/js/specsnap-launcher.js',
];

/** 稿 §2 的新值 */
const PALETTE = `
  #141413 #35342f #000000 #ad5233 #9c4a2c #c6613f #d97757 #faf9f5 #ffffff #f0eee6 #f5f3ec #f7f5ee
  #52514e #6e6c66 #898781 #e3dfd5 #edeae1 #788c5d #5d7044 #6a9bcc #3e6690 #d9a441 #8a6516
  #c73e3e #a83a3a #b23434 #eff1e9 #cbd2b8 #faf3e3 #e8cf9a #fbedec #ebc3c0 #edf2f8 #c3d4e7
  #f7ecf0 #e5c9d4 #8e4660 #fafafa #d9d9d9
  rgba(198,97,63,.28) rgba(20,20,19,.92) rgba(0,0,0,.88)
`.trim().split(/\s+/);
/** 例外：透明、沿用字色、tap highlight、浮動鈕陰影、白底 */
const EXCEPTIONS = ['transparent', 'currentcolor', 'rgba(0,0,0,0)', 'rgba(0,0,0,.3)', '#fff'];
const ALLOWED = new Set([...PALETTE, ...EXCEPTIONS]);

const LITERAL = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![0-9a-z_-])|(?:rgba?|hsla?)\([^)]*\)/gi;
/** 色名只在顏色屬性的值裡找，免得把一般文字當成色值 */
const DECLARATION = /(?:color|background|border|outline|shadow|fill|stroke)[a-z-]*["']?\s*[:=,]\s*([^;{}\n]+)/gi;
const NAMED = /(?<![\w.$#-])(?:transparent|currentcolor|white|black|gray|grey|silver|red|green|blue|yellow|orange|purple|pink|brown|navy|teal|aqua|cyan|lime|maroon|olive|fuchsia|magenta|gold|beige|ivory|coral|salmon|crimson|indigo|violet|tomato|whitesmoke|lightgr[ae]y|darkgr[ae]y|dimgr[ae]y|lightblue|darkblue|steelblue|skyblue|royalblue|dodgerblue)(?![\w(-])/gi;

const normalize = (value) => value.toLowerCase().replace(/\s+/g, '').replace(/([(,])0\./g, '$1.');

function colorsOf(line) {
  const named = [...line.matchAll(DECLARATION)].flatMap((m) => m[1].match(NAMED) ?? []);
  return [...(line.match(LITERAL) ?? []), ...named];
}

test('the scanner finds hex, rgb and named colours', () => {
  assert.deepEqual(colorsOf('a { color: #1677FF; border: 1px solid red; }'), ['#1677FF', 'red']);
  assert.deepEqual(colorsOf("background: 'rgba(0, 0, 0, 0.3)', color: '#fff'"), ['rgba(0, 0, 0, 0.3)', '#fff']);
  assert.deepEqual(colorsOf('#adminShellApp { margin: 0 }'), []);
});

test('shell and page templates only use palette colours', () => {
  const offending = FILES.flatMap((file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
    .split('\n')
    .flatMap((line, index) => colorsOf(line)
      .filter((color) => !ALLOWED.has(normalize(color)))
      .map((color) => `${file}:${index + 1} ${color}`)));
  assert.deepEqual(offending, []);
});
