// E-827：舊版後台的模板與靜態檔已移除。這裡只看檔案在不在；伺服器回 404 由 tests/e2e/118 驗。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '../..');
const resources = path.join(repoRoot, 'src/main/resources');
const viewRoot = path.join(resources, 'WEB-INF/view');
const staticRoot = path.join(resources, 'static');

const VUE_PAGES = [
  'admin', 'basic', 'conf', 'export', 'http', 'log', 'monitor', 'operatelog',
  'protectionCert', 'remote', 'server', 'siteResource', 'sso', 'stream', 'template', 'upstream',
];
const KEPT_TEMPLATES = [
  'common.html', 'shell.html', 'spa_mount.html', 'index.html',
  ...VUE_PAGES.map(name => `${name}/spa.html`),
  'log/tailSpa.html', 'login/spa.html', 'login/noServerSpa.html', 'crowdsecGuard/index.html',
];
const REMOVED_STATIC = [
  'js/adminPage', 'lib/ztree', 'lib/auto-line-number', 'lib/echarts', 'lib/vue', 'lib/base64',
  'lib/layui/layui.js', 'lib/layui/exts',
];
// 只有舊監控頁在用的 Vue 入口；儀表板本身由監控頁以分塊載入
const REMOVED_ENTRY = 'frontend/src/pages/dashboard/main.ts';
const MESSAGE_FILES = ['messages.properties', 'messages_en_US.properties', 'messages_zh_TW.properties'];

// 測試跑出來的資料與套件不是原始碼
const SKIPPED_DIRS = new Set(['node_modules', 'test-data', 'test-results', 'playwright-report', 'screenshots']);

/** 資料夾底下所有檔案的絕對路徑 */
function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : filesUnder(full);
    return entry.isFile() ? [full] : [];
  });
}

const relative = (from, file) => path.relative(from, file).split(path.sep).join('/');

test('filesUnder skips dot entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e887-'));
  try {
    for (const name of ['a.txt', '.DS_Store', '.hidden/b.txt', 'sub/c.txt', 'sub/.DS_Store']) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), '');
    }

    const actual = filesUnder(dir).map(file => relative(dir, file)).sort();

    assert.deepEqual(actual, ['a.txt', 'sub/c.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function messageKeys(file) {
  const lines = fs.readFileSync(path.join(resources, file), 'latin1').split(/\r?\n/);
  const keys = lines.map(line => /^\s*([^#!\s=:][^\s=:]*)\s*[=:]/.exec(line)?.[1]).filter(Boolean);
  return [...new Set(keys)].sort();
}

test('template folder holds only Vue shells', () => {
  assert.equal(KEPT_TEMPLATES.length, 24);

  const adminPage = path.join(viewRoot, 'adminPage');
  const actual = filesUnder(adminPage).map(file => relative(adminPage, file)).sort();

  assert.deepEqual(actual, [...KEPT_TEMPLATES].sort());
});

test('every include target exists', () => {
  const includes = filesUnder(viewRoot).flatMap((file) => {
    const tags = fs.readFileSync(file, 'utf8').match(/<#include\b[^>]*>/g) || [];
    return tags.map(tag => ({ from: relative(viewRoot, file), tag, target: /["']([^"']+)["']/.exec(tag)?.[1] }));
  });
  assert.notEqual(includes.length, 0);

  // 以 / 開頭的從 view 根目錄算，其餘從引入它的檔案算
  const missing = includes.filter(({ from, target }) => !target || !fs.existsSync(
    target.startsWith('/') ? path.join(viewRoot, target) : path.join(viewRoot, path.dirname(from), target)));

  assert.deepEqual(missing, []);
});

test('legacy static files are gone', () => {
  const removed = [...REMOVED_STATIC.map(name => path.join(staticRoot, name)), path.join(repoRoot, REMOVED_ENTRY)];
  const left = removed.filter(file => fs.existsSync(file)).map(file => relative(repoRoot, file));

  assert.deepEqual(left, []);
});

test('unused monitor keys are referenced nowhere', () => {
  // 鍵名在這裡組出來，不然會搜到這支測試自己
  const needles = ['dirTips', 'exeTips', 'join', 'pathAlert'].map(name => ['monitorStr', name].join('.'));
  const messageFiles = new Set(MESSAGE_FILES.map(name => path.join(resources, name)));
  const files = ['src/main', 'frontend/src', 'tests']
    .flatMap(dir => filesUnder(path.join(repoRoot, dir)))
    .filter(file => !messageFiles.has(file));
  assert.notEqual(files.length, 0);

  const hits = files.flatMap((file) => {
    const content = fs.readFileSync(file);
    return needles.filter(needle => content.includes(needle)).map(needle => `${relative(repoRoot, file)}: ${needle}`);
  });

  assert.deepEqual(hits, []);
});

test('three message files share one key set', () => {
  const [base, ...others] = MESSAGE_FILES.map(messageKeys);
  assert.notEqual(base.length, 0);

  for (const keys of others) assert.deepEqual(keys, base);
});

test('api doc files stay in place', () => {
  const missing = ['doc/api.html', 'doc/AllInOne.css'].filter(name => !fs.existsSync(path.join(staticRoot, name)));

  assert.deepEqual(missing, []);
});
