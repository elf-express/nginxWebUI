const { test, expect } = require('@playwright/test');
const { login, csrfPost, pageRecords } = require('./helpers');

const url = '/adminPage/operateLog';
const content = /查看內容|查看内容/;
const clear = /清空日誌|清空日志/;
const empty = /暫無資料|暂无数据/;
const rows = page => page.locator('#app .ant-table-row');

async function open(page) {
  await page.goto(url);
  await expect(page.locator('#app h1')).toHaveText(/操作日誌|操作日志/);
}

async function legacy(page) {
  await expect(page).toHaveURL(/legacy=1/);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('.layui-body .layui-table')).toBeVisible();
}

async function seed(page, count = 1) {
  expect((await (await csrfPost(page, url + '/delAll')).json()).success).toBe(true);
  if (!count) return;
  // basic/addOver 不寫操作日誌。用目前的 WAF 保留天數重存，建立真實紀錄且不改設定。
  const waf = '/adminPage/crowdsecGuard/waf';
  const status = await (await page.request.get(waf + '/status')).json();
  expect(status.success).toBe(true);
  const days = String(status.obj.retentionDays);
  for (let i = 0; i < count; i++) {
    const result = await csrfPost(page, waf + '/retention', { form: { days } });
    expect((await result.json()).success).toBe(true);
  }
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('loads Vue version by default', async ({ page }) => {
  await open(page);
  await expect(page.locator('script[src*="/js/spa/operateLog.js"]')).toHaveCount(1);
  await expect(page.locator('#app .layui-table')).toHaveCount(0);
  await expect(page.locator('#app thead th')).toHaveText([/用戶名|用户名/, /操作時間|操作时间/, '操作']);
});

test('POST with forwarded paging parameters and no legacy form field still returns Vue', async ({ page }) => {
  // 遠端節點收到的 GET 會轉成 POST；以 header 驗證，保留與轉發相同的分頁欄位。
  const response = await csrfPost(page, url, { form: { curr: '2', limit: '10' } });
  expect(response.ok()).toBe(true);
  expect(await response.text()).toContain('/js/spa/operateLog.js');
});

test('legacy=1 shows old page', async ({ page }) => {
  await page.goto(url + '?legacy=1');
  await legacy(page);
});

for (const [name, pattern, response] of [
  ['bundle 404', '**/js/spa/operateLog.js*', { status: 404, body: '' }],
  ['bundle runtime error', '**/js/spa/operateLog.js*', { contentType: 'application/javascript', body: 'throw new Error("boom")' }],
  ['i18n 500', '**/adminPage/i18n*', { status: 500, body: '' }],
]) {
  test('falls back on ' + name, async ({ page }) => {
    await page.route(pattern, route => route.fulfill(response));
    await page.goto(url);
    await legacy(page);
  });
}

test('pageData 500 shows error and reload recovers', async ({ page }) => {
  const pattern = '**/adminPage/operateLog/pageData*';
  await page.route(pattern, route => route.fulfill({ status: 500 }));
  await open(page);
  await expect(page.locator('#app .ant-alert-error')).toBeVisible();
  await page.unroute(pattern);
  await page.getByRole('button', { name: /重新載入|重新加载/ }).click();
  await expect(page.locator('#app .ant-table')).toBeVisible();
});

test('pagination matches legacy order', async ({ page }) => {
  await seed(page, 25);
  const records = await pageRecords(page, url, 10);
  expect(records).toHaveLength(10);
  expect(Object.keys(records[0]).sort()).toEqual(['adminName', 'createTime', 'id']);
  expect(records[0].createTime).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  await open(page);
  await expect(page.locator('#app .ant-pagination-total-text')).toContainText('25');
  const old = await page.context().newPage();
  for (let curr = 1; curr <= 3; curr++) {
    if (curr > 1) await page.locator('#app .ant-pagination-item-' + curr).click();
    await old.goto(url + '?legacy=1&curr=' + curr + '&limit=10');
    const legacyRows = old.locator('.layui-body .layui-table tbody tr');
    await expect(legacyRows).toHaveCount(curr === 3 ? 5 : 10);
    const expected = await legacyRows.evaluateAll(trs => trs.map(tr => [
      tr.cells[0].innerText, tr.cells[1].innerText, tr.querySelector('button').getAttribute('onclick').match(/'(\d+)'/)[1],
    ]));
    // 同秒寫入的紀錄可能顯示相同時間，另比對 id。
    await expect.poll(() => rows(page).evaluateAll(trs => trs.map(tr => [
      tr.cells[0].innerText, tr.cells[1].innerText, tr.dataset.rowKey,
    ]))).toEqual(expected);
  }
  await old.goto(url + '?legacy=1&curr=1&limit=10');
  for (const curr of [2, 3]) {
    await old.locator('#pageInfo .layui-laypage-next').click();
    await expect(old.locator('#searchForm input[name=curr]')).toHaveValue(String(curr));
    await expect(old.locator('#app')).toHaveCount(0);
    await expect(old.locator('.layui-body .layui-table tbody tr')).toHaveCount(curr === 3 ? 5 : 10);
  }
  await old.close();
});

test('empty shows noData', async ({ page }) => {
  await seed(page, 0);
  await open(page);
  await expect(page.locator('#app .ant-table-placeholder')).toHaveText(empty);
});

test('content opens inline diff', async ({ page }) => {
  await seed(page);
  await open(page);
  await page.getByRole('button', { name: content }).click();
  const table = page.getByRole('dialog').locator('table.diff.inlinediff');
  await expect(table).toBeVisible();
  await expect(table.locator('thead')).toHaveText(/之前文件.*之[後后]文件/);
  await expect(table.locator('.insert')).toContainText('[CrowdSec] WAF retention');
  await expect(table.locator('.delete')).toHaveText('');
});

test('clear asks confirm', async ({ page }) => {
  await seed(page);
  await open(page);
  await expect(rows(page)).toHaveCount(1);
  const button = page.getByRole('button', { name: clear });
  const dialog = page.getByRole('dialog');
  await button.click();
  await expect(dialog).toContainText(/確認刪除|确认删除/);
  await dialog.getByRole('button', { name: /關\s*閉|关\s*闭/ }).click();
  await expect(dialog).toBeHidden();
  await expect(rows(page)).toHaveCount(1);
  await button.click();
  await dialog.getByRole('button', { name: /提\s*交/ }).click();
  await expect(page.locator('#app .ant-table-placeholder')).toHaveText(empty);
  expect(await pageRecords(page, url)).toEqual([]);
});

test('session expired redirects to login', async ({ page, context }) => {
  await seed(page);
  await open(page);
  await expect(rows(page)).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  await context.clearCookies();
  await page.getByRole('button', { name: content }).click();
  await expect(page).toHaveURL(/adminPage\/login/);
});

test('english labels', async ({ page }) => {
  await seed(page);
  try {
    const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'en_US' } });
    expect((await res.json()).success).toBe(true);
    await page.goto(url);
    await expect(page.locator('#app h1')).toHaveText('Operate Log');
    await expect(page.locator('#app')).not.toContainText(/[\u4e00-\u9fff]/);
    await page.getByRole('button', { name: 'Content' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('table.diff thead')).toContainText('Base vs. Next');
    await expect(dialog).not.toContainText(/[\u4e00-\u9fff]/);
    await dialog.locator('.ant-modal-footer').getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Clear log' }).click();
    await expect(dialog).toContainText('Confirm delete?');
    await expect(dialog).not.toContainText(/[\u4e00-\u9fff]/);
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
    await page.route('**/adminPage/operateLog/delAll', route => route.fulfill({ status: 500 }));
    await dialog.getByRole('button', { name: 'Submit' }).click();
    await expect(page.locator('.ant-message-error')).toHaveText('There is an error. Please contact the developer.');
  } finally {
    await csrfPost(page, '/adminPage/login/changeLang', { form: { lang: 'zh' } });
  }
});
