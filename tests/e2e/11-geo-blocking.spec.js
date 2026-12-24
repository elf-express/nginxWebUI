const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

test.describe('國家存取控制', () => {

  test('黑白名單頁面應有三個 tab（黑白名單／國家／ASN）', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/denyAllow');
    await page.waitForSelector('.layui-tab');

    const tabs = page.locator('.layui-tab-title li');
    await expect(tabs).toHaveCount(3);
  });

  test('國家存取控制 tab 可正常切換', async ({ page }) => {
    await login(page);
    await page.goto('/adminPage/denyAllow');
    await page.waitForSelector('.layui-tab');

    // 點擊第二個 tab（國家存取控制）
    await page.locator('.layui-tab-title li').nth(1).click();
    await page.waitForTimeout(2000);

    // 確認國家 tab 內容可見（用 #geoTabContent 包裝的 div）
    const geoTab = page.locator('#geoTabContent');
    await expect(geoTab).toBeVisible({ timeout: 5000 });
  });

  test('國家 API 回傳正確結構', async ({ page, baseURL }) => {
    await login(page);

    const response = await page.request.get(baseURL + '/adminPage/geo/countries');
    const data = await response.json();
    expect(data.success).toBe(true);
    expect(Array.isArray(data.obj)).toBe(true);
    expect(data.obj.length).toBeGreaterThan(0);

    // 確認亞洲存在
    const asia = data.obj.find(c => c.key === 'asia');
    expect(asia).toBeDefined();
    expect(asia.countries.length).toBeGreaterThan(0);
    expect(asia.countries[0]).toHaveProperty('code');
    expect(asia.countries[0]).toHaveProperty('nameZh');
    expect(asia.countries[0]).toHaveProperty('nameEn');
  });

  test('可以儲存國家規則', async ({ page, baseURL }) => {
    await login(page);

    // 收尾只清這一則自己新增的那一筆（E-721）：新增前讀 geo/list 當快照，新增後確認舊列全在、
    // 只多一筆而且內容相符才記下 id；finally 重讀，照處置表決定刪、不刪或報錯，刪除與否以重讀為準
    const readRules = async () => {
      let data;
      try {
        const response = await page.request.get(baseURL + '/adminPage/geo/list');
        if (!response.ok()) return { why: `HTTP ${response.status()}` };
        data = await response.json();
      } catch (error) {
        return { why: `重讀失敗：${error.message}` };
      }
      if (!data || data.success !== true) return { why: '回應不成功' };
      if (!Array.isArray(data.obj)) return { why: '清單不是陣列' };
      const seen = new Set();
      for (const row of data.obj) {
        const id = row && row.id;
        // id 要是非空字串、不含空白或逗號（刪除請求只送一個 id）、同份不重複
        if (typeof id !== 'string' || id === '' || /[\s,]/.test(id) || seen.has(id)) return { why: `id 無效：${JSON.stringify(id)}` };
        seen.add(id);
      }
      return { rows: data.obj };
    };
    const same = (a, b) => JSON.stringify(Object.keys(a).sort().map((k) => [k, a[k]])) === JSON.stringify(Object.keys(b).sort().map((k) => [k, b[k]]));
    const oldIntact = (snap, rows) => snap.every((old) => rows.some((row) => row.id === old.id && same(old, row)));
    const candidatesOf = (snap, rows) => rows.filter((row) => !snap.some((old) => old.id === row.id));
    const ours = (row) => row.countries === 'TW' && (row.mode === 0 || row.mode === '0') && (row.serverId === undefined || row.serverId === null);

    const before = await readRules();
    if (!before.rows) throw new Error(`新增前的國家規則清單無效：${before.why}`);
    const snapshot = before.rows;
    let confirmedId = null;
    let failure;
    try {
      // 直接透過 API 儲存（避免 UI tab 切換和折疊面板的互動問題）
      const saveResponse = await csrfPost(page, baseURL + '/adminPage/geo/addOver', {
        form: {
          mode: '0',
          countries: 'TW',
          enable: 'true'
        }
      });
      const saveData = await saveResponse.json();
      expect(saveData.success).toBe(true);

      // 確認：清單有效、舊列全在、總列數恰為快照加 1、候選恰好 1 筆且內容符合
      const added = await readRules();
      expect(added.why, '新增後的國家規則清單要有效').toBeUndefined();
      expect(oldIntact(snapshot, added.rows), '新增後舊的國家規則都要還在且不變').toBe(true);
      expect(added.rows).toHaveLength(snapshot.length + 1);
      const fresh = candidatesOf(snapshot, added.rows);
      expect(fresh).toHaveLength(1);
      expect(ours(fresh[0]), `新增的那一筆要是這一則建的：${JSON.stringify(fresh[0])}`).toBe(true);
      confirmedId = fresh[0].id;

      // 驗證儲存結果
      const detailResponse = await page.request.get(baseURL + '/adminPage/geo/detail');
      const detailData = await detailResponse.json();
      expect(detailData.success).toBe(true);
      expect(detailData.obj).not.toBeNull();
      expect(detailData.obj.countries).toContain('TW');
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      // 收尾報錯時帶上原本的錯誤，看得出原本壞在哪
      const fail = (row, detail) => {
        throw new Error(`收尾：第 ${row} 列，${detail}`, failure ? { cause: failure } : undefined);
      };
      const now = await readRules();
      if (!now.rows) fail(1, `重讀的清單無效（${now.why}），不刪`);
      const left = candidatesOf(snapshot, now.rows);
      let target = null;
      let row;
      if (confirmedId !== null) {
        if (left.length === 0) fail(3, '已確認、候選 0 筆，不當作已清理');
        if (left.length > 1) fail(4, `已確認，候選多於 1 筆（${left.map((r) => r.id).join('、')}），不刪`);
        if (left[0].id !== confirmedId) fail(4, `已確認，id 與記下的不同（記下 ${confirmedId}，候選 ${left[0].id}），不刪`);
        [target, row] = [confirmedId, 2];
      } else if (left.length === 0) {
        // 第 5 列：新增沒有成立，不刪、不另外報錯，保留原本的失敗
      } else if (left.length === 1 && oldIntact(snapshot, now.rows) && now.rows.length === snapshot.length + 1 && ours(left[0])) {
        [target, row] = [left[0].id, 6];
      } else {
        fail(7, `未確認，候選 ${left.length} 筆或舊列不同或內容不符，不刪`);
      }
      if (target !== null) {
        await csrfPost(page, baseURL + '/adminPage/geo/del', { form: { id: target } }).catch(() => {});
        const done = await readRules();
        if (!done.rows) fail(row, `刪除 ${target} 後重讀的清單無效（${done.why}）`);
        if (done.rows.length !== snapshot.length || !oldIntact(snapshot, done.rows)) fail(row, `刪除 ${target} 後與快照不同`);
      }
    }
  });
});
