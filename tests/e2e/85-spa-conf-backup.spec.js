const fs = require('node:fs');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL, TEST_ADMIN } = require('./helpers');

let original;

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

async function savePaths(page, nginxPath) {
  const { nginxExe, nginxDir } = original;
  const saved = await post(page, 'conf/saveCmd', { nginxPath, nginxExe, nginxDir });
  expect(saved.nginxPath).toBe(nginxPath);
}

async function setupTarget(page, key) {
  const dir = '/tmp/e551-' + key;
  fs.mkdirSync(dir, { recursive: true });
  const nginxPath = dir + '/nginx.conf';
  fs.writeFileSync(nginxPath, 'events {}\n');
  await savePaths(page, nginxPath);
  return nginxPath;
}

test.beforeAll(async ({ browser }) => {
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
      await savePaths(page, original.nginxPath);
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

const restoreDir = '/tmp/e551-restore';
const linkTarget = '/tmp/e551-restore-target';
const confd = restoreDir + '/conf.d';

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
  for (const dir of [restoreDir, linkTarget]) fs.rmSync(dir, { recursive: true, force: true });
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
