/**
 * E-999：批量命令的結果在同一個對話框的步驟 2，分成整批拒絕、收到輸出、無法確認三種。
 * cmdOver 一律用 page.route 模擬，節點是本機 stub，不會真的執行指令。
 */
const { test: base, expect } = require('@playwright/test');
const { login, csrfPost, TEST_CAPTCHA } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const endpoint = '/adminPage/remote';
const cmdOverUrl = '**/adminPage/remote/cmdOver';
const unknownText = '請求失敗，無法確認是否已執行。';
const dictionary = async page => (await (await page.request.get('/adminPage/i18n')).json()).obj;

async function post(page, path, form) {
  const res = await csrfPost(page, endpoint + '/' + path, { form });
  expect(res.status()).toBe(200);
  return res.json();
}

async function setLanguage(page, lang) {
  const res = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await res.json()).success).toBe(true);
}

const test = base.extend({
  node: async ({ page }, use) => {
    await login(page);
    const original = (await dictionary(page)).lang;
    const server = await startRemoteStub();
    let id;
    try {
      const { host: ip, port } = server;
      const descr = 'e999-' + port;
      const form = { protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA, descr, ip, port, parentId: '' };
      expect((await post(page, 'addOver', form)).success).toBe(true);
      const rows = (await (await page.request.get(endpoint + '/allTable')).json()).data;
      id = rows.find(row => row.ip === ip && row.port === port).id;
      await setLanguage(page, 'zh_TW');
      // 監聽每個測試只註冊一次；submit 用起點索引切出自己那一輪
      const cmdOvers = [];
      page.on('request', req => { if (new URL(req.url()).pathname === endpoint + '/cmdOver') cmdOvers.push(req); });
      await use({ descr, cmdOvers });
    } finally {
      try {
        await setLanguage(page, original);
        if (id) expect((await post(page, 'del', { id })).success).toBe(true);
      } finally {
        await server.close();
      }
    }
  },
});

function dialog(page) {
  const modal = page.locator('.ant-modal-content:visible').filter({ has: page.locator('#cmd-servers, .cmd-result') });
  return {
    modal,
    opener: page.locator('.spa-toolbar [data-action=cmd]'),
    title: modal.locator('.ant-modal-title [tabindex="-1"]'),
    result: modal.locator('.cmd-result'),
    output: modal.locator('.command-output'),
    buttons: modal.locator('.ant-modal-footer button'),
    tags: modal.locator('.ant-select:has(#cmd-servers) .ant-select-selection-item'),
  };
}

/** 開框、勾節點、用預設的 check 送出；回傳的 sent() 是這次呼叫起的 cmdOver 請求 */
async function submit(page, node, { visit = true } = {}) {
  const from = node.cmdOvers.length;
  if (visit) await page.goto(endpoint);
  const ui = dialog(page);
  const loaded = page.waitForResponse('**/adminPage/remote/getCmdRemote');
  await ui.opener.click();
  await loaded;
  // 點左上角：點中央可能按到已選標籤的移除鈕（同 74）
  await ui.modal.locator('.ant-select:has(#cmd-servers) .ant-select-selector').click({ position: { x: 4, y: 4 } });
  const dropdown = page.locator('.ant-select-dropdown:visible');
  await dropdown.locator('.ant-select-tree-treenode').filter({ hasText: node.descr }).locator('.ant-select-tree-checkbox').click();
  // 窄而矮的視窗裡下拉會蓋住標題，用 Tab 讓選擇框失焦收起
  await page.keyboard.press('Tab');
  await expect(dropdown).toHaveCount(0);
  await expect(ui.modal.locator('.ant-select:has(#cmd-select) .ant-select-selection-item')).toContainText(/\S/);
  await ui.buttons.first().click();
  return { ...ui, sent: () => node.cmdOvers.slice(from) };
}

async function expectSentOnce(page, sent) {
  // 「沒有第二次請求」沒有事件可等（送出路徑沒有重試或計時器），只能固定觀察一段時間：
  // 抓得到呼叫前與這 1 秒內送出的重送，抓不到更晚的，或之後的操作才觸發的
  await page.waitForTimeout(1000);
  const requests = sent();
  expect(requests).toHaveLength(1);
  expect(new URLSearchParams(requests[0].postData()).get('cmd')).toBe('check');
}

async function expectResult(ui, text, role) {
  await expect(ui.title).toHaveText('執行結果');
  await expect(ui.result).toHaveText(text);
  await expect(ui.result).toHaveAttribute('role', role);
}

for (const [name, json, text] of [
  ['rejected with a reason', { success: false, msg: '無權操作此節點' }, '整批被拒絕，沒有執行：無權操作此節點'],
  ['rejected without a reason', { success: false }, '整批被拒絕，沒有執行。'],
]) {
  test(name, async ({ page, node }) => {
    await page.route(cmdOverUrl, route => route.fulfill({ json }));
    const ui = await submit(page, node);
    await expectResult(ui, text, 'alert');
    await expect(ui.output).toHaveCount(0);
    await expectSentOnce(page, ui.sent);
  });
}

test('received output shows the raw text', async ({ page, node }) => {
  await page.route(cmdOverUrl, route => route.fulfill({ json: { success: true, obj: 'e999 output' } }));
  const ui = await submit(page, node);
  await expectResult(ui, '已收到輸出，請看下方原文。', 'status');
  await expect(ui.output).toHaveText('e999 output');
  await expectSentOnce(page, ui.sent);
});

for (const [name, fail] of [
  ['http 500 is unknown', route => route.fulfill({ status: 500, json: { success: true, obj: 'x' } })],
  ['non json is unknown', route => route.fulfill({ contentType: 'text/html', body: '<p>oops</p>' })],
  ['dropped connection is unknown', route => route.abort('connectionreset')],
]) {
  test(name, async ({ page, node }) => {
    await page.route(cmdOverUrl, fail);
    const ui = await submit(page, node);
    await expectResult(ui, unknownText, 'alert');
    await expect(ui.output).toHaveCount(0);
    await expectSentOnce(page, ui.sent);
  });
}

test('result focuses the title and run another keeps the selection', async ({ page, node }) => {
  await page.route(cmdOverUrl, route => route.fulfill({ json: { success: true, obj: 'ok' } }));
  const ui = await submit(page, node);
  await expect(ui.title).toHaveText('執行結果');
  await expect(ui.title).toBeFocused();
  await expect(page.locator('.ant-modal-content:visible')).toHaveCount(1);
  await expect(ui.buttons).toHaveCount(2);
  await ui.buttons.filter({ hasText: '再執行一次' }).click();
  await expect(ui.title).toHaveText('執行命令');
  await expect(ui.result).toHaveCount(0);
  await expect(ui.tags).toHaveCount(1);
  await expect(ui.tags).toContainText(node.descr);
  await expectSentOnce(page, ui.sent);
});

test('escape on the result closes the dialog and returns focus', async ({ page, node }) => {
  await page.route(cmdOverUrl, route => route.fulfill({ json: { success: true, obj: 'ok' } }));
  const ui = await submit(page, node);
  await expect(ui.title).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(ui.modal).toHaveCount(0);
  await expect(ui.opener).toBeFocused();
});

test('escaped output stays plain text', async ({ page, node }) => {
  await page.route(cmdOverUrl, route => route.fulfill({ json: { success: true, obj: '<img src=x> &lt;b&gt;' } }));
  const ui = await submit(page, node);
  await expect(ui.output).toContainText('<img src=x>');
  await expect(ui.output).toContainText('<b>');
  await expect(ui.output).not.toContainText('&lt;b&gt;');
  await expect(ui.output.locator('img')).toHaveCount(0);
  await expect(ui.output.locator('b')).toHaveCount(0);
});

const sizes = [[1440, 900], [1280, 800], [900, 640], [360, 540], [619, 640], [620, 640], [767, 640], [768, 640]];

async function expectFooterFits(page, ui) {
  await expect(ui.result).toBeVisible();
  await expect(ui.buttons).toHaveCount(2);
  for (const button of await ui.buttons.all()) await expect(button).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.ant-modal-wrap, .ant-modal-body')]
    .filter(el => el.scrollWidth > el.clientWidth).map(el => el.className + ' ' + el.scrollWidth + '>' + el.clientWidth))).toEqual([]);
}

for (const lang of ['en_US', 'zh_TW']) {
  test('result footer fits every width ' + lang, async ({ page, node }) => {
    test.setTimeout(240_000);
    await page.route(cmdOverUrl, route => route.fulfill({ json: { success: true, obj: 'ok' } }));
    await setLanguage(page, lang);
    const toggleName = (await dictionary(page)).messages['shellStr.toggleLeft'];
    const toggle = page.locator('#adminShellApp header').getByRole('button', { name: toggleName, exact: true });
    const sider = page.locator('#adminShellApp .shell-left');
    const drawer = page.locator('#adminShellApp .ant-drawer-left.ant-drawer-open');
    let checked = 0;
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      for (const state of width < 768 ? ['initially closed', 'reopened and closed'] : ['expanded', 'collapsed']) {
        await test.step(width + 'x' + height + ' ' + state, async () => {
          await page.goto(endpoint);
          await expect(toggle).toBeVisible();
          if (width >= 768) {
            await expect(sider).toBeVisible();
            if (state === 'collapsed') {
              await toggle.click();
              await expect(sider).toHaveCount(0);
            }
          } else {
            await expect(drawer).toHaveCount(0);
            if (state === 'reopened and closed') {
              await toggle.click();
              await expect(drawer).toBeVisible();
              await drawer.locator('.ant-drawer-close').click();
              await expect(drawer).toHaveCount(0);
            }
          }
          const ui = await submit(page, node, { visit: false });
          await expectFooterFits(page, ui);
          await ui.buttons.last().click();
          await expect(ui.modal).toHaveCount(0);
          // 收合狀態存在 localStorage，量完要展開回來
          if (state === 'collapsed') {
            await toggle.click();
            await expect(sider).toBeVisible();
          }
          checked++;
        });
      }
    }
    expect(checked).toBe(16);
  });
}
