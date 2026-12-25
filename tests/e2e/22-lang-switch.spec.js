const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

// header 目前可見的語言按鈕（Vue 外框或回退時的舊版 header），名稱以三語的「切換語言」開頭
const langButton = (page) => page.getByRole('button', { name: /^(切换语言|切換語言|Change language)/ });

async function openLanguageDialog(page) {
  await langButton(page).click();
  const dialog = page.getByRole('dialog', { name: /^(切换语言|切換語言|Change language)$/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

const option = (dialog, name) => dialog.locator('label').filter({ has: dialog.page().getByRole('radio', { name }) });
// commonStr.submit；antd 會在兩個中文字的按鈕文字間插入空白
const submit = (dialog) => dialog.getByRole('button', { name: /^(提\s*交|Submit)$/ });

test.describe('語言切換 UI（國旗 icon）', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
    // 關掉 monitor 頁面登入後可能 auto-open 的 layer（版本通知等），否則遮罩會擋住 header
    await page.evaluate(() => {
      if (window.layer && typeof window.layer.closeAll === 'function') {
        window.layer.closeAll();
      }
    });
    await page.locator('.layui-layer-shade').first()
      .waitFor({ state: 'hidden', timeout: 3000 })
      .catch(() => {});
  });

  test('header 的 Language 連結顯示目前語系國旗', async ({ page }) => {
    const langLink = langButton(page);
    await expect(langLink).toBeVisible();

    const flagImg = langLink.locator('img');
    await expect(flagImg).toHaveCount(1);

    const src = await flagImg.getAttribute('src');
    expect(src).toMatch(/\/(cn|tw|gb)\.svg$/);
  });

  test('點 Language 開啟彈窗，三個語系卡片各帶國旗', async ({ page }) => {
    const dialog = await openLanguageDialog(page);

    for (const [name, flag] of [['简体中文', 'cn'], ['繁體中文', 'tw'], ['English', 'gb']]) {
      await expect(option(dialog, name)).toBeVisible();
      await expect(option(dialog, name).locator('img')).toHaveAttribute('src', new RegExp(`/${flag}\\.svg$`));
    }
  });

  test('點卡片觸發 selected 樣式（pickLang）', async ({ page }) => {
    const dialog = await openLanguageDialog(page);

    await option(dialog, 'English').click();

    await expect(dialog.getByRole('radio', { name: 'English' })).toBeChecked();
    await expect(dialog.getByRole('radio', { name: '简体中文' })).not.toBeChecked();
    await expect(dialog.getByRole('radio', { name: '繁體中文' })).not.toBeChecked();
  });

  test('切換到繁體中文後 reload，header 顯示 tw.svg', async ({ page }) => {
    const dialog = await openLanguageDialog(page);
    await option(dialog, '繁體中文').click();
    await expect(dialog.getByRole('radio', { name: '繁體中文' })).toBeChecked();
    await submit(dialog).click();

    // 不用 networkidle（後台有 polling 永遠不 idle），直接 poll header img src
    const flagImg = langButton(page).locator('img');
    await expect(flagImg).toHaveAttribute('src', /\/tw\.svg$/, { timeout: 15000 });

    // 切回简体中文避免影響其他測試（cleanup）
    await page.evaluate(() => {
      if (window.layer && typeof window.layer.closeAll === 'function') {
        window.layer.closeAll();
      }
    });
    await page.locator('.layui-layer-shade').first()
      .waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
    const again = await openLanguageDialog(page);
    await option(again, '简体中文').click();
    await submit(again).click();
    await expect(flagImg).toHaveAttribute('src', /\/cn\.svg$/, { timeout: 15000 });
  });

});
