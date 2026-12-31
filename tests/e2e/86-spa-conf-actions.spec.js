const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { login, csrfPost, BASE_URL } = require('./helpers');
const { builtInText, dictionaryText, expectStaysOnLoadFailure, expectStaysOnReadFailure } = require('./fixtures/load-failure');

const p = '/adminPage/conf';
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
  await expect(main(page)).toHaveCSS('border-top-color', 'rgb(198, 97, 63)');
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

test('test connectivity no target', async ({ page }) => {
  await page.route('**/adminPage/conf/testConnectivity', route => route.fulfill({ json: { success: true, obj: [] } }));
  await open(page);
  await action(page, 'test-conn').click({ timeout: 3000 });
  await expect(page.locator('.ant-message')).toContainText(messages['confStr.testConnNoTarget']);
});

async function mockAction(page, name, json) {
  await page.route('**/adminPage/conf/' + name, route => route.fulfill({ json }));
}
async function validPaths(page) {
  await page.locator('#conf-nginxExe').fill('nginx');
}
const resultDialog = page => page.locator('.conf-result-dialog .ant-modal');
for (const [button, endpoint] of [['verify', 'checkDetail'], ['reload', 'reload']]) {
  test(button + ' front checks', async ({ page }) => {
    await open(page);
    let calls = 0;
    page.on('request', r => { if (r.url().endsWith('/conf/' + endpoint)) calls++; });
    for (const [pathValue, exe, base, key] of [
      ['', 'nginx', '', 'jserror2'], [nginxPath, '', '', 'jserror3'], [nginxPath, '/usr/sbin/nginx', '', 'jserror4'],
    ]) {
      await page.locator('#conf-nginxPath').fill(pathValue);
      await page.locator('#conf-nginxExe').fill(exe);
      await page.locator('#conf-nginxDir').fill(base);
      await action(page, button).click();
      await expect(page.locator('.ant-message')).toContainText(messages['confStr.' + key]);
    }
    expect(calls).toBe(0);
  });
}
test('check diagnostics cards', async ({ page }) => {
  await mockAction(page, 'checkDetail', { success: true, obj: { passed: false, timedOut: false,
    html: "<span class='blue'>nginx -t</span><br>" + messages['confStr.verifyFail'] + '<br>unknown directive "foo"<br>host not found in upstream "bar"' } });
  await open(page);
  await validPaths(page);
  await action(page, 'verify').click();
  await expect(resultDialog(page).locator('.nginx-result-cmd')).toHaveText('nginx -t');
  await expect(resultDialog(page)).toContainText(messages['confStr.verifyFail']);
  await expect(resultDialog(page).locator('.diag-card code')).toHaveText(['foo', 'bar']);
});
test('check output literal', async ({ page }) => {
  const literal = '<img src=x onerror=window.__x=1>';
  const tag = "<span class='green'>OK</span>";
  await mockAction(page, 'checkDetail', { success: true, obj: { passed: false, timedOut: false, html: 'unknown directive "' + literal + '"<br>' + tag } });
  await open(page);
  await validPaths(page);
  await action(page, 'verify').click();
  await expect(resultDialog(page).locator('code')).toHaveText(literal);
  await expect(resultDialog(page).locator('.nginx-result-body')).toContainText(tag);
  await expect(resultDialog(page).locator('img,.green')).toHaveCount(0);
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
});
test('check falls back to check on 404', async ({ page }) => {
  await page.route('**/adminPage/conf/checkDetail', r => r.fulfill({ status: 404 }));
  await mockAction(page, 'check', { success: true, obj: 'unknown directive "foo"' });
  await open(page);
  await validPaths(page);
  await action(page, 'verify').click();
  await expect(resultDialog(page).locator('code')).toHaveText('foo');
});
for (const [button, endpoint] of [['verify','check'],['reload','reload']]) {
  test(button + ' failure msg', async ({ page }) => {
    await page.route('**/adminPage/conf/checkDetail', r => r.fulfill({ status: 404 }));
    await open(page);
    await validPaths(page);
    for (const msg of ['M', '']) {
      await mockAction(page, endpoint, { success: false, msg });
      await action(page, button).click();
      const dialog = page.locator('.ant-modal-confirm:visible');
      await expect(dialog).toContainText(msg || messages['commonStr.errorInfo']);
      await dialog.locator('button').click();
    }
  });
}
test('check ai button conditions', async ({ page }) => {
  await open(page);
  await validPaths(page);
  for (const [ready, timedOut, visible] of [[true,false,true],[true,true,false],[false,false,false]]) {
    await page.evaluate(ready => { if (ready) window.__nwuAiFixReady = true; else delete window.__nwuAiFixReady; }, ready);
    await mockAction(page, 'checkDetail', { success: true, obj: { passed: false, timedOut, html: 'result' } });
    await action(page, 'verify').click();
    await expect(resultDialog(page)).toBeVisible();
    await expect(action(page, 'ai-fix')).toHaveCount(visible ? 1 : 0);
    await resultDialog(page).locator('.ant-modal-close').click();
  }
});
test('reload pid diagnosis', async ({ page }) => {
  await mockAction(page, 'reload', { success: true, obj: "<span class='blue'>nginx -s reload</span><br>failed<br>nginx: [error] open() /run/nginx.pid failed" });
  await open(page);
  await validPaths(page);
  await action(page, 'reload').click();
  await expect(resultDialog(page).locator('.nginx-result-cmd')).toHaveText('nginx -s reload');
  await expect(resultDialog(page).locator('.diag-card')).toContainText(messages['confStr.diagPidError']);
});
test('test connectivity table', async ({ page }) => {
  const row = { server: '<b>s</b>', location: '/', destination: 'host:80', status: 'OK' };
  await mockAction(page, 'testConnectivity', { success: true, obj: [row, { ...row, status: 'FAIL' }] });
  await open(page);
  await action(page, 'test-conn').click();
  const modal = page.locator('.ant-modal:visible');
  await expect(modal.locator('tr.ant-table-row')).toHaveCount(2);
  await expect(modal.locator('.conn-fail td').first()).toHaveCSS('background-color', 'rgb(250, 243, 227)');
  await expect(modal).toContainText('1 OK / 1 FAIL');
  await expect(modal.locator('.conn-fail td').first()).toHaveText('<b>s</b>');
});
async function replace(page, ok = true) {
  await action(page, 'replace').click();
  const modal = page.locator('.ant-modal-confirm:visible');
  await expect(modal).toContainText(messages['confStr.replaceConfirm']);
  await modal.locator(ok ? '.ant-btn-primary' : '.ant-btn:not(.ant-btn-primary)').click();
}
test('replace failure literal', async ({ page }) => {
  await open(page);
  await mockAction(page, 'replace', { success: false, msg: '<b>x</b>' });
  await replace(page);
  await expect(page.locator('.ant-modal-confirm-error')).toContainText('<b>x</b>');
});
test('replace confirm and shape', async ({ page }) => {
  await open(page, true);
  const generated = await post(page, 'conf/loadConf');
  const backups = () => result(page.request.get('/adminPage/bak/pageData?curr=1&limit=10'));
  const before = (await backups()).count;
  const requests = [];
  page.on('request', r => { if (r.url().endsWith('/conf/replace')) requests.push(r); });
  await replace(page, false);
  expect(requests).toHaveLength(0);
  await replace(page);
  await expect(page.locator('.ant-message')).toContainText(messages['confStr.replaceSuccess']);
  const payload = JSON.parse(new URLSearchParams(requests[0].postData()).get('json'));
  expect(Object.keys(payload).sort()).toEqual(['nginxContent','nginxPath','subContent','subName']);
  expect(payload.subName).toEqual(generated.fileList.map(file => file.name));
  expect(payload.subContent.map(v => Buffer.from(v,'base64').toString())).toEqual(generated.fileList.map(file => file.conf));
  expect(Buffer.from(payload.nginxContent,'base64').toString()).toBe(await value(main(page)));
  await expect.poll(() => value(page.locator('.target-main > .code-editor .CodeMirror'))).toBe(await value(main(page)));
  expect((await backups()).count).toBe(before + 1);
});
test('replace sends collapsed sub edit', async ({ page }) => {
  await open(page, true);
  const sub = page.locator('.generated-subs .sub-file').first();
  const name = (await post(page, 'conf/loadConf')).fileList[0].name;
  await sub.locator('button').click();
  await set(sub.locator('.CodeMirror'), '# collapsed edit');
  await sub.locator('button').click();
  const sent = page.waitForRequest(r => r.url().endsWith('/conf/replace'));
  const responded = page.waitForResponse(r => r.url().endsWith('/conf/replace') && r.request().method() === 'POST');
  await replace(page);
  const payload = JSON.parse(new URLSearchParams((await sent).postData()).get('json'));
  expect(Buffer.from(payload.subContent[payload.subName.indexOf(name)],'base64').toString()).toBe('# collapsed edit');
  const body = await (await responded).json();
  expect(body.success, body.msg).toBe(true);
  await expect.poll(() => fs.readFileSync(path.join(dir, 'conf.d', name), 'utf8')).toBe('# collapsed edit');
});
test('replace saves a changed path first', async ({ page }) => {
  const otherPath = path.join(dir, 'e897-other.conf');
  try {
    fs.writeFileSync(otherPath, '# e897 other target\n');
    await open(page);
    const requests = [];
    page.on('request', r => requests.push(r));
    const paths = () => requests.map(r => new URL(r.url()).pathname);
    await page.locator('#conf-nginxPath').fill(otherPath);
    await replace(page, true);
    await expect(page.locator('.ant-message')).toContainText(messages['confStr.replaceSuccess']);
    const saved = paths().indexOf('/adminPage/conf/saveCmd');
    const replaced = paths().indexOf('/adminPage/conf/replace');
    expect(saved, 'saveCmd sent').toBeGreaterThanOrEqual(0);
    expect(replaced, 'replace sent').toBeGreaterThanOrEqual(0);
    expect(saved, 'saveCmd before replace').toBeLessThan(replaced);
    expect(JSON.parse(new URLSearchParams(requests[replaced].postData()).get('json')).nginxPath).toBe(otherPath);
    const edited = await value(main(page));
    await expect.poll(() => fs.readFileSync(otherPath, 'utf8')).toBe(edited);
  } finally {
    fs.rmSync(otherPath, { force: true });
  }
});
test('replace in edit mode exits', async ({ page }) => {
  await open(page);
  await confirm(page, 'edit-mode');
  await set(main(page), '# edited');
  await replace(page);
  await expect(action(page, 'edit-mode')).toBeVisible();
  await expect.poll(() => value(main(page))).toBe((await post(page, 'conf/loadConf')).conf);
});

const mockConf = (page, endpoint, body) => page.route('**/conf/' + endpoint, route => route.fulfill({ json: body }));
async function cmdDialog(page, name = 'stop') {
  await action(page, name).click();
  return page.getByRole('dialog', { name: messages['confStr.runCmd'] });
}
const submitCmd = dialog => dialog.locator('.ant-modal-footer .ant-btn-primary').click();
test('stop dialog options', async ({ page }) => {
  await open(page);
  const { nginxExe, nginxDir } = await data(page);
  const dlg = await cmdDialog(page);
  await expect(dlg.locator('label')).toHaveText([nginxExe + ' -s stop' + (nginxDir ? ' -p ' + nginxDir : ''), 'pkill nginx',
    'taskkill /f /im nginx.exe', 'systemctl stop nginx', 'service nginx stop', 'net stop nginx']);
});
test('last stop choice preselected', async ({ page }) => {
  await csrfPost(page, '/adminPage/conf/runCmd', { form: { cmd: 'systemctl stop nginx', type: 'cmdStop' } });
  await open(page);
  await expect((await cmdDialog(page)).getByRole('radio', { name: 'systemctl stop nginx' })).toBeChecked();
});
test('stop confirms start does not', async ({ page }) => {
  let calls = 0;
  await page.route('**/conf/runCmd', route => { calls++; return route.fulfill({ json: { success: true, obj: 'done' } }); });
  await open(page);
  await submitCmd(await cmdDialog(page));
  const confirm = page.locator('.ant-modal-confirm:visible');
  await expect(confirm).toContainText(messages['confStr.confirmStop']);
  await confirm.locator('.ant-btn:not(.ant-btn-primary)').click();
  expect(calls).toBe(0);
  await expect(confirm).toBeHidden();
  await submitCmd(await cmdDialog(page, 'start'));
  await expect.poll(() => calls).toBe(1);
});
test('run result and status refresh', async ({ page }) => {
  const statusTimes = [];
  let responseAt;
  page.on('response', r => { if (r.url().endsWith('/conf/runCmd')) responseAt = Date.now(); });
  page.on('request', r => { if (r.url().endsWith('/conf/nginxStatus')) statusTimes.push(Date.now()); });
  await mockConf(page, 'runCmd', { success: true, obj: "<span class='blue'>systemctl stop nginx</span><br>done" });
  await open(page);
  for (const normal of [false, true]) {
    const dlg = await cmdDialog(page);
    await dlg.getByRole('radio').nth(normal ? 0 : 3).check();
    await submitCmd(dlg);
    const before = statusTimes.length;
    const request = page.waitForRequest(r => r.url().endsWith('/conf/runCmd'));
    await page.locator('.ant-modal-confirm:visible .ant-btn-primary').click();
    expect(Object.fromEntries(new URLSearchParams((await request).postData()))).toMatchObject({ type: 'cmdStop', cmd: normal ? 'stopNormal' : 'systemctl stop nginx' });
    const output = page.locator('.conf-result-dialog:visible');
    await expect(output).toContainText('systemctl stop nginx');
    await expect(output).toContainText('done');
    await expect.poll(() => statusTimes.length, { timeout: 4000 }).toBe(before + 1);
    const elapsed = statusTimes[before] - responseAt;
    expect(elapsed).toBeGreaterThanOrEqual(2500);
    expect(elapsed).toBeLessThanOrEqual(3500);
    await output.locator('.ant-modal-footer button').click();
  }
});
test('run pid diagnosis', async ({ page }) => {
  await mockConf(page, 'runCmd', { success: true, obj: 'open() "/run/nginx.pid" failed' });
  await open(page);
  await submitCmd(await cmdDialog(page, 'start'));
  await expect(page.locator('.conf-result-dialog:visible')).toContainText(messages['confStr.diagPidError']);
});
test('run failures show msg', async ({ page }) => {
  await mockConf(page, 'getLastCmd', { success: false, msg: 'lookup failed' });
  await open(page);
  await action(page, 'start').click();
  await expect(page.locator('.ant-modal-confirm:visible')).toContainText('lookup failed');
  await page.locator('.ant-modal-confirm:visible button').click();
  await page.unroute('**/conf/getLastCmd');
  await mockConf(page, 'runCmd', { success: false });
  await submitCmd(await cmdDialog(page, 'start'));
  await expect(page.locator('.ant-modal-confirm:visible')).toContainText(messages['commonStr.errorInfo']);
});
test('radios keyboard', async ({ page }) => {
  await open(page);
  const radios = (await cmdDialog(page)).getByRole('radio');
  await radios.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(radios.nth(1)).toBeChecked();
});
test('nginx status stopped', async ({ page }) => {
  await open(page);
  await expect(page.locator('.spa-toolbar')).toContainText(messages['confStr.nginxStatus']);
  await expect(page.locator('.nginx-state-red')).toHaveText(messages['confStr.stopped']);
});
test('nginx status running and other', async ({ page }) => {
  await mockConf(page, 'nginxStatus', { success: true, obj: "status：<span class='green'>running</span>" });
  await open(page);
  await expect(page.locator('.nginx-state-green')).toHaveText('running');
  await mockConf(page, 'nginxStatus', { success: true, obj: '<b>x</b>' });
  await open(page);
  await expect(page.locator('.spa-toolbar')).toContainText('<b>x</b>');
  await expect(page.locator('.nginx-state-green,.nginx-state-red')).toHaveCount(0);
});
test('nginx status no polling', async ({ page }) => {
  let calls = 0;
  page.on('request', r => { if (r.url().endsWith('/conf/nginxStatus')) calls++; });
  await open(page);
  await page.waitForTimeout(10000);
  expect(calls).toBe(1);
});
test('ai apply to collapsed sub file', async ({ page }) => {
  await open(page, true);
  await validPaths(page);
  const generated = await post(page, 'conf/loadConf');
  const file = generated.fileList[0];
  const sub = page.locator('.generated-subs .sub-file').first();
  await expect(sub.locator('.CodeMirror')).toBeHidden();
  for (const isMain of [false, true]) {
    const original = (isMain ? generated.conf : file.conf).split('\n').find(line => line.trim());
    const replacement = '# replacement for ' + (isMain ? 'main' : 'sub');
    const request = page.waitForRequest(r => r.url().endsWith('/conf/checkDetail'));
    const handled = await page.evaluate(detail => {
      window.dispatchEvent(new CustomEvent('nwu:ai-conf-apply', { detail }));
      return detail.handled;
    }, { main: isMain, file: file.name, original, replacement, writtenBack: false, line: 1 });
    expect(handled).toBe(true);
    await request;
    const close = page.locator('.conf-result-dialog:visible .ant-modal-footer button').last();
    await close.click();
    if (!isMain) await sub.locator('button').click();
    const editor = isMain ? main(page) : sub.locator('.CodeMirror');
    await expect.poll(() => value(editor)).toContain(replacement);
    expect(await value(editor)).not.toContain(original);
    await expect(editor.locator('.CodeMirror-line').filter({ hasText: replacement }).first()).toBeVisible();
  }
});

test('default is Vue', async ({ page }) => {
  for (const url of [p, p + '?spa=1']) {
    await page.goto(url);
    await expect(page.locator('#app h1')).toHaveText(messages['menuStr.conf']);
    await expect(page.locator('#cmdForm,#nginxContent,script[src*="/js/adminPage/conf/index.js"],script[src*="base64.js"]')).toHaveCount(0);
  }
});

for (const [name, route, status, textOf] of [
  ['bundle 404 shows load failure', '**/js/spa/conf.js*', 404, dictionaryText],
  ['i18n 500 shows load failure', '**/adminPage/i18n', 500, builtInText],
]) {
  test(name, async ({ page }) => {
    const text = await textOf(page);
    await page.route(route, req => req.fulfill({ status }));
    await expectStaysOnLoadFailure(page, p, text, '#cmdForm');
  });
}

test('pageData 404 shows load error', async ({ page }) => {
  const text = await dictionaryText(page);
  await page.route('**/adminPage/conf/pageData', req => req.fulfill({ status: 404 }));
  await expectStaysOnReadFailure(page, p, text, '#cmdForm');
});

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const route = '**/adminPage/conf/pageData';
  await page.route(route, req => req.fulfill({ status: 500 }));
  await page.goto(p);
  const alert = page.locator('#app .ant-alert');
  await expect(alert).toContainText(messages['spaStr.loadFailed']);
  await page.unroute(route);
  const retry = alert.getByRole('button');
  expect((await retry.innerText()).replace(/\s/g, '')).toBe(messages['spaStr.reload'].replace(/\s/g, ''));
  await retry.click();
  await expect(main(page)).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test('replace output matches generated config', async ({ page }) => {
  const comparisonDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e551-cmp-'));
  const target = path.join(comparisonDir, 'nginx.conf');
  const subs = path.join(path.dirname(target), 'conf.d');
  const reset = () => {
    fs.rmSync(subs, { recursive: true, force: true });
    fs.mkdirSync(subs, { recursive: true });
    fs.writeFileSync(target, '# comparison baseline\n');
  };
  const snapshot = () => Object.fromEntries(['nginx.conf', ...fs.readdirSync(subs).sort().map(n => 'conf.d/' + n)]
    .map(n => [n, fs.readFileSync(path.join(path.dirname(target), n))]));
  const count = async () => (await result(page.request.get('/adminPage/bak/pageData?curr=1&limit=10'))).count;
  try {
    reset();
    await post(page, 'conf/saveCmd', { nginxPath: target, nginxExe: original.nginxExe, nginxDir: original.nginxDir });
    await post(page, 'conf/decompose', { decompose: 'true' });
    const generated = await post(page, 'conf/loadConf');
    expect(generated.fileList.length).toBeGreaterThanOrEqual(2);
    const before = await count();
    const expected = Object.fromEntries([['nginx.conf', generated.conf], ...generated.fileList.map(f => ['conf.d/' + f.name, f.conf])]
      .map(([name, text]) => [name, Buffer.from(text)]));
    await open(page, true);
    await replace(page);
    await expect.poll(count).toBe(before + 1);
    expect(snapshot()).toEqual(expected);
  } finally {
    fs.rmSync(comparisonDir, { recursive: true, force: true });
  }
});

test('english has no CJK', async ({ page }) => {
  const previous = (await result(page.request.get('/adminPage/i18n'))).lang;
  const lang = value => post(page, 'login/changeLang', { lang: value });
  const modals = page.locator('.ant-modal:visible');
  const check = async marker => {
    await expect(marker).toBeVisible();
    for (const panel of [page.locator('#app'), ...await modals.all()]) {
      expect(await panel.innerText()).not.toMatch(/[㐀-鿿]/);
    }
  };
  const close = async () => {
    const n = await modals.count();
    await modals.last().locator('.ant-modal-close').click();
    await expect(modals).toHaveCount(n - 1);
  };
  const confirmation = async (name, accept) => {
    await action(page, name).first().click();
    const dialog = page.locator('.ant-modal-confirm:visible');
    await check(dialog);
    await dialog.locator(accept ? '.ant-btn-primary' : '.ant-btn:not(.ant-btn-primary)').click();
    await expect(dialog).toBeHidden();
  };
  try {
    await lang('en_US');
    for (const content of ['# first', '# second']) {
      // Backup comparison finds the previous record using second-resolution timestamps.
      if (content === '# second') await page.waitForTimeout(1100);
      await post(page, 'conf/replace', { json: JSON.stringify({ nginxPath, nginxContent: Buffer.from(content).toString('base64'), subContent: [], subName: [] }) });
    }
    await mockAction(page, 'checkDetail', { success: true, obj: { passed: false, timedOut: false, html: 'unknown directive "foo"' } });
    await mockAction(page, 'reload', { success: true, obj: 'reload complete' });
    const row = { server: 'server', location: '/', destination: 'host:80', status: 'OK' };
    await mockAction(page, 'testConnectivity', { success: true, obj: [row, { ...row, status: 'FAIL' }] });
    await open(page);
    await validPaths(page);
    for (const [name, marker] of [['compare', 'table.diff'], ['verify', '.diag-card']]) {
      await action(page, name).click();
      await check(modals.locator(marker).first());
      await close();
    }
    await confirmation('replace', false);
    for (const [name, marker] of [['reload', '.nginx-result-body'], ['test-conn', 'tr.ant-table-row:nth-child(2)']]) {
      await action(page, name).click();
      await check(modals.locator(marker));
      await close();
    }
    await confirmation('edit-mode', true);
    await confirmation('exit-edit', true);
    await action(page, 'stop').click();
    await check(modals.getByRole('radio').first());
    await submitCmd(modals.last());
    const stop = page.locator('.ant-modal-confirm:visible');
    await check(stop);
    await stop.locator('.ant-btn:not(.ant-btn-primary)').click();
    await expect(stop).toBeHidden();
    await action(page, 'bak-open').click();
    await check(action(page, 'bak-content').first());
    for (const [name, marker] of [['bak-content', '.code-text'], ['bak-compare', 'table.diff']]) {
      await action(page, name).first().click();
      await check(modals.locator(marker));
      await close();
    }
    await confirmation('bak-restore', false);
    await confirmation('bak-clear', false);
  } finally { await lang(previous); }
});

test('new keys in three properties', () => {
  for (const suffix of ['', '_en_US', '_zh_TW']) {
    const lines = fs.readFileSync(path.resolve(__dirname, '../../src/main/resources/messages' + suffix + '.properties'), 'latin1').split(/\r?\n/);
    for (const key of ['confStr.replaceConfirm', 'bakStr.restoreConfdUnsupported']) {
      expect(lines.filter(line => line.split('=', 1)[0].trim() === key && line.includes('='))).toHaveLength(1);
    }
  }
});
