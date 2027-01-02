'use strict';

/**
 * E-995：日誌、登入表單、啟用配置、監控、遠端、CrowdSec 防護與防護憑證頁的寫死色值，
 * 只能是設計稿 v3.3（§2、§6）的值或下面列的例外。掃整個檔，所以 `:deep()`、`:global()`、
 * 模板的 style／color 屬性與註解都算。
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PAGES = path.join(__dirname, '..', '..', 'frontend', 'src', 'pages');

const FILES = [
  'logTail/LogTable.vue',
  'log/LogPage.vue',
  'login/LoginForm.vue', 'login/InitAdminForm.vue',
  'conf/ConnectivityModal.vue', 'conf/DiagCards.vue', 'conf/GeneratedPanel.vue', 'conf/NginxStatusMark.vue', 'conf/PathFields.vue',
  'monitor/MonitorPage.vue', 'monitor/InitGuideModal.vue',
  'remote/HaConfirmModal.vue', 'remote/HaEnableModal.vue', 'remote/HaRequestModal.vue', 'remote/HaStatusPanel.vue',
  'crowdsecGuard/BlockedIps.vue', 'crowdsecGuard/IpLookupTab.vue', 'crowdsecGuard/WafAutoBanPanel.vue', 'crowdsecGuard/WafEventsTab.vue',
  'crowdsecGuard/WafRulesTab.vue', 'crowdsecGuard/WafTargetDialog.vue', 'crowdsecGuard/WafWebhookDialog.vue',
  'protectionCert/components/AsnCatalog.vue', 'protectionCert/components/AsnLegacyRules.vue', 'protectionCert/components/BatchImportModal.vue',
  'protectionCert/components/CertFormModal.vue', 'protectionCert/components/DenyAllowModal.vue', 'protectionCert/components/IpTagEditor.vue',
  'protectionCert/tabs/AsnTab.vue', 'protectionCert/tabs/CertTab.vue', 'protectionCert/tabs/DenyAllowTab.vue', 'protectionCert/tabs/GeoTab.vue',
  'protectionCert/tabs/GeoipTab.vue',
];

/**
 * 稿 §2 與 §6 的「Claude 色系」欄。§2 的預設灰 Tag 三值（#fafafa、#d9d9d9、rgba(0,0,0,.88)）不列：
 * 它們只在主題的 Tag 元件層使用，在這些頁面裡正好是要被換掉的舊色，列進來就抓不到漏改。
 */
const PALETTE = [
  // 品牌與強調
  '#141413', '#35342F', '#000000', '#AD5233', '#9C4A2C', '#C6613F', '#D97757', 'rgba(198,97,63,.28)',
  // 中性
  '#FAF9F5', '#FFFFFF', '#F0EEE6', '#F5F3EC', '#F7F5EE', '#52514E', '#6E6C66', '#898781', '#E3DFD5', '#EDEAE1', 'rgba(20,20,19,.92)',
  // 語意
  '#788C5D', '#6A9BCC', '#D9A441', '#C73E3E', '#B23434',
  // tint：底、框、字
  '#EFF1E9', '#CBD2B8', '#5D7044', '#FAF3E3', '#E8CF9A', '#8A6516', '#FBEDEC', '#EBC3C0', '#A83A3A',
  '#EDF2F8', '#C3D4E7', '#3E6690', '#F7ECF0', '#E5C9D4', '#8E4660',
  // §6 維持不變的區域
  '#272822', '#303030', '#FD8', '#E99', '#9E9', '#DDD', '#A8DEDB', '#075456', '#18807F', '#D8D2C4', '#BFB9AA',
];
const EXCEPTIONS = ['transparent', 'currentColor', 'inherit', '#fff', '#444'];

/** 有效 IP 標籤底（稿 §0 二-5）。不進名單：它只准當這一條白字規則的背景，用在別處（例如 info 的字）仍要列出 */
const VALID_IP_TAG = { file: 'protectionCert/components/IpTagEditor.vue', selector: '.ip-tag-valid', background: '#4A77A3' };

/** antd 的 Tag 色名：只在 `<Tag color>`（含腳本裡給它用的對照表）允許，顏色由共用主題的 CSS 對映 */
const TAG_COLORS = ['pink', 'red', 'yellow', 'orange', 'cyan', 'green', 'blue', 'purple', 'geekblue', 'magenta', 'volcano', 'gold', 'lime'];

const CSS_COLORS = `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey
darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey
darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite
gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon
lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue
lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid
mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin
navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff
peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver
skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow
yellowgreen`.split(/\s+/);

const LITERAL = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgb|hsl)a?\([^)]*\)/gi;
const NAME = new RegExp(`(?<![\\w-])(?:${CSS_COLORS.join('|')})(?![\\w-])`, 'gi');

/** 同一個顏色的不同寫法（大小寫、三碼、空白、.5 與 0.5）視為相同 */
function normalize(color) {
  const value = color.toLowerCase().replace(/\s+/g, '').replace(/([(,])\./g, '$10.');
  return /^#[0-9a-f]{3,4}$/.test(value) ? '#' + [...value.slice(1)].map((c) => c + c).join('') : value;
}

const ALLOWED = new Set([...PALETTE, ...EXCEPTIONS].map(normalize));

/** 把符合 pattern 的片段換成等長空白（保留換行，行號不變） */
const blank = (text) => text.replace(/[^\n]/g, ' ');

/** 腳本區塊：標籤不分大小寫、結尾標籤可以有空白；`<script-note>`、`<scripted>` 這類標籤不算 */
const SCRIPT = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script(?:\s[^>]*)?>/gi;

/** 有效 IP 標籤底在 source 裡可以留的位置；同一條規則的字不是白色就不算 */
function validIpTagBackgrounds(source, file) {
  const allowed = new Set();
  if (file !== VALID_IP_TAG.file) return allowed;
  for (const style of source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    const base = style.index + style[0].indexOf('>') + 1;
    const css = style[1].replace(/\/\*[\s\S]*?\*\//g, blank);
    for (const rule of css.matchAll(/([^{};]*)\{([^{}]*)\}/g)) {
      if (rule[1].trim() !== VALID_IP_TAG.selector) continue;
      const body = base + rule.index + rule[1].length + 1;
      const decls = [...rule[2].matchAll(/([\w-]+)\s*:\s*([^;]+)/g)]
        .map((decl) => ({ prop: decl[1], value: normalize(decl[2]), index: body + decl.index + decl[0].length - decl[2].length }));
      const text = decls.filter(({ prop }) => prop === 'color');
      if (!text.length || text.some(({ value }) => value !== normalize('#fff'))) continue;
      for (const { prop, value, index } of decls) {
        if (prop === 'background' && value === normalize(VALID_IP_TAG.background)) allowed.add(index);
      }
    }
  }
  return allowed;
}

/** 抽出不在名單的色值，回傳 [{ line, color }]；file 是相對 PAGES 的路徑 */
function strayColors(source, file) {
  const found = [];
  const validIpTag = validIpTagBackgrounds(source, file);
  const collect = (pattern, text, base) => {
    for (const match of text.matchAll(pattern)) {
      const index = base + match.index;
      if (!ALLOWED.has(normalize(match[0])) && !validIpTag.has(index)) found.push({ index, color: match[0] });
    }
  };
  collect(LITERAL, source, 0);

  // 色名在一般文字裡會誤中（white-space、class 名稱），只看會變成顏色的地方
  const named = (text, base) => collect(NAME, text, base);
  // CSS 宣告的值
  for (const style of source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    const base = style.index + style[0].indexOf('>') + 1;
    const css = style[1].replace(/\/\*[\s\S]*?\*\//g, blank);
    for (const decl of css.matchAll(/(?<=[{;]\s*[\w-]+\s*:)[^;{}]+(?=[;}])/g)) named(decl[0], base + decl.index);
  }
  const markup = source.replace(SCRIPT, blank).replace(/<style[^>]*>[\s\S]*?<\/style>/g, blank);
  for (const tag of markup.matchAll(/<([\w-]+)((?:\s+[^\s=>"]+(?:="[^"]*")?)*)\s*\/?>/g)) {
    const base = tag.index + 1 + tag[1].length;
    for (const attr of tag[2].matchAll(/([^\s=]+)="([^"]*)"/g)) {
      const at = base + attr.index + attr[1].length + 2;
      const isStyle = /^(?::|v-bind:)?style$/.test(attr[1]);
      const isColor = /color$/i.test(attr[1]);
      if (isStyle || (isColor && tag[1] !== 'Tag')) named(attr[2], at);
      else if (isColor) {
        for (const match of attr[2].matchAll(NAME)) {
          if (!TAG_COLORS.includes(match[0].toLowerCase())) found.push({ index: at + match.index, color: match[0] });
        }
      }
    }
  }
  // 腳本裡整個字串就是色名；只有給 `<Tag :color>` 用的 antd 色名可以留
  const bindsTagColor = /<Tag\b[^>]*\s(?::|v-bind:)color=/.test(markup);
  for (const script of source.matchAll(SCRIPT)) {
    const base = script.index + script[0].indexOf('>') + 1;
    for (const literal of script[1].matchAll(/(['"`])([a-z]+)\1/gi)) {
      const name = literal[2].toLowerCase();
      if (!CSS_COLORS.includes(name) && !TAG_COLORS.includes(name)) continue;
      if (!(bindsTagColor && TAG_COLORS.includes(name))) found.push({ index: base + literal.index + 1, color: literal[2] });
    }
  }
  return found.sort((a, b) => a.index - b.index)
    .map(({ index, color }) => ({ line: source.slice(0, index).split('\n').length, color }));
}

test('the scanner finds colours in styles, attributes and scripts', () => {
  const sample = [
    '<script setup lang="ts">',
    "const tone = 'red'",
    '</script>',
    '<template>',
    '  <p style="color: gray" title="a red fox">white</p>',
    '  <Tag color="blue">x</Tag><Tag color="tomato">x</Tag><Icon color="blue" />',
    "  <Editor :border-color=\"edit ? '#FF5722' : '#444'\" />",
    '</template>',
    '<style scoped>',
    '/* was #666 */',
    '.nginx-state-red { color: green; white-space: nowrap; background: #FFF; }',
    ':deep(.a) { color: RGBA(0, 0, 0, .45); border: 1px solid #e3dfd5; outline-color: rgba(198, 97, 63, 0.28); }',
    '</style>',
  ].join('\n');
  assert.deepStrictEqual(strayColors(sample).map(({ line, color }) => `${line} ${color}`), [
    '2 red', '5 gray', '6 tomato', '6 blue', '7 #FF5722', '10 #666', '11 green', '12 RGBA(0, 0, 0, .45)',
  ]);
});

test('the scanner reads script blocks whatever the tag case and end tag spacing', () => {
  const tags = [
    ['<script setup lang="ts">', '</script>'],
    ['<SCRIPT setup>', '</SCRIPT>'],
    ['<sCrIpT>', '</ScRiPt>'],
    ['<script\tsetup>', '</script >'],
    ['<script>', '</script\t\n>'],
  ];
  const scan = (code) => tags.map(([open, close]) => [open, strayColors([open, code, close].join('\n')).map(({ line, color }) => `${line} ${color}`)]);
  const expected = (colors) => tags.map(([open]) => [open, colors]);

  assert.deepStrictEqual(scan("const tone = 'red'"), expected(['2 red']));
  // 腳本字串裡的標籤不是模板，不看它的 style
  assert.deepStrictEqual(scan(`const cell = '<p style="color: red">x</p>'`), expected([]));
});

test('the scanner does not take tags that only start with "script" for script blocks', () => {
  const scan = (...lines) => strayColors(lines.join('\n')).map(({ line, color }) => `${line} ${color}`);
  const script = ['<script setup>', "const label = 'x'", '</script>'];

  assert.deepStrictEqual({
    'hyphenated tag keeps its style': scan('<script-note style="color: red">x</script-note>', ...script),
    'longer tag text is not code': scan("<scripted>'red'</scripted>", ...script),
    'longer end tag does not close the block': scan('<script setup>', "const html = '</scripted>'", "const tone = 'red'", '</script>'),
  }, {
    'hyphenated tag keeps its style': ['1 red'],
    'longer tag text is not code': [],
    'longer end tag does not close the block': ['3 red'],
  });
});

test('the valid IP tag blue is only allowed as the background of its white-text rule', () => {
  const { file } = VALID_IP_TAG;
  const css = (rule) => `<style scoped>\n${rule}\n</style>`;
  const scan = (source, where) => strayColors(source, where).map(({ line, color }) => `${line} ${color}`);

  assert.deepStrictEqual(scan(css('.ip-tag-valid { color: #fff; background: #4A77A3; }'), file), []);

  const rejected = {
    'another file': ['protectionCert/tabs/GeoipTab.vue', css('.ip-tag-valid { color: #fff; background: #4A77A3; }')],
    'text in the tag editor': [file, css('.ip-tag-stats { color: #4A77A3; }')],
    'border of the valid tag': [file, css('.ip-tag-valid { color: #fff; border-color: #4A77A3; }')],
    'valid tag with dark text': [file, css('.ip-tag-valid { color: #141413; background: #4A77A3; }')],
    'valid tag without its own text colour': [file, css('.ip-tag-valid { background: #4A77A3; }')],
    'another selector': [file, css('.ip-tag-invalid { color: #fff; background: #4A77A3; }')],
    'info badge text': ['login/LoginForm.vue', css('.badge { color: #4A77A3; background: #EDF2F8; }')],
    'inline style': [file, '<template>\n<b style="color: #fff; background: #4A77A3">x</b>\n</template>'],
  };
  for (const [name, [where, source]] of Object.entries(rejected)) {
    assert.deepStrictEqual(scan(source, where), ['2 #4A77A3'], name);
  }
});

test('log and protection pages only use palette colours', () => {
  assert.strictEqual(FILES.length, 33);
  const stray = FILES.flatMap((file) => strayColors(fs.readFileSync(path.join(PAGES, file), 'utf8'), file)
    .map(({ line, color }) => `${file}:${line} ${color}`));
  assert.deepStrictEqual(stray, [], `${stray.length} 筆不在名單的色值`);
});
