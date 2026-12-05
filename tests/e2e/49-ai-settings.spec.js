/**
 * E-383：管理員頁的 AI 設定：存檔、金鑰不回傳、測試連線、輸入檢查、連不上的訊息。
 * AI 服務是檔內起的假 OpenAI 相容服務（127.0.0.1 隨機埠）。
 */
const { test, expect } = require('@playwright/test');
const net = require('net');
const { login, csrfPost } = require('./helpers');
const { startFakeOpenAi } = require('./fixtures/fake-openai');

const SECRET = 'sk-e2e-secret-383';

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test.describe.serial('管理員頁 AI 設定（E-383）', () => {
  let fake;
  let m;

  test.beforeAll(async () => {
    fake = await startFakeOpenAi();
  });

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page);
    await csrfPost(page, '/adminPage/admin/updateAiSetting', { form: { baseUrl: '', model: '', apiKey: '', timeoutSeconds: '', clearApiKey: 'true' } });
    await page.close();
    await fake.close();
  });

  test.beforeEach(async ({ page }) => {
    await login(page);
    m = await messages(page);
    await page.goto('/adminPage/admin');
    await expect(page.locator('#aiSettingBox')).toBeVisible();
  });

  const box = (page) => page.locator('#aiSettingBox');

  test('存檔後金鑰不回傳，畫面只顯示已設定', async ({ page }) => {
    await page.fill('#aiBaseUrl', fake.url);
    await page.fill('#aiModel', 'e2e-model');
    await page.fill('#aiApiKey', SECRET);
    await page.fill('#aiTimeout', '30');
    await box(page).getByRole('button', { name: m['aiStr.save'] }).click();
    await expect(page.locator('.layui-layer-msg')).toContainText(m['aiStr.saved']);

    await page.reload();
    await expect(page.locator('#aiBaseUrl')).toHaveValue(fake.url);
    await expect(page.locator('#aiApiKey')).toHaveValue('');
    await expect(page.locator('#aiApiKeyState')).toHaveText(m['aiStr.apiKeySet']);
    const raw = await (await csrfPost(page, '/adminPage/admin/getAiSetting')).text();
    expect(raw).not.toContain(SECRET);
    expect(JSON.parse(raw).obj.hasApiKey).toBe(true);
    expect(await page.content()).not.toContain(SECRET);
  });

  test('測試連線帶 Bearer 金鑰並顯示模型回覆', async ({ page }) => {
    const before = fake.state.requests.length;
    await box(page).getByRole('button', { name: m['aiStr.test'] }).click();
    await expect(page.locator('.layui-layer-dialog:not(.layui-layer-msg) .layui-layer-content')).toContainText('OK');
    expect(fake.state.requests.length).toBe(before + 1);
    const req = fake.state.requests[before];
    expect(req.path).toBe('/v1/chat/completions');
    expect(req.auth).toBe(`Bearer ${SECRET}`);
    expect(JSON.parse(req.body).model).toBe('e2e-model');
  });

  test('金鑰留空不變，勾選清除才清掉', async ({ page }) => {
    // 存檔成功後頁面會重新載入設定並重設表單：只認 updateAiSetting 之後的那一次 getAiSetting
    let savedYet = false;
    let resolveReloaded;
    const reloaded = new Promise((resolve) => { resolveReloaded = resolve; });
    page.on('response', (r) => {
      if (r.url().includes('/adminPage/admin/updateAiSetting')) savedYet = true;
      else if (savedYet && r.url().includes('/adminPage/admin/getAiSetting')) resolveReloaded();
    });
    await box(page).getByRole('button', { name: m['aiStr.save'] }).click();
    await reloaded;
    await expect(page.locator('#aiApiKeyState')).toHaveText(m['aiStr.apiKeySet']);
    await page.check('#aiClearKey');
    await box(page).getByRole('button', { name: m['aiStr.save'] }).click();
    await expect(page.locator('#aiApiKeyState')).toHaveText(m['aiStr.apiKeyUnset']);
    expect((await (await csrfPost(page, '/adminPage/admin/getAiSetting')).json()).obj.hasApiKey).toBe(false);
  });

  test('網址格式錯誤顯示訊息且不存檔', async ({ page }) => {
    await page.fill('#aiBaseUrl', 'ftp://ai.local');
    await box(page).getByRole('button', { name: m['aiStr.save'] }).click();
    await expect(page.locator('.layui-layer-dialog:not(.layui-layer-msg) .layui-layer-content')).toContainText(m['aiStr.invalidUrl']);
    expect((await (await csrfPost(page, '/adminPage/admin/getAiSetting')).json()).obj.baseUrl).toBe(fake.url);
  });

  test('連不上時顯示原因，訊息不含金鑰', async ({ page }) => {
    await page.fill('#aiBaseUrl', `http://127.0.0.1:${await closedPort()}/v1`);
    await page.fill('#aiApiKey', SECRET);
    await box(page).getByRole('button', { name: m['aiStr.save'] }).click();
    await expect(page.locator('.layui-layer-msg')).toContainText(m['aiStr.saved']);
    await box(page).getByRole('button', { name: m['aiStr.test'] }).click();
    const dialog = page.locator('.layui-layer-dialog:not(.layui-layer-msg) .layui-layer-content');
    await expect(dialog).toContainText(m['aiStr.errUnreachable']);
    await expect(dialog).not.toContainText(SECRET);
  });

  test('載入設定失敗時停用存檔與測試並顯示錯誤', async ({ page }) => {
    await page.route('**/adminPage/admin/getAiSetting', (r) => r.fulfill({ json: { success: false, msg: 'boom' } }));
    try {
      await page.goto('/adminPage/admin');
      await expect(page.locator('.layui-layer-dialog:not(.layui-layer-msg) .layui-layer-content')).toContainText('boom');
      await expect(box(page).getByRole('button', { name: m['aiStr.save'] })).toBeDisabled();
      await expect(box(page).getByRole('button', { name: m['aiStr.test'] })).toBeDisabled();
    } finally {
      await page.unroute('**/adminPage/admin/getAiSetting');
    }
  });
});
