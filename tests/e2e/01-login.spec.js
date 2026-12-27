const { test, expect } = require('@playwright/test');
const { login, captchaReady, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA } = require('./helpers');

const PASSWORD_ERROR = 'text=/密碼錯誤|密码错误|用戶名密碼錯誤|用户名密码错误/';

/** 用錯誤密碼走到按下登入 */
async function loginWithWrongPassword(page) {
  await page.goto('/adminPage/login');
  await page.waitForSelector('#name');

  await page.locator('#name').fill(TEST_ADMIN);
  await page.locator('#pass').fill('wrongpass');
  await captchaReady(page);
  await page.locator('#code').fill(TEST_CAPTCHA);
  await page.getByRole('button', { name: /登入|登录/ }).click();
}

/**
 * 扣住驗證碼圖再跑 attempt。pageData 等到 load 之後才放行，圖就不會擋住 load、讓 goto 卡到放行為止。
 */
async function holdCaptcha(page, attempt) {
  const loaded = page.waitForEvent('load');
  await page.route('**/adminPage/login/pageData*', async (route) => { await loaded; await route.continue(); });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/adminPage/login/getCode*', async (route) => { await gate; await route.continue().catch(() => {}); });
  const early = page.waitForRequest('**/adminPage/login/getAuth', { timeout: 12000 }).then(() => true, () => false);
  const done = attempt(page);
  done.catch(() => {});
  return { early, done, release };
}

test.describe('登入功能', () => {

  test('首次登入成功', async ({ page }) => {
    await login(page);

    // 驗證已登入 — 頁面應顯示「當前用戶: admin」
    const userLink = page.locator('text=admin').filter({ visible: true }).first();
    await expect(userLink).toBeVisible();
  });

  test('密碼顯示/隱藏切換（眼睛圖標）', async ({ page }) => {
    await page.goto('/adminPage/login');
    await page.waitForSelector('#pass');

    // 預設為 password 類型
    const passInput = page.locator('#pass');
    await expect(passInput).toHaveAttribute('type', 'password');

    // 填入密碼
    await passInput.fill(TEST_PASS);

    // 點擊眼睛圖標切換顯示
    const toggle = page.locator('#passToggle');
    await toggle.click();
    await expect(passInput).toHaveAttribute('type', 'text');

    // 再次點擊隱藏
    await toggle.click();
    await expect(passInput).toHaveAttribute('type', 'password');
  });

  test('錯誤密碼應顯示錯誤訊息', async ({ page }) => {
    await loginWithWrongPassword(page);

    // 應顯示錯誤提示
    await expect(page.locator(PASSWORD_ERROR)).toBeVisible({ timeout: 5000 });
  });

  test('login waits for a slow captcha image', async ({ page }) => {
    const order = [];
    page.on('requestfinished', (request) => {
      if (request.url().includes('/adminPage/login/getCode')) order.push('getCode finished');
    });
    page.on('request', (request) => {
      if (request.url().includes('/adminPage/login/getAuth')) order.push('getAuth sent');
    });

    const { early, done, release } = await holdCaptcha(page, login);
    expect(await early, 'getAuth must wait for the captcha image').toBe(false);
    release();
    await done;

    expect(new URL(page.url()).pathname).toBe('/adminPage/monitor');
    expect(order.slice(0, 2)).toEqual(['getCode finished', 'getAuth sent']);
  });

  test('wrong password with a slow captcha still reports the password', async ({ page }) => {
    const { early, done, release } = await holdCaptcha(page, loginWithWrongPassword);
    expect(await early, 'getAuth must wait for the captcha image').toBe(false);
    release();
    await done;

    await expect(page.locator(PASSWORD_ERROR)).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/驗證碼不正確|验证码不正确/)).toHaveCount(0);
  });

  test('login fails clearly when the captcha never loads', async ({ page }) => {
    let sent = 0;
    page.on('request', (request) => {
      if (request.url().includes('/adminPage/login/getAuth')) sent += 1;
    });

    const { done, release } = await holdCaptcha(page, login);
    await expect(done).rejects.toThrow(/驗證碼圖/);
    expect(sent).toBe(0);
    release();
  });

});
