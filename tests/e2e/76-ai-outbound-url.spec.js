const { test, expect } = require('@playwright/test');
const { BASE_URL, login, csrfPost, loginAs, TEST_ADMIN, TEST_PASS } = require('./helpers');

test.describe.serial('遠端驗證碼網址', () => {
  let root;

  test.beforeAll(async () => {
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).toBeTruthy();
  });

  test.afterAll(async () => {
    await root?.dispose();
  });

  test('拒絕雲端中繼資料位址，保留正常的 loopback 驗證碼請求', async () => {
    const url = new URL('/adminPage/login/getRemoteCode', BASE_URL);
    url.searchParams.set('t', String(Date.now()));
    const src = (value) => root.get('/adminPage/remote/src', { params: { url: value } });
    // 使用保留的目的埠 0。連線失敗也會回 400 空 body，這裡驗證 API 契約。
    // RemoteCaptchaFetcherTest 直接驗證 validate 會拒絕此位址。
    const rejected = await src(new URL(url.pathname, 'http://100.100.100.200:0').href);
    expect(rejected.status()).toBe(400);
    expect(await rejected.body()).toHaveLength(0);

    const allowed = await src(url.href);
    expect(allowed.status()).toBe(200);
    expect(allowed.headers()['content-type']).toMatch(/^image\/(png|gif|jpeg)/);
  });
});

test.describe('AI 服務網址', () => {
  let original;

  async function settings(page) {
    const result = await (await csrfPost(page, '/adminPage/admin/getAiSetting')).json();
    expect(result.success).toBe(true);
    return result.obj;
  }

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page);
    original = await settings(page);
    await page.close();
  });

  test.afterAll(async ({ browser }) => {
    if (!original) return;
    const page = await browser.newPage();
    await login(page);
    const { baseUrl, model, timeoutSeconds } = original;
    const restored = await csrfPost(page, '/adminPage/admin/updateAiSetting', {
      form: { baseUrl, model, timeoutSeconds, apiKey: '', clearApiKey: 'false' },
    });
    expect((await restored.json()).success).toBe(true);
    await page.close();
  });

  for (const [title, url, key] of [
    ['blocked ai url shows blockedUrl', 'http://169.254.169.254/v1', 'aiStr.blockedUrl'],
    ['userinfo ai url shows invalidUrl', 'http://u:p@127.0.0.1/v1', 'aiStr.invalidUrl'],
  ]) {
    test(title, async ({ page }) => {
      await login(page);
      const messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
      await page.goto('/adminPage/admin');
      await page.fill('#aiBaseUrl', url);
      await page.fill('#aiModel', 'e573-model');
      await page.locator('#aiSettingBox').getByRole('button', { name: messages['aiStr.save'] }).click();
      const dialog = page.locator('.ant-modal-confirm-content');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(messages[key]);
      expect((await settings(page)).baseUrl).toBe(original.baseUrl);
    });
  }
});
