const fs = require('node:fs');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL } = require('./helpers');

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
