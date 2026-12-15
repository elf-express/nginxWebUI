const fs = require('node:fs');
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, loginAs, newSessionAs, apiPost } = require('./helpers');

test.describe.configure({ mode: 'serial' });

let root, context, originalPaths, messages;

async function post(route, form = {}) {
  const response = await apiPost(root, '/adminPage/' + route, { form });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function readPaths() {
  const page = await context.newPage();
  try {
    await page.goto('/adminPage/conf');
    return {
      nginxExe: await page.locator('#nginxExe').inputValue(),
      nginxDir: await page.locator('#nginxDir').inputValue(),
    };
  } finally {
    await page.close();
  }
}

test.beforeAll(async ({ browser }) => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  context = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
  originalPaths = await readPaths();
  expect((await post('monitor/addNginxGiudeOver', { nginxExe: '', nginxDir: '' })).success).toBe(true);
});

test.afterAll(async () => {
  try {
    if (originalPaths) {
      expect((await post('monitor/addNginxGiudeOver', originalPaths)).success).toBe(true);
      expect(await readPaths()).toEqual(originalPaths);
    }
  } finally {
    await context?.close();
    await root?.dispose();
  }
});

test('reload with empty nginxExe is rejected', async () => {
  const result = await post('conf/reload');
  expect(result.success).toBe(false);
  expect(result.msg).toBe(messages['confStr.nginxPathInvalid']);
});

test('startNormal with empty nginxExe is not available', async () => {
  const type = 'cmdStart';
  const isolatedDocker = fs.existsSync('/.dockerenv') && fs.readlinkSync('/proc/self/ns/pid') !== 'pid:[4026531836]';
  expect(isolatedDocker || process.env.RUNNER_ENVIRONMENT === 'github-hosted',
    'Run nginx start/stop checks inside an isolated Docker container or a GitHub-hosted runner').toBe(true);
  const baseline = 'pkill nginx';
  expect((await post('conf/runCmd', { type, cmd: baseline })).success).toBe(true);
  expect(await post('conf/getLastCmd', { type })).toMatchObject({ success: true, obj: baseline });
  const result = await post('conf/runCmd', { type, cmd: 'startNormal' });
  expect(result.success).toBe(true);
  expect(result.obj).toBe(messages['confStr.notAvailableCmd']);
  expect(await post('conf/getLastCmd', { type })).toMatchObject({ success: true, obj: baseline });
});

test('checkBase with empty nginxExe fails without running', async () => {
  const result = await post('conf/checkBase');
  expect(result.success).toBe(false);
  expect(result.msg).toContain(messages['confStr.verifyFail']);
  expect(result.msg).not.toContain(messages['confStr.nginxPathInvalid']);
});
