/**
 * E-383：生成 conf 頁 nginx -t 失敗時交給 AI 修正。
 * 假 OpenAI 相容服務（固定回覆）+ 假 nginx（遇到 ai_e2e_broken 回 unknown directive）。
 * 會改 nginx 路徑、AI 設定與一筆 http 參數，afterAll 全部還原。
 * 全程不得呼叫 reload 端點（不重新載入 nginx）。
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { login, csrfPost, TEST_DATA_DIR } = require('./helpers');
const { startFakeOpenAi } = require('./fixtures/fake-openai');

const FAKE_DIR = path.join(__dirname, 'fixtures', 'fake-nginx');
const FAKE_EXE = path.join(FAKE_DIR, process.platform === 'win32' ? 'nginx.cmd' : 'nginx').replace(/\\/g, '/');
const WORK_DIR = `${TEST_DATA_DIR}/ai-fix`;
const BROKEN = 'ai_e2e_broken on;';
const FIXED = 'ai_e2e_fixed on;';
const FIX_REPLY = JSON.stringify({ explanation: 'ai_e2e_broken is not an nginx directive.', original: BROKEN, replacement: FIXED });
const EDIT_CONF = `events {\n}\nhttp {\n    ${BROKEN}\n}\n`;

const cjk = (text) => new RegExp(`^${[...text].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')}$`);

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

async function setLang(page, lang) {
  expect((await (await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } })).json()).success).toBe(true);
}

async function openConf(page) {
  await page.goto('/adminPage/conf');
  await page.waitForSelector('.CodeMirror');
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
}

async function aiReady(page) {
  await page.waitForFunction(() => window.__nwuAiFixReady === true);
}

async function enterEditModeWith(page, text) {
  await page.locator('button[onclick="enterEditMode()"]').click();
  await page.locator('.layui-layer-dialog .layui-layer-btn0').click();
  await page.evaluate((t) => cmLeft.setValue(t), text);
}

async function checkAndOpenDialog(page) {
  await page.locator('button[onclick="check()"]').click();
  const dialog = page.locator('.layui-layer-dialog').last();
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 記錄 AI 端點（不含 status）與 reload 端點的請求 */
function watchRequests(page) {
  const seen = { ai: [], reload: [] };
  page.on('request', (r) => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith('/adminPage/ai/') && !p.endsWith('/status')) seen.ai.push(p);
    if (/\/(reload|runCmd)$/.test(p)) seen.reload.push(p);
  });
  return seen;
}

async function httpIds(page, names) {
  await page.goto('/adminPage/http');
  await page.waitForSelector('table');
  return page.evaluate((wanted) => Array.from(document.querySelectorAll('tr'))
    .filter((tr) => { const cell = tr.querySelectorAll('td')[1]; return cell && wanted.includes(cell.textContent.trim()); })
    .map((tr) => tr.querySelector('input[name="ids"]').value), names);
}

async function deleteHttpRows(page, names) {
  for (const id of await httpIds(page, names)) await csrfPost(page, '/adminPage/http/del', { form: { id } });
}

async function httpRow(page, id) {
  return (await (await csrfPost(page, '/adminPage/http/detail', { form: { id } })).json()).obj;
}

async function enableAi(page, url) {
  await csrfPost(page, '/adminPage/admin/updateAiSetting', { form: { baseUrl: url, model: 'e2e-model', apiKey: '', timeoutSeconds: '30', clearApiKey: 'true' } });
}

test.describe.serial('生成 conf 頁交給 AI 修正（E-383）', () => {
  let fake;
  let saved;
  let reloads = [];

  test.beforeAll(async ({ browser }) => {
    fake = await startFakeOpenAi();
    fake.state.reply = FIX_REPLY;
    fs.mkdirSync(WORK_DIR, { recursive: true });
    fs.writeFileSync(`${WORK_DIR}/nginx.conf`, '');
    if (process.platform !== 'win32') fs.chmodSync(path.join(FAKE_DIR, 'nginx'), 0o755);
    const page = await browser.newPage();
    await login(page);
    await page.goto('/adminPage/conf');
    saved = await page.evaluate(() => ({ nginxPath: $('#nginxPath').val(), nginxExe: $('#nginxExe').val(), nginxDir: $('#nginxDir').val() }));
    await csrfPost(page, '/adminPage/conf/saveCmd', { form: { nginxPath: `${WORK_DIR}/nginx.conf`, nginxExe: '', nginxDir: WORK_DIR } });
    await csrfPost(page, '/adminPage/monitor/addNginxGiudeOver', { form: { nginxDir: WORK_DIR, nginxExe: FAKE_EXE } });
    await csrfPost(page, '/adminPage/http/addOver', { form: { name: 'ai_e2e_broken', value: 'on', unit: '', enable: 'true' } });
    await enableAi(page, fake.url);
    await page.close();
  });

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page);
    await setLang(page, 'zh');
    await deleteHttpRows(page, ['ai_e2e_broken', 'ai_e2e_fixed']);
    await csrfPost(page, '/adminPage/admin/updateAiSetting', { form: { baseUrl: '', model: '', apiKey: '', timeoutSeconds: '', clearApiKey: 'true' } });
    await csrfPost(page, '/adminPage/conf/saveCmd', { form: { nginxPath: saved.nginxPath || '', nginxExe: '', nginxDir: saved.nginxDir || '' } });
    await csrfPost(page, '/adminPage/monitor/addNginxGiudeOver', { form: { nginxDir: saved.nginxDir || '', nginxExe: saved.nginxExe || '' } });
    await page.close();
    await fake.close();
  });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    reloads = [];
    page.on('request', (r) => { if (/\/(reload|runCmd)$/.test(new URL(r.url()).pathname)) reloads.push(r.url()); });
    await login(page);
  });

  test.afterEach(async () => {
    expect(reloads, '任何情況都不得呼叫 reload 或 runCmd').toEqual([]);
  });

  test('一般模式：顯示改前改後，套用前編輯器與資料庫不變，套用後寫回並自動重新檢查', async ({ page }) => {
    const m = await messages(page);
    const seen = watchRequests(page);
    const before = fake.state.requests.length;
    const [id] = await httpIds(page, ['ai_e2e_broken']);
    expect(id).toBeTruthy();
    await openConf(page);
    await aiReady(page);
    await expect.poll(() => page.evaluate(() => cmLeft.getValue())).toContain(BROKEN);
    const editorBefore = await page.evaluate(() => cmLeft.getValue());

    const dialog = await checkAndOpenDialog(page);
    await expect(dialog).toContainText(m['confStr.verifyFail']);
    const fixBtn = dialog.getByRole('button', { name: m['aiStr.fixButton'] });
    await expect(fixBtn).toHaveAttribute('type', 'button');
    const fixResponse = page.waitForResponse((r) => r.url().includes('/adminPage/ai/fixConf'));
    await fixBtn.click();
    const fix = (await (await fixResponse).json()).obj;
    expect(fix.status).toBe('fix');
    expect(fix.source.type).toBe('http');

    const panel = page.getByTestId('ai-panel');
    await expect(panel.getByTestId('ai-before')).toHaveText(BROKEN);
    await expect(panel.getByTestId('ai-after')).toHaveText(FIXED);
    await expect(panel.getByTestId('ai-source')).toBeVisible();
    for (const type of await panel.locator('button').evaluateAll((els) => els.map((el) => el.getAttribute('type')))) expect(type).toBe('button');
    expect(fake.state.requests.length).toBe(before + 1);
    expect(fake.state.requests[before].body).toContain('ai_e2e_broken');

    // 套用前：編輯器與資料庫都沒動，也沒有 applyFix
    expect(await page.evaluate(() => cmLeft.getValue())).toBe(editorBefore);
    expect((await httpRow(page, id)).name).toBe('ai_e2e_broken');
    expect(seen.ai).toEqual(['/adminPage/ai/fixConf']);

    await panel.getByRole('button', { name: cjk(m['aiStr.apply']) }).click();
    await expect(page.locator('.layui-layer-dialog').last()).toContainText(m['confStr.verifySuccess']);
    await expect.poll(() => page.evaluate(() => cmLeft.getValue())).toContain(FIXED);
    expect((await httpRow(page, id)).name).toBe('ai_e2e_fixed');
    expect(seen.ai).toEqual(['/adminPage/ai/fixConf', '/adminPage/ai/applyFix']);
    expect(seen.reload).toEqual([]);

    // 還原成壞的，後面的測試要用
    await csrfPost(page, '/adminPage/http/addOver', { form: { id, name: 'ai_e2e_broken', value: 'on', unit: '', enable: 'true' } });
    expect((await httpRow(page, id)).name).toBe('ai_e2e_broken');
  });

  test('一般模式寫回後：只替換編輯器那一行，編輯器裡其他手動修改保留', async ({ page }) => {
    const m = await messages(page);
    const seen = watchRequests(page);
    const MANUAL = '# manual_edit_383';
    const [id] = await httpIds(page, ['ai_e2e_broken']);
    await openConf(page);
    await aiReady(page);
    await expect.poll(() => page.evaluate(() => cmLeft.getValue())).toContain(BROKEN);
    await page.evaluate((line) => cmLeft.setValue(cmLeft.getValue() + '\n' + line + '\n'), MANUAL);

    const dialog = await checkAndOpenDialog(page);
    await dialog.getByRole('button', { name: m['aiStr.fixButton'] }).click();
    const panel = page.getByTestId('ai-panel');
    await expect(panel.getByTestId('ai-source')).toBeVisible();
    let loadConfCalls = 0;
    page.on('request', (r) => { if (new URL(r.url()).pathname === '/adminPage/conf/loadConf') loadConfCalls++; });

    await panel.getByRole('button', { name: cjk(m['aiStr.apply']) }).click();
    await expect(page.locator('.layui-layer-dialog').last()).toContainText(m['confStr.verifySuccess']);
    const editor = await page.evaluate(() => cmLeft.getValue());
    expect(editor).toContain(FIXED);
    expect(editor).not.toContain(BROKEN);
    expect(editor).toContain(MANUAL);
    expect(loadConfCalls).toBe(0);
    await expect(panel).toContainText(m['aiStr.applied']);
    expect((await httpRow(page, id)).name).toBe('ai_e2e_fixed');
    expect(seen.ai).toEqual(['/adminPage/ai/fixConf', '/adminPage/ai/applyFix']);

    await csrfPost(page, '/adminPage/http/addOver', { form: { id, name: 'ai_e2e_broken', value: 'on', unit: '', enable: 'true' } });
    expect((await httpRow(page, id)).name).toBe('ai_e2e_broken');
  });

  test('replaceAtLine 改的是指定行那一處', async ({ page }) => {
    await openConf(page);
    expect(await page.evaluate(() => replaceAtLine('a;\nlisten 80;\nb;\nlisten 80;\n', 'listen 80;', 'listen 81;', 4))).toBe('a;\nlisten 80;\nb;\nlisten 81;\n');
    expect(await page.evaluate(() => replaceAtLine('listen 80;\n', 'listen 80;', 'listen 81;', 9))).toBe('listen 81;\n');
    expect(await page.evaluate(() => replaceAtLine('nothing\n', 'listen 80;', 'listen 81;', 1))).toBe('nothing\n');
    // 該行沒有時，改最接近那一行的那一處（不是第一處）
    const far = 'listen 80;\nx;\ny;\nz;\nw;\nlisten 80;\n';
    expect(await page.evaluate((t) => replaceAtLine(t, 'listen 80;', 'listen 81;', 7), far)).toBe('listen 80;\nx;\ny;\nz;\nw;\nlisten 81;\n');
    expect(await page.evaluate((t) => replaceAtLine(t, 'listen 80;', 'listen 81;', 2), far)).toBe('listen 81;\nx;\ny;\nz;\nw;\nlisten 80;\n');
  });

  test('套用時找不到要改的內容：顯示提示，不改編輯器，也不重新檢查', async ({ page }) => {
    const m = await messages(page);
    let checks = 0;
    page.on('request', (r) => { if (new URL(r.url()).pathname === '/adminPage/conf/checkDetail') checks++; });
    await openConf(page);
    await expect.poll(() => page.evaluate(() => cmLeft.getValue())).toContain(BROKEN);
    const editorBefore = await page.evaluate(() => cmLeft.getValue());
    // 回傳 conf 頁寫回 detail 的 handled，面板靠它決定顯示「已套用」或錯誤
    const apply = (detail) => page.evaluate((d) => { window.dispatchEvent(new CustomEvent('nwu:ai-conf-apply', { detail: d })); return d.handled; }, detail);
    const alertBox = page.locator('.layui-layer-dialog:not(.layui-layer-msg) .layui-layer-content').last();

    expect(await apply({ main: true, file: 'nginx.conf', line: 1, original: 'no_such_text_383;', replacement: 'x;', writtenBack: false })).toBe(false);
    await expect(alertBox).toContainText(m['aiStr.applyNotFound']);
    await page.evaluate(() => layer.closeAll());
    await expect(page.locator('.layui-layer-dialog:not(.layui-layer-msg)')).toHaveCount(0);

    expect(await apply({ main: false, file: 'no-such-file.conf', line: 1, original: BROKEN, replacement: FIXED, writtenBack: false })).toBe(false);
    await expect(alertBox).toContainText(m['aiStr.applyNotFound']);
    await page.evaluate(() => layer.closeAll());

    expect(await page.evaluate(() => cmLeft.getValue())).toBe(editorBefore);
    expect(checks).toBe(0);

    // 從面板套用：分析後編輯器那一行被改掉，面板顯示錯誤與重試，不顯示「已套用」
    await aiReady(page);
    await enterEditModeWith(page, EDIT_CONF);
    const dialog = await checkAndOpenDialog(page);
    await dialog.getByRole('button', { name: m['aiStr.fixButton'] }).click();
    const panel = page.getByTestId('ai-panel');
    await expect(panel.getByTestId('ai-after')).toHaveText(FIXED);
    const changedByHand = EDIT_CONF.replace(BROKEN, 'manual_383 on;');
    await page.evaluate((t) => cmLeft.setValue(t), changedByHand);
    const checksBeforeApply = checks;
    await panel.getByRole('button', { name: cjk(m['aiStr.apply']) }).click();
    await expect(panel).toContainText(m['aiStr.applyNotFound']);
    await expect(panel).not.toContainText(m['aiStr.applied']);
    await expect(panel.getByRole('button', { name: cjk(m['aiStr.retry']) })).toBeVisible();
    expect(await page.evaluate(() => cmLeft.getValue())).toBe(changedByHand);
    expect(checks).toBe(checksBeforeApply);
  });

  test('舊版遠端沒有 checkDetail 與 ai/status：退回舊 check，面板維持尚未啟用', async ({ page }) => {
    const m = await messages(page);
    const seen = watchRequests(page);
    await page.route('**/adminPage/conf/checkDetail', (route) => route.fulfill({ status: 404, body: '' }));
    await page.route('**/adminPage/ai/status', (route) => route.fulfill({ status: 404, body: '' }));
    let legacyCalls = 0;
    page.on('request', (r) => { if (new URL(r.url()).pathname === '/adminPage/conf/check') legacyCalls++; });
    await openConf(page);
    await expect(page.locator('#adminShellApp')).toContainText(m['shellStr.aiUnavailable']);
    const dialog = await checkAndOpenDialog(page);
    await expect(dialog).toContainText(m['confStr.verifyFail']);
    await expect(dialog.locator('#aiFixBtn')).toHaveCount(0);
    expect(legacyCalls).toBe(1);
    expect(seen.ai).toEqual([]);
  });

  test('編輯模式：只改編輯器，不寫回資料庫', async ({ page }) => {
    const m = await messages(page);
    const seen = watchRequests(page);
    const [id] = await httpIds(page, ['ai_e2e_broken']);
    await openConf(page);
    await aiReady(page);
    await enterEditModeWith(page, EDIT_CONF);
    const dialog = await checkAndOpenDialog(page);
    await dialog.getByRole('button', { name: m['aiStr.fixButton'] }).click();
    const panel = page.getByTestId('ai-panel');
    await expect(panel).toContainText(m['aiStr.editModeNote']);
    await expect(panel.getByTestId('ai-source')).toHaveCount(0);
    await panel.getByRole('button', { name: cjk(m['aiStr.apply']) }).click();
    await expect(page.locator('.layui-layer-dialog').last()).toContainText(m['confStr.verifySuccess']);
    await expect.poll(() => page.evaluate(() => cmLeft.getValue())).toContain(FIXED);
    expect(seen.ai).toEqual(['/adminPage/ai/fixConf']);
    expect((await httpRow(page, id)).name).toBe('ai_e2e_broken');
  });

  test('AI 回覆壞掉：顯示無法套用，重試後恢復', async ({ page }) => {
    const m = await messages(page);
    await openConf(page);
    await aiReady(page);
    await enterEditModeWith(page, EDIT_CONF);
    fake.state.reply = 'Sorry, I cannot help with that.';
    try {
      const dialog = await checkAndOpenDialog(page);
      await dialog.getByRole('button', { name: m['aiStr.fixButton'] }).click();
      const panel = page.getByTestId('ai-panel');
      await expect(panel).toContainText(m['aiStr.errBadReply']);
      await expect(panel).toContainText('cannot help');
      fake.state.reply = FIX_REPLY;
      await panel.getByRole('button', { name: cjk(m['aiStr.retry']) }).click();
      await expect(panel.getByTestId('ai-after')).toHaveText(FIXED);
    } finally {
      fake.state.reply = FIX_REPLY;
    }
  });

  test('未設定 AI：沒有按鈕、面板維持尚未啟用、不送任何 AI 請求', async ({ page }) => {
    const m = await messages(page);
    const seen = watchRequests(page);
    const before = fake.state.requests.length;
    await csrfPost(page, '/adminPage/admin/updateAiSetting', { form: { baseUrl: '', model: '', apiKey: '', timeoutSeconds: '', clearApiKey: 'true' } });
    try {
      expect((await (await csrfPost(page, '/adminPage/ai/status')).json()).obj.configured).toBe(false);
      const status = page.waitForResponse((r) => r.url().includes('/adminPage/ai/status'));
      await openConf(page);
      await status;
      await enterEditModeWith(page, EDIT_CONF);
      const dialog = await checkAndOpenDialog(page);
      await expect(dialog).toContainText(m['confStr.verifyFail']);
      await expect(dialog.locator('#aiFixBtn')).toHaveCount(0);
      await expect(page.locator('#adminShellApp')).toContainText(m['shellStr.aiUnavailable']);
      expect(await page.evaluate(() => window.__nwuAiFixReady)).toBeFalsy();
      expect(seen.ai).toEqual([]);
      expect(seen.reload).toEqual([]);
      expect(fake.state.requests.length).toBe(before);
    } finally {
      await enableAi(page, fake.url);
    }
  });

  test('三語：按鈕與面板標題跟著語系', async ({ page }) => {
    for (const lang of ['zh', 'zh_TW', 'en_US']) {
      await setLang(page, lang);
      const m = await messages(page);
      await openConf(page);
      await aiReady(page);
      await expect(page.getByTestId('ai-panel').getByRole('heading', { level: 2 })).toHaveText(m['aiStr.panelTitle']);
      await enterEditModeWith(page, EDIT_CONF);
      const dialog = await checkAndOpenDialog(page);
      await expect(dialog.getByRole('button', { name: m['aiStr.fixButton'] })).toBeVisible();
      await page.evaluate(() => layer.closeAll());
    }
    await setLang(page, 'zh');
  });
});
