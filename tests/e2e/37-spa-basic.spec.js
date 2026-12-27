const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');
const { BUILT_IN, dictionaryText, expectStaysOnLoadFailure } = require('./fixtures/load-failure');

// basic 頁 Vue 版（E-206 Phase 0）：預設新頁、功能與舊頁等價、legacy 逃生口、
// bundle／字典失敗顯示訊息、資料失敗可重試、session 過期導回登入。
const H1 = /基本參數配置|基本参数配置/;
const ADD = /添加基本參數配置|添加基本参数配置/;
// antd 會在兩個中文字的按鈕文字間插入空白（「提 交」）
const SUBMIT = /提\s*交/;

function row(page, name) {
  return page.locator('#app .basic-table .ant-table-row', {
    has: page.locator('td', { hasText: new RegExp(`^${name}$`) }),
  });
}

async function names(page) {
  return page.locator('#app .basic-table .ant-table-row td:nth-child(2)').allTextContents();
}

async function openBasic(page) {
  await page.goto('/adminPage/basic');
  await expect(page.locator('#app h1')).toHaveText(H1);
  await expect(row(page, 'worker_processes')).toBeVisible();
  // 寫入按鈕與勾選欄要等本機角色回應才出現（E-733）
  await expect(page.getByRole('button', { name: ADD })).toBeVisible();
}

async function addParam(page, name, value) {
  await page.getByRole('button', { name: ADD }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#basic-form-name').fill(name);
  await dialog.locator('#basic-form-value').fill(value);
  await dialog.getByRole('button', { name: SUBMIT }).click();
  await expect(row(page, name)).toBeVisible();
}

async function deleteParam(page, name) {
  await row(page, name).getByRole('button', { name: /刪除|删除/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: SUBMIT }).click();
  await expect(row(page, name)).toHaveCount(0);
}

test.describe('basic 頁 Vue 版', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('預設載入 Vue 版', async ({ page }) => {
    await openBasic(page);
    await expect(page.locator('script[src*="/js/spa/basic.js"]')).toHaveCount(1);
    await expect(page.locator('#app .layui-table')).toHaveCount(0);
    await expect(row(page, 'events')).toBeVisible();
  });

  test('新增 → 編輯 → 刪除', async ({ page }) => {
    await openBasic(page);
    await addParam(page, 'e2e_spa_crud', 'on');

    await row(page, 'e2e_spa_crud').getByRole('button', { name: /編輯|编辑/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('#basic-form-value')).toHaveValue('on');
    await dialog.locator('#basic-form-value').fill('off');
    await dialog.getByRole('button', { name: SUBMIT }).click();
    await expect(row(page, 'e2e_spa_crud')).toContainText('off');

    await deleteParam(page, 'e2e_spa_crud');
  });

  test('空名稱不送出', async ({ page }) => {
    await openBasic(page);
    await page.getByRole('button', { name: ADD }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: SUBMIT }).click();
    await expect(page.locator('.ant-message')).toContainText(/名稱為空|名称为空/);
    await expect(dialog).toBeVisible();
  });

  test('上移改變順序', async ({ page }) => {
    await openBasic(page);
    await addParam(page, 'e2e_spa_order', '1');
    const before = (await names(page)).indexOf('e2e_spa_order');
    expect(before).toBeGreaterThan(0);

    await row(page, 'e2e_spa_order').getByRole('button', { name: /上移/ }).click();
    await expect.poll(async () => (await names(page)).indexOf('e2e_spa_order')).toBe(before - 1);

    await deleteParam(page, 'e2e_spa_order');
  });

  test('批次刪除與未選擇提示', async ({ page }) => {
    await openBasic(page);
    await page.getByRole('button', { name: /批量刪除|批量删除/ }).click();
    await expect(page.locator('.ant-message')).toContainText(/未選擇|未选择/);

    await addParam(page, 'e2e_spa_bulk_a', '1');
    await addParam(page, 'e2e_spa_bulk_b', '2');
    await row(page, 'e2e_spa_bulk_a').locator('input[type="checkbox"]').check();
    await row(page, 'e2e_spa_bulk_b').locator('input[type="checkbox"]').check();
    await page.getByRole('button', { name: /批量刪除|批量删除/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: SUBMIT }).click();

    await expect(row(page, 'e2e_spa_bulk_a')).toHaveCount(0);
    await expect(row(page, 'e2e_spa_bulk_b')).toHaveCount(0);
  });

  test('?legacy=1 回舊版頁', async ({ page }) => {
    await page.goto('/adminPage/basic?legacy=1');
    await expect(page.locator('table.layui-table').first()).toBeVisible();
    await expect(page.locator('#windowDiv')).toHaveCount(1);
    await expect(page.locator('#app')).toHaveCount(0);
  });

  test('bundle 載入失敗 shows load failure', async ({ page }) => {
    const text = await dictionaryText(page);
    await page.route('**/js/spa/basic.js*', (route) => route.fulfill({ status: 404, body: '' }));
    await expectStaysOnLoadFailure(page, '/adminPage/basic', text, 'table.layui-table');
  });

  test('bundle 執行時丟錯 shows load failure', async ({ page }) => {
    const text = await dictionaryText(page);
    await page.route('**/js/spa/basic.js*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/javascript', body: 'throw new Error("boom")' }));
    await expectStaysOnLoadFailure(page, '/adminPage/basic', text, 'table.layui-table');
  });

  test('i18n 字典取不到 shows load failure', async ({ page }) => {
    await page.route('**/adminPage/i18n*', (route) => route.fulfill({ status: 500, body: '' }));
    await expectStaysOnLoadFailure(page, '/adminPage/basic', BUILT_IN, 'table.layui-table');
  });

  test('頁面資料失敗時顯示錯誤，重新載入後恢復', async ({ page }) => {
    let fail = true;
    await page.route('**/adminPage/basic/pageData*', (route) =>
      fail ? route.fulfill({ status: 500, body: '' }) : route.continue());
    await page.goto('/adminPage/basic');
    await expect(page.locator('#app .ant-alert-error')).toBeVisible();

    fail = false;
    await page.getByRole('button', { name: /重新載入|重新加载/ }).click();
    await expect(row(page, 'worker_processes')).toBeVisible();
  });

  test('session 過期時操作會導回登入頁', async ({ page, context }) => {
    await openBasic(page);
    await page.waitForLoadState('networkidle');
    await context.clearCookies();
    await row(page, 'worker_processes').getByRole('button', { name: /編輯|编辑/ }).click();
    await page.waitForURL(/adminPage\/login/, { waitUntil: 'commit' });
  });

  test('模組開關：啟用連帶啟用依賴，停用連帶停用相依', async ({ page }) => {
    const GEO = 'ngx_stream_geoip2_module.so';
    const STREAM = 'ngx_stream_module.so';
    // CI 與 Windows 上磁碟沒有模組，改寫 pageData 讓開關出現；setModuleEnable 照常送到真後端
    const idOf = {};
    await page.route('**/adminPage/basic/pageData*', async (route) => {
      const res = await route.fetch();
      const json = await res.json();
      for (const m of json.obj.moduleList) {
        idOf[m.name] = String(m.id);
      }
      json.obj.isLinux = true;
      json.obj.modulesOnDisk = [STREAM, GEO];
      await route.fulfill({ response: res, json });
    });
    const calls = [];
    page.on('request', (req) => {
      if (req.url().includes('/adminPage/basic/setModuleEnable')) {
        calls.push(req.postData());
      }
    });

    await page.goto('/adminPage/basic');
    await expect(page.locator('#app h1')).toHaveText(H1);
    const geo = page.getByRole('switch', { name: GEO });
    const stream = page.getByRole('switch', { name: STREAM });
    await expect(geo).not.toBeChecked();
    await expect(stream).not.toBeChecked();

    try {
      await geo.click();
      await expect(stream).toBeChecked();
      await expect(geo).toBeChecked();
      await expect(page.locator('.ant-message')).toContainText(/已自動啟用依賴模組|已自动启用依赖模组/);
      expect(calls.map((c) => new URLSearchParams(c).get('enable'))).toEqual(['1', '1']);
      expect(calls.map((c) => new URLSearchParams(c).get('id'))).toEqual([idOf[GEO], idOf[STREAM]]);

      calls.length = 0;
      await stream.click();
      await expect(stream).not.toBeChecked();
      await expect(geo).not.toBeChecked();
      await expect(page.locator('.ant-message')).toContainText(/已自動停用相依模組|已自动停用相依模组/);
      expect(calls.map((c) => new URLSearchParams(c).get('enable'))).toEqual(['0', '0']);
      expect(calls.map((c) => new URLSearchParams(c).get('id'))).toEqual([idOf[STREAM], idOf[GEO]]);
    } finally {
      // 失敗時把兩個模組都關回去
      for (const sw of [geo, stream]) {
        if (await sw.isChecked()) {
          await sw.click();
          await expect(sw).not.toBeChecked();
        }
      }
    }
  });

  // 失敗那筆由 page.route 回應，其餘照常送到真後端；每例用「後端拒絕」與「連線中斷」各跑一次
  for (const [title, clicked, start, failAt] of [
    ['first on enable', 'geo', false, 1],
    ['first on disable', 'stream', true, 1],
    ['second on enable', 'geo', false, 2],
    ['second on disable', 'stream', true, 2],
  ]) {
    test(`module switch stops at the failed request: ${title}`, async ({ page }) => {
      const FILES = { stream: 'ngx_stream_module.so', geo: 'ngx_stream_geoip2_module.so' };
      const follower = clicked === 'geo' ? 'stream' : 'geo';
      const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
      const errors = [];
      page.on('pageerror', (err) => errors.push(String(err)));

      const read = async () => {
        const { moduleList } = (await (await page.request.get('/adminPage/basic/pageData')).json()).obj;
        const find = (key) => moduleList.find((m) => m.name === FILES[key]);
        return { stream: find('stream'), geo: find('geo') };
      };
      const enabled = async () => {
        const { stream, geo } = await read();
        return { stream: Boolean(stream.enable), geo: Boolean(geo.enable) };
      };
      const original = await enabled();
      const { stream, geo } = await read();
      const idOf = { stream: String(stream.id), geo: String(geo.id) };
      const restore = async (wanted) => {
        for (const key of ['stream', 'geo']) {
          const res = await csrfPost(page, '/adminPage/basic/setModuleEnable', { form: { id: idOf[key], enable: wanted[key] ? 1 : 0 } });
          expect((await res.json()).success).toBe(true);
        }
        expect(await enabled()).toEqual(wanted);
      };

      // CI 與 Windows 上磁碟沒有模組，改寫 pageData 讓開關出現
      await page.route('**/adminPage/basic/pageData*', async (route) => {
        const res = await route.fetch();
        const json = await res.json();
        json.obj.isLinux = true;
        json.obj.modulesOnDisk = [FILES.stream, FILES.geo];
        await route.fulfill({ response: res, json });
      });
      let calls = [];
      let fail;
      await page.route('**/adminPage/basic/setModuleEnable*', (route) => {
        const form = new URLSearchParams(route.request().postData());
        calls.push([form.get('id'), form.get('enable')]);
        return calls.length === failAt ? fail(route) : route.continue();
      });

      const to = start ? '0' : '1';
      const wanted = {
        calls: [clicked, follower].slice(0, failAt).map((key) => [idOf[key], to]),
        state: { [clicked]: failAt === 1 ? start : !start, [follower]: start },
      };
      const REPLIES = [
        ['rejected', (route) => route.fulfill({ json: { success: false, status: '500', msg: 'e810-module-fail' } }), 'e810-module-fail'],
        ['aborted', (route) => route.abort(), messages['commonStr.errorInfo']],
      ];
      try {
        for (const [reply, respond, notice] of REPLIES) {
          await restore({ stream: start, geo: start });
          calls = [];
          fail = respond;
          await page.goto('/adminPage/basic');
          const switches = { stream: page.getByRole('switch', { name: FILES.stream }), geo: page.getByRole('switch', { name: FILES.geo }) };
          for (const sw of Object.values(switches)) await expect(sw, reply).toBeChecked({ checked: start });

          await switches[clicked].click();
          await expect(page.locator('.ant-message-error'), reply).toHaveText([notice]);
          // 只有這一則：沒有「已自動啟用／停用」的提示
          await expect(page.locator('.ant-message-notice'), reply).toHaveCount(1);
          expect(calls, reply).toEqual(wanted.calls);
          for (const key of ['stream', 'geo']) {
            await expect(switches[key], `${reply} ${key}`).toBeChecked({ checked: wanted.state[key] });
          }
          expect(await enabled(), reply).toEqual(wanted.state);
        }
        expect(errors).toEqual([]);
      } finally {
        await restore(original);
      }
    });
  }

  test('英文語系顯示英文字串', async ({ page }) => {
    try {
      const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } });
      expect((await res.json()).success).toBe(true);
      await page.goto('/adminPage/basic');
      await expect(page.locator('#app h1')).toHaveText('Basic configuration');
      await expect(page.getByRole('button', { name: /Add basic parameter/ })).toBeVisible();
    } finally {
      await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
    }
  });
});
