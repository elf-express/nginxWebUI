const { test, expect } = require('@playwright/test');
const { login, createLimitedAdmin, apiPost, TEST_PASS } = require('./helpers');
const { enableTotp } = require('./fixtures/e1007-totp');

const ADMIN_PAGE = '/adminPage/admin';
const UPSTREAM_PAGE = '/adminPage/upstream';
const STREAM_PAGE = '/adminPage/stream';
const PROTECTION_CERT_PAGE = '/adminPage/protectionCert';
const MIGRATED_PAGES = ['/adminPage/monitor', '/adminPage/export', '/adminPage/operateLog', '/adminPage/log', '/adminPage/sso', ADMIN_PAGE, '/adminPage/template', '/adminPage/siteResource', UPSTREAM_PAGE, STREAM_PAGE, '/adminPage/remote', '/adminPage/server', '/adminPage/http', '/adminPage/conf', PROTECTION_CERT_PAGE];
// Vue 版頁面要等內容掛載完才檢查
const SPA_PAGES = ['/adminPage/basic', ...MIGRATED_PAGES];
// 這四頁的寫入按鈕要等本機角色回應才出現（E-733），沒等到就檢查會漏掉它們
const ROLE_PAGES = ['/adminPage/basic', '/adminPage/template', UPSTREAM_PAGE, STREAM_PAGE];

async function gotoSettled(page, path) {
  await page.goto(path);
  await page.waitForLoadState('domcontentloaded');
  // Vue 後台外框（E-379）掛載完成、舊版 header／選單已隱藏後才檢查
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
  if (SPA_PAGES.includes(path)) {
    await expect(page.locator('#app h1')).toBeVisible();
  }
  if (ROLE_PAGES.includes(path)) {
    await expect(page.locator('#app [data-action="add"]')).toBeVisible();
  }
  if (path === PROTECTION_CERT_PAGE) {
    // h1 比 pageData 早出現，等分頁內容掛上才檢查
    await expect(page.locator('#app .geoip-tab')).toBeVisible();
  }
}

// 全頁的 javascript: 連結數
function countJavascriptLinks() {
  return document.querySelectorAll('a[href^="javascript:"]').length;
}

async function expectLabeledIconButtons(buttons, path) {
  const missing = await buttons.evaluateAll(buttons =>
    buttons.filter(b => !b.textContent.trim() && !b.getAttribute('aria-label')?.trim())
      .map(b => b.outerHTML.slice(0, 200))
  );
  expect(missing, `icon-only buttons missing aria-label on ${path}`).toEqual([]);
}

async function checkAdminDialogs(page) {
  const messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  const name = 'e559-a11y-admin';
  const plainName = 'e1008-a11y-plain';
  const ids = [];
  // 這支會留 trace，設定視窗用假的金鑰與圖；enableTotp 走 page.request，不受影響
  await page.route('**/adminPage/admin/totpSetup', route => route.fulfill({
    json: { success: true, obj: { setupId: 'fake', key: 'FAKE-KEY', qr: 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=' } },
  }));
  try {
    for (const account of [name, plainName]) {
      ids.push(await createLimitedAdmin(page.request, { name: account, pass: TEST_PASS }));
    }
    await enableTotp(page.request, ids[0]);
    await gotoSettled(page, ADMIN_PAGE);
    const panel = page.locator('#account-panel');
    const row = panel.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) });
    await expect(row).toBeVisible();
    await expectLabeledIconButtons(page.locator('#app button'), ADMIN_PAGE);
    const dialog = page.getByRole('dialog');
    for (const [scope, key, account] of [
      [panel, 'adminStr.add'],
      [row, 'commonStr.editPass'],
      [row, 'adminStr.qr'],
      [panel, 'adminStr.downApk'],
      [panel, 'adminStr.totpSetup', plainName],
      [panel, 'adminStr.totpDisable', name],
    ]) {
      const title = messages[key];
      // 兩步驗證按鈕的名稱帶帳號，才分得出是哪一列
      const label = account ? `${title} · ${account}` : title;
      const buttonName = /^\p{Script=Han}{2}$/u.test(label) ? new RegExp(label.split('').join('\\s*')) : label;
      await scope.getByRole('button', { name: buttonName, exact: true }).click();
      await expect(dialog.locator('.ant-modal-title')).toHaveText(title);
      if (key === 'adminStr.totpSetup') await expect(dialog.getByLabel(messages['loginStr.authCode'], { exact: true })).toBeVisible();
      const buttons = dialog.getByRole('button');
      await expect(buttons.first()).toBeVisible();
      await expectLabeledIconButtons(buttons, `${ADMIN_PAGE} (${key})`);
      await dialog.press('Escape');
      await expect(dialog).toBeHidden();
    }
  } finally {
    const removed = await apiPost(page.request, ADMIN_PAGE + '/del', { form: { id: ids.join(',') } });
    expect((await removed.json()).success).toBe(true);
  }
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

async function checkUpstreamDialogs(page) {
  const messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  const dialog = page.getByRole('dialog');
  const toolbar = page.locator('#app .spa-toolbar');
  const buttonOf = (scope, key) => {
    const title = messages[key];
    const name = /^\p{Script=Han}{2}$/u.test(title) ? new RegExp(title.split('').join('\\s*')) : title;
    return scope.getByRole('button', { name, exact: true });
  };
  await expectLabeledIconButtons(page.locator('#app button'), UPSTREAM_PAGE);
  // 新增（區塊）、舊表單（含擴充參數）、監控設定
  for (const key of ['upstreamStr.addBlock', 'upstreamStr.add', 'upstreamStr.upstreamMonitor']) {
    await buttonOf(toolbar, key).click();
    await expect(dialog.first()).toBeVisible();
    await expectLabeledIconButtons(page.locator('#app button, [role="dialog"] button'), `${UPSTREAM_PAGE} (${key})`);
    if (key === 'upstreamStr.add') {
      await buttonOf(dialog, 'upstreamStr.addServer').click();
      await buttonOf(dialog, 'upstreamStr.extParam').click();
      await expect(dialog).toHaveCount(2);
      await expectLabeledIconButtons(page.locator('[role="dialog"] button'), `${UPSTREAM_PAGE} (extParam)`);
      await dialog.last().locator('.ant-modal-close').click();
      await expect(dialog).toHaveCount(1);
    }
    await dialog.last().locator('.ant-modal-close').click();
    await expect(dialog).toHaveCount(0);
  }
}

async function checkStreamDialogs(page) {
  const messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  const dialog = page.getByRole('dialog');
  const toolbar = page.locator('#app .spa-toolbar');
  const buttonOf = (scope, key) => {
    const title = messages[key];
    const name = /^\p{Script=Han}{2}$/u.test(title) ? new RegExp(title.split('').join('\\s*')) : title;
    return scope.getByRole('button', { name, exact: true });
  };
  await expectLabeledIconButtons(page.locator('#app button'), STREAM_PAGE);
  // 新增（區塊）、單行指令、精靈
  for (const key of ['stream.add', 'blockEditorStr.addDirective', 'httpStr.guide']) {
    await buttonOf(toolbar, key).click();
    await expect(dialog.first()).toBeVisible();
    await expectLabeledIconButtons(page.locator('#app button, [role="dialog"] button'), `${STREAM_PAGE} (${key})`);
    await dialog.last().locator('.ant-modal-close').click();
    await expect(dialog).toHaveCount(0);
  }
}

test('icon-only buttons on migrated pages have aria-label', async ({ page }) => {
  for (const path of MIGRATED_PAGES) {
    if (path === ADMIN_PAGE) {
      await checkAdminDialogs(page);
      continue;
    }
    await gotoSettled(page, path);
    if (path === UPSTREAM_PAGE) {
      await checkUpstreamDialogs(page);
      continue;
    }
    if (path === STREAM_PAGE) {
      await checkStreamDialogs(page);
      continue;
    }
    if (path === '/adminPage/log') {
      await page.locator('#app button.ant-btn-primary').click();
      // 對話框由 Teleport 掛到 #app 外，先確認選檔按鈕存在。
      await expect(page.getByRole('dialog').locator('#log-path + button')).toBeVisible();
    }
    if (path === '/adminPage/template' || path === '/adminPage/siteResource') {
      // 開新增對話框（siteResource 為 www 分頁，含目錄選擇圖示鈕）
      await page.locator('#app button.ant-btn-primary').first().click();
      await expect(page.getByRole('dialog')).toBeVisible();
    }
    if (path === PROTECTION_CERT_PAGE) {
      // 黑名單分頁的新增對話框
      const messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
      await page.locator('#app [role="tab"]').nth(1).click();
      const add = new RegExp(`^${messages['commonStr.add'].split('').join('\\s*')}$`);
      await page.locator('#app [role="tabpanel"]').filter({ visible: true }).getByRole('button', { name: add }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
    }
    await expectLabeledIconButtons(page.locator('#app button, [role="dialog"] button'), path);
  }
});

test('login and noServer icon-only buttons have aria-label', async ({ page, browser }) => {
  // 兩頁沒有後台外框的等待條件，不用 gotoSettled；page 已登入，看 noServer
  await page.goto('/adminPage/login/noServer');
  await expect(page.locator('#app h1')).toBeVisible();
  await expect(page.locator('#app button')).toHaveCount(2);
  await expectLabeledIconButtons(page.locator('#app button, [role="dialog"] button'), '/adminPage/login/noServer');

  const anonymous = await browser.newContext();
  try {
    const loginPage = await anonymous.newPage();
    await loginPage.goto('/adminPage/login');
    await expect(loginPage.locator('#app #name')).toBeVisible();
    const buttons = loginPage.locator('#app button');
    await expect(loginPage.locator('#app #passToggle')).toBeVisible();
    await expectLabeledIconButtons(buttons, '/adminPage/login');
  } finally {
    await anonymous.close();
  }
});

test('protection cert tabs have no javascript links', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await gotoSettled(page, PROTECTION_CERT_PAGE);
  const tabs = page.locator('#app [role="tab"]');
  await expect(tabs).toHaveCount(6);
  for (const tab of await tabs.all()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    // 分頁內容要等自己的資料回來才出現，沒等到就檢查會漏掉；沒有 GeoIP2 模組時國家分頁只有錯誤提示、沒有按鈕
    await expect(page.locator('#app [role="tabpanel"]').filter({ visible: true }).locator('button, .ant-alert-error').first()).toBeVisible();
    const name = await tab.innerText();
    expect(await page.locator('#app a[href^="javascript:"]').count(), `${name} tab has <a href="javascript:">`).toBe(0);
    expect(await page.content(), `${name} tab contains 'javacript:' typo`).not.toContain('javacript:');
  }
  expect(pageErrors).toEqual([]);
});

for (const path of SPA_PAGES) {
  test(`${path}: no <a href="javascript:"> in main content or visible navigation`, async ({ page }) => {
    await gotoSettled(page, path);
    const bad = await page.evaluate(countJavascriptLinks);
    expect(bad, `${path} has <a href="javascript:"> in main content or visible navigation`).toBe(0);
    // 可見的 Vue 導覽本身也不得有 javascript: 動作連結
    expect(await page.locator('#adminShellApp nav a[href^="javascript:"]').count()).toBe(0);
  });

  test(`${path}: every visible <button> has accessible name`, async ({ page }) => {
    await gotoSettled(page, path);
    const buttons = await page.locator('button:visible').all();
    const missing = [];
    for (const b of buttons) {
      const ariaLabel = (await b.getAttribute('aria-label')) || '';
      const text = (await b.innerText()) || '';
      if (!ariaLabel.trim() && !text.trim()) {
        missing.push(await b.evaluate(el => el.outerHTML.slice(0, 200)));
      }
    }
    expect(missing, `buttons missing accessible name on ${path}: ${JSON.stringify(missing)}`).toEqual([]);
  });

  test(`${path}: no 'javacript:' typo`, async ({ page }) => {
    await gotoSettled(page, path);
    const html = await page.content();
    expect(html, `${path} contains 'javacript:' typo`).not.toContain('javacript:');
  });
}
