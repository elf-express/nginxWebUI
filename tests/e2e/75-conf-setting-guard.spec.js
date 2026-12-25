const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, apiPost, loginAs, createLimitedAdmin, newSessionAs, selectServerFile } = require('./helpers');
const { fixturePass } = require('./test-env');
const { PEM_CERT, PEM_KEY, copyPemPair } = require('./fixtures/e553-pem');
const { untraced } = require('./fixtures/untraced');

test.describe.configure({ mode: 'serial' });

const E577 = path.join(TEST_DATA_DIR, 'e577');
const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');
const FAKE_DIR = path.join(__dirname, 'fixtures', 'fake-nginx');
const FAKE_EXE = path.join(FAKE_DIR, process.platform === 'win32' ? 'nginx.cmd' : 'nginx').replace(/\\/g, '/');
const uploaded = [];
const certIds = [];
let root, limited, limitedId, rootCtx, orig, messages, originalLang, cmdSettings;

function withDb(fn) {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 記下 setting 表裡指定鍵的原列（沒有就記 null），供 restoreSettings 還原。 */
function snapshotSettings(keys) {
  return withDb((db) => keys.map((key) => ({
    key,
    row: db.prepare('SELECT id, key, value FROM setting WHERE key = ?').get(key) || null,
  })));
}

function restoreSettings(snapshot) {
  withDb((db) => {
    for (const { key, row } of snapshot) {
      if (!row) {
        db.prepare('DELETE FROM setting WHERE key = ?').run(key);
      } else if (db.prepare('UPDATE setting SET value = ? WHERE id = ?').run(row.value, row.id).changes === 0) {
        const now = String(Date.now());
        db.prepare('INSERT INTO setting(id,key,value,create_time,update_time) VALUES(?,?,?,?,?)').run(row.id, row.key, row.value, now, now);
      }
    }
  });
}

async function post(api, route, form = {}) {
  return (await apiPost(api, '/adminPage/' + route, { form })).json();
}

async function readPaths() {
  const response = await (await root.get('/adminPage/conf/pageData')).json();
  expect(response.success).toBe(true);
  const { nginxExe, nginxDir, nginxPath } = response.obj;
  return { nginxExe, nginxDir, nginxPath };
}

test.beforeAll(async ({ browser }) => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  cmdSettings = snapshotSettings(['cmdStart', 'cmdStop']);
  const account = { name: 'e577-limited', pass: fixturePass('e577-fixture-2026') };
  limitedId = await createLimitedAdmin(root, account);
  limited = await loginAs(account.name, account.pass);
  expect(limited).not.toBeNull();
  rootCtx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
  orig = await readPaths();
  fs.mkdirSync(E577, { recursive: true });
  const nginxPath = path.join(E577, 'nginx.conf');
  fs.writeFileSync(nginxPath, 'events {}\n');
  fs.writeFileSync(path.join(E577, 'other.conf'), 'e577-other');
  fs.writeFileSync(path.join(E577, 'other2.conf'), 'e577-other2');
  expect((await post(root, 'conf/saveCmd', { nginxPath })).obj.nginxPath).toBe(nginxPath);
});

test.afterAll(async () => {
  try {
    if (orig) {
      await post(root, 'monitor/addNginxGiudeOver', { nginxDir: orig.nginxDir, nginxExe: orig.nginxExe });
      const missing = orig.nginxPath && !fs.existsSync(orig.nginxPath);
      if (missing) fs.writeFileSync(orig.nginxPath, '', { flag: 'wx' });
      try {
        await post(root, 'conf/saveCmd', { nginxPath: orig.nginxPath });
      } finally {
        if (missing) fs.unlinkSync(orig.nginxPath);
      }
      if (originalLang !== undefined) {
        expect((await post(root, 'login/changeLang', { lang: originalLang })).success).toBe(true);
      }
      expect(await readPaths()).toEqual(orig);
    }
  } finally {
    try {
      // conf/runCmd 會記住 cmdStart、cmdStop，還原成開測前的原列
      if (cmdSettings) {
        restoreSettings(cmdSettings);
        expect(snapshotSettings(['cmdStart', 'cmdStop'])).toEqual(cmdSettings);
      }
    } finally {
      if (certIds.length) await post(root, 'cert/del', { id: certIds.join(',') });
      fs.rmSync(path.join(TEST_DATA_DIR, 'cert', 'e577-a.example.com'), { recursive: true, force: true });
      for (const file of uploaded) fs.rmSync(path.dirname(file), { recursive: true, force: true });
      fs.rmSync(E577, { recursive: true, force: true });
      if (limitedId) await post(root, 'admin/del', { id: limitedId });
      await rootCtx?.close();
      await limited?.dispose();
      await root?.dispose();
    }
  }
});

test('getKey and setKey are gone', async () => {
  const original = (await post(root, 'admin/getAiSetting')).obj.baseUrl;
  for (const api of [root, limited]) {
    for (const [route, form] of [
      ['getKey', { key: 'nginxPath' }],
      ['setKey', { key: 'ai.baseUrl', val: 'http://example.invalid' }],
    ]) {
      const resp = await apiPost(api, '/adminPage/conf/' + route, { form });
      expect(resp.status(), await resp.text()).toBe(404);
    }
  }
  expect((await post(root, 'admin/getAiSetting')).obj.baseUrl).toBe(original);
});

test('runCmd rejects non-cmd type', async () => {
  const before = await readPaths();
  for (const type of ['nginxExe', 'cmdstart', ' ']) {
    // E-743：runCmd 限超管，改由 root 送
    const response = await apiPost(root, '/adminPage/conf/runCmd', { form: { type, cmd: 'startNormal' } });
    const text = await response.text();
    expect(text).not.toContain(path.join(E577, 'nginx.conf'));
    const r = JSON.parse(text);
    expect(r.success).toBe(false);
    expect(r.msg).toBe(messages['confStr.cmdTypeInvalid']);
  }
  expect((await readPaths()).nginxExe).toBe(before.nginxExe);
});

test('getLastCmd hides other keys', async () => {
  for (const type of ['ai.apiKey', 'sso_clientSecret', 'password', 'nginxPath', 'mail_pass']) {
    const response = await apiPost(root, '/adminPage/conf/getLastCmd', { form: { type } });
    const text = await response.text();
    expect(text).not.toContain(path.join(E577, 'nginx.conf'));
    const r = JSON.parse(text);
    expect(r.success).toBe(true);
    expect(r.obj ?? null).toBeNull();
  }
});

test('legacy start and stop dialogs remember last choice', async () => {
  expect(fs.existsSync('/.dockerenv') || process.env.RUNNER_ENVIRONMENT === 'github-hosted',
    'Run nginx start/stop checks inside Docker or a GitHub-hosted runner').toBe(true);
  await post(root, 'monitor/addNginxGiudeOver', { nginxExe: 'nginx', nginxDir: '' });
  const page = await rootCtx.newPage();
  try {
    for (const [type, selector] of [['cmdStart', '#startNormal'], ['cmdStop', 'input[title="pkill nginx"]']]) {
      const open = async () => {
        await page.goto('/adminPage/conf?legacy=1');
        await page.locator(`button[onclick="runCmd('${type}')"]`).click();
        await expect(page.locator('#cmdForm')).toBeVisible();
      };
      await open();
      const radio = page.locator(selector);
      await radio.locator('+ .layui-form-radio').click();
      const done = page.waitForResponse(r => r.url().endsWith('/adminPage/conf/runCmd'));
      await page.locator('button[onclick="runCmdOver()"]').click();
      expect((await (await done).json()).success).toBe(true);
      const remembered = await post(root, 'conf/getLastCmd', { type });
      expect(remembered.obj).toBe(type === 'cmdStart' ? 'startNormal' : 'pkill nginx');
      await open();
      await expect(radio).toBeChecked();
    }
  } finally {
    await page.close();
  }
});

test('addNginxGiudeOver rejects shell characters', async () => {
  const before = await readPaths();
  // E-739：addNginxGiudeOver 限超管，改由 root 送
  const response = await post(root, 'monitor/addNginxGiudeOver', {
    nginxDir: '', nginxExe: 'nginx$(id)',
  });
  expect(response.success).toBe(false);
  expect(response.msg).toBe(messages['confStr.nginxPathInvalid']);
  expect(await readPaths()).toEqual(before);
});

test('limited addNginxGiudeOver is not permitted', async () => {
  const before = await readPaths();
  const response = await post(limited, 'monitor/addNginxGiudeOver', { nginxDir: '', nginxExe: 'nginx' });
  expect(response).toMatchObject({ success: false, status: '401', msg: messages['loginStr.notPermission'] });
  expect(await readPaths()).toEqual(before);
});

test('path settings and execution reject mismatched file types', async () => {
  const before = await readPaths();
  const suffixOnly = path.join(E577, 'other-nginx');
  fs.writeFileSync(suffixOnly, 'fixture');
  const conf = path.join(E577, 'nginx.conf');
  for (const [field, value] of [['nginxPath', E577], ['nginxExe', suffixOnly], ['nginxDir', conf]]) {
    const saved = await post(root, 'conf/saveCmd', { [field]: value });
    expect(saved.success).toBe(false);
    expect(saved.msg).toBe(messages['confStr.nginxPathInvalid']);
    expect(Object.hasOwn(saved.obj, field)).toBe(false);
    expect(saved.obj[field] ?? null).toBeNull();
    expect(await readPaths()).toEqual(before);
  }
  for (const route of ['reload', 'check', 'checkDetail']) {
    const result = await post(root, 'conf/' + route, { nginxDir: conf });
    expect(result.success).toBe(false);
    expect(result.msg).toBe(messages['confStr.nginxPathInvalid']);
  }
  expect(await readPaths()).toEqual(before);
});

test('legacy replace and reload original still work', async () => {
  const page = await rootCtx.newPage();
  try {
    await page.goto('/adminPage/conf?legacy=1');
    await page.waitForFunction(() => cmLeft?.getValue() && cmRight?.getValue());
    await page.locator('[onclick="replace()"]').click();
    await expect(page.getByText(messages['confStr.replaceSuccess'], { exact: true })).toBeVisible();
    const response = page.waitForResponse(r => r.url().endsWith('/conf/loadOrg'));
    await page.evaluate(() => loadOrg());
    expect((await (await response).json()).success).toBe(true);
    await expect.poll(() => page.evaluate(() => cmRight.getValue())).toBe(fs.readFileSync(path.join(E577, 'nginx.conf'), 'utf8'));
  } finally {
    await page.close();
  }
});

test('legacy select config waits for saveCmd', async () => {
  const page = await rootCtx.newPage();
  try {
    await page.goto('/adminPage/conf?legacy=1');
    await page.waitForFunction(() => cmRight?.getValue());
    const events = [];
    page.on('request', r => { if (r.url().endsWith('/conf/loadOrg')) events.push('load'); });
    page.on('response', r => { if (r.url().endsWith('/conf/saveCmd')) events.push('saved'); });
    await page.evaluate(() => {
      window.e577Errors = [];
      layer.alert = layer.msg = msg => window.e577Errors.push(msg);
    });
    for (const file of ['other2.conf', 'none.conf']) {
      const reply = page.waitForResponse(r => r.url().endsWith('/conf/saveCmd'));
      await page.evaluate(selected => {
        rootSelect.selectOne = callback => callback(selected);
        selectRootCustom('nginxPath');
      }, path.join(E577, file));
      const result = await (await reply).json();
      if (file === 'other2.conf') {
        expect(result.obj.nginxPath).toBe(path.join(E577, file));
        await expect.poll(() => page.evaluate(() => cmRight.getValue())).toBe('e577-other2');
        expect(events).toEqual(['saved', 'load']);
      } else {
        expect(result.obj.nginxPath ?? null).toBeNull();
        await page.waitForFunction(() => $.active === 0);
        expect(events).toEqual(['saved', 'load', 'saved']);
      }
    }
    // 選不存在的 none.conf：存檔回 success:false，舊頁要 layer.msg(data.msg)（E-634）
    expect(await page.evaluate(() => window.e577Errors)).toEqual([messages['confStr.nginxPathInvalid']]);
  } finally {
    await post(root, 'conf/saveCmd', { nginxPath: path.join(E577, 'nginx.conf') });
    await page.close();
  }
});

test('Vue start and stop dialogs remember last choice', async () => {
  expect(fs.existsSync('/.dockerenv') || process.env.RUNNER_ENVIRONMENT === 'github-hosted').toBe(true);
  await post(root, 'monitor/addNginxGiudeOver', { nginxExe: 'nginx', nginxDir: '' });
  const page = await rootCtx.newPage();
  try {
    for (const [action, type, choice] of [['start', 'cmdStart', 'startNormal'], ['stop', 'cmdStop', 'pkill nginx']]) {
      const open = async () => {
        await page.goto('/adminPage/conf');
        await page.locator('[data-action="' + action + '"]').click();
      };
      const radio = page.locator('.ant-modal input[value="' + choice + '"]');
      await open();
      await radio.check();
      const reply = page.waitForResponse(r => r.url().endsWith('/conf/runCmd'));
      await page.locator('.ant-modal-footer .ant-btn-primary').click();
      if (action === 'stop') await page.locator('.ant-modal-confirm .ant-btn-primary').click();
      const response = await reply;
      expect(response.request().postDataJSON()).toMatchObject({ type, cmd: choice });
      expect((await response.json()).success).toBe(true);
      expect((await post(root, 'conf/getLastCmd', { type })).obj).toBe(choice);
      await open();
      await expect(radio).toBeChecked();
    }
  } finally {
    await page.close();
  }
});

test('Vue replace and reload original still work', async () => {
  const page = await rootCtx.newPage();
  try {
    await page.goto('/adminPage/conf');
    await page.locator('[data-action="replace"]').click();
    const refreshed = page.waitForResponse(r => r.url().endsWith('/conf/loadOrg'));
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();
    await expect(page.locator('.ant-message')).toContainText(messages['confStr.replaceSuccess']);
    expect((await (await refreshed).json()).success).toBe(true);
    const target = page.locator('.target-main .CodeMirror');
    await expect.poll(() => target.evaluate(el => el.CodeMirror.getValue())).toBe(fs.readFileSync(path.join(E577, 'nginx.conf'), 'utf8'));
  } finally {
    await page.close();
  }
});

test('Vue select config waits for saveCmd', async () => {
  const page = await rootCtx.newPage();
  const selected = path.join(E577, 'other2.conf');
  const before = fs.readFileSync(selected, 'utf8');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto('/adminPage/conf');
    await expect(page.locator('[data-action="edit-mode"]')).toBeEnabled();
    await page.locator('[data-action="pick-nginxPath"]').click();
    await selectServerFile(page, path.join(E577, 'other2.conf'));
    let releaseSave;
    const gate = new Promise(resolve => { releaseSave = resolve; });
    const events = [];
    await page.route('**/conf/saveCmd', async route => {
      await gate;
      await route.continue();
    });
    page.on('response', r => { if (r.url().endsWith('/conf/saveCmd')) events.push('saved'); });
    page.on('request', r => { if (r.url().endsWith('/conf/replace')) events.push('replace'); });
    const save = page.waitForRequest(r => r.url().endsWith('/conf/saveCmd'));
    await page.locator('.ant-modal .ant-btn-primary').click();
    await save;
    await page.locator('[data-action="replace"]').click();
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();
    expect(events).toEqual([]);
    const replaced = page.waitForResponse(r => r.url().endsWith('/conf/replace'));
    releaseSave();
    expect((await (await replaced).json()).success).toBe(true);
    expect(events).toEqual(['saved', 'replace']);
    expect(fs.readFileSync(selected, 'utf8')).not.toBe(before);
    expect(errors).toEqual([]);
  } finally {
    fs.writeFileSync(selected, before);
    await post(root, 'conf/saveCmd', { nginxPath: path.join(E577, 'nginx.conf') });
    await page.close();
  }
});

test('local checks reject invalid children without returning command details', async () => {
  const main = Buffer.from('events {}').toString('base64');
  for (const route of ['check', 'checkDetail']) {
    for (const subName of [['nested/file.conf'], []]) {
      const json = JSON.stringify({ nginxContent: main, subName, subContent: [''] });
      const response = await apiPost(root, '/adminPage/conf/' + route, { form: { json, nginxExe: 'nginx', nginxDir: '' } });
      expect(response.status()).toBe(200);
      const body = await response.json();
      expect(body.success).toBe(false);
      expect(body.msg).toBe(messages['confStr.subNameInvalid']);
      expect(body.obj ?? null).toBeNull();
      for (const field of ['passed', 'cmd', 'html']) expect(body).not.toHaveProperty(field);
    }
  }
});

test('replace preserves the saved configuration when the main content is missing', async () => {
  const main = path.join(E577, 'nginx.conf');
  const before = fs.readFileSync(main, 'utf8');
  expect(before.length).toBeGreaterThan(0);
  const confd = path.join(E577, 'conf.d');
  fs.mkdirSync(confd, { recursive: true });
  const child = path.join(confd, 'e577-keep.conf');
  fs.writeFileSync(child, '# existing child', { flag: 'wx' });
  try {
    const response = await apiPost(root, '/adminPage/conf/replace', { form: { json: '{}' } });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.msg).toBe(messages['confStr.subNameInvalid']);
    expect(fs.readFileSync(main, 'utf8')).toBe(before);
    expect(fs.readFileSync(child, 'utf8')).toBe('# existing child');
  } finally {
    fs.rmSync(child, { force: true });
  }
});

test('replace rejects other path', async () => {
  const other = path.join(E577, 'other.conf');
  // E-743：replace 限超管，改由 root 送
  const result = await post(root, 'conf/replace', {
    json: JSON.stringify({ nginxPath: other, nginxContent: '', subName: [], subContent: [] }),
  });
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['confStr.nginxPathInvalid']);
  expect(fs.readFileSync(other, 'utf8')).toBe('e577-other');
});

test('limited runCmd and replace are not permitted', async () => {
  const other = path.join(E577, 'other.conf');
  for (const [route, form] of [
    ['runCmd', { type: 'nginxExe', cmd: 'startNormal' }],
    ['replace', { json: JSON.stringify({ nginxPath: other, nginxContent: '', subName: [], subContent: [] }) }],
  ]) {
    const response = await post(limited, 'conf/' + route, form);
    expect.soft(response, route).toMatchObject({ success: false, status: '401', msg: messages['loginStr.notPermission'] });
  }
  expect(fs.readFileSync(other, 'utf8')).toBe('e577-other');
});

test('root reload, start and checkBase still run nginx', async () => {
  // 這句只有假 nginx 真的被執行才會印出
  const ran = 'test is successful';
  const dir = E577.replace(/\\/g, '/');
  const paths = { nginxPath: dir + '/nginx.conf', nginxExe: FAKE_EXE, nginxDir: dir };
  if (process.platform !== 'win32') fs.chmodSync(path.join(FAKE_DIR, 'nginx'), 0o755);
  const before = await readPaths();
  try {
    const saved = await post(root, 'conf/saveCmd', paths);
    expect(saved.success, saved.msg).toBe(true);
    expect(saved.obj).toEqual(paths);

    const reloaded = await post(root, 'conf/reload', paths);
    expect(reloaded.success, reloaded.msg).toBe(true);
    expect(reloaded.obj).toContain(messages['confStr.reloadSuccess']);
    expect(reloaded.obj).toContain(ran);

    const started = await post(root, 'conf/runCmd', { type: 'cmdStart', cmd: 'startNormal' });
    expect(started.success, started.msg).toBe(true);
    expect(started.obj).toContain(ran);
    expect((await post(root, 'conf/getLastCmd', { type: 'cmdStart' })).obj).toBe('startNormal');

    const checked = await post(root, 'conf/checkBase');
    expect(checked.success, checked.msg).toBe(true);
    expect(checked.obj).toContain(ran);
  } finally {
    await post(root, 'conf/saveCmd', before);
    expect(await readPaths()).toEqual(before);
  }
});

test('loadOrg rejects other path', async () => {
  const response = await post(limited, 'conf/loadOrg', { nginxPath: path.join(E577, 'other.conf') });
  expect(response.success).toBe(false);
  expect(response.msg).toBe(messages['confStr.nginxPathInvalid']);
  expect(JSON.stringify(response)).not.toContain('e577-other');
});

test('changeLang ignores unknown value', async () => {
  originalLang = (await (await root.get('/adminPage/i18n')).json()).obj.lang;
  expect(typeof originalLang).toBe('string');
  expect((await post(root, 'login/changeLang', { lang: 'xx' })).success).toBe(true);
  const page = await rootCtx.newPage();
  try {
    await page.goto('/adminPage/conf');
    await expect(page.locator('#app h1')).toBeVisible();
    expect((await (await root.get('/adminPage/i18n')).json()).obj.lang).toBe(originalLang);
  } finally {
    await page.close();
  }
});

const certContent = name => name.endsWith('.key') ? PEM_KEY : PEM_CERT;

async function uploadCertFile(name) {
  const url = '/adminPage/main/upload';
  const file = { name, mimeType: 'application/octet-stream', buffer: Buffer.from(certContent(name)) };
  // 私鑰不進 trace
  const response = name.endsWith('.key')
    ? await untraced(root, url, { method: 'POST', file })
    : await apiPost(root, url, { multipart: { file } });
  const result = await response.json();
  expect(result.success).toBe(true);
  expect(path.basename(result.obj)).toBe(name);
  expect(path.basename(path.dirname(result.obj))).toMatch(/^[0-9a-f-]{36}$/);
  uploaded.push(result.obj);
  return result.obj;
}

async function addCert(domain, pem, key) {
  const result = await post(root, 'cert/addOver', { type: '1', domain, pem, key });
  if (result.success) certIds.push(result.obj.id);
  return result;
}

test('cert addOver moves uploaded files', async () => {
  const pem = await uploadCertFile('e577.pem');
  const key = await uploadCertFile('e577.key');
  const result = await addCert('e577-a.example.com', pem, key);
  expect(result.success).toBe(true);
  expect(result.obj.pem).toMatch(/cert\/e577-a\.example\.com\/e577\.pem$/);
  expect(fs.existsSync(pem)).toBe(false);
  expect(fs.existsSync(key)).toBe(false);
});

test('cert addOver rejects unissued tmp file', async () => {
  const issued = await uploadCertFile('e577.key');
  const unissued = path.join(path.dirname(issued), 'x.pem');
  fs.writeFileSync(unissued, 'e577-x');
  for (const [pem, key] of [[unissued, issued], [issued, unissued]]) {
    const result = await addCert('e577-b.example.com', pem, key);
    expect(result.success).toBe(false);
    expect(result.msg).toBe(messages['certStr.uploadInvalid']);
    expect(fs.existsSync(issued)).toBe(true);
    expect(fs.existsSync(unissued)).toBe(true);
  }
});

test('cert addOver rejects domain path', async () => {
  const pem = await uploadCertFile('e577.pem');
  const key = await uploadCertFile('e577.key');
  const result = await addCert('../e577-out', pem, key);
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['certStr.domainPathInvalid']);
  expect(fs.existsSync(path.join(TEST_DATA_DIR, 'e577-out'))).toBe(false);
  expect(fs.existsSync(pem)).toBe(true);
  expect(fs.existsSync(key)).toBe(true);
});

test('cert addOver preserves separate uploads with the same filename', async () => {
  const pem = await uploadCertFile('e577-bundle');
  const key = await uploadCertFile('e577-bundle');
  expect(pem).not.toBe(key);
  const result = await addCert('e577-c.example.com', pem, key);
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['certStr.error5']);
  expect(fs.readFileSync(pem, 'utf8')).toBe(certContent('e577-bundle'));
  expect(fs.readFileSync(key, 'utf8')).toBe(certContent('e577-bundle'));
  expect(fs.existsSync(path.join(TEST_DATA_DIR, 'cert', 'e577-c.example.com'))).toBe(false);
});

test('cert addOver preserves the manual side when an upload has the same destination', async () => {
  const domain = 'e577-mixed.example.com';
  const issued = await uploadCertFile('bundle');
  const dir = path.join(TEST_DATA_DIR, 'cert', domain);
  const manual = path.join(dir, 'bundle');
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(manual, 'existing certificate');
    for (const [pem, key] of [[issued, manual], [manual, issued]]) {
      const result = await addCert(domain, pem, key);
      expect(result.success).toBe(false);
      expect(result.msg).toBe(messages['certStr.error5']);
      expect(fs.readFileSync(manual, 'utf8')).toBe('existing certificate');
      expect(fs.readFileSync(issued, 'utf8')).toBe(certContent('bundle'));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('manual certificate entries validate every domain before saving', async () => {
  const { pem, key } = copyPemPair(E577, 'manual.pem', 'manual.key');
  for (const [domain, accepted] of [
    ['a.example.com,,b.example.com', false], ['../x', false], ['a;b', false],
    ['a\nb', false], ['-a.example.com', false],
    ['a.example.com,b.example.com', true], ['*.example.com', true],
  ]) {
    const response = await apiPost(root, '/adminPage/cert/addOver', { form: { type: '1', domain, pem, key } });
    expect(response.status()).toBe(200);
    const result = await response.json();
    if (result.success) certIds.push(result.obj.id);
    expect(result.success).toBe(accepted);
    if (accepted) {
      expect(result.obj.domain).toBe(domain);
      expect(result.obj.pem).toBe(pem);
      expect(result.obj.key).toBe(key);
    } else {
      expect(result.msg).toBe(messages['certStr.domainPathInvalid']);
    }
  }
});

test('setAutoRenew updates only the renewal flag', async () => {
  const { pem, key } = copyPemPair(E577, 'renew.pem', 'renew.key');
  const cert = (await addCert('renew-flag.example.com', pem, key)).obj;
  const change = await post(root, 'cert/setAutoRenew', { id: cert.id, autoRenew: '1', domain: 'changed.example.com', type: '2' });
  expect(change.success).toBe(true);
  const detail = (await post(root, 'cert/detail', { id: cert.id })).obj;
  expect(detail.autoRenew).toBe(1);
  expect(detail.domain).toBe(cert.domain);
  expect(detail.type).toBe(1);
});

test('deleting one ACME record preserves the shared certificate until its last owner is deleted', async () => {
  const firstDomain = 'e577-shared.example.com';
  const directory = path.join(TEST_DATA_DIR, '.acme.sh', firstDomain + '_ecc');
  fs.mkdirSync(directory);
  try {
    const chain = path.join(directory, 'fullchain.cer');
    fs.writeFileSync(chain, 'shared certificate fixture');
    const ids = [];
    for (const name of ['one', 'two']) {
      const result = await post(root, 'cert/addOver', {
        type: '2', encryption: 'ECC', domain: firstDomain + ',' + name + '.example.com',
      });
      expect(result.success).toBe(true);
      ids.push(result.obj.id);
      certIds.push(result.obj.id);
    }
    expect((await post(root, 'cert/del', { id: ids[0] })).success).toBe(true);
    expect(fs.readFileSync(chain, 'utf8')).toBe('shared certificate fixture');
    expect((await post(root, 'cert/del', { id: ids[1] })).success).toBe(true);
    expect(fs.existsSync(directory)).toBe(false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
