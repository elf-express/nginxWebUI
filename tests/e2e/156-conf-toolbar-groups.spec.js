/**
 * E-1000：啟用配置頁工具列分四組，停止與替換標紅，替換、停止、還原、清空的確認鍵改紅。
 * 換行、間距與側欄寬度只有真的瀏覽器才量得到。
 * 改設定的請求都攔下來計數，不送到伺服器。
 */
const fs = require('node:fs');
const { test, expect } = require('@playwright/test');
const {
  TEST_ADMIN, TEST_DATA_DIR, TEST_PASS,
  apiPost, createLimitedAdmin, fixturePass, loginAs, newSessionAs,
} = require('./helpers');

const WORK_DIR = `${TEST_DATA_DIR}/e1000`;
const MAIN_CONF = `${WORK_DIR}/nginx.conf`;
const LIMITED = 'e1000-limited';
const ROLE = '**/adminPage/protectionCert/role*';

const ALL = ['compare', 'verify', 'test-conn', 'edit-mode', 'start', 'reload', 'stop', 'replace', 'bak-open'];
const READ = ['compare', 'test-conn', 'bak-open'];
const GROUP_KEYS = ['confStr.groupView', 'confStr.groupEdit', 'confStr.groupService', 'confStr.groupFile'];

let root, rootCtx, limitedCtx, limitedId, original, originalLang;

async function ok(response) {
  expect(response.status(), response.url()).toBe(200);
  const body = await response.json();
  expect(body.success, `${response.url()}: ${body.msg}`).toBe(true);
  return body.obj;
}

const post = async (route, form = {}) => ok(await apiPost(root, '/adminPage/' + route, { form }));
const i18n = async () => ok(await root.get('/adminPage/i18n'));

/** 切換介面語言，回傳該語言的字串 */
async function useLang(lang) {
  await post('login/changeLang', { lang });
  return (await i18n()).messages;
}

async function withPage(context, size, run) {
  const page = await context.newPage();
  try {
    await page.setViewportSize(size);
    await run(page);
  } finally {
    await page.close();
  }
}

const desktop = { width: 1440, height: 900 };
const action = (page, name) => page.locator(`[data-action="${name}"]`);
const toolbar = (page) => page.locator('.spa-toolbar');
const groups = (page) => toolbar(page).locator('.conf-tool-group[role="group"]');
const actionsOf = (scope) => scope.locator('[data-action]').evaluateAll((els) => els.map((el) => el.dataset.action));
const expectActions = (page, names) => expect.poll(() => actionsOf(toolbar(page))).toEqual(names);
const groupLabels = (page) => groups(page).evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));

/** 開生成設定頁，等到超管的 9 顆按鈕出現且文件載入完成 */
async function openConf(page) {
  await page.goto('/adminPage/conf');
  await expectActions(page, ALL);
  await expect(action(page, 'verify')).toBeEnabled();
  await expect(action(page, 'edit-mode')).toBeEnabled();
}

/** zh_TW。組名寫死：toEqual 會忽略陣列裡的 undefined，拿字典值比對在缺鍵時會空過 */
async function expectReadOnly(page) {
  await expectActions(page, READ);
  await expect.poll(() => groupLabels(page)).toEqual(['檢視', '檔案']);
}

/** 攔下端點並計數 */
async function intercept(page, pattern, body) {
  const calls = { count: 0 };
  await page.route(pattern, (route) => {
    calls.count++;
    return route.fulfill({ json: body });
  });
  return calls;
}

const confirmBox = (page) => page.locator('.ant-modal-confirm:visible');
const okButton = (page) => confirmBox(page).locator('.ant-btn-primary');

async function cancel(page) {
  await confirmBox(page).locator('.ant-btn:not(.ant-btn-primary)').click();
  await expect(confirmBox(page)).toHaveCount(0);
}

async function expectDangerConfirm(page, text) {
  await expect(confirmBox(page)).toContainText(text);
  await expect(okButton(page)).toHaveClass(/ant-btn-dangerous/);
  await cancel(page);
}

test.beforeAll(async ({ browser }) => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  originalLang = (await i18n()).lang;
  original = await ok(await root.get('/adminPage/conf/pageData'));

  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.writeFileSync(MAIN_CONF, 'events {}\n');
  await post('conf/saveCmd', { nginxPath: MAIN_CONF, nginxExe: '', nginxDir: WORK_DIR });

  const pass = fixturePass(LIMITED);
  limitedId = await createLimitedAdmin(root, { name: LIMITED, pass });
  limitedCtx = await newSessionAs(browser, LIMITED, pass);
  rootCtx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
});

test.afterAll(async () => {
  await limitedCtx?.close();
  await rootCtx?.close();
  if (limitedId) await post('admin/del', { id: limitedId });
  if (original) {
    const { nginxPath, nginxExe, nginxDir } = original;
    // saveCmd 只收存在的檔案：原本指到不存在的檔案時，存回去之前先放一個空檔
    const missing = nginxPath && !fs.existsSync(nginxPath);
    if (missing) fs.writeFileSync(nginxPath, '', { flag: 'wx' });
    try {
      await post('conf/saveCmd', { nginxPath, nginxExe, nginxDir });
    } finally {
      if (missing) fs.unlinkSync(nginxPath);
    }
  }
  if (originalLang !== undefined) await post('login/changeLang', { lang: originalLang || 'zh' });
  fs.rmSync(WORK_DIR, { recursive: true, force: true });
  await root?.dispose();
});

test.describe('工具列四組', () => {
  let messages;

  test.beforeAll(async () => {
    messages = await useLang('zh_TW');
  });

  test('super admin sees four ordered groups', async () => {
    expect(GROUP_KEYS.map((key) => messages[key])).toEqual(['檢視', '編輯', '服務', '檔案']);
    await withPage(rootCtx, desktop, async (page) => {
      await openConf(page);
      await expect.poll(() => groupLabels(page)).toEqual(['檢視', '編輯', '服務', '檔案']);
      expect(await Promise.all([0, 1, 2, 3].map((i) => actionsOf(groups(page).nth(i))))).toEqual(
        [['compare', 'verify', 'test-conn'], ['edit-mode'], ['start', 'reload', 'stop'], ['replace', 'bak-open']]);
      const withClass = (name) => toolbar(page).locator(`[data-action].${name}`)
        .evaluateAll((els) => els.map((el) => el.dataset.action));
      expect(await withClass('ant-btn-primary')).toEqual(['edit-mode']);
      expect(await withClass('ant-btn-dangerous')).toEqual(['stop', 'replace']);
    });
  });

  test('buttons on one row are 8px apart in a group and 16px between groups, status is rightmost', async () => {
    await withPage(rootCtx, { width: 1920, height: 900 }, async (page) => {
      await openConf(page);
      await expect(page.locator('.nginx-status')).toBeVisible();
      const layout = await toolbar(page).evaluate((bar) => {
        const buttons = [...bar.querySelectorAll('[data-action]')].map((el) => ({
          rect: el.getBoundingClientRect(), group: el.closest('.conf-tool-group'),
        }));
        const within = [], between = [];
        for (let i = 1; i < buttons.length; i++) {
          const a = buttons[i - 1], b = buttons[i];
          if (Math.abs(a.rect.top - b.rect.top) > 1) continue;
          (a.group === b.group ? within : between).push(Math.round(b.rect.left - a.rect.right));
        }
        const status = bar.querySelector('.nginx-status').getBoundingClientRect();
        return {
          within, between,
          statusToEdge: Math.round(bar.getBoundingClientRect().right - status.right),
          buttonsBeyondStatus: buttons.filter((button) => button.rect.right > status.left).length,
        };
      });
      expect(layout.within.length).toBeGreaterThan(0);
      expect(layout.between.length).toBeGreaterThan(0);
      expect(new Set(layout.within)).toEqual(new Set([8]));
      expect(new Set(layout.between)).toEqual(new Set([16]));
      expect(layout.statusToEdge).toBe(0);
      expect(layout.buttonsBeyondStatus).toBe(0);
    });
  });

  test('limited account sees two groups', async () => {
    await withPage(limitedCtx, desktop, async (page) => {
      await page.goto('/adminPage/conf');
      await expect(page.locator('.conf-readonly')).toBeVisible();
      await expectReadOnly(page);
    });
  });

  test('role failure shows two groups', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      await page.route(ROLE, (route) => route.fulfill({ status: 500 }));
      await page.goto('/adminPage/conf');
      await expect(page.locator('.conf-readonly')).toBeVisible();
      await expectReadOnly(page);
    });
  });

  test('pending role shows two groups', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      await page.route(ROLE, async (route) => {
        await gate;
        await route.continue();
      });
      try {
        await page.goto('/adminPage/conf');
        await expectReadOnly(page);
      } finally {
        release();
      }
      await expectActions(page, ALL);
      await expect(groups(page)).toHaveCount(4);
    });
  });

  test('no group before the page data arrives', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      await page.route('**/adminPage/conf/pageData', async (route) => {
        await gate;
        await route.continue();
      });
      try {
        await page.goto('/adminPage/conf');
        await expect(page.locator('#app h1')).toBeVisible();
        await expect(toolbar(page)).toHaveCount(1);
        await expect(groups(page)).toHaveCount(0);
        await expect(toolbar(page).locator('[data-action]')).toHaveCount(0);
      } finally {
        release();
      }
      await expect(groups(page)).toHaveCount(4);
    });
  });
});

test.describe('確認鍵', () => {
  let messages;
  const success = { success: true, obj: 'done' };
  const backups = { success: true, obj: { records: [{ id: '1', time: '2027-01-01 00:00:00' }], count: 1, curr: 1, limit: 10 } };

  test.beforeAll(async () => { messages = await useLang('zh_TW'); });

  test('replace confirm is red and cancel sends nothing', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      const replace = await intercept(page, '**/adminPage/conf/replace', success);
      await openConf(page);
      await action(page, 'replace').click();
      await expectDangerConfirm(page, messages['confStr.replaceConfirm']);
      expect(replace.count).toBe(0);
    });
  });

  test('stop confirm is red and cancel sends nothing', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      const run = await intercept(page, '**/adminPage/conf/runCmd', success);
      await openConf(page);
      await action(page, 'stop').click();
      await page.getByRole('dialog', { name: messages['confStr.runCmd'] }).locator('.ant-modal-footer .ant-btn-primary').click();
      await expectDangerConfirm(page, messages['confStr.confirmStop']);
      expect(run.count).toBe(0);
    });
  });

  test('restore confirm is red and cancel sends nothing', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      await page.route('**/adminPage/bak/pageData*', (route) => route.fulfill({ json: backups }));
      const restore = await intercept(page, '**/adminPage/bak/replace', success);
      await openConf(page);
      await action(page, 'bak-open').click();
      await action(page, 'bak-restore').click();
      await expectDangerConfirm(page, messages['bakStr.restoreNotice']);
      expect(restore.count).toBe(0);
    });
  });

  test('clear confirm is red and cancel sends nothing', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      await page.route('**/adminPage/bak/pageData*', (route) => route.fulfill({ json: backups }));
      const clear = await intercept(page, '**/adminPage/bak/delAll', success);
      await openConf(page);
      await action(page, 'bak-open').click();
      await action(page, 'bak-clear').click();
      await expectDangerConfirm(page, messages['bakStr.clearNotice']);
      expect(clear.count).toBe(0);
    });
  });

  test('test connectivity runs without a confirm box', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      const connectivity = await intercept(page, '**/adminPage/conf/testConnectivity', { success: true, obj: [] });
      await openConf(page);
      await action(page, 'test-conn').click();
      await expect(page.locator('.ant-message')).toContainText(messages['confStr.testConnNoTarget']);
      expect(connectivity.count).toBe(1);
      await expect(confirmBox(page)).toHaveCount(0);
    });
  });

  test('import confirm is not red and cancel sends nothing', async () => {
    await withPage(rootCtx, desktop, async (page) => {
      const imported = await intercept(page, '**/adminPage/export/dataImport', success);
      await page.goto('/adminPage/export');
      await expect(page.getByRole('button', { name: messages['exportStr.dImport'] })).toBeVisible();
      await page.locator('#app input[type=file]').setInputFiles({ name: 'e1000.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
      await expect(confirmBox(page)).toContainText(messages['exportStr.confirm']);
      await expect(okButton(page)).not.toHaveClass(/ant-btn-dangerous/);
      await cancel(page);
      expect(imported.count).toBe(0);
    });
  });
});

/** 按鈕的位置與文字行數；top 用來判斷是否同一行 */
function measure(page) {
  return page.evaluate(() => {
    const oneLine = (rects) => rects.every((rect) => Math.abs(rect.top + rect.height / 2 - (rects[0].top + rects[0].height / 2)) < rect.height / 2);
    const buttons = [...document.querySelectorAll('.spa-toolbar [data-action]')].map((el) => {
      const box = el.getBoundingClientRect();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const rects = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(...[...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0));
      }
      return {
        name: el.dataset.action,
        inViewport: box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
        oneLine: rects.length > 0 && oneLine(rects),
        clipped: el.scrollWidth > el.clientWidth + 1
          || rects.some((rect) => rect.left < box.left - 1 || rect.right > box.right + 1 || rect.top < box.top - 1 || rect.bottom > box.bottom + 1),
      };
    });
    const top = (el) => Math.round(el.getBoundingClientRect().top);
    const scrollers = [document.documentElement, document.querySelector('.page-shell-body')];
    return {
      buttons,
      groupTops: [...document.querySelectorAll('.spa-toolbar .conf-tool-group')].map(top),
      statusTop: top(document.querySelector('.spa-toolbar .nginx-status')),
      overflow: scrollers.filter((el) => el && el.scrollWidth > el.clientWidth).length,
    };
  });
}

const SIZES = [[1440, 900], [1280, 800], [900, 640], [360, 540], [619, 640], [620, 640], [767, 640], [768, 640]];

for (const lang of ['zh_TW', 'en_US']) {
  test.describe(`版面 ${lang}`, () => {
    let messages;

    test.beforeAll(async () => { messages = await useLang(lang); });

    for (const [width, height] of SIZES) {
      const wide = width >= 768;
      for (const sidebar of wide ? ['expanded', 'collapsed'] : ['closed', 'reopened']) {
        test(`${width}x${height} sidebar ${sidebar}`, async () => {
          await withPage(rootCtx, { width, height }, async (page) => {
            await page.addInitScript((value) => localStorage.setItem('nwu.shell.leftCollapsed', value), String(sidebar === 'collapsed'));
            await openConf(page);
            await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
            const sider = page.locator('#adminShellApp .shell-left');
            const drawer = page.locator('#adminShellApp .ant-drawer-open');
            await expect(sider).toHaveCount(sidebar === 'expanded' ? 1 : 0);
            await expect(drawer).toHaveCount(0);
            if (sidebar === 'reopened') {
              await page.locator('#adminShellApp header').getByRole('button', { name: messages['shellStr.toggleLeft'], exact: true }).click();
              await expect(drawer).toHaveCount(1);
              await page.keyboard.press('Escape');
              await expect(drawer).toHaveCount(0);
            }
            await expect(page.locator('.nginx-status')).toBeVisible();

            const { buttons, groupTops, statusTop, overflow } = await measure(page);
            expect(buttons.map((button) => button.name)).toEqual(ALL);
            expect(buttons.filter((button) => !button.inViewport || !button.oneLine || button.clipped)).toEqual([]);
            expect(overflow).toBe(0);
            expect(groupTops).toHaveLength(4);
            if (width < 620) {
              // 四組與狀態各占一行，由上往下
              const tops = [...groupTops, statusTop];
              expect(tops.every((top, i) => i === 0 || top > tops[i - 1]), JSON.stringify(tops)).toBe(true);
            } else if (width === 620) {
              expect(groupTops[1]).toBe(groupTops[0]);
            }
          });
        });
      }
    }
  });
}
