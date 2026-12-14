const { test, expect } = require('@playwright/test');
const { login, csrfPost, pageRecords } = require('./helpers');

// E-561：upstream 預設為 Vue 頁；列表、編輯鈕、確認框改走 Vue／ant-design-vue
async function i18n(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}
/** ant-design-vue 會在兩個中文字的按鈕中間插空白 */
function spaced(text) {
  return /^\p{Script=Han}{2}$/u.test(text) ? new RegExp('^' + text.split('').join('\\s*') + '$') : text;
}
// 描述欄沒有描述時也是「編輯」連結，所以限定在操作欄
const editButton = (page, messages, name) => page.locator('#app tr', { hasText: name }).locator('.actions')
  .getByRole('button', { name: spaced(messages['commonStr.edit']), exact: true });
const addBlockButton = (page, messages) => page.locator('#app .spa-toolbar')
  .getByRole('button', { name: spaced(messages['upstreamStr.addBlock']), exact: true });
async function saveAndList(page) {
  const listed = page.waitForResponse(r => r.url().includes('/adminPage/upstream/pageData') && r.ok());
  await page.locator('#blockSave').click();
  await listed;
  await expect(page.locator('#blockSave')).toBeHidden();
}

test('legacy upstream conversion requires a reviewed snapshot and preserves text on failed save', async ({ page }) => {
  await login(page);
  const seeded = await csrfPost(page, '/adminPage/upstream/addOver', { form: {
    upstreamJson: JSON.stringify({ name: 'e287_legacy_ui', proxyType: 0 }),
    upstreamParamJson: '[]',
    upstreamServerJson: JSON.stringify([{ server: '127.0.0.1', port: 8089, enable: 1, status: 'none' }])
  } });
  expect((await seeded.json()).success).toBeTruthy();
  const messages = await i18n(page);
  await page.goto('/adminPage/upstream');
  const row = page.locator('#app tr', { hasText: 'e287_legacy_ui' });
  await expect(row).toHaveCount(1);
  const id = (await pageRecords(page, '/adminPage/upstream')).find(r => r.name === 'e287_legacy_ui').id;
  await editButton(page, messages, 'e287_legacy_ui').click();
  await expect(page.locator('#name')).toBeVisible();
  await page.locator('#convertBlock').click();
  await expect(page.locator('#blockSnapshot')).toBeVisible();
  expect(await page.locator('#blockBody').inputValue()).toContain('127.0.0.1:8089');
  await page.locator('#blockBody').fill('server 127.0.0.1:8089;\n}');
  await page.locator('#blockSave').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(page.locator('#blockError')).not.toBeEmpty();
  await expect(page.locator('#blockBody')).toHaveValue('server 127.0.0.1:8089;\n}');
  await page.locator('#blockBody').fill('server 127.0.0.1:8089;');
  const listed = page.waitForResponse(r => r.url().includes('/adminPage/upstream/pageData') && r.ok());
  await page.locator('#blockSave').click();
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await listed;
  await expect(page.locator('#blockSave')).toBeHidden();
  await expect(page.locator('#app tr', { hasText: 'e287_legacy_ui' })).toHaveCount(1);
  await editButton(page, messages, 'e287_legacy_ui').click();
  await expect(page.locator('#blockBody')).toHaveValue('server 127.0.0.1:8089;');
  await expect(page.locator('#blockMonitorNote')).toBeVisible();
  await csrfPost(page, '/adminPage/upstream/del', { form: { id } });
});

test('three upstream drafts persist independently; full paste confirms title and rejects multiple roots', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);
  const messages = await i18n(page);
  await page.goto('/adminPage/upstream');
  for (let i = 0; i < 3; i++) {
    await addBlockButton(page, messages).click();
    await expect(page.locator('#blockHeader')).toBeVisible();
    await page.locator('#blockHeader').fill('e287_ui_' + i);
    await page.locator('#blockBody').fill('# independent ' + i + '\nserver 127.0.0.1:' + (9100 + i) + ';');
    await saveAndList(page);
    await expect(page.locator('#app tr', { hasText: 'e287_ui_' + i })).toHaveCount(1);
  }
  for (let i = 0; i < 3; i++) {
    await editButton(page, messages, 'e287_ui_' + i).click();
    await expect(page.locator('#blockBody')).toHaveValue('# independent ' + i + '\nserver 127.0.0.1:' + (9100 + i) + ';');
    if (i === 1) {
      await page.locator('#blockBody').fill('server 127.0.0.1:9992;');
      await saveAndList(page);
    } else await page.locator('#blockClose').click();
  }
  await editButton(page, messages, 'e287_ui_1').click();
  await expect(page.locator('#blockBody')).toHaveValue('server 127.0.0.1:9992;');
  await page.locator('#blockClose').click();
  await addBlockButton(page, messages).click();
  await expect(page.locator('#blockHeader')).toHaveValue('');
  await expect(page.locator('#blockBody')).toHaveValue('');
  await page.locator('#blockHeader').fill('original');
  await page.locator('#blockBody').fill('upstream pasted {\nserver 127.0.0.1:9010;\n}');
  // E-561：確認改走 ant Modal.confirm（不再是原生 confirm）。兩次解析各出現一次確認框，內容皆為 titleConflict：
  // 第一次按取消（標題與內容不變），第二次按確定（套用貼上的標題與內容）。
  const titleConflict = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages['blockEditorStr.titleConflict'];
  await page.locator('#blockParse').click();
  await expect(page.locator('.ant-modal-confirm .ant-modal-confirm-content')).toHaveText(titleConflict);
  await page.locator('.ant-modal-confirm .ant-btn:not(.ant-btn-primary)').click();
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
  await expect(page.locator('#blockHeader')).toHaveValue('original');
  await expect(page.locator('#blockBody')).toHaveValue('upstream pasted {\nserver 127.0.0.1:9010;\n}');
  await page.locator('#blockParse').click();
  await expect(page.locator('.ant-modal-confirm .ant-modal-confirm-content')).toHaveText(titleConflict);
  await page.locator('.ant-modal-confirm .ant-btn-primary').click();
  await expect(page.locator('#blockHeader')).toHaveValue('pasted');
  await expect(page.locator('#blockBody')).toHaveValue('\nserver 127.0.0.1:9010;\n');
  const invalid = 'upstream a {} upstream b {}';
  await page.locator('#blockBody').fill(invalid);
  await page.locator('#blockParse').click();
  await expect(page.locator('#blockError')).not.toBeEmpty();
  await expect(page.locator('#blockBody')).toHaveValue(invalid);
  await page.locator('#blockBody').fill('# <img src=x onerror="window.e287xss=1">\nserver 127.0.0.1:9010;');
  await page.locator('#blockPreview').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#blockOutput')).toContainText('<img src=x');
  expect(await page.evaluate(() => window.e287xss)).toBeUndefined();
  await page.locator('#blockSave').scrollIntoViewIfNeeded();
  const saveBox = await page.locator('#blockSave').boundingBox();
  expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(1280);
  expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(800);
  await page.locator('#blockClose').click();
  for (let i = 0; i < 3; i++) {
    await expect(page.locator('#app tr', { hasText: 'e287_ui_' + i })).toHaveCount(1);
    const id = (await pageRecords(page, '/adminPage/upstream')).find(r => r.name === 'e287_ui_' + i).id;
    await csrfPost(page, '/adminPage/upstream/del', { form: { id } });
  }
});
