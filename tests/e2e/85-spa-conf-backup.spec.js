const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL, TEST_ADMIN, selectServerFile } = require('./helpers');

let original;
let fixtureRoot;
let restoreDir;
let linkTarget;
let confd;

async function result(response) {
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success, body.msg).toBe(true);
  return body.obj;
}

async function post(page, path, form = {}) {
  return result(await csrfPost(page, '/adminPage/' + path, { form }));
}

async function confData(page) {
  return result(await page.request.get('/adminPage/conf/pageData'));
}

async function savePaths(page, nginxPath, nginxExe = '') {
  const { nginxDir } = original;
  const saved = await post(page, 'conf/saveCmd', { nginxPath, nginxExe, nginxDir });
  expect(saved.nginxPath).toBe(nginxPath);
}

async function setupTarget(page, key) {
  const dir = path.join(fixtureRoot, key);
  fs.mkdirSync(dir, { recursive: true });
  const nginxPath = dir + '/nginx.conf';
  fs.writeFileSync(nginxPath, 'events {}\n');
  await savePaths(page, nginxPath);
  return nginxPath;
}

test.beforeAll(async ({ browser }) => {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'e601-conf-'));
  restoreDir = path.join(fixtureRoot, 'restore');
  linkTarget = path.join(fixtureRoot, 'restore-target');
  confd = path.join(restoreDir, 'conf.d');
  const page = await browser.newPage({ baseURL: BASE_URL });
  try {
    await login(page);
    original = await confData(page);
  } finally { await page.close(); }
});

test.afterAll(async ({ browser }) => {
  if (!original) return;
  const page = await browser.newPage({ baseURL: BASE_URL });
  try {
    await login(page);
    await post(page, 'conf/decompose', { decompose: String(original.decompose) });
    const missing = original.nginxPath && !fs.existsSync(original.nginxPath);
    if (missing) fs.writeFileSync(original.nginxPath, '', { flag: 'wx' });
    try {
      await savePaths(page, original.nginxPath, original.nginxExe);
    } finally {
      if (missing) fs.unlinkSync(original.nginxPath);
    }
  } finally { await page.close(); }
});

test.beforeEach(async ({ page }) => { await login(page); });

test('api conf pageData', async ({ page }) => {
  const nginxPath = await setupTarget(page, 'pd');
  await post(page, 'conf/decompose', { decompose: 'true' });
  const data = await confData(page);
  expect(Object.keys(data).sort()).toEqual(['decompose', 'nginxDir', 'nginxExe', 'nginxPath', 'tmp']);
  expect(data.nginxPath).toBe(nginxPath);
  expect(data.decompose).toBe(true);
  expect(data.tmp).toMatch(/temp\/nginx\.conf$/);
  expect(await confData(page)).toEqual(data);
  await post(page, 'conf/decompose', { decompose: 'false' });
  expect((await confData(page)).decompose).toBe(false);
});

test('api bak pageData', async ({ page }) => {
  const nginxPath = await setupTarget(page, 'bak-pd');
  await post(page, 'bak/delAll');
  for (let i = 0; i < 12; i++) {
    if (i) await page.waitForTimeout(1100); // Bak.time 的精度為秒
    const nginxContent = Buffer.from('events {}\n# e551-' + i).toString('base64');
    await post(page, 'conf/replace', {
      json: JSON.stringify({ nginxPath, nginxContent, subContent: [], subName: [] }),
    });
  }
  const data = await result(await page.request.get('/adminPage/bak/pageData?curr=2&limit=10'));
  expect(data).toMatchObject({ count: 12, curr: 2, limit: 10 });
  expect(data.records).toHaveLength(2);
  for (const record of data.records) {
    expect(Object.keys(record).sort()).toEqual(['id', 'time']);
    expect(record.id).toBeTruthy();
  }
  expect(data.records[0].time > data.records[1].time).toBe(true);
});

async function listData(page, resource = 'bak') {
  return result(await page.request.get('/adminPage/' + resource + '/pageData?curr=1&limit=10'));
}

async function backupB(page) {
  const nginxPath = await setupTarget(page, 'restore');
  const encode = text => Buffer.from(text).toString('base64');
  await post(page, 'conf/replace', {
    json: JSON.stringify({ nginxPath, nginxContent: encode('B'), subContent: [encode('subB')], subName: ['a.conf'] }),
  });
  const bak = (await listData(page)).records[0];
  expect((await post(page, 'bak/content', { id: bak.id })).content).toBe('B');
  await page.waitForTimeout(1100);
  fs.writeFileSync(nginxPath, 'A');
  fs.writeFileSync(confd + '/a.conf', 'subA');
  fs.writeFileSync(confd + '/manual.conf', 'manual');
  return { nginxPath, bak };
}

test.afterAll(() => {
  if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
});

test('api restore snapshots current and logs', async ({ page }) => {
  const { nginxPath, bak } = await backupB(page);
  await post(page, 'bak/replace', { id: bak.id, adminName: 'spoofed' });
  const current = (await listData(page)).records[0];
  expect(current.time > bak.time).toBe(true);
  expect((await post(page, 'bak/content', { id: current.id })).content).toBe('A');
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('B');
  expect(fs.readdirSync(confd)).toEqual(['a.conf']);
  const latest = (await listData(page, 'operateLog')).records[0];
  expect(latest.adminName).toBe(TEST_ADMIN);
  expect(await post(page, 'operateLog/detail', { id: latest.id })).toMatchObject({ beforeConf: 'A', afterConf: 'B' });
  await page.waitForTimeout(1100);
  await post(page, 'bak/replace', { id: current.id });
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
  expect(fs.readFileSync(confd + '/a.conf', 'utf8')).toBe('subA');
  expect(fs.readFileSync(confd + '/manual.conf', 'utf8')).toBe('manual');
});

test('api restore refuses unbackupable conf.d', async ({ page }) => {
  const { nginxPath, bak } = await backupB(page);
  const count = (await listData(page)).count;
  const logs = (await listData(page, 'operateLog')).count;
  const { messages } = await result(await page.request.get('/adminPage/i18n'));
  const rejected = async () => {
    const res = await csrfPost(page, '/adminPage/bak/replace', { form: { id: bak.id } });
    expect(await res.json()).toMatchObject({ success: false, msg: messages['bakStr.restoreConfdUnsupported'] });
    expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
    expect((await listData(page)).count).toBe(count);
    expect((await listData(page, 'operateLog')).count).toBe(logs);
  };
  fs.mkdirSync(confd + '/njs');
  fs.writeFileSync(confd + '/njs/main.js', 'keep');
  await rejected();
  expect(fs.readFileSync(confd + '/njs/main.js', 'utf8')).toBe('keep');
  expect(fs.readFileSync(confd + '/a.conf', 'utf8')).toBe('subA');
  expect(fs.readFileSync(confd + '/manual.conf', 'utf8')).toBe('manual');
  fs.rmSync(confd, { recursive: true });
  fs.mkdirSync(linkTarget);
  fs.writeFileSync(linkTarget + '/x.conf', 'keep');
  fs.symlinkSync(linkTarget, confd);
  await rejected();
  expect(fs.readlinkSync(confd)).toBe(linkTarget);
  expect(fs.readFileSync(linkTarget + '/x.conf', 'utf8')).toBe('keep');
  fs.unlinkSync(confd);
  await post(page, 'bak/replace', { id: bak.id });
  expect(fs.readFileSync(confd + '/a.conf', 'utf8')).toBe('subB');
});

test('legacy bak page in iframe still works', async ({ page }) => {
  const { bak } = await backupB(page);
  const count = (await listData(page)).count;
  const logs = (await listData(page, 'operateLog')).count;
  await page.goto('/adminPage/conf?legacy=1');
  await expect.poll(() => page.evaluate(() => window.cmRight?.getValue())).toBe('A');
  await page.locator('[onclick="showBak()"]').click();
  const frame = page.frameLocator('iframe[src*="/adminPage/bak"]');
  const button = action => frame.locator(`[onclick="${action}('${bak.id}')"]`);
  await button('content').click();
  await expect(frame.locator('#preview')).toHaveValue('B');
  await expect(frame.locator('#preview')).toHaveJSProperty('readOnly', true);
  await frame.locator('.layui-layer-close:visible').click();
  await button('compare').click();
  await expect(frame.locator('#diffoutput table')).toBeVisible();
  await frame.locator('.layui-layer-close:visible').click();
  page.on('dialog', dialog => dialog.accept());
  await button('replace').click();
  const success = await frame.locator('body').evaluate(el => el.ownerDocument.defaultView.bakStr.operationSuccess);
  await expect(frame.locator('.layui-layer-msg')).toContainText(success);
  await expect.poll(() => page.evaluate(() => window.cmRight.getValue())).toBe('B');
  expect((await listData(page)).count).toBe(count + 1);
  expect((await listData(page, 'operateLog')).count).toBe(logs + 1);
  await button('del').click();
  await expect(button('del')).toHaveCount(0);
  expect((await listData(page)).records.some(r => r.id === bak.id)).toBe(false);
  await page.goto('/adminPage/bak');
  await expect(page.locator('#pageInfo')).toHaveCount(1);
  await expect(page.locator('#app')).toHaveCount(0);
});

const spa = '/adminPage/conf';
const mainEditor = '.target-main > .code-editor .CodeMirror';
const action = (page, name) => page.locator('[data-action="' + name + '"]');
const editorValue = page => page.locator(mainEditor).evaluate(el => el.CodeMirror.getValue());
async function labels(page) {
  return (await result(await page.request.get('/adminPage/i18n'))).messages;
}
async function openBackups(page) {
  await page.goto(spa);
  await action(page, 'bak-open').click();
}
async function confirmRestore(page, id) {
  await page.locator('[data-action="bak-restore"][data-row-id="' + id + '"]').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
}

test('spa=1 has no special effect', async ({ page }) => {
  const m = await labels(page);
  await page.goto('/adminPage/conf');
  await expect(page.locator('#app h1')).toHaveText(m['menuStr.conf']);
  await page.goto(spa + '?spa=1');
  await expect(page.locator('#app h1')).toHaveText(m['menuStr.conf']);
  for (const selector of ['script[src*="/js/spa/conf.js"]', 'link[href*="codemirror.min.css"]', 'link[href*="monokai.min.css"]']) {
    await expect(page.locator(selector)).toHaveCount(1);
  }
  await expect(page.locator('#cmdForm,#nginxContent,script[src*="/js/adminPage/conf/index.js"],script[src*="auto-line-number.js"],script[src*="base64.js"]')).toHaveCount(0);
});

test('bundle 404 falls back once', async ({ page }) => {
  const navigations = [];
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });
  await page.route('**/js/spa/conf.js*', route => route.fulfill({ status: 404 }));
  await page.goto(spa, { waitUntil: 'commit' });
  await expect(page.locator('#cmdForm')).toHaveCount(1);
  expect(new URL(page.url()).searchParams.get('legacy')).toBe('1');
  expect(new URL(page.url()).searchParams.has('spa')).toBe(false);
  expect(navigations).toHaveLength(2);
});

test('spa and legacy together is legacy', async ({ page }) => {
  await page.goto(spa + '?spa=1&legacy=1');
  await expect(page.locator('#cmdForm')).toHaveCount(1);
  await expect(page.locator('script[src*="/js/spa/conf.js"]')).toHaveCount(0);
});

test('editor has codemirror monokai and tokens', async ({ page }) => {
  fs.writeFileSync(await setupTarget(page, 'tokens'), 'http {\n    server { listen 80; }\n}');
  await page.goto(spa);
  const editor = page.locator(mainEditor + '.cm-s-monokai');
  await expect(editor).toBeVisible();
  await expect(editor.locator('.CodeMirror-linenumber').first()).toBeVisible();
  await expect(editor.locator('.CodeMirror-line [class*="cm-"]').first()).toBeVisible();
  expect(await editor.evaluate(el => el.CodeMirror.getOption('readOnly'))).toBe(true);
});

test('path fields', async ({ page }) => {
  const fieldsDir = path.dirname(await setupTarget(page, 'fields'));
  const values = await confData(page);
  const m = await labels(page);
  await page.goto(spa);
  for (const [key, label] of Object.entries({ nginxExe: 'nginxExe', nginxDir: 'nginxDir', nginxPath: 'target' })) {
    const field = page.locator('label[for="conf-' + key + '"]');
    await expect(field).toContainText(m['confStr.' + label]);
    await expect(field.locator('.required')).toHaveCount(key === 'nginxDir' ? 0 : 1);
    await expect(page.locator('#conf-' + key)).toHaveValue(values[key]);
    const pick = action(page, 'pick-' + key);
    await expect(pick).toHaveAttribute('aria-label', m['commonStr.selectPath']);
    await pick.focus();
    await expect(pick).toBeFocused();
  }
  await expect(page.locator('.target-main').getByRole('heading')).toHaveCount(0);
  let saves = 0;
  page.on('request', req => { if (req.url().endsWith('/conf/saveCmd')) saves++; });
  await page.clock.install();
  const paused = new Date(Date.now() + 1000);
  await page.clock.pauseAt(paused);
  await page.locator('#conf-nginxDir').fill(fieldsDir);
  await page.clock.runFor(499);
  expect(saves).toBe(0);
  await page.clock.runFor(1);
  await expect.poll(async () => (await confData(page)).nginxDir).toBe(fieldsDir);
  expect(saves).toBe(1);
  await page.clock.resume();
  await page.reload();
  await expect(page.locator('#conf-nginxDir')).toHaveValue(fieldsDir);
  await page.locator('#conf-nginxExe').fill('/bin/sh');
  await expect(page.locator('#conf-error-nginxExe')).toHaveText(m['confStr.nginxPathInvalid']);
  expect((await confData(page)).nginxExe).toBe(values.nginxExe);
  await page.reload();
  fs.writeFileSync(path.join(fieldsDir, 'second.conf'), 'second');
  await action(page, 'pick-nginxPath').click();
  await selectServerFile(page, path.join(fieldsDir, 'second.conf'));
  // E-614: the picker reloads the target itself; the save listener must not send a second loadOrg.
  let loads = 0;
  page.on('request', req => { if (req.url().endsWith('/conf/loadOrg')) loads++; });
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  const saved = page.waitForResponse(res => res.url().endsWith('/conf/saveCmd'));
  await page.locator('.ant-modal:visible .ant-btn-primary').dispatchEvent('click');
  await saved;
  await page.clock.resume();
  await expect.poll(() => editorValue(page)).toBe('second');
  await expect(action(page, 'edit-mode')).toBeEnabled();
  expect(loads).toBe(1);
});

test('typed target path reloads target', async ({ page }) => {
  const typedDir = path.dirname(await setupTarget(page, 'typed'));
  const typed = path.join(typedDir, 'typed.conf');
  fs.writeFileSync(typed, 'typed');
  await page.goto(spa);
  await expect.poll(() => editorValue(page)).toBe('events {}\n');
  const saved = page.waitForResponse(res => res.url().endsWith('/conf/saveCmd'));
  await page.locator('#conf-nginxPath').fill(typed);
  await result(await saved);
  expect((await confData(page)).nginxPath).toBe(typed);
  await expect.poll(() => editorValue(page)).toBe('typed');
  await expect(action(page, 'edit-mode')).toBeEnabled();
});

test('path change then restore flushes first', async ({ page }) => {
  const { bak } = await backupB(page);
  const other = restoreDir + '/other.conf';
  fs.writeFileSync(other, 'other');
  await page.goto(spa);
  const events = [];
  page.on('response', res => { if (res.url().endsWith('/conf/saveCmd')) events.push('saved'); });
  page.on('request', req => { if (req.url().endsWith('/bak/replace')) events.push('restore'); });
  const input = page.locator('#conf-nginxPath');
  await input.evaluate(el => el.addEventListener('input', event => {
    el.dataset.inputTime = String(event.timeStamp);
  }, { once: true }));
  await action(page, 'bak-open').evaluate(el => el.addEventListener('click', event => {
    el.dataset.clickTime = String(event.timeStamp);
  }, { once: true }));
  await input.fill(other);
  await action(page, 'bak-open').click();
  const elapsed = Number(await action(page, 'bak-open').getAttribute('data-click-time'))
    - Number(await input.getAttribute('data-input-time'));
  expect(elapsed).toBeGreaterThan(0);
  expect(elapsed).toBeLessThan(300);
  await confirmRestore(page, bak.id);
  await expect.poll(() => fs.readFileSync(other, 'utf8')).toBe('B');
  expect(events).toEqual(['saved', 'restore']);
  await expect(page.locator('#conf-error-nginxPath')).toHaveCount(0);
});

test('target and error2', async ({ page }) => {
  await setupTarget(page, 'error2');
  await page.goto(spa);
  await expect.poll(() => editorValue(page)).toBe('events {}\n');
  await page.locator(mainEditor).click();
  await page.keyboard.type('ignored');
  expect(await editorValue(page)).toBe('events {}\n');
  const m = await labels(page);
  await page.route('**/conf/loadOrg*', route => route.fulfill({ json: { success: false, msg: m['confStr.error2'] } }));
  await page.reload();
  await expect(page.getByText(m['confStr.error2'], { exact: true })).toBeVisible();
});

async function seedBackup(page, nginxPath, content, subs = {}) {
  const encode = value => Buffer.from(value).toString('base64');
  await post(page, 'conf/replace', {
    json: JSON.stringify({ nginxPath, nginxContent: encode(content), subName: Object.keys(subs), subContent: Object.values(subs).map(encode) }),
  });
}

test('target sub files collapse and expand', async ({ page }) => {
  const target = await setupTarget(page, 'subs');
  await post(page, 'conf/decompose', { decompose: 'true' });
  // loadOrg gets subfile names from configured upstreams, then reads their disk content.
  const ids = [];
  const filenames = {};
  try {
    for (const key of ['a', 'b', 'c']) {
      const name = 'e600_sub_' + key;
      await post(page, 'upstream/addOver', {
        upstreamJson: JSON.stringify({ name, proxyType: 0 }),
        upstreamParamJson: '[]',
        upstreamServerJson: JSON.stringify([{ server: '127.0.0.1', port: 8089, enable: 1, status: 'none' }]),
      });
      const data = await result(await page.request.get('/adminPage/upstream/pageData?keywords=' + name));
      ids.push(data.records.find(row => row.name === name).id);
      filenames[key] = 'upstreams.' + name + '.conf';
    }
    await seedBackup(page, target, 'main', {
      [filenames.a]: 'alpha', [filenames.b]: 'beta', [filenames.c]: 'gamma',
    });
    const literal = '</textarea><img alt="e600-sub-marker" src="data:image/png,invalid">';
    fs.writeFileSync(path.join(path.dirname(target), 'conf.d', filenames.c), literal);
    await page.addInitScript(() => {
      document.addEventListener('error', event => {
        if (event.target instanceof HTMLImageElement && event.target.alt === 'e600-sub-marker') window.__x = 1;
      }, true);
    });
    await page.goto(spa);
    const fixtureFiles = page.locator('.target-subs [data-sub-name^="upstreams.e600_sub_"]');
    await expect(fixtureFiles.locator('.sub-title')).toHaveCount(3);
    const sub = key => page.locator('.target-subs [data-sub-name="' + filenames[key] + '"]');
    for (const name of ['a', 'b', 'c']) {
      await expect(sub(name).locator('button')).toContainText(filenames[name]);
      await expect(sub(name).locator('button')).toHaveAttribute('aria-expanded', 'false');
      await expect(sub(name).locator('.CodeMirror')).toBeHidden();
    }
    await sub('a').locator('button').click();
    await expect(sub('a').locator('.CodeMirror-line').first()).toBeVisible();
    await expect(sub('a').locator('.CodeMirror-linenumber').first()).toBeVisible();
    expect(await sub('a').locator('.CodeMirror').evaluate(el => el.CodeMirror.getValue())).toBe('alpha');
    await sub('b').locator('button').press('Enter');
    for (const name of ['a', 'b']) await expect(sub(name).locator('button')).toHaveAttribute('aria-expanded', 'true');
    await sub('a').locator('button').click();
    await expect(sub('a').locator('.CodeMirror')).toBeHidden();
    await sub('c').locator('button').click();
    expect(await sub('c').locator('.CodeMirror').evaluate(el => el.CodeMirror.getValue())).toBe(literal);
    await expect(sub('c').locator('img')).toHaveCount(0);
    expect(await page.evaluate(() => window.__x)).toBeUndefined();
  } finally {
    for (const id of ids) await post(page, 'upstream/del', { id });
  }
});

test('backup dialog list and paging', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const target = await setupTarget(page, 'paging');
  const m = await labels(page);
  await post(page, 'bak/delAll');
  for (let i = 0; i < 12; i++) {
    if (i) await page.waitForTimeout(1100);
    await seedBackup(page, target, 'backup ' + i);
  }
  await openBackups(page);
  await expect(page.locator('.ant-modal-title')).toHaveText(m['bakStr.bakFile']);
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.locator('.ant-table-thead th')).toHaveText([m['commonStr.createTime'], m['commonStr.operation']]);
  const rows = page.locator('.ant-table-row');
  await expect(rows).toHaveCount(10);
  const times = await rows.locator('td:first-child').allTextContents();
  expect(times).toEqual([...times].sort().reverse());
  // E-614: at 1440x900 the pagination stays inside the viewport without scrolling the modal.
  const pagination = page.locator('.ant-modal:visible .ant-pagination');
  const box = await pagination.boundingBox();
  expect(box).not.toBeNull();
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  const wrap = page.locator('.ant-modal-wrap:visible');
  const scroll = () => wrap.evaluate(el => ({ top: el.scrollTop, overflow: el.scrollHeight - el.clientHeight }));
  expect(await scroll()).toEqual({ top: 0, overflow: 0 });
  await pagination.locator('.ant-pagination-item-2').click();
  await expect(rows).toHaveCount(2);
  await expect(pagination.locator('.ant-pagination-item-active')).toHaveText('2');
  expect((await scroll()).top).toBe(0);
  await page.locator('.ant-pagination-options .ant-select-selector').click();
  await page.locator('.ant-select-item-option').filter({ hasText: /^20/ }).click();
  await expect(rows).toHaveCount(12);
  await page.locator('.ant-modal-close').click();
  await page.route('**/bak/pageData*', route => route.fulfill({ status: 500 }));
  await action(page, 'bak-open').click();
  await expect(page.locator('.ant-alert')).toContainText(m['commonStr.errorInfo']);
  await page.unroute('**/bak/pageData*');
  await action(page, 'bak-reload').click();
  await expect(rows.first()).toBeVisible();
});

test('backup operations', async ({ page }) => {
  const target = await setupTarget(page, 'operations');
  const m = await labels(page);
  await post(page, 'bak/delAll');
  await seedBackup(page, target, 'first');
  await page.waitForTimeout(1100);
  await seedBackup(page, target, 'second');
  const [latest, oldest] = (await listData(page)).records;
  await openBackups(page);
  const closeLast = () => page.locator('.ant-modal:visible .ant-modal-close').last().click();
  await action(page, 'bak-content').first().click();
  const preview = page.locator('.ant-modal:visible .code-text');
  await expect.poll(() => preview.textContent()).toBe('second');
  await expect(page.locator('.ant-modal:visible').last().locator('input, textarea, [contenteditable]')).toHaveCount(0);
  await expect(page.locator('.ant-modal-title').last()).toHaveText(m['commonStr.preview']);
  await closeLast();
  await action(page, 'bak-compare').first().click();
  const diff = page.locator('table.diff');
  await expect(diff.locator('th.texttitle')).toHaveText([oldest.time, latest.time]);
  await expect(diff.locator('.replace,.insert').first()).toBeVisible();
  await closeLast();
  const previous = await csrfPost(page, '/adminPage/bak/getCompare', { form: { id: oldest.id } });
  await action(page, 'bak-compare').last().click();
  await expect(page.getByText((await previous.json()).msg, { exact: true })).toBeVisible();
  await expect(diff).toHaveCount(0);
  for (const fail of [route => route.fulfill({ json: { success: true } }), route => route.abort()]) {
    const error = page.getByText(m['commonStr.errorInfo'], { exact: true });
    await expect(error).toHaveCount(0);
    let intercepted = false;
    const intercept = async route => {
      intercepted = true;
      await fail(route);
    };
    await page.route('**/bak/content*', intercept);
    await action(page, 'bak-content').first().click();
    await expect(error).toBeVisible();
    expect(intercepted).toBe(true);
    await expect(preview).toHaveCount(0);
    await page.unroute('**/bak/content*', intercept);
  }
  const mutations = [];
  page.on('request', req => { if (/\/bak\/(replace|del|delAll)$/.test(req.url())) mutations.push(req.url()); });
  for (const [op, key] of [['restore', 'bakStr.restoreNotice'], ['del', 'commonStr.confirmDel'], ['clear', 'bakStr.clearNotice']]) {
    await action(page, 'bak-' + op).first().click();
    const confirmation = page.locator('.ant-modal-confirm:visible');
    await expect(confirmation).toContainText(m[key]);
    await confirmation.locator('.ant-btn:not(.ant-btn-primary)').first().click();
    await expect(confirmation).toHaveCount(0);
  }
  expect(mutations).toEqual([]);
  await action(page, 'bak-del').first().click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(page.locator('[data-row-id="' + latest.id + '"]')).toHaveCount(0);
  await action(page, 'bak-clear').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(page.locator('.ant-table-placeholder')).toContainText(m['commonStr.noData']);
});

test('restore in dialog snapshots and logs', async ({ page }) => {
  const { nginxPath, bak } = await backupB(page);
  const count = (await listData(page)).count;
  await openBackups(page);
  const firstRestore = page.waitForResponse(res => res.url().endsWith('/bak/replace'));
  await confirmRestore(page, bak.id);
  await result(await firstRestore);
  await expect.poll(async () => (await listData(page)).count).toBe(count + 1);
  const current = (await listData(page)).records[0];
  expect(current.time > bak.time).toBe(true);
  expect((await post(page, 'bak/content', { id: current.id })).content).toBe('A');
  expect(fs.readFileSync(nginxPath, 'utf8')).toBe('B');
  const latest = (await listData(page, 'operateLog')).records[0];
  expect(latest.adminName).toBe(TEST_ADMIN);
  expect(await post(page, 'operateLog/detail', { id: latest.id })).toMatchObject({ beforeConf: 'A', afterConf: 'B' });
  await page.waitForTimeout(1100);
  const secondRestore = page.waitForResponse(res => res.url().endsWith('/bak/replace'));
  await confirmRestore(page, current.id);
  await result(await secondRestore);
  await expect.poll(() => fs.readFileSync(nginxPath, 'utf8')).toBe('A');
  expect(fs.readFileSync(confd + '/a.conf', 'utf8')).toBe('subA');
  expect(fs.readFileSync(confd + '/manual.conf', 'utf8')).toBe('manual');
});

test('restore refused in dialog', async ({ page }) => {
  const { nginxPath, bak } = await backupB(page);
  const m = await labels(page);
  const count = (await listData(page)).count;
  const logs = (await listData(page, 'operateLog')).count;
  await openBackups(page);
  const rejected = async () => {
    const response = page.waitForResponse(res => res.url().endsWith('/bak/replace'));
    await confirmRestore(page, bak.id);
    expect(await (await response).json()).toMatchObject({ success: false, msg: m['bakStr.restoreConfdUnsupported'] });
    await expect(page.getByText(m['bakStr.restoreConfdUnsupported'], { exact: true }).last()).toBeVisible();
    expect(fs.readFileSync(nginxPath, 'utf8')).toBe('A');
    expect((await listData(page)).count).toBe(count);
    expect((await listData(page, 'operateLog')).count).toBe(logs);
  };
  fs.mkdirSync(confd + '/njs');
  fs.writeFileSync(confd + '/njs/main.js', 'keep');
  await rejected();
  for (const [file, value] of [['a.conf', 'subA'], ['manual.conf', 'manual'], ['njs/main.js', 'keep']]) {
    expect(fs.readFileSync(confd + '/' + file, 'utf8')).toBe(value);
  }
  fs.rmSync(confd, { recursive: true });
  fs.mkdirSync(linkTarget, { recursive: true });
  fs.writeFileSync(linkTarget + '/x.conf', 'keep');
  fs.symlinkSync(linkTarget, confd);
  await rejected();
  expect(fs.readlinkSync(confd)).toBe(linkTarget);
  expect(fs.readFileSync(linkTarget + '/x.conf', 'utf8')).toBe('keep');
  fs.unlinkSync(confd);
  const restored = page.waitForResponse(res => res.url().endsWith('/bak/replace'));
  await confirmRestore(page, bak.id);
  await result(await restored);
  expect(fs.readFileSync(confd + '/a.conf', 'utf8')).toBe('subB');
});

test('restore refreshes target', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await post(page, 'bak/delAll');
  const { bak } = await backupB(page);
  const m = await labels(page);
  await openBackups(page);
  await expect.poll(() => editorValue(page)).toBe('A');
  await confirmRestore(page, bak.id);
  await expect(page.getByText(m['bakStr.operationSuccess'], { exact: true })).toBeVisible();
  await expect(page.locator('.ant-modal:visible')).toHaveCount(1);
  await expect.poll(() => editorValue(page)).toBe('B');
  await expect(action(page, 'bak-restore')).toHaveCount(2);
  expect(errors).toEqual([]);
});
