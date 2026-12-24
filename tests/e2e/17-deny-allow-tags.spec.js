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

    // 收尾只清這一則自己新增的 TestList（E-721）：新增前讀 pageData 的黑、白名單當快照，新增後確認舊 id
    // 都留在原來那一份、只多一筆而且內容相符才記下 id；finally 重讀，照處置表決定刪、不刪或報錯
    const readLists = async () => {
      let data;
      try {
        const response = await page.request.get(baseURL + '/adminPage/protectionCert/pageData');
        if (!response.ok()) return { why: `HTTP ${response.status()}` };
        data = await response.json();
      } catch (error) {
        return { why: `重讀失敗：${error.message}` };
      }
      if (!data || data.success !== true || !data.obj) return { why: '回應不成功' };
      const lists = { blackList: data.obj.blackList, whiteList: data.obj.whiteList };
      for (const [key, rows] of Object.entries(lists)) {
        if (!Array.isArray(rows)) return { why: `${key} 不是陣列` };
        const seen = new Set();
        for (const row of rows) {
          const id = row && row.id;
          // id 要是非空字串、不含空白或逗號（刪除請求只送一個 id）、同份不重複
          if (typeof id !== 'string' || id === '' || /[\s,]/.test(id) || seen.has(id)) return { why: `${key} 的 id 無效：${JSON.stringify(id)}` };
          seen.add(id);
        }
      }
      return { lists };
    };
    const idsOf = (rows) => rows.map((row) => row.id);
    // 舊 id 都要留在原來那一份
    const oldIntact = (snap, lists) => ['blackList', 'whiteList'].every((key) => idsOf(snap[key]).every((id) => idsOf(lists[key]).includes(id)));
    const total = (lists) => lists.blackList.length + lists.whiteList.length;
    // 候選按列算、兩份合起來：同一個新 id 兩份都有算 2 筆
    const candidatesOf = (snap, lists) => {
      const known = new Set([...idsOf(snap.blackList), ...idsOf(snap.whiteList)]);
      return ['blackList', 'whiteList'].flatMap((key) => lists[key].filter((row) => !known.has(row.id)).map((row) => ({ ...row, list: key })));
    };
    const ours = (row) => row.list === 'blackList' && row.name === 'TestList';
    const sameIds = (a, b) => a.length === b.length && a.every((id) => b.includes(id));
    const asSnapshot = (snap, lists) => ['blackList', 'whiteList'].every((key) => sameIds(idsOf(snap[key]), idsOf(lists[key])));

    const before = await readLists();
    if (!before.lists) throw new Error(`新增前的名單無效：${before.why}`);
    const snapshot = before.lists;
    const shared = idsOf(snapshot.blackList).filter((id) => idsOf(snapshot.whiteList).includes(id));
    if (shared.length) throw new Error(`新增前黑、白名單有相同的 id：${shared.join('、')}`);
    expect([...snapshot.blackList, ...snapshot.whiteList].filter((row) => row.name === 'TestList'), '新增前不能已有 TestList').toEqual([]);
    let confirmedId = null;
    let failure;
    try {
      // 先透過 API 新增一筆
      const addResp = await csrfPost(page, baseURL + '/adminPage/denyAllow/addOver', {
        form: { id: '', name: 'TestList', ip: '192.168.1.1\n10.0.0.1\n172.16.0.0/12' }
      });
      const addData = await addResp.json();
      expect(addData.success).toBe(true);

      // 確認：兩份都有效、舊 id 都在原來那一份、總列數恰為快照加 1、候選恰好 1 筆且內容符合
      const added = await readLists();
      expect(added.why, '新增後的名單要有效').toBeUndefined();
      expect(oldIntact(snapshot, added.lists), '新增後舊的 id 都要留在原來那一份').toBe(true);
      expect(total(added.lists)).toBe(total(snapshot) + 1);
      const fresh = candidatesOf(snapshot, added.lists);
      expect(fresh).toHaveLength(1);
      expect(ours(fresh[0]), `新增的那一筆要是這一則建的：${JSON.stringify(fresh[0])}`).toBe(true);
      confirmedId = fresh[0].id;

      // 進入合併頁面檢查
      const messages = await openDeny(page);

      const row = listRow(page, 'TestList');
      await expect(row).toHaveCount(1);
      // 「IP 數量」那一欄應顯示 3
      const heads = (await activePane(page).locator('thead th').allTextContents()).map((text) => text.trim());
      const column = heads.indexOf(messages['denyAllowStr.ipCount']);
      expect(column).toBeGreaterThan(0);
      await expect(row.locator('td').nth(column)).toHaveText('3');
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      // 收尾報錯時帶上原本的錯誤，看得出原本壞在哪
      const fail = (row, detail) => {
        throw new Error(`收尾：第 ${row} 列，${detail}`, failure ? { cause: failure } : undefined);
      };
      const now = await readLists();
      if (!now.lists) fail(1, `重讀的名單無效（${now.why}），不刪`);
      const left = candidatesOf(snapshot, now.lists);
      let target = null;
      let row;
      if (confirmedId !== null) {
        // 已確認只看 id，不管它現在在哪一份名單
        if (left.length === 0) fail(3, '已確認、候選 0 筆，不當作已清理');
        if (left.length > 1) fail(4, `已確認，候選多於 1 筆（${left.map((r) => `${r.list}:${r.id}`).join('、')}），不刪`);
        if (left[0].id !== confirmedId) fail(4, `已確認，id 與記下的不同（記下 ${confirmedId}，候選 ${left[0].id}），不刪`);
        [target, row] = [confirmedId, 2];
      } else if (left.length === 0) {
        // 第 5 列：新增沒有成立，不刪、不另外報錯，保留原本的失敗
      } else if (left.length === 1 && oldIntact(snapshot, now.lists) && total(now.lists) === total(snapshot) + 1 && ours(left[0])) {
        [target, row] = [left[0].id, 6];
      } else {
        fail(7, `未確認，候選 ${left.length} 筆或舊 id 不在原來那份或內容不符，不刪`);
      }
      if (target !== null) {
        await csrfPost(page, baseURL + '/adminPage/denyAllow/del', { form: { id: target } }).catch(() => {});
        const done = await readLists();
        if (!done.lists) fail(row, `刪除 ${target} 後重讀的名單無效（${done.why}）`);
        if (!asSnapshot(snapshot, done.lists)) fail(row, `刪除 ${target} 後與快照不同`);
      }
    }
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
