// server 儲存流程端對端:新增 → 存檔 → 重載驗證持久化 → 編輯 → enable 切換 → 刪除清理。
// 背景:此前沒有任何 spec 觸發過 /adminPage/server/addOver(儲存零覆蓋),
// 生產環境(PostgreSQL)儲存壞掉時測試照樣全綠。本 spec 同時被 playwright.pg.config.js
// 選入 PG smoke,於 PostgreSQL 上驗證同一條路徑。
const { test, expect } = require('@playwright/test');
const { login, csrfPost, pageRecords } = require('./helpers');

test.describe('server 儲存流程 — 新增/編輯/enable 持久化', () => {
  const NAME = 'e2e-save-33.test';

  test('新增 → 存檔 → 編輯 → enable 切換 → 刪除,全程持久化', async ({ page }) => {
    await login(page);
    const row = page.locator('#app tr[data-row-key]', { hasText: NAME });
    const toggle = row.getByRole('switch');
    const form = page.locator('.ant-modal:visible:has([data-dialog=server-form])');

    async function reloadList() {
      // 先卸載上一頁，避免把存檔或刪除觸發的重新查詢當成本次載入。
      await page.goto('about:blank');
      const loaded = page.waitForResponse('**/adminPage/server/pageData*');
      await page.goto('/adminPage/server');
      expect((await (await loaded).json()).success).toBe(true);
      await expect(page.locator('[data-action=add-server]')).toBeEnabled();
    }

    async function save() {
      const response = page.waitForResponse('**/adminPage/server/addOver');
      await form.locator('.ant-modal-footer .ant-btn-primary').click();
      const saved = await response;
      expect(saved.ok()).toBeTruthy();
      expect((await saved.json()).success).toBe(true);
      await expect(form).toBeHidden();
    }

    await reloadList();
    await page.locator('[data-action=add-server]').click();
    await expect(form).toBeVisible();

    // 編輯視窗不應再有黑白名單綁定 UI
    await expect(page.locator("button[onclick='setDenyAllow()']")).toHaveCount(0);
    await expect(page.locator('#denyAllowDiv')).toHaveCount(0);
    await expect(form.getByRole('button', { name: /黑白名單|黑白名单|deny.?allow|blacklist|whitelist/i })).toHaveCount(0);
    await expect(form.locator('[id*=denyAllow], [data-action*=deny-allow]')).toHaveCount(0);
    await page.locator('#server-serverName').fill(NAME);
    await page.locator('#server-port').fill('9001');
    await save();

    await reloadList();
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('9001');
    await row.locator('[data-action=edit]').click();
    await expect(page.locator('#server-serverName')).toHaveValue(NAME);
    await page.locator('#server-port').fill('9002');
    await save();

    await reloadList();
    await expect(row).toContainText('9002');
    // Boolean 欄位 update 路徑曾在 PG 上失效
    await expect(toggle).toBeChecked();
    const enabled = page.waitForResponse('**/adminPage/server/setEnable*');
    await toggle.click();
    const enableResp = await enabled;
    expect(enableResp.ok()).toBeTruthy();
    expect((await enableResp.json()).success).toBe(true);

    await reloadList();
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();

    await row.locator('[data-action=del]').click();
    const deleted = page.waitForResponse('**/adminPage/server/del');
    await page.locator('.ant-modal-confirm .ant-btn-primary').click();
    const delResp = await deleted;
    expect(delResp.ok()).toBeTruthy();
    expect((await delResp.json()).success).toBe(true);

    await reloadList();
    await expect(row).toHaveCount(0);
  });
});

// E-659：存檔中途失敗時，資料庫維持存檔前的樣子。參數送不是陣列的 JSON，會在寫到一半時丟例外
test.describe('server save is atomic', () => {
  const SERVER = '/adminPage/server';
  const UPSTREAM = '/adminPage/upstream';
  const NOT_ARRAY = '{"a":1}';
  const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const params = (...names) => JSON.stringify(names.map((name) => ({ name, value: 'v' })));
  const location = (path, locationParamJson) => ({ path, type: 0, value: 'http://127.0.0.1:18529', locationParamJson });
  const httpServer = (fields) => ({ proxyType: 0, listen: '19659', serverName: 'e659-http.test', enable: true, ...fields });

  const save = (page, server, serverParamJson, locations = []) => csrfPost(page, `${SERVER}/addOver`, {
    form: { serverJson: JSON.stringify(server), serverParamJson, locationJson: JSON.stringify(locations) },
  });

  async function ok(response) {
    const result = await response.json();
    expect(result.success, JSON.stringify(result)).toBe(true);
    return result.obj;
  }

  /** 後端例外由 AppFilter 記錄後吞掉，回應沒有內容 */
  async function expectSaveFailed(response) {
    expect(await response.text()).toBe('');
  }

  const detail = async (page, id) => ok(await page.request.get(`${SERVER}/detail`, { params: { id } }));
  const names = (json) => JSON.parse(json).map((param) => param.name);

  /** 新增後依唯一的 descr 找出 id */
  async function create(page, ids, server, serverParamJson, locations) {
    await ok(await save(page, server, serverParamJson, locations));
    const found = (await pageRecords(page, SERVER)).filter((record) => record.descr === server.descr);
    ids.push(...found.map((record) => record.id));
    expect(found).toHaveLength(1);
    return found[0].id;
  }

  /** 讀出存檔前的完整內容，先確認是預期的原始資料 */
  async function original(page, id, descr, paths) {
    const before = await detail(page, id);
    expect(before.server.id).toBe(id);
    expect(before.server.descr).toBe(descr);
    expect(names(before.paramJson)).toEqual(['X-Old']);
    expect(before.locationList.map((item) => item.path)).toEqual(paths);
    for (const item of before.locationList) expect(names(item.locationParamJson)).toEqual(['L-Old']);
    return before;
  }

  async function remove(page, serverIds, upstreamId) {
    for (const id of serverIds) await ok(await csrfPost(page, `${SERVER}/del`, { form: { id } }));
    if (upstreamId) await ok(await csrfPost(page, `${UPSTREAM}/del`, { form: { id: upstreamId } }));
  }

  test('failed http save keeps the stored server', async ({ page }) => {
    await login(page);
    const tag = unique();
    const descr = `before ${tag}`;
    const ids = [];
    try {
      const id = await create(page, ids, httpServer({ descr }), params('X-Old'), [location('/old', params('L-Old'))]);
      const before = await original(page, id, descr, ['/old']);

      const changed = httpServer({ id, descr: `after ${tag}` });
      await expectSaveFailed(await save(page, changed, params('X-New'), [location('/new', NOT_ARRAY)]));
      expect(await detail(page, id)).toEqual(before);

      await ok(await save(page, changed, params('X-New'), [location('/new', '[]')]));
      const after = await detail(page, id);
      expect(after.server.descr).toBe(`after ${tag}`);
      expect(names(after.paramJson)).toEqual(['X-New']);
      expect(after.locationList.map((item) => item.path)).toEqual(['/new']);
      expect(names(after.locationList[0].locationParamJson)).toEqual([]);
    } finally {
      await remove(page, ids);
    }
  });

  test('failed tcp save keeps the stored server', async ({ page }) => {
    await login(page);
    const tag = unique();
    const ids = [];
    let upstreamId;
    try {
      upstreamId = (await ok(await csrfPost(page, `${UPSTREAM}/saveBlock`, { form: {
        id: '', name: `e659-tcp-${tag}`, proxyType: 1, rawContent: 'server 127.0.0.1:18529;', convertLegacy: false,
      } }))).id;
      expect(upstreamId).toBeTruthy();

      // TCP server 存檔失敗
      const tcpDescr = `before tcp ${tag}`;
      const tcp = { proxyType: 1, proxyUpstreamId: upstreamId, listen: '19661', enable: true };
      const tcpId = await create(page, ids, { ...tcp, descr: tcpDescr }, params('X-Old'));
      const tcpBefore = await original(page, tcpId, tcpDescr, []);
      await expectSaveFailed(await save(page, { ...tcp, id: tcpId, descr: `after tcp ${tag}` }, NOT_ARRAY));
      expect(await detail(page, tcpId)).toEqual(tcpBefore);

      // HTTP server 改存成 TCP 失敗，location 與它的參數還在
      const httpDescr = `before http ${tag}`;
      const httpId = await create(page, ids, httpServer({ descr: httpDescr }), params('X-Old'), [location('/old', params('L-Old'))]);
      const httpBefore = await original(page, httpId, httpDescr, ['/old']);
      await expectSaveFailed(await save(page,
        httpServer({ id: httpId, descr: `after http ${tag}`, proxyType: 1, proxyUpstreamId: upstreamId }), NOT_ARRAY));
      expect(await detail(page, httpId)).toEqual(httpBefore);
    } finally {
      await remove(page, ids, upstreamId);
    }
  });
});
