const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL } = require('./helpers');

const p = '/adminPage/conf?spa=1';
const action = (page, name) => page.locator('[data-action="' + name + '"]');
const main = page => page.locator('.generated-main .CodeMirror').first();
const value = editor => editor.evaluate(el => el.CodeMirror.getValue());
const set = (editor, text) => editor.evaluate((el, text) => el.CodeMirror.setValue(text), text);
async function result(response) {
  const body = await (await response).json();
  expect(body.success, body.msg).toBe(true);
  return body.obj;
}
const post = (page, route, form = {}) => result(csrfPost(page, '/adminPage/' + route, { form }));
const data = page => result(page.request.get('/adminPage/conf/pageData'));
let root, original, dir, nginxPath, messages;
const ids = [];
test.beforeAll(async ({ browser }) => {
  root = await browser.newPage({ baseURL: BASE_URL });
  await login(root);
  original = await data(root);
  messages = (await result(root.request.get('/adminPage/i18n'))).messages;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e551-actions-'));
  nginxPath = path.join(dir, 'nginx.conf');
  fs.writeFileSync(nginxPath, '# target main\n');
  for (const [idx, listen] of ['16671', '16672'].entries()) {
    const serverName = 'e551-actions-' + idx + '.test';
    await post(root, 'server/addOver', {
      serverJson: JSON.stringify({ listen, serverName, proxyType: 0 }), locationJson: '[]', serverParamJson: '[]',
    });
    const servers = await result(root.request.get('/adminPage/server/pageData?keywords=' + serverName));
    const server = servers.records.find(row => row.serverName === serverName && row.listen === listen);
    expect(server).toBeDefined();
    ids.push(server.id);
  }
});
test.afterAll(async () => {
  try {
    for (const id of ids) await post(root, 'server/del', { id });
    if (original) {
      await post(root, 'conf/decompose', { decompose: String(original.decompose) });
      const missing = original.nginxPath && !fs.existsSync(original.nginxPath);
      if (missing) fs.writeFileSync(original.nginxPath, '', { flag: 'wx' });
      try { await post(root, 'conf/saveCmd', { nginxExe: original.nginxExe, nginxDir: original.nginxDir, nginxPath: original.nginxPath }); }
      finally { if (missing) fs.unlinkSync(original.nginxPath); }
    }
  } finally {
    await root?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});
test.beforeEach(async ({ page }) => {
  await login(page);
  await post(page, 'conf/saveCmd', { nginxExe: original.nginxExe, nginxDir: original.nginxDir, nginxPath });
  await post(page, 'conf/decompose', { decompose: 'false' });
});
async function open(page, split = false) {
  if (split) await post(page, 'conf/decompose', { decompose: 'true' });
  await page.goto(p);
  await expect(main(page)).toBeVisible();
  await expect.poll(() => value(main(page))).toBe((await post(page, 'conf/loadConf')).conf);
  await expect(action(page, 'edit-mode')).toBeEnabled();
}
async function confirm(page, name, ok = true) {
  await action(page, name).click();
  const dialog = page.locator('.ant-modal-confirm:visible');
  await expect(dialog).toContainText(messages['confStr.' + (name === 'edit-mode' ? 'editModeConfirm' : 'exitEditConfirm')]);
  await dialog.locator(ok ? '.ant-btn-primary' : '.ant-btn:not(.ant-btn-primary)').click();
}
test('left generated config', async ({ page }) => {
  await open(page);
  await expect(page.getByText(messages['confStr.build'] + '：' + (await data(page)).tmp, { exact: true })).toBeVisible();
  await expect.poll(() => value(main(page))).toBe((await post(page, 'conf/loadConf')).conf);
  expect(await main(page).evaluate(el => el.CodeMirror.getOption('readOnly'))).toBe(false);
  await set(main(page), '# edited');
  expect(await value(main(page))).toBe('# edited');
});
test('left sub files editable', async ({ page }) => {
  await open(page, true);
  const subs = page.locator('.generated-subs .sub-file');
  const generated = await post(page, 'conf/loadConf');
  expect(generated.fileList.length).toBeGreaterThanOrEqual(2);
  await expect(subs.locator('.sub-title')).toHaveText(generated.fileList.map(f => f.name + ' ▼'));
  const first = subs.first(), cm = first.locator('.CodeMirror');
  await expect(cm).toBeHidden();
  await first.locator('button').click();
  expect(await cm.evaluate(el => el.CodeMirror.getOption('readOnly'))).toBe(false);
  await set(cm, '# edited sub');
  expect(await value(cm)).toBe('# edited sub');
});
test('decompose switch', async ({ page }) => {
  await open(page);
  const sw = page.getByRole('switch', { name: messages['confStr.decompose'] });
  await expect(sw).toHaveAttribute('aria-checked', String((await data(page)).decompose));
  await expect(sw).toContainText(messages['commonStr.close']);
  const sent = page.waitForRequest(req => req.url().endsWith('/conf/decompose'));
  await sw.click();
  expect(new URLSearchParams((await sent).postData()).get('decompose')).toBe('true');
  await expect(sw).toContainText(messages['commonStr.open']);
  for (const panel of ['generated', 'target']) await expect(page.locator('.' + panel + '-subs .sub-title').first()).toBeVisible();
  await sw.click();
  await expect(page.locator('.generated-subs, .target-subs')).toHaveCount(0);
});
test('decompose blocked in edit mode', async ({ page }) => {
  await open(page);
  await confirm(page, 'edit-mode');
  const requests = [];
  page.on('request', r => { if (r.url().endsWith('/conf/decompose')) requests.push(r.url()); });
  const sw = page.getByRole('switch');
  await sw.click();
  await expect(page.locator('.ant-message')).toContainText(messages['confStr.exitEditConfirm']);
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  expect(requests).toEqual([]);
});
test('edit mode enter and exit', async ({ page }) => {
  await open(page, true);
  const target = await post(page, 'conf/loadOrg', { nginxPath });
  await confirm(page, 'edit-mode');
  await expect(page.locator('.edit-mode-banner')).toContainText(messages['confStr.editModeActive']);
  await expect(action(page, 'edit-mode')).toBeHidden();
  await expect(action(page, 'exit-edit')).toBeVisible();
  await expect.poll(() => value(main(page))).toBe(target.conf);
  for (const file of target.fileList) {
    const sub = page.locator('.generated-subs .sub-file').filter({ has: page.getByRole('button', { name: file.name + ' ▼', exact: true }) });
    await expect.poll(() => value(sub.locator('.CodeMirror'))).toBe(file.conf);
  }
  await expect(main(page)).toHaveCSS('border-top-width', '2px');
  await expect(main(page)).toHaveCSS('border-top-color', 'rgb(255, 87, 34)');
  await confirm(page, 'exit-edit');
  await expect(main(page)).toHaveCSS('border-top-width', '1px');
  await expect.poll(() => value(main(page))).toBe((await post(page, 'conf/loadConf')).conf);
});
test('edit mode cancel keeps state', async ({ page }) => {
  await open(page);
  const generated = await value(main(page));
  await confirm(page, 'edit-mode', false);
  await expect(action(page, 'edit-mode')).toBeVisible();
  expect(await value(main(page))).toBe(generated);
  await confirm(page, 'edit-mode');
  await confirm(page, 'exit-edit', false);
  await expect(action(page, 'exit-edit')).toBeVisible();
  expect(await value(main(page))).toBe((await post(page, 'conf/loadOrg', { nginxPath })).conf);
});
test('compare titles and content', async ({ page }) => {
  await open(page);
  await expect.poll(() => value(page.locator('.target-main > .code-editor .CodeMirror'))).toBe('# target main\n');
  await set(main(page), '# changed main\n');
  const requests = [];
  page.on('request', r => { if (new URL(r.url()).pathname.includes('/adminPage/conf/')) requests.push(new URL(r.url()).pathname); });
  await action(page, 'compare').click();
  const diff = page.locator('table.diff');
  await expect(diff.locator('th.texttitle')).toHaveText([messages['confStr.target'], messages['confStr.build']]);
  await expect(diff.locator('td.replace')).toHaveText(['# target main', '# changed main']);
  expect(requests).toEqual([]);
  await page.locator('.ant-modal-close:visible').click();
  await page.locator('#conf-nginxDir').evaluate(input => {
    input.addEventListener('input', () => { input.dataset.editedAt = String(performance.now()); }, { once: true });
  });
  await page.locator('#conf-nginxDir').fill(dir);
  const elapsed = await action(page, 'compare').evaluate(button => {
    const elapsed = performance.now() - Number(document.querySelector('#conf-nginxDir').dataset.editedAt);
    button.click();
    return elapsed;
  });
  expect(elapsed).toBeLessThan(300);
  await expect(diff).toBeVisible();
  expect(requests).toEqual(['/adminPage/conf/saveCmd']);
});
