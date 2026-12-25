/**
 * E-497：系統運行狀態頁的外框顯示瑕疵——側邊欄收合後的版面、GeoIP 版本間距、AI 佔位文字、繁中用語。
 */
const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

async function messages(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

async function setLang(page, lang) {
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await res.json()).success).toBe(true);
}

async function openMonitor(page) {
  await page.goto('/adminPage/monitor?legacy=1');
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
  await expect(page.locator('#adminShellApp header')).toBeVisible();
  await page.evaluate(() => { if (window.layer && typeof window.layer.closeAll === 'function') window.layer.closeAll(); });
}

test.describe('E-497 外框顯示', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page);
    await page.evaluate(() => {
      localStorage.setItem('nwu.shell.leftCollapsed', 'false');
      localStorage.setItem('nwu.shell.rightCollapsed', 'false');
    });
  });

  test('桌面側欄收合後完全隱藏，內容區貼齊左緣，頂部列不位移', async ({ page }) => {
    await openMonitor(page);
    const m = await messages(page);
    const header = page.locator('#adminShellApp header');
    const sider = page.locator('#adminShellApp .shell-left');
    const toggle = header.getByRole('button', { name: m['shellStr.toggleLeft'], exact: true });
    const body = page.locator('.layui-body');
    const headerTop = async () => header.evaluate((el) => el.getBoundingClientRect().top);
    await expect(sider).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await headerTop()).toBe(0);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sider).toHaveCount(0);
    await expect(body).toHaveCSS('left', '0px');
    expect(await headerTop()).toBe(0);

    await page.reload();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sider).toHaveCount(0);
    await expect(body).toHaveCSS('left', '0px');
    await toggle.press('Enter');
    await expect(toggle).toBeFocused();
    await expect(sider).toHaveJSProperty('offsetWidth', 200);
    await expect(body).toHaveCSS('left', '200px');
    await expect(sider.locator('a[aria-current="page"]')).toBeVisible();
    expect(await headerTop()).toBe(0);
  });

  test('桌面側欄群組點擊後展開完整導覽，頂部更多選單沒有黑色投影', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await openMonitor(page);
    const m = await messages(page);
    const nav = page.locator('#adminShellApp .shell-left nav');
    const titles = nav.locator('.ant-menu-submenu-title');
    const config = titles.first();
    const group = titles.filter({ hasText: m['menuStr.remoteTitle'] });
    await expect(config).toHaveAttribute('aria-expanded', 'true');
    await group.click();
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    await expect(config).toHaveAttribute('aria-expanded', 'false');
    await group.click();
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    await expect(group).toHaveCSS('box-shadow', 'none');
    await expect(nav.getByRole('menu').first()).toHaveCSS('box-shadow', 'none');
    await expect(page.locator('.ant-menu-submenu-popup')).toHaveCount(0);

    const more = page.locator('#adminShellApp header').getByRole('button', { name: m['shellStr.more'], exact: true });
    await more.click();
    const menu = page.getByRole('menu').filter({ hasText: m['commonStr.currentUser'] });
    await expect(menu).toBeVisible();
    await expect(menu).toHaveCSS('box-shadow', 'none');
    await expect(menu.getByRole('menuitem', { name: m['commonStr.exit'] })).toBeVisible();
  });

  test('切換頁面等待外框載入時不顯示深色舊側欄', async ({ page }) => {
    await openMonitor(page);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let requested;
    const requestStarted = new Promise(resolve => { requested = resolve; });
    await page.route('**/js/spa/adminShell.js*', async route => {
      requested();
      await gate;
      await route.continue();
    });
    await page.locator('#adminShellApp nav a[href$="/adminPage/http"]').click({ noWaitAfter: true });
    await requestStarted;
    await expect(page.locator('html')).toHaveAttribute('data-shell-loading', '');
    await expect(page.locator('.layui-side')).toBeHidden();
    release();
    await expect(page.locator('#adminShellApp .shell-left')).toBeVisible();
    await expect(page.locator('.layui-side')).toBeHidden();
    await expect(page.locator('html')).not.toHaveAttribute('data-shell-loading');
  });

  test('GeoIP 各資料庫版本分開顯示，AI 未啟用說明只出現一次', async ({ page }) => {
    await openMonitor(page);
    const m = await messages(page);
    const badges = page.locator('#adminShellApp [data-testid="shell-geoip"] .shell-geoip-badge');
    const count = await badges.count();
    expect(count).toBeGreaterThan(1);
    const boxes = await badges.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ top: r.top, left: r.left, right: r.right })));
    for (let i = 1; i < boxes.length; i++) {
      if (boxes[i].top !== boxes[i - 1].top) continue;
      expect(boxes[i].left - boxes[i - 1].right).toBeGreaterThanOrEqual(8);
    }

    const ai = page.locator('#adminShellApp .shell-ai');
    await expect(ai).toBeVisible();
    const text = m['shellStr.aiUnavailable'];
    const visibleCopies = (await ai.innerText()).split(text).length - 1;
    expect(visibleCopies).toBe(1);
    expect(await ai.locator('textarea').getAttribute('placeholder')).toBeNull();
  });

  test('繁體介面不再使用簡體用語', async ({ page }) => {
    await setLang(page, 'zh_TW');
    try {
      await openMonitor(page);
      const shell = page.locator('#adminShellApp');
      await expect(shell.locator('header')).toContainText('目前使用者');
      await expect(shell.locator('header')).toContainText('登出');
      await expect(shell.locator('nav')).toContainText('資料匯入匯出');
      await expect(shell.locator('nav')).toContainText('API 文件');
      for (const word of ['當前用戶', '退出', '數據匯入匯出', '接口文檔']) {
        await expect(shell).not.toContainText(word);
      }
    } finally {
      await setLang(page, 'zh');
    }
  });
});
