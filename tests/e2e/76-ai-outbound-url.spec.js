const { test, expect } = require('@playwright/test');
const { BASE_URL, loginAs, TEST_ADMIN, TEST_PASS } = require('./helpers');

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
