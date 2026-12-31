/**
 * E-995: computed colours of the protection pages after the Claude palette change.
 * The colours come from scoped styles and inline styles in the built bundle, which jsdom does not
 * apply. Only colours set by the components themselves are measured, not the antd theme tokens.
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const GEOIP_VERSION = '2026-12-30 08:00:00';

/** Give the country database a version, so the build date cell always shows secondary text */
async function serveCountryVersion(page) {
  await page.route('**/adminPage/protectionCert/pageData*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const country = body.obj.geoipDbInfos.find((info) => info.key === 'country');
    Object.assign(country, { version: GEOIP_VERSION, cloudflare: false });
    await route.fulfill({ response, json: body });
  });
}

test('protection pages use the palette', async ({ page }) => {
  await login(page);
  await serveCountryVersion(page);
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;

  await test.step('IP tag editor', async () => {
    await page.goto('/adminPage/protectionCert#deny');
    await page.locator('#app [role="tabpanel"]').filter({ visible: true }).locator('button[data-action="da-add"]').click();
    const dialog = page.getByRole('dialog');
    const input = dialog.getByPlaceholder(messages['denyAllowStr.inputPlaceholder'], { exact: true });
    for (const ip of ['192.0.2.51', 'not-an-ip']) {
      await input.fill(ip);
      await input.press('Enter');
      await expect(input).toHaveValue('');
    }

    const valid = dialog.locator('.ip-tag-valid');
    const invalid = dialog.locator('.ip-tag-invalid');
    await expect(valid).toContainText('192.0.2.51');
    await expect(invalid).toContainText('not-an-ip');
    await expect.soft(dialog.locator('.ip-tag-wrap')).toHaveCSS('border-top-color', 'rgb(227, 223, 213)');
    await expect.soft(invalid).toHaveCSS('color', 'rgb(199, 62, 62)');
    await expect.soft(valid).toHaveCSS('background-color', 'rgb(74, 119, 163)');
  });

  await test.step('GeoIP database list', async () => {
    // Same path with another hash does not reload; leave the page first
    await page.goto('about:blank');
    await page.goto('/adminPage/protectionCert#geoip');
    const version = page.locator('#app .geoip-tab').getByText(GEOIP_VERSION, { exact: true });
    await expect(version).toHaveCount(1);
    await expect(version).toBeVisible();
    await expect.soft(version).toHaveCSS('color', 'rgb(82, 81, 78)');
  });
});
