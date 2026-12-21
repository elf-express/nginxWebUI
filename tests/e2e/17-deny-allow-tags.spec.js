const { test, expect } = require('@playwright/test');
const { login, BASE_URL, csrfPost } = require('./helpers');

/** 整段文字相符；antd 會在兩個中文字的按鈕中間插空白 */
const label = (text) => new RegExp(`^\\s*${[...text.replace(/\s/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('\\s*')}\\s*$`);

const activePane = (page) => page.locator('#app [role="tabpanel"]').filter({ visible: true });
const listRow = (page, name) => activePane(page).locator('tbody tr').filter({
  has: page.getByRole('cell', { name, exact: true }),
});

/** 開黑名單分頁，等工具列出現；回傳語系文字 */
async function openDeny(page) {
  await page.goto('/adminPage/protectionCert#deny');
  await expect(page.locator('#app h1')).toBeVisible();
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  await expect(activePane(page).getByRole('button', { name: label(messages['commonStr.add']) })).toBeVisible();
  return messages;
}

/** 開黑名單的新增對話框，回傳 Tag 編輯器各部分的定位 */
async function openEditor(page) {
  const messages = await openDeny(page);
  await activePane(page).getByRole('button', { name: label(messages['commonStr.add']) }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return {
    messages,
    dialog,
    name: dialog.getByLabel(messages['denyAllowStr.name'], { exact: true }),
    container: dialog.locator('.ip-tag-container'),
    input: dialog.getByPlaceholder(messages['denyAllowStr.inputPlaceholder'], { exact: true }),
    search: dialog.getByPlaceholder(messages['denyAllowStr.searchIp'], { exact: true }),
    stats: dialog.locator('.ip-tag-stats'),
  };
}

/** 輸入後按 Enter；編輯器處理完會清空輸入框 */
async function enterIp(editor, ip) {
  await editor.input.fill(ip);
  await editor.input.press('Enter');
  await expect(editor.input).toHaveValue('');
}

test.describe('黑白名單 Tag 編輯器', () => {

  test('透過 API 新增後列表顯示名稱和 IP 數量', async ({ page, baseURL }) => {
    await login(page);

    // 先透過 API 新增一筆
    const addResp = await csrfPost(page, baseURL + '/adminPage/denyAllow/addOver', {
      form: { id: '', name: 'TestList', ip: '192.168.1.1\n10.0.0.1\n172.16.0.0/12' }
    });
    const addData = await addResp.json();
    expect(addData.success).toBe(true);

    // 進入合併頁面檢查
    const messages = await openDeny(page);

    const row = listRow(page, 'TestList');
    await expect(row).toHaveCount(1);
    // 「IP 數量」那一欄應顯示 3
    const heads = (await activePane(page).locator('thead th').allTextContents()).map((text) => text.trim());
    const column = heads.indexOf(messages['denyAllowStr.ipCount']);
    expect(column).toBeGreaterThan(0);
    await expect(row.locator('td').nth(column)).toHaveText('3');
  });

  test('新增對話框有 Tag 編輯器（非 textarea）', async ({ page }) => {
    await login(page);
    // 打開新增對話框
    const editor = await openEditor(page);

    // 應有 tag 容器和輸入框
    await expect(editor.container).toBeVisible();
    await expect(editor.input).toBeVisible();
    await expect(editor.search).toBeVisible();
  });

  test('輸入 IP 後按 Enter 產生藍色標籤', async ({ page }) => {
    await login(page);
    const editor = await openEditor(page);

    // 輸入有效 IP 按 Enter
    await enterIp(editor, '192.168.1.100');

    // 應出現藍色標籤（pill 樣式）
    const blueTag = editor.container.locator('.ip-tag-valid');
    await expect(blueTag).toBeVisible();
    const tagText = await blueTag.textContent();
    expect(tagText).toContain('192.168.1.100');
  });

  test('無效 IP 產生紅色標籤', async ({ page }) => {
    await login(page);
    const editor = await openEditor(page);

    // 輸入無效 IP
    await enterIp(editor, 'not-an-ip');

    // 應出現紅色邊框標籤
    const redTag = editor.container.locator('.ip-tag-invalid');
    await expect(redTag).toBeVisible();
  });

  test('legacy tag editor marks valid and invalid on Enter', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/protectionCert?legacy=1');
    await page.waitForSelector('.layui-tab');

    await page.evaluate(() => { denyAllowNS.add(); });

    const input = page.locator('#daTagInput');
    await input.fill('192.168.1.100');
    await input.press('Enter');
    const valid = page.locator('#daTagContainer .ip-tag-valid');
    await expect(valid).toHaveCount(1);
    await expect(valid).toBeVisible();
    await expect(valid).toContainText('192.168.1.100');
    await expect(page.locator('#daTagContainer .ip-tag-invalid')).toHaveCount(0);

    await input.fill('not-an-ip');
    await input.press('Enter');
    const invalid = page.locator('#daTagContainer .ip-tag-invalid');
    await expect(invalid).toHaveCount(1);
    await expect(invalid).toBeVisible();
    await expect(invalid).toContainText('not-an-ip');
    await expect(valid).toHaveCount(1);
  });

  test('重複 IP 不會新增第二個標籤', async ({ page }) => {
    await login(page);
    const editor = await openEditor(page);

    // 輸入同一 IP 兩次
    await enterIp(editor, '10.0.0.1');

    await enterIp(editor, '10.0.0.1');

    // 應只有一個標籤
    const tags = editor.container.locator('.ip-tag');
    await expect(tags).toHaveCount(1);
  });

  test('Tag 統計顯示正確的 IP 數量', async ({ page }) => {
    await login(page);
    const editor = await openEditor(page);

    // 新增 3 個 IP
    for (const ip of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) {
      await enterIp(editor, ip);
    }

    // 統計應顯示 3
    await expect(editor.stats).toContainText(`${editor.messages['denyAllowStr.totalIps']}: 3`);
  });

  test('CIDR 格式 IP 被識別為有效', async ({ page }) => {
    await login(page);
    const editor = await openEditor(page);

    await enterIp(editor, '192.168.0.0/16');

    // 應為藍色（有效）
    const blueTag = editor.container.locator('.ip-tag-valid');
    await expect(blueTag).toBeVisible();
  });

  test('搜尋可過濾標籤', async ({ page }) => {
    await login(page);
    const editor = await openEditor(page);

    // 新增多個不同 IP
    for (const ip of ['192.168.1.1', '10.0.0.1', '192.168.2.2']) {
      await enterIp(editor, ip);
    }

    const visibleTags = editor.container.locator('.ip-tag');
    await expect(visibleTags).toHaveCount(3);

    // 搜尋 "10.0"
    await editor.search.fill('10.0');

    // 只顯示匹配的標籤（可見的 badge 應只有 1 個）
    await expect(visibleTags).toHaveCount(1);
    await expect(visibleTags).toContainText('10.0.0.1');
  });

  test('儲存後 API 收到正確的換行分隔格式', async ({ page, baseURL }) => {
    await login(page);
    const editor = await openEditor(page);

    // 攔下存檔請求，不寫進資料庫
    const saved = [];
    await page.route('**/adminPage/denyAllow/addOver', (route) => {
      saved.push(new URLSearchParams(route.request().postData()));
      return route.fulfill({ json: { success: true } });
    });

    // 填寫名稱
    await editor.name.fill('ApiTestList');

    // 新增 IP
    for (const ip of ['8.8.8.8', '1.1.1.1']) {
      await enterIp(editor, ip);
    }

    await editor.dialog.getByRole('button', { name: label(editor.messages['commonStr.submit']) }).click();
    await expect(editor.dialog).toHaveCount(0);

    expect(saved).toHaveLength(1);
    expect(saved[0].get('name')).toBe('ApiTestList');
    expect(saved[0].get('ip')).toBe('8.8.8.8\n1.1.1.1');
  });

  test('「生效範圍」欄位在列表中顯示全站生效', async ({ page }) => {
    await login(page);

    const name = 'e618-scope';
    const added = await (await csrfPost(page, '/adminPage/denyAllow/addOver', {
      form: { name, type: 'deny', ip: '192.0.2.118' },
    })).json();
    expect(added.success).toBe(true);
    try {
      await openDeny(page);

      // 表頭應有生效範圍欄位(規則一律全站自動生效,取代舊的逐項「被引用」)
      await expect(activePane(page).locator('thead')).toContainText(/生效範圍|生效范围|Scope/);
      await expect(listRow(page, name)).toContainText(/全站自動生效|全站自动生效|Site-wide/);
    } finally {
      const { obj } = await (await page.request.get('/adminPage/protectionCert/pageData')).json();
      const id = obj.blackList.find((row) => row.name === name).id;
      const removed = await (await csrfPost(page, '/adminPage/denyAllow/del', { form: { id } })).json();
      expect(removed.success).toBe(true);
    }
  });

});
