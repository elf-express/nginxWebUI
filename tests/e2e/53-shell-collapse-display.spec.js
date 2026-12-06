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
  await page.goto('/adminPage/monitor');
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

  test('收合側邊欄：底色一致、群組改以圖示呈現、頂部列不位移', async ({ page }) => {
    await openMonitor(page);
    const m = await messages(page);
    const header = page.locator('#adminShellApp header');
    const sider = page.locator('#adminShellApp .shell-left');
    const headerTop = async () => header.evaluate((el) => el.getBoundingClientRect().top);
    expect(await headerTop()).toBe(0);

    await header.getByRole('button', { name: m['shellStr.toggleLeft'], exact: true }).click();
    await expect(sider).toHaveJSProperty('offsetWidth', 64);
    expect(await headerTop()).toBe(0);

    // 側欄底色與選單底色相同，選單下方不會露出另一種底色
    const colors = await sider.evaluate((el) => ({
      sider: getComputedStyle(el).backgroundColor,
      menu: getComputedStyle(el.querySelector('.ant-menu')).backgroundColor,
    }));
    expect(colors.sider).toBe(colors.menu);

    // 每個群組都有完整落在側欄內的可見圖示，名稱保留為可及名稱
    const toggles = sider.locator('button.shell-group-toggle');
    expect(await toggles.count()).toBeGreaterThan(0);
    for (const toggle of await toggles.all()) {
      const icon = toggle.locator('svg');
      await expect(icon).toBeVisible();
      const box = await icon.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(64);
      expect(await toggle.getAttribute('aria-label')).toBeTruthy();
      await expect(toggle.locator('.shell-group-label')).toHaveCount(0);
    }

    await header.getByRole('button', { name: m['shellStr.toggleLeft'], exact: true }).click();
    await expect(sider).toHaveJSProperty('offsetWidth', 200);
    expect(await headerTop()).toBe(0);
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
