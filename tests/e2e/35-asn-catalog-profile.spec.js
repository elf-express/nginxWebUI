const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

/**
 * ASN catalog + protection profile (protectionCert ASN tab).
 * No full GitHub AsMeta sync; no live CrowdSec required.
 *
 * Vue 版：檔位是三個 radio，名錄與意圖以表頭定位，按鈕以 i18n 文字定位。
 */
test.describe('ASN catalog + profile', () => {
  let messages;
  let asn;
  let light;
  let addIntent;

  test.beforeEach(async ({ page }) => {
    await login(page);
    messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
    await page.goto('/adminPage/protectionCert#asn');
    asn = page.locator('#app [role="tabpanel"]').filter({ visible: true });
    light = asn.getByRole('radio', { name: messages['asnStr.profileLight'], exact: true });
    // 名錄每一列也有同名的按鈕，這裡要的是意圖區工具列那顆
    addIntent = asn.locator('.asn-intents').getByRole('button', { name: messages['asnStr.addIntent'], exact: true });
    // loadProfile is async; wait until light radio is applied or add-intent gated
    await expect.poll(async () => (await light.count()) === 1
      && ((await light.isChecked()) || (await addIntent.isDisabled())), { timeout: 10000 }).toBe(true);
  });

  /** 表頭含指定文字的表格 */
  const tableWith = (page, key) => asn.locator('table').filter({
    has: page.locator('th').getByText(messages[key], { exact: true }),
  });

  test('profile control present default light', async ({ page }) => {
    for (const key of ['profileLight', 'profileManual', 'profileStrict']) {
      await expect(asn.getByRole('radio', { name: messages[`asnStr.${key}`], exact: true })).toBeAttached();
    }
    await expect(asn.getByRole('radio')).toHaveCount(3);

    // Default profile is light
    await expect(light).toBeChecked();

    // Multilingual profile label
    await expect(asn).toContainText(/Light|輕量|轻量/i);

    // Catalog / intent shell present
    await expect(asn.getByPlaceholder(messages['asnStr.searchPlaceholder'], { exact: true })).toBeVisible();
    await expect(tableWith(page, 'asnStr.handle')).toBeVisible();
    await expect(asn.getByRole('button', { name: messages['asnStr.syncMeta'], exact: true })).toBeVisible();
    await expect(tableWith(page, 'asnStr.lastPush')).toBeVisible();
    await expect(addIntent).toBeVisible();
  });

  test('add intent disabled or blocked in light', async ({ page }) => {
    // Ensure still on light
    await expect(light).toBeChecked();

    await expect(addIntent).toBeVisible();
    await expect(addIntent).toBeDisabled();

    // Suggest hosting is strict-only — hidden in light；同一列的同步鈕先出現，才算名錄工具列已載入
    await expect(asn.getByRole('button', { name: messages['asnStr.syncMeta'], exact: true })).toBeVisible();
    await expect(asn.getByRole('button', { name: messages['asnStr.suggestHosting'], exact: true })).toHaveCount(0);

    // API hard-gate: light profile rejects addIntent (no CS required)
    const apiRes = await page.evaluate(async () => {
      const r = await fetch(ctx + '/adminPage/asn/addIntent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': csrfToken() },
        body: 'asn=15169&duration=24h&note=e2e-light-block',
      });
      return r.json();
    });
    expect(apiRes.success).toBeFalsy();
  });

  test('catalog search API reachable', async ({ page }) => {
    const res = await page.evaluate(async () => {
      const r = await fetch(ctx + '/adminPage/asn/catalog?curr=1&limit=10');
      return r.json();
    });
    expect(res.success).toBeTruthy();
    // Empty catalog is OK — success means route + service respond
    expect(res.obj != null).toBeTruthy();
  });

  test('profile API returns light by default', async ({ page }) => {
    const res = await page.evaluate(async () => {
      const r = await fetch(ctx + '/adminPage/asn/profile');
      return r.json();
    });
    expect(res.success).toBeTruthy();
    expect(res.obj).toBeTruthy();
    expect(String(res.obj.profile || '').toLowerCase()).toBe('light');
    // crowdsecConfigured may be false in E2E — just ensure field exists
    expect('crowdsecConfigured' in res.obj).toBeTruthy();
  });

});
