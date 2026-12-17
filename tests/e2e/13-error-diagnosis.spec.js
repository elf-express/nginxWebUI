const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

test('check result shows diagnosis cards', async ({ page }) => {
  await login(page);
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  await page.route('**/conf/pageData', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.obj.nginxExe = 'nginx';
    data.obj.nginxPath = '/tmp/nginx.conf';
    await route.fulfill({ json: data });
  });
  await page.route('**/conf/loadOrg', route => route.fulfill({
    json: { success: true, obj: { conf: 'events {}', fileList: [] } },
  }));
  let output = 'nginx: [emerg] unknown directive "gzp" in /etc/nginx/nginx.conf:10<br>nginx: [emerg] host not found in upstream "backend.local"';
  let passed = false;
  await page.route('**/conf/checkDetail', route => route.fulfill({
    json: { success: true, obj: { passed, timedOut: false, html: "<span class='blue'>nginx -t</span><br>V<br>" + output } },
  }));
  await page.goto('/adminPage/conf');
  const verify = page.locator('[data-action="verify"]');
  await verify.click();
  const dialog = page.locator('.conf-result-dialog .ant-modal');
  await expect(dialog).toContainText(messages['confStr.diagTitle']);
  await expect(dialog.locator('.diag-card')).toHaveCount(2);
  await expect(dialog.locator('.diag-card code')).toHaveText(['gzp', 'backend.local']);
  await dialog.locator('.ant-modal-close').click();
  output = 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok';
  passed = true;
  await verify.click();
  await expect(dialog.locator('.results')).toBeVisible();
  await expect(dialog.locator('.results')).toContainText(output);
  await expect(dialog.locator('.diag-card')).toHaveCount(0);
});
