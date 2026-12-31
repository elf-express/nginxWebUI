/**
 * E-990：共用主題 frontend/src/shared/theme.ts 在實際頁面上的顏色。
 * theme.test.ts 只看得到 token 的值；元件最後用哪個值、hover／focus／停用與巢狀 ConfigProvider，
 * 要真的瀏覽器算完樣式才知道。每則先等到元件出現，再量 computed style。
 */
const { test, expect } = require('@playwright/test');
const { login, csrfPost } = require('./helpers');

const INK = 'rgb(20, 20, 19)';
const WHITE = 'rgb(255, 255, 255)';
const CLAY = 'rgb(198, 97, 63)';
const HOVER_BG = 'rgb(245, 243, 236)';
const DISABLED = 'rgb(137, 135, 129)';
const PARAM = 'e990_theme';
const UPSTREAM = 'e990-theme';
let messages;
let releases;

test.beforeEach(async ({ page }) => {
  releases = [];
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterEach(async ({ page }) => {
  releases.forEach(release => release());
  await page.unrouteAll({ behavior: 'wait' });
});

/** 攔住請求，讓頁面停在進行中；測試結束才回失敗，不會真的送到伺服器 */
async function hold(page, glob) {
  const gate = new Promise(resolve => releases.push(resolve));
  await page.route(glob, async route => {
    await gate;
    await route.fulfill({ json: { success: false, msg: 'e990' } });
  });
}

async function open(page, path) {
  await page.goto('/adminPage/' + path);
  await expect(page.locator('#app h1')).toBeVisible();
}

async function post(page, path, form) {
  const result = await (await csrfPost(page, '/adminPage/' + path, { form })).json();
  expect(result.success, path + ' ' + result.msg).toBe(true);
}

/** 建一筆 http 參數，做完刪掉 */
async function withParam(page, body) {
  const ids = async () => (await (await page.request.get('/adminPage/http/pageData')).json()).obj.groups
    .flatMap(group => group.items).filter(item => item.name === PARAM).map(item => item.id);
  await post(page, 'http/addOver', { name: PARAM, value: '1' });
  try {
    await open(page, 'http');
    const row = page.locator('tr[data-http-id]').filter({ has: page.getByText(PARAM, { exact: true }) });
    await expect(row).toBeVisible();
    await body(row);
  } finally {
    for (const id of await ids()) await post(page, 'http/del', { id });
  }
}

/** 量偽元素的樣式；有過場動畫，所以重試到相符 */
async function expectPseudo(locator, pseudo, property, value) {
  await expect.poll(() => locator.evaluate((el, [name, prop]) => getComputedStyle(el, name)[prop], [pseudo, property])).toBe(value);
}

const aiCard = page => page.locator('#aiSettingBox');
const aiButton = (page, key) => aiCard(page).getByRole('button', { name: messages[key] });

async function openAiCard(page) {
  await open(page, 'admin');
  await expect(aiCard(page)).toBeVisible();
  await expect(page.locator('#aiBaseUrl')).toBeEnabled();
}

test('primary button is ink with white text, and grey when disabled', async ({ page }) => {
  await open(page, 'http');
  const add = page.locator('[data-action="add"]');
  await expect(add).toBeVisible();
  await expect(add).toHaveCSS('background-color', INK);
  await expect(add).toHaveCSS('color', WHITE);
  await add.hover();
  await expect(add).toHaveCSS('background-color', 'rgb(53, 52, 47)');
  await expect(add).toHaveCSS('color', WHITE);

  await hold(page, '**/adminPage/admin/testAi');
  await openAiCard(page);
  await aiButton(page, 'aiStr.test').click();
  const save = aiButton(page, 'aiStr.save');
  await expect(save).toBeDisabled();
  await expect(save).toHaveCSS('background-color', HOVER_BG);
  await expect(save).toHaveCSS('color', DISABLED);
});

test('switch, tooltip and table header', async ({ page }) => {
  await withParam(page, async row => {
    const toggle = row.getByRole('switch');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(toggle).toHaveCSS('background-color', CLAY);
    await toggle.hover();
    await expect(toggle).toHaveCSS('background-color', CLAY);
    await expect(page.locator('#app thead th').first()).toHaveCSS('background-color', HOVER_BG);
    await row.locator('[data-action="edit"]').hover();
    const tip = page.locator('.ant-tooltip:visible .ant-tooltip-inner');
    await expect(tip).toHaveText(messages['commonStr.edit']);
    await expect(tip).toHaveCSS('background-color', 'rgba(20, 20, 19, 0.92)');
  });
});

test('checked checkbox hover and selected tab', async ({ page }) => {
  await openAiCard(page);
  await page.locator('#aiClearKey').check();
  const box = aiCard(page).locator('.ant-checkbox-checked .ant-checkbox-inner');
  await aiCard(page).locator('.ant-checkbox-wrapper').hover();
  await expect(box).toHaveCSS('background-color', 'rgb(173, 82, 51)');
  await page.mouse.move(0, 0);
  await expect(box).toHaveCSS('background-color', CLAY);

  await open(page, 'protectionCert');
  const tab = page.locator('.ant-tabs-tab-active .ant-tabs-tab-btn').first();
  await expect(tab).toBeVisible();
  await expect(tab).toHaveCSS('color', INK);
});

test('link and its hover', async ({ page }) => {
  await page.route('**/adminPage/upstream/pageData*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.obj.records = [{
      id: UPSTREAM, name: UPSTREAM, descr: 'e990', tactics: '', proxyType: 0, monitor: 0, configMode: 'form', servers: [],
    }];
    json.obj.count = 1;
    await route.fulfill({ response, json });
  });
  await open(page, 'upstream');
  const link = page.locator('[data-action="descr-edit"]');
  await expect(link).toBeVisible();
  await expect(link).toHaveCSS('color', 'rgb(173, 82, 51)');
  await link.hover();
  await expect(link).toHaveCSS('color', 'rgb(156, 74, 44)');
});

test('dropdown marks the selected and the hovered option', async ({ page }) => {
  await open(page, 'upstream');
  await page.locator('[data-action="monitor"]').click();
  const select = page.locator('.ant-modal .ant-select').filter({ has: page.locator('#monitor-switch') });
  await select.locator('.ant-select-selector').click();
  const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option');
  await expect(options).toHaveCount(2);
  const other = options.and(page.locator(':not(.ant-select-item-option-selected)'));
  await other.hover();
  await expect(other).toHaveCSS('background-color', HOVER_BG);
  await expect(options.and(page.locator('.ant-select-item-option-selected'))).toHaveCSS('background-color', 'rgb(240, 238, 230)');
});

test('loading, danger hover, input focus and error alert', async ({ page }) => {
  await hold(page, '**/adminPage/log/list*');
  await open(page, 'log');
  const dot = page.locator('.log-loading .ant-spin-dot-item').first();
  await expect(dot).toBeAttached();
  await expect(dot).toHaveCSS('background-color', CLAY);

  await open(page, 'upstream');
  const del = page.locator('[data-action="del-many"]');
  await expect(del).toBeEnabled();
  await del.hover();
  await expect(del).toHaveCSS('color', 'rgb(168, 58, 58)');
  await expect(del).toHaveCSS('border-top-color', 'rgb(168, 58, 58)');
  const keywords = page.locator('#upstream-keywords');
  await keywords.focus();
  await expect(keywords).toHaveCSS('border-top-color', CLAY);
  await expect(keywords).toHaveCSS('box-shadow', /rgba\(198, 97, 63, 0\.28\)/);

  await page.route('**/adminPage/http/pageData*', route => route.fulfill({ status: 500, json: { success: false } }));
  await open(page, 'http');
  const text = page.locator('#app .ant-alert-error .ant-alert-message');
  await expect(text).toBeVisible();
  await expect(text).toHaveCSS('color', INK);
});

test('status tag uses the tint and the plain tag stays neutral grey', async ({ page }) => {
  const log = { id: 'e990', path: '/tmp/e990/access.log', source: 'auto', role: 'access' };
  await page.route('**/adminPage/log/list*', route => route.fulfill({ json: { success: true, obj: { logs: [log] } } }));
  await page.route('**/adminPage/log/tailData', route => route.fulfill({
    json: { success: true, obj: { state: 'ready', path: log.path, lines: [], limit: 500, role: log.role } },
  }));
  await open(page, 'log');
  const status = page.getByTestId('tab-source');
  await expect(status).toHaveText(messages['logStr.sourceAuto']);
  await expect(status).toHaveCSS('color', 'rgb(93, 112, 68)');
  await expect(status).toHaveCSS('background-color', 'rgb(239, 241, 233)');

  await withParam(page, async () => {
    const plain = page.locator('.group-count').first();
    await expect(plain).toBeVisible();
    await expect(plain).toHaveCSS('background-color', 'rgb(250, 250, 250)');
    await expect(plain).toHaveCSS('border-top-color', 'rgb(217, 217, 217)');
    await expect(plain).toHaveCSS('color', 'rgba(0, 0, 0, 0.88)');
  });
});

test('placeholder, page background and disabled fields', async ({ page }) => {
  await openAiCard(page);
  const input = page.locator('#aiBaseUrl');
  await expectPseudo(input, '::placeholder', 'color', 'rgb(110, 108, 102)');
  await expect(page.locator('.spa-page')).toHaveCSS('background-color', 'rgb(250, 249, 245)');

  await hold(page, '**/adminPage/admin/updateAiSetting');
  await page.locator('#aiClearKey').check();
  await aiButton(page, 'aiStr.save').click();
  await expect(input).toBeDisabled();
  await expect(input).toHaveCSS('background-color', HOVER_BG);
  await expect(input).toHaveCSS('color', DISABLED);
  const box = aiCard(page).locator('.ant-checkbox-checked.ant-checkbox-disabled .ant-checkbox-inner');
  await expect(box).toBeVisible();
  await expect(box).toHaveCSS('background-color', HOVER_BG);
  await expectPseudo(box, '::after', 'borderRightColor', DISABLED);
});

test('nested ConfigProvider keeps the theme', async ({ page }) => {
  await openAiCard(page);
  const save = aiButton(page, 'aiStr.save');
  await expect(save).toBeEnabled();
  await expect(save).toHaveCSS('background-color', INK);
  await expect(save).toHaveCSS('color', WHITE);
});
