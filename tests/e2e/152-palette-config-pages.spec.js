/**
 * E-996：設定類頁與共用元件改用設計稿 v3.3 的色值；CodeMirror 與差異四色維持不變。
 * 只量元件自己寫的顏色，不量來自主題 token 的顏色。樣式要進瀏覽器才算得出來，jsdom 量不到。
 * 後端資料用 page.route 換成固定內容，不改設定、不建資料。
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const action = (page, name) => page.locator('[data-action="' + name + '"]');
const modalWith = (page, selector) => page.locator('.ant-modal:visible').filter({ has: page.locator(selector) });

test.beforeEach(async ({ page }) => {
  await login(page);
});

/** 先確認元件看得到，再量樣式；選不到元件時要失敗，不能當成沒有變色 */
async function expectStyle(locator, property, value) {
  await expect(locator).toBeVisible();
  // soft：一次列出所有不符的值；元件不存在則由上一行直接中止
  await expect.soft(locator).toHaveCSS(property, value, { timeout: 2000 });
}

/** 開啟設定檔頁：左邊是產生的設定，右邊是目標檔 */
async function openConf(page, { target, generated }) {
  const conf = text => route => route.fulfill({ json: { success: true, obj: { conf: text, fileList: [] } } });
  await page.route('**/adminPage/conf/loadOrg', conf(target));
  await page.route('**/adminPage/conf/loadConf', conf(generated));
  const loaded = page.waitForResponse('**/adminPage/conf/loadOrg');
  await page.goto('/adminPage/conf');
  await loaded;
  const editor = page.locator('.generated-main .CodeMirror');
  await expect(editor).toBeVisible();
  await expect.poll(() => editor.evaluate(el => el.CodeMirror.getValue())).toBe(generated);
  await expect.poll(() => page.locator('.target-column .CodeMirror').first().evaluate(el => el.CodeMirror.getValue())).toBe(target);
  return editor;
}

async function openDiff(page) {
  await action(page, 'compare').click();
  const table = page.locator('.diff-modal table.diff');
  await expect(table).toBeVisible();
  return table;
}

test('config pages and shared parts use the palette', async ({ page }) => {
  test.setTimeout(240000); // 一次走 8 個頁面
  const { messages } = (await (await page.request.get('/adminPage/i18n')).json()).obj;
  const failures = [];
  // 每一段各自開頁、各自記錄：前一段操作失敗時，後面的顏色照樣要量到
  async function part(name, body) {
    try {
      await test.step(name, body);
    } catch (error) {
      failures.push(name + ': ' + error.message);
    }
  }

  await page.route('**/adminPage/upstream/pageData*', async route => {
    const server = (port, monitorStatus) => ({ server: '127.0.0.1', port, status: 'none', monitorStatus });
    const response = await route.fetch();
    const json = await response.json();
    json.obj.upstreamMonitor = true;
    json.obj.count = 1;
    json.obj.records = [{
      id: 'e996', name: 'e996', proxyType: 0, tactics: '', monitor: 0, servers: [server(18961, 1), server(18962, 0), server(18963, -1)],
    }];
    await route.fulfill({ response, json });
  });

  await part('upstream server status', async () => {
    await page.goto('/adminPage/upstream');
    await expectStyle(page.locator('.server-status.green'), 'color', 'rgb(93, 112, 68)');
    await expectStyle(page.locator('.server-status.red'), 'color', 'rgb(199, 62, 62)');
    await expectStyle(page.locator('.server-status.gray'), 'color', 'rgb(110, 108, 102)');
  });

  await part('line number column', async () => {
    await page.route('**/adminPage/main/preview', route => route.fulfill({ json: { success: true, obj: 'upstream e996 {\n}\n' } }));
    await page.goto('/adminPage/upstream');
    await action(page, 'preview').click();
    await expectStyle(page.locator('.preview-modal .code-lines'), 'background-color', 'rgb(240, 238, 230)');
  });

  await part('block editor focus frame', async () => {
    await page.goto('/adminPage/upstream');
    await action(page, 'add-block').click();
    const editor = modalWith(page, '#blockBody');
    await editor.locator('#blockBody').focus();
    await expect(editor.locator('#blockBody')).toBeFocused();
    await expectStyle(editor.locator('.block-frame'), 'border-top-color', 'rgb(198, 97, 63)');
  });

  await part('mail setting hint', async () => {
    await page.route('**/adminPage/admin/getMailSetting', route => route.fulfill({ json: { success: true, obj: { mail_passSet: false } } }));
    await page.goto('/adminPage/upstream');
    await action(page, 'monitor').click();
    await modalWith(page, '#monitor-mail').getByRole('button', { name: messages['remoteStr.setSmtp'], exact: true }).click();
    await expectStyle(page.locator('.mail-hint'), 'color', 'rgb(110, 108, 102)');
  });

  await part('template group description', async () => {
    await page.goto('/adminPage/template');
    await expectStyle(page.locator('.group-desc').first(), 'color', 'rgb(82, 81, 78)');
  });

  await part('template picker selection and focus', async () => {
    await page.goto('/adminPage/server');
    await action(page, 'add-server').click();
    await action(page, 'server-params').click();
    await page.locator('[data-dialog=param-list]').getByRole('button', { name: messages['serverStr.addTemplate'], exact: true }).click();
    const picker = modalWith(page, '.template-picker');
    const option = picker.locator('.template-picker-option').first();
    await expect(option).toBeVisible();
    await expect(picker.locator('.template-picker input')).toBeFocused();
    // 只用鍵盤：Tab 進清單、方向鍵選取，焦點才會是 :focus-visible
    await page.keyboard.press('Tab');
    await expect(option).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(option).toHaveClass(/(^| )is-selected( |$)/);
    await expect(option).toBeFocused();
    await expectStyle(option, 'background-color', 'rgb(240, 238, 230)');
    await expectStyle(option, 'outline-style', 'solid');
    await expectStyle(option, 'outline-color', 'rgb(198, 97, 63)');
  });

  await part('compare dialog header', async () => {
    await openConf(page, { target: 'a;\n', generated: 'b;\n' });
    const heads = (await openDiff(page)).locator('thead th.texttitle');
    await expect(heads).toHaveCount(2);
    for (const head of await heads.all()) await expectStyle(head, 'background-color', 'rgb(240, 238, 230)');
  });

  await part('nginx check result command', async () => {
    await page.route('**/adminPage/http/saveEnable', route => route.fulfill({
      json: { success: false, msg: "<span class='blue'>nginx -t</span><br>e996 failed" },
    }));
    await page.goto('/adminPage/http');
    await action(page, 'panel').click();
    await expect(page.locator('.panel-row').first()).toBeVisible();
    // 互斥參數同時勾選會先跳確認；這裡不會真的儲存，全部取消即可
    const checked = page.locator('.panel-row input:checked:enabled');
    while (await checked.count()) await checked.first().uncheck();
    await action(page, 'panel-save').click();
    await expectStyle(page.locator('.nginx-result-cmd'), 'color', 'rgb(173, 82, 51)');
  });

  await part('command output emphasis', async () => {
    await page.route('**/adminPage/remote/cmdOver', route => route.fulfill({
      json: { success: true, obj: "<span class='blue'>e996> </span>ok" },
    }));
    await page.goto('/adminPage/remote');
    const loaded = page.waitForResponse('**/adminPage/remote/getCmdRemote');
    await page.locator('.spa-toolbar [data-action="cmd"]').click();
    await loaded;
    const dialog = modalWith(page, '#cmd-servers');
    await dialog.locator('.ant-select:has(#cmd-servers) .ant-select-selector').click({ position: { x: 4, y: 4 } });
    const dropdown = page.locator('.ant-select-dropdown:visible');
    await dropdown.locator('.ant-select-tree-treenode').filter({ hasText: messages['remoteStr.local'] })
      .locator('.ant-select-tree-checkbox').click();
    await dialog.locator('.ant-modal-title').click();
    await expect(dropdown).toHaveCount(0);
    await dialog.locator('.ant-modal-footer .ant-btn-primary').click();
    await expectStyle(page.locator('.command-output-em'), 'color', 'rgb(173, 82, 51)');
  });

  await part('brand logo preview', async () => {
    await page.goto('/adminPage/admin');
    const preview = page.locator('#logoPreview');
    await expectStyle(preview, 'background-color', 'rgb(255, 255, 255)');
    await expectStyle(preview, 'color', 'rgb(20, 20, 19)');
  });

  expect(failures).toEqual([]);
});

test('shared component styles reach every page that uses them', async ({ page }) => {
  // 頁面只載入自己的 <入口>.css；共用元件的樣式要併進去才看得到
  const users = {
    'template-picker-option': ['server', 'upstream', 'stream', 'template'],
    'command-output-em': ['conf', 'remote'],
    'nginx-result-cmd': ['conf', 'http'],
    'mail-hint': ['upstream', 'remote'],
  };
  const pairs = Object.entries(users).flatMap(([name, entries]) => entries.map(entry => [entry, name]));
  expect(pairs).toHaveLength(10);
  for (const [entry, name] of pairs) {
    const response = await page.request.get('/js/spa/' + entry + '.css');
    expect.soft(response.status(), entry + '.css').toBe(200);
    expect.soft(response.headers()['content-type'], entry + '.css').toMatch(/^text\/css\b/);
    // 完整 class 名稱：後面不能再接名稱字元
    expect.soft(new RegExp('\\.' + name + '(?![\\w-])').test(await response.text()), entry + '.css has .' + name).toBe(true);
  }
});

test('dark areas keep their colours', async ({ page }) => {
  // 一行改寫、一行只在目標檔、一行只在產生的設定，中間用相同的行隔開；刪除與新增的另一側是空白儲存格
  const editor = await openConf(page, {
    target: 'same1;\nold;\nsame2;\nsame3;\nremoved;\nsame4;\nsame5;\nsame6;\n',
    generated: 'same1;\nnew;\nsame2;\nsame3;\nsame4;\nsame5;\nadded;\nsame6;\n',
  });
  await expectStyle(editor, 'background-color', 'rgb(39, 40, 34)');
  await expectStyle(editor, 'color', 'rgb(248, 248, 242)');

  const table = await openDiff(page);
  await expectStyle(table.locator('td.empty').first(), 'background-color', 'rgb(221, 221, 221)');
  await expectStyle(table.locator('td.replace').first(), 'background-color', 'rgb(255, 221, 136)');
  await expectStyle(table.locator('td.delete').first(), 'background-color', 'rgb(238, 153, 153)');
  await expectStyle(table.locator('td.insert').first(), 'background-color', 'rgb(153, 238, 153)');
});
