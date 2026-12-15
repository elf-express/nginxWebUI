const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function spaced(text) {
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}

test('block editor records persist across navigation and survive the legacy Stream guide', async ({ page }) => {
  await login(page);
  const messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  const marker = 'e287_compat_' + Date.now();
  const body = '# ' + marker + '\nlisten 19411;\nproxy_pass 127.0.0.1:9000;';
  const created = await csrfPost(page, '/adminPage/stream/saveBlock', {
    form: { header: 'server', rawContent: body },
  });
  const saved = await created.json();
  expect(saved.success).toBeTruthy();
  const id = saved.obj.id;

  try {
    // E-562：預設為 Vue 頁，goto／reload 後先等 #app h1 再找列
    await page.goto('/adminPage/stream');
    await expect(page.locator('#app h1')).toBeVisible();
    await expect(page.locator('#app tr', { hasText: marker })).toHaveCount(1);
    await page.reload();
    await expect(page.locator('#app h1')).toBeVisible();
    await expect(page.locator('#app tr', { hasText: marker })).toHaveCount(1);

    const guide = await csrfPost(page, '/adminPage/stream/addGiudeOver', { form: { logStatus: 'true' } });
    expect((await guide.json()).success).toBeTruthy();
    await page.goto('/adminPage/stream');
    await expect(page.locator('#app h1')).toBeVisible();
    await expect(page.locator('#app tr', { hasText: marker })).toHaveCount(1);
    await page.locator('#app tr', { hasText: marker }).getByRole('button', { name: spaced(messages['commonStr.edit']), exact: true }).click();
    await expect(page.locator('#blockBody')).toHaveValue(body);
  } finally {
    await csrfPost(page, '/adminPage/stream/del', { form: { id } });
  }
});
