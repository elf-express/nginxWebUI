const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, apiPost, loginAs, createLimitedAdmin, newSessionAs } = require('./helpers');

test.describe.configure({ mode: 'serial' });

const E577 = path.join(TEST_DATA_DIR, 'e577');
let root, limited, limitedId, rootCtx, orig, messages, originalLang;

async function post(api, route, form = {}) {
  return (await apiPost(api, '/adminPage/' + route, { form })).json();
}

async function readPaths() {
  const page = await rootCtx.newPage();
  try {
    await page.goto('/adminPage/conf');
    const paths = {};
    for (const key of ['nginxExe', 'nginxDir', 'nginxPath']) {
      paths[key] = await page.locator('#' + key).inputValue();
    }
    return paths;
  } finally {
    await page.close();
  }
}

test.beforeAll(async ({ browser }) => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  const account = { name: 'e577-limited', pass: 'E577-fixture-2026' };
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
    fs.rmSync(E577, { recursive: true, force: true });
    if (limitedId) await post(root, 'admin/del', { id: limitedId });
    await rootCtx?.close();
    await limited?.dispose();
    await root?.dispose();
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
    const response = await apiPost(limited, '/adminPage/conf/runCmd', { form: { type, cmd: 'startNormal' } });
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
        await page.goto('/adminPage/conf');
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
  const response = await post(limited, 'monitor/addNginxGiudeOver', {
    nginxDir: '', nginxExe: 'nginx$(id)',
  });
  expect(response.success).toBe(false);
  expect(response.msg).toBe(messages['confStr.nginxPathInvalid']);
  expect(await readPaths()).toEqual(before);
});

test('legacy replace and reload original still work', async () => {
  const page = await rootCtx.newPage();
  try {
    await page.goto('/adminPage/conf');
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
    await page.goto('/adminPage/conf');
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
    expect(await page.evaluate(() => window.e577Errors)).toEqual([]);
  } finally {
    await post(root, 'conf/saveCmd', { nginxPath: path.join(E577, 'nginx.conf') });
    await page.close();
  }
});

test('replace rejects other path', async () => {
  const other = path.join(E577, 'other.conf');
  const result = await post(limited, 'conf/replace', {
    json: JSON.stringify({ nginxPath: other, nginxContent: '', subName: [], subContent: [] }),
  });
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['confStr.nginxPathInvalid']);
  expect(fs.readFileSync(other, 'utf8')).toBe('e577-other');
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
    await expect(page.locator('#nginxPath')).toBeVisible();
    expect((await (await root.get('/adminPage/i18n')).json()).obj.lang).toBe(originalLang);
  } finally {
    await page.close();
  }
});
