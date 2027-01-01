// E-996：設定類頁與共用元件只能用設計稿 v3.3 的色值；新舊色值混用時列出檔名與行號。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '../..');
const PAGES = 'frontend/src/pages';
const SHARED = 'frontend/src/shared/components';
const FILES = [
  ...['GuideModal', 'HttpPage', 'MapSection', 'ParamPanelModal'].map(name => `${PAGES}/http/${name}.vue`),
  ...['ServerRowsEditor', 'UpstreamFormModal', 'UpstreamPage'].map(name => `${PAGES}/upstream/${name}.vue`),
  ...['TemplateFormModal', 'TemplatePage', 'TemplateViewModal'].map(name => `${PAGES}/template/${name}.vue`),
  `${PAGES}/siteResource/WwwFormModal.vue`,
  `${PAGES}/stream/GuideModal.vue`,
  `${PAGES}/server/LocationRowsEditor.vue`,
  ...['AiSettingCard', 'BrandLogoCard', 'SmtpSettingCard'].map(name => `${PAGES}/admin/${name}.vue`),
  ...['BlockEditorModal', 'CodePane', 'CommandOutput', 'DiffModal', 'MailSettingModal', 'NginxResultView', 'PreviewModal', 'TemplatePicker']
    .map(name => `${SHARED}/${name}.vue`),
];

// 稿 §2 的灰 Tag 三值（#fafafa、#d9d9d9、rgba(0,0,0,.88)）只在主題的 Tag 元件層用，這裡不放行，
// 否則同值的舊邊框與舊底色會被當成新色。
const ALLOWED = new Set([
  // §2 品牌、強調與中性
  '#141413', '#35342f', '#000000', '#ad5233', '#9c4a2c', '#c6613f', '#d97757', '#faf9f5', '#ffffff',
  '#f0eee6', '#f5f3ec', '#f7f5ee', '#52514e', '#6e6c66', '#898781', '#e3dfd5', '#edeae1',
  'rgba(198,97,63,0.28)', 'rgba(20,20,19,0.92)',
  // §2 語意與 tint
  '#788c5d', '#5d7044', '#6a9bcc', '#3e6690', '#d9a441', '#8a6516', '#c73e3e', '#a83a3a', '#b23434',
  '#eff1e9', '#cbd2b8', '#faf3e3', '#e8cf9a', '#fbedec', '#ebc3c0', '#edf2f8', '#c3d4e7',
  '#f7ecf0', '#e5c9d4', '#8e4660',
  // §6 維持不變的深色區域、差異四色與地圖
  '#272822', '#303030', '#444444', '#ffdd88', '#ee9999', '#99ee99', '#dddddd', '#d8d2c4', '#bfb9aa',
]);

const CSS_NAMES = new Set((
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood '
  + 'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray '
  + 'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen '
  + 'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue '
  + 'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew '
  + 'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan '
  + 'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray '
  + 'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue '
  + 'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred '
  + 'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid '
  + 'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple '
  + 'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue '
  + 'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white '
  + 'whitesmoke yellow yellowgreen'
).split(' '));

/** 註解換成等長空白，行號不變 */
const blank = text => text.replace(/[^\n]/g, ' ');
const stripComments = source => source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, blank);

/** #abc → #aabbcc；rgb(a) 去空白、.5 → 0.5 */
function normalize(value) {
  const text = value.toLowerCase().replace(/\s+/g, '');
  if (/^#[0-9a-f]{3,4}$/.test(text)) return '#' + [...text.slice(1)].map(c => c + c).join('');
  return text.replace(/(^|[(,])\.(\d)/g, '$10.$2');
}

/** 找出來源裡所有色值：{ value, index } */
function colorsIn(source) {
  const text = stripComments(source);
  const found = [];
  for (const match of text.matchAll(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\([^)]*\)/gi)) {
    if (match[0].startsWith('#') && ![4, 5, 7, 9].includes(match[0].length)) continue;
    found.push({ value: match[0], index: match.index });
  }
  const names = (part, offset) => {
    for (const match of part.matchAll(/(?<![\w-])[a-z]+(?![\w-])/gi)) {
      if (CSS_NAMES.has(match[0].toLowerCase())) found.push({ value: match[0], index: offset + match.index });
    }
  };
  // 樣式宣告的值：<style> 區塊與模板的 style 屬性
  const declarations = (css, offset) => {
    for (const match of css.matchAll(/(?<=[\s;{"]|^)[\w-]+\s*:\s*([^;{}]+)(?=[;}]|$)/g)) {
      names(match[1], offset + match.index + match[0].length - match[1].length);
    }
  };
  for (const match of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    declarations(match[1], match.index + match[0].indexOf('>') + 1);
  }
  for (const match of text.matchAll(/(?<![\w-]):?style="([^"]*)"/g)) {
    declarations(match[1], match.index + match[0].indexOf('"') + 1);
  }
  // 模板的顏色屬性；Tag 的 color 色名由共用主題附帶的 CSS 對映（E-998），不算
  for (const tag of text.matchAll(/<([A-Za-z][\w-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*\/?>/g)) {
    const attrs = tag.index + 1 + tag[1].length;
    for (const attr of tag[2].matchAll(/(?<=\s)([\w:@-]*(?:color|fill|stroke|background))="([^"]*)"/gi)) {
      if (tag[1] === 'Tag' && attr[1] === 'color') continue;
      names(attr[2], attrs + attr.index + attr[0].indexOf('"') + 1);
    }
  }
  return found;
}

const lineOf = (source, index) => source.slice(0, index).split('\n').length;

function violations(file, source) {
  return colorsIn(source)
    .filter(({ value }) => !ALLOWED.has(normalize(value)))
    .map(({ value, index }) => `${file}:${lineOf(source, index)} ${value}`);
}

test('scanner finds colours in styles, inline styles and attributes', () => {
  const source = [
    '<template>',
    '  <Tag color="red">x</Tag>',
    '  <p style="color: #cf1322">x</p>',
    '  <p style="margin: 0; color: red">x</p>',
    '  <Icon two-tone-color="blue" />',
    '</template>',
    '<style scoped>',
    '/* #1e9fff */',
    '.red { color: #141413; border: 1px solid #FFF; }',
    '.a { color: white; background: rgba(0, 0, 0, .45); }',
    '.b:focus { color: transparent; box-shadow: 0 0 0 2px rgba(198, 97, 63, .28); }',
    '</style>',
  ].join('\n');
  assert.deepEqual(violations('x.vue', source).sort(), [
    'x.vue:10 rgba(0, 0, 0, .45)', 'x.vue:10 white', 'x.vue:3 #cf1322', 'x.vue:4 red', 'x.vue:5 blue',
  ]);
});

test('config pages and shared components only use palette colours', () => {
  assert.equal(FILES.length, 24);
  const bad = FILES.flatMap(file => violations(file, fs.readFileSync(path.join(repoRoot, file), 'utf8')));
  assert.deepEqual(bad, [], `名單外的色值 ${bad.length} 筆：\n${bad.join('\n')}`);
});
