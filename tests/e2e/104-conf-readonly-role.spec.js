/**
 * E-636：受限帳號開 http 參數、生成設定、備份三頁只能看；舊頁（?legacy=1）被拒時顯示訊息並停下。
 * 角色晚到、取不到角色、舊頁的連續請求與重新整理都要真的瀏覽器才看得到；端點本身的限權在 105。
 * 假 nginx（fixtures/e599-count-nginx）每次執行留一行紀錄，被拒的操作必須是 0 行。量法與 105 相同。
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { isDeepStrictEqual } = require('node:util');
const { test, expect } = require('@playwright/test');
const {
  TEST_ADMIN, TEST_DATA_DIR, TEST_PASS,
  apiPost, createLimitedAdmin, fixturePass, loginAs, newSessionAs,
} = require('./helpers');

test.describe.configure({ mode: 'serial' });

const FAKE_EXE = path.join(__dirname, 'fixtures', 'e599-count-nginx', process.platform === 'win32' ? 'nginx.cmd' : 'nginx').replace(/\\/g, '/');
const CALL_LOG = path.join(TEST_DATA_DIR, 'e599-nginx-calls.log');
const DB_FILE = path.join(TEST_DATA_DIR, 'sqlite.db');
const WORK_DIR = `${TEST_DATA_DIR}/e636`;
const MAIN_CONF = `${WORK_DIR}/nginx.conf`;
const CONF_D = `${WORK_DIR}/conf.d`;
const MAIN_CONTENT = 'events {}\n# e636-A\n';
const PATHS = { nginxPath: MAIN_CONF, nginxExe: FAKE_EXE, nginxDir: WORK_DIR };
const SETTING_KEYS = ['nginxPath', 'nginxExe', 'nginxDir', 'decompose', 'cmdStart', 'cmdStop'];
const LIMITED = 'e636-limited';

const HTTP_READ = ['panel', 'preview'];
const HTTP_ALL = ['add', 'guide', ...HTTP_READ];
const CONF_READ = ['compare', 'test-conn', 'bak-open'];
const CONF_ALL = ['compare', 'verify', 'replace', 'reload', 'test-conn', 'edit-mode', 'start', 'stop', 'bak-open'];

let root, rootCtx, limitedCtx, limitedId;
let messages, lang, savedSettings, initialBackupIds;
let keepId, mapId;

const encoded = (text) => Buffer.from(text).toString('base64');
const submission = (content, children = []) => JSON.stringify({
  nginxPath: MAIN_CONF,
  nginxContent: encoded(content),
  subContent: children.map((child) => encoded(child.content)),
  subName: children.map((child) => child.name),
});

const post = (route, form = {}) => apiPost(root, '/adminPage/' + route, { form });

/** 必須成功，回傳 obj */
async function ok(response) {
  expect(response.status(), response.url()).toBe(200);
  const body = await response.json();
  expect(body.success, `${response.url()}: ${body.msg}`).toBe(true);
  return body.obj;
}

// ---- 執行紀錄與快照（做法同 105） ----

/** 假 nginx 被執行的紀錄，一次一行；沒有檔案就是沒被執行 */
const calls = () => (fs.existsSync(CALL_LOG) ? fs.readFileSync(CALL_LOG, 'utf8').split('\n').slice(0, -1) : []);
const clearCalls = () => fs.rmSync(CALL_LOG, { force: true });

function withDb(fn, options = {}) {
  const db = new DatabaseSync(DB_FILE, { timeout: 5000, ...options });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function backupRecords() {
  const records = [];
  for (let curr = 1; ; curr++) {
    const page = await ok(await post('bak/pageData', { curr, limit: 100 }));
    records.push(...page.records);
    if (records.length >= page.count || page.records.length === 0) {
      expect(records).toHaveLength(page.count);
      expect(new Set(records.map((record) => record.id)).size).toBe(records.length);
      return records;
    }
  }
}

const backupIds = async () => (await backupRecords()).map((record) => record.id).sort();

/** 每份備份的主檔與子檔。bak/content 只回主檔，子檔直接讀 bak_sub 表。 */
async function backups() {
  const children = withDb((db) => db.prepare('SELECT bak_id, name, content FROM bak_sub ORDER BY bak_id, name, content').all(), { readOnly: true });
  const list = [];
  for (const id of await backupIds()) {
    const { time, content } = await ok(await post('bak/content', { id }));
    const own = children.filter((child) => child.bak_id === id).map(({ name, content: text }) => ({ name, content: text }));
    list.push({ id, time, content, children: own });
  }
  return list;
}

/** http 頁的參數（攤平分組，保留順序）與 map */
async function httpRows() {
  const { groups, maps } = await ok(await post('http/pageData'));
  return { params: groups.flatMap((group) => group.items.map((item) => ({ group: group.groupName, ...item }))), maps };
}

const httpParam = async (name) => (await httpRows()).params.find((param) => param.name === name);

/** 受測操作可能改到的全部狀態，順序固定，可以直接比相等 */
async function snapshot() {
  const lastCmd = {};
  for (const type of ['cmdStart', 'cmdStop']) lastCmd[type] = (await ok(await post('conf/getLastCmd', { type }))) ?? null;
  return {
    conf: await ok(await post('conf/pageData')),
    lastCmd,
    http: await httpRows(),
    backups: await backups(),
    disk: {
      main: fs.readFileSync(MAIN_CONF, 'utf8'),
      children: fs.existsSync(CONF_D)
        ? fs.readdirSync(CONF_D).sort().map((name) => ({ name, content: fs.readFileSync(`${CONF_D}/${name}`, 'utf8') }))
        : [],
    },
  };
}

/** 開頁、http/pageData 都可能執行 nginx -V：先開好頁面才呼叫，紀錄在動作前才清、動作一結束就讀，後快照最後做。 */
async function expectNothingChanged(act) {
  const before = await snapshot();
  clearCalls();
  await act();
  expect(calls(), '假 nginx 不得被執行').toEqual([]);
  expect(await snapshot()).toEqual(before);
}

// ---- 設定原列的保存與還原（寫法同 101） ----

/** 記下 setting 表裡指定鍵的原列（沒有就記 null），供 restoreSettings 還原。 */
function snapshotSettings(keys) {
  return withDb((db) => keys.map((key) => ({
    key,
    row: db.prepare('SELECT id, key, value FROM setting WHERE key = ?').get(key) || null,
  })), { readOnly: true });
}

function restoreSettings(saved) {
  withDb((db) => {
    for (const { key, row } of saved) {
      if (!row) {
        db.prepare('DELETE FROM setting WHERE key = ?').run(key);
      } else if (db.prepare('UPDATE setting SET value = ? WHERE id = ?').run(row.value, row.id).changes === 0) {
        const now = String(Date.now());
        db.prepare('INSERT INTO setting(id,key,value,create_time,update_time) VALUES(?,?,?,?,?)').run(row.id, row.key, row.value, now, now);
      }
    }
  });
}

// ---- Vue 頁 ----

async function withPage(context, run) {
  const page = await context.newPage();
  try {
    await run(page);
  } finally {
    await page.close();
  }
}

const ROLE = '**/adminPage/protectionCert/role*';
const action = (scope, name) => scope.locator(`[data-action="${name}"]`);
const banner = (page) => page.locator('.conf-readonly');
const editor = (page, panel) => page.locator(`.${panel}-main .CodeMirror`).first();
const editorText = (page, panel) => editor(page, panel).evaluate((el) => el.CodeMirror.getValue());
const httpRow = (page) => page.locator(`[data-http-id="${keepId}"]`);
const mapRow = (page) => page.locator(`[data-map-id="${mapId}"]`);
const actionsIn = (scope) => scope.locator('[data-action]').evaluateAll((els) => els.map((el) => el.dataset.action));

/** antd 會在兩個中文字之間插空格 */
const noSpaces = (text) => text.replace(/\s/g, '');
const labels = async (scope) => (await scope.locator('button').allTextContents()).map(noSpaces);
const label = (key) => noSpaces(messages[key]);

const expectToolbar = (page, names) => expect.poll(() => actionsIn(page.locator('.spa-toolbar'))).toEqual(names);
const expectBanner = (page) => expect(banner(page)).toHaveText(messages['spaStr.readOnlyConf']);

async function closeModal(page) {
  await page.locator('.ant-modal-close:visible').click();
  await expect(page.locator('.ant-modal:visible')).toHaveCount(0);
}

/** 左右兩側都有內容：生成的設定含 e636_keep，目標檔是磁碟上的主檔 */
async function expectConfContent(page) {
  await expect(editor(page, 'generated')).toBeVisible();
  await expect.poll(() => editorText(page, 'generated')).toContain('e636_keep 1;');
  await expect.poll(() => editorText(page, 'target')).toBe(MAIN_CONTENT);
}

/** 生成設定頁可寫入的控制項：工具列的按鈕、三個路徑欄位、選擇路徑按鈕與拆分開關 */
async function expectConfControls(page, writable) {
  await expectToolbar(page, writable ? CONF_ALL : CONF_READ);
  const controls = [page.getByRole('switch', { name: messages['confStr.decompose'] })];
  for (const key of ['nginxExe', 'nginxDir', 'nginxPath']) controls.push(page.locator(`#conf-${key}`), action(page, `pick-${key}`));
  for (const control of controls) {
    if (writable) await expect(control).toBeEnabled();
    else await expect(control).toBeDisabled();
  }
}

/** 開備份對話框，每一列的按鈕都必須恰為 names */
async function openBackups(page, names) {
  await action(page, 'bak-open').click();
  const rows = page.locator('.ant-modal:visible tr.ant-table-row');
  await expect(rows.first()).toBeVisible();
  const seen = await rows.evaluateAll((list) => list.map((row) => [...row.querySelectorAll('[data-action]')].map((el) => el.dataset.action)));
  expect(seen).toEqual(seen.map(() => names));
}

/** 扣住角色端點的回應，直到 release() */
async function holdRole(page) {
  let release, arrived;
  const gate = new Promise((resolve) => { release = resolve; });
  const requested = new Promise((resolve) => { arrived = resolve; });
  await page.route(ROLE, async (route) => {
    arrived();
    await gate;
    await route.continue();
  });
  return { requested, release };
}

// ---- 舊頁 ----

/** 沒有還在路上的請求：接著送的請求在上一個回應的處理函式裡就會開始，所以不會漏掉 */
const settled = (page) => page.waitForFunction(() => window.$?.active === 0);

/**
 * 開舊頁並記錄之後的請求與彈層。take() 等請求都回來，回傳上次 take() 之後的紀錄。
 * layer.msg 會自己消失，也會取代前一則，所以在加進頁面時就記下來。
 */
async function openLegacy(page, url, { shell = true } = {}) {
  let requests = [];
  page.on('request', (request) => {
    const route = new URL(request.url()).pathname.replace('/adminPage/', '');
    if (request.method() === 'POST' && /^(conf|http|bak)\//.test(route)) requests.push(route);
  });
  await page.addInitScript(() => {
    window.e636Notices = [];
    new MutationObserver((mutations) => {
      for (const node of mutations.flatMap((mutation) => [...mutation.addedNodes])) {
        if (!(node instanceof Element) || !node.matches('.layui-layer-dialog')) continue;
        window.e636Notices.push({
          kind: node.matches('.layui-layer-msg') ? 'msg' : 'alert',
          text: node.querySelector('.layui-layer-content').textContent.trim(),
        });
      }
    }).observe(document, { childList: true, subtree: true });
  });
  // 外框載入時會查 nginx 版本與模組（執行 -v、-V），等它回來才開始量（同 105）；備份頁沒有外框
  const shellReady = shell ? page.waitForResponse('**/adminPage/monitor/nginxInfo*') : null;
  await page.goto(url);
  await shellReady;

  const take = async () => {
    await settled(page);
    const notices = await page.evaluate(() => window.e636Notices.splice(0));
    const sent = requests;
    requests = [];
    return { requests: sent, notices };
  };
  await take();
  return take;
}

async function openLegacyConf(page) {
  const take = await openLegacy(page, '/adminPage/conf?legacy=1');
  await page.waitForFunction(() => window.cmLeft?.getValue() && window.cmRight?.getValue());
  return take;
}

const button = (page, call) => page.locator(`button[onclick="${call}"]`);

/** 送出 requests 後被拒：只出現一則無權限訊息，沒有接著送別的 */
const refused = (kind, ...requests) => ({ requests, notices: [{ kind, text: messages['loginStr.notPermission'] }] });

async function closeDialogs(page) {
  await page.evaluate(() => window.layer.closeAll('dialog'));
  await expect(page.locator('.layui-layer-dialog')).toHaveCount(0);
}

/** 從舊頁開啟動對話框並選 startNormal；之後 3 秒的狀態更新改由 page.clock 快轉 */
async function chooseStart(page, take) {
  await button(page, "runCmd('cmdStart')").click();
  await expect(page.locator('#cmdForm')).toBeVisible();
  await page.locator('#startNormal + .layui-form-radio').click();
  expect(await take()).toEqual({ requests: ['conf/getLastCmd'], notices: [] });
  await page.clock.install();
}

async function batchInput(page, text) {
  // 舊頁的批量輸入按鈕已移除，對話框還在（同 59）
  await page.evaluate(() => window.showBatchInput());
  await page.locator('#batchInputText').fill(text);
  await button(page, 'parseBatchInput()').click();
}

/** 開關的值與畫面 */
const switchState = (input) => input.evaluate((el) => ({
  checked: el.checked,
  on: el.nextElementSibling.classList.contains('layui-form-onswitch'),
}));

async function expectSwitchReturns(page, take, selector, route, before) {
  const input = page.locator(selector);
  expect(await switchState(input)).toEqual({ checked: before, on: before });
  await page.locator(`${selector} + .layui-form-switch`).click();
  expect.soft(await take(), route).toEqual(refused('alert', route));
  expect.soft(await switchState(input), route).toEqual({ checked: before, on: before });
}

// ---- 資料準備 ----

async function addBackups() {
  await ok(await post('conf/replace', { json: submission(MAIN_CONTENT + '# e636-older\n') }));
  await new Promise((resolve) => setTimeout(resolve, 1100)); // Bak.time 的精度為秒
  await ok(await post('conf/replace', { json: submission(MAIN_CONTENT, [{ name: 'e636.conf', content: '# e636-sub' }]) }));
  const added = (await backupRecords()).filter((record) => !initialBackupIds.includes(record.id));
  expect(added).toHaveLength(2);
  const newerId = added.sort((a, b) => (a.time < b.time ? 1 : -1))[0].id;

  // 非空對照：備份與磁碟的子檔都真的讀得到，前後快照相等才不是兩邊都空
  const { backups: saved, disk } = await snapshot();
  const children = [{ name: 'e636.conf', content: '# e636-sub' }];
  expect(saved.find((backup) => backup.id === newerId).children).toEqual(children);
  expect(disk.children).toEqual(children);
}

test.beforeAll(async ({ browser }) => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  ({ messages, lang } = await ok(await root.get('/adminPage/i18n')));
  for (const key of ['loginStr.notPermission', 'spaStr.readOnlyConf', 'confStr.reloadSuccess', 'confStr.decompose',
    'confStr.nginxStatus', 'confStr.testConnNoTarget', 'commonStr.edit', 'commonStr.del', 'commonStr.up', 'commonStr.down']) {
    expect(messages[key], key).toBeTruthy();
  }
  initialBackupIds = await backupIds();
  savedSettings = snapshotSettings(SETTING_KEYS);

  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.writeFileSync(MAIN_CONF, MAIN_CONTENT);
  expect(await ok(await post('conf/saveCmd', PATHS))).toEqual(PATHS);
  await addBackups();
  await ok(await post('http/addOver', { name: 'e636_keep', value: '1' }));
  keepId = (await httpParam('e636_keep')).id;
  mapId = (await ok(await post('http/saveBlock', { header: 'map $http_upgrade $e636_map', rawContent: '\n    default 0;\n' }))).id;

  const pass = fixturePass(LIMITED);
  limitedId = await createLimitedAdmin(root, { name: LIMITED, pass });
  limitedCtx = await newSessionAs(browser, LIMITED, pass);
  rootCtx = await newSessionAs(browser, TEST_ADMIN, TEST_PASS);
});

test.afterAll(async () => {
  const errors = [];
  /** 每一步各自執行，前一步失敗也不略過後面的 */
  const step = async (run) => {
    try {
      await run();
    } catch (error) {
      errors.push(error);
    }
  };

  await step(() => limitedCtx?.close());
  await step(() => rootCtx?.close());
  await step(async () => {
    const { params, maps } = await httpRows();
    const own = [...params.filter((param) => param.name?.startsWith('e636_')), ...maps.filter((map) => map.header?.includes('$e636_'))];
    if (own.length) await ok(await post('http/del', { id: own.map((row) => row.id).join(',') }));
  });
  if (initialBackupIds) {
    await step(async () => {
      for (const id of await backupIds()) {
        if (!initialBackupIds.includes(id)) await step(async () => ok(await post('bak/del', { id })));
      }
    });
  }
  if (limitedId) await step(async () => ok(await post('admin/del', { id: limitedId })));
  if (savedSettings) {
    await step(() => restoreSettings(savedSettings));
    await step(() => {
      const current = snapshotSettings(SETTING_KEYS);
      const changed = SETTING_KEYS.filter((_, index) => !isDeepStrictEqual(current[index], savedSettings[index]));
      expect(changed, '沒有還原的設定').toEqual([]);
    });
  }
  if (lang !== undefined) {
    await step(async () => {
      const currentLang = async () => (await ok(await root.get('/adminPage/i18n'))).lang;
      if (await currentLang() !== lang) await ok(await post('login/changeLang', { lang }));
      expect(await currentLang()).toBe(lang);
    });
  }
  if (initialBackupIds) await step(async () => expect(await backupIds()).toEqual(initialBackupIds));
  await step(clearCalls);
  await step(() => fs.rmSync(WORK_DIR, { recursive: true, force: true }));
  await step(() => root?.dispose());

  if (errors.length) throw new AggregateError(errors, 'cleanup failed: ' + errors.map((error) => error.message).join(' | '));
});

// ---- Vue 頁的案例 ----

test('limited http page is read only', async () => {
  await withPage(limitedCtx, async (page) => {
    await page.goto('/adminPage/http');
    await expectBanner(page);
    await expect(httpRow(page)).toContainText('e636_keep');
    await expect(mapRow(page)).toContainText('$e636_map');
    await expectToolbar(page, HTTP_READ);
    // 工具列以外（參數列與 map 區）沒有任何操作按鈕
    await expect(page.locator('#app [data-action]')).toHaveCount(HTTP_READ.length);
    const shown = await labels(page.locator('#app'));
    for (const key of ['commonStr.up', 'commonStr.down']) expect(shown, key).not.toContain(label(key));
    for (const row of [httpRow(page), mapRow(page)]) await expect(row.getByRole('switch')).toBeDisabled();
    await expect(page.locator('#app button[role="switch"]:enabled')).toHaveCount(0);

    await action(page, 'panel').click();
    await expect(page.locator('.ant-modal:visible .panel-row').filter({ hasText: 'e636_keep' })).toBeVisible();
    await expect(action(page, 'panel-save')).toHaveCount(0);
    await closeModal(page);

    await action(page, 'preview').click();
    await expect.poll(() => page.locator('.ant-modal:visible .code-text').textContent()).toMatch(/e636_keep 1;/);
  });
});

test('limited conf page is read only', async () => {
  await withPage(limitedCtx, async (page) => {
    await page.route('**/adminPage/conf/testConnectivity', (route) => route.fulfill({ json: { success: true, obj: [] } }));
    await page.goto('/adminPage/conf');
    await expectBanner(page);
    await expectConfControls(page, false);
    await expectConfContent(page);
    await expect(page.locator('.nginx-status')).toContainText(messages['confStr.nginxStatus']);

    await action(page, 'compare').click();
    await expect(page.locator('.ant-modal:visible table.diff')).toBeVisible();
    await closeModal(page);

    await action(page, 'test-conn').click();
    await expect(page.locator('.ant-message')).toContainText(messages['confStr.testConnNoTarget']);

    await openBackups(page, ['bak-content', 'bak-compare']);
    await expect(action(page, 'bak-clear')).toHaveCount(0);
  });
});

test('root sees every control', async () => {
  await withPage(rootCtx, async (page) => {
    await page.goto('/adminPage/http');
    await expectToolbar(page, HTTP_ALL);
    await expect(banner(page)).toHaveCount(0);
    const rowNames = await httpRow(page).locator('.actions button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
    expect(rowNames.map(noSpaces)).toEqual(['commonStr.edit', 'commonStr.del', 'commonStr.up', 'commonStr.down'].map(label));
    expect(await actionsIn(httpRow(page))).toEqual(['edit', 'del']);
    await expect(action(page, 'map-add')).toBeVisible();
    expect(await actionsIn(mapRow(page))).toEqual(['map-edit', 'map-del']);
    for (const row of [httpRow(page), mapRow(page)]) await expect(row.getByRole('switch')).toBeEnabled();
    await action(page, 'panel').click();
    await expect(action(page, 'panel-save')).toBeVisible();
  });
  await withPage(rootCtx, async (page) => {
    await page.goto('/adminPage/conf');
    await expectConfControls(page, true);
    await expect(banner(page)).toHaveCount(0);
    await openBackups(page, ['bak-content', 'bak-compare', 'bak-restore', 'bak-del']);
    await expect(action(page, 'bak-clear')).toBeVisible();
  });
});

test('role failure falls back to read only', async () => {
  await withPage(rootCtx, async (page) => {
    await page.route(ROLE, (route) => route.fulfill({ status: 500 }));
    await page.goto('/adminPage/conf');
    await expectBanner(page);
    await expectConfControls(page, false);

    await page.unroute(ROLE);
    await page.reload();
    await expectConfControls(page, true);
    await expect(banner(page)).toHaveCount(0);
  });
});

test('pending role shows content without write controls', async () => {
  await withPage(rootCtx, async (page) => {
    const role = await holdRole(page);
    try {
      await page.goto('/adminPage/conf');
      await role.requested;
      await expectConfContent(page);
      await expectConfControls(page, false);
      for (const name of CONF_READ) await expect(action(page, name)).toBeVisible();
      await expect(banner(page)).toHaveCount(0);
    } finally {
      role.release();
    }
    await expectConfControls(page, true);
    await expect(banner(page)).toHaveCount(0);
  });
  await withPage(rootCtx, async (page) => {
    const role = await holdRole(page);
    try {
      await page.goto('/adminPage/http');
      await role.requested;
      await expect(httpRow(page)).toContainText('e636_keep');
      await expectToolbar(page, HTTP_READ);
      await expect(banner(page)).toHaveCount(0);
    } finally {
      role.release();
    }
    await expectToolbar(page, HTTP_ALL);
    for (const name of ['edit', 'del']) await expect(action(httpRow(page), name)).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });
});

// ---- 舊頁的案例 ----

test('legacy conf shows the refusal and stops', async () => {
  await withPage(limitedCtx, async (page) => {
    const take = await openLegacyConf(page);
    await expectNothingChanged(async () => {
      for (const [call, route] of [['check()', 'conf/checkDetail'], ['replace()', 'conf/replace'], ['reload()', 'conf/reload']]) {
        await button(page, call).click();
        expect.soft(await take(), call).toEqual(refused('alert', route));
        await closeDialogs(page); // 關掉這一則，下一個動作才不會看到上一次的訊息
      }
      await chooseStart(page, take);
      await button(page, 'runCmdOver()').click();
      expect.soft(await take(), 'runCmdOver()').toEqual(refused('alert', 'conf/runCmd'));
      await page.clock.fastForward(4000);
      expect.soft(await take(), '被拒後不更新 nginx 狀態').toEqual({ requests: [], notices: [] });
    });
  });
});

test('legacy bak restore shows the refusal', async () => {
  await withPage(limitedCtx, async (page) => {
    const take = await openLegacy(page, '/adminPage/bak', { shell: false });
    page.on('dialog', (dialog) => dialog.accept());
    await expectNothingChanged(async () => {
      await page.locator('button[onclick^="replace("]').first().click();
      expect(await take()).toEqual(refused('alert', 'bak/replace'));
    });
  });
});

test('legacy http add shows the refusal', async () => {
  await withPage(limitedCtx, async (page) => {
    const take = await openLegacy(page, '/adminPage/http?legacy=1');
    await expectNothingChanged(async () => {
      await button(page, 'add()').click();
      await page.locator('#name').fill('e636_legacy');
      await page.locator('#value').fill('1');
      await button(page, 'addOver()').click();
      expect(await take()).toEqual(refused('msg', 'http/addOver'));
    });
  });
  expect(await httpParam('e636_legacy')).toBeUndefined();
});

test('legacy batch input shows the refusal once', async () => {
  await withPage(limitedCtx, async (page) => {
    const take = await openLegacy(page, '/adminPage/http?legacy=1');
    await page.evaluate(() => { window.__e636 = 1; });
    await expectNothingChanged(async () => {
      await batchInput(page, 'e636_b1 1\ne636_b2 2');
      expect.soft(await take()).toEqual(refused('msg', 'http/addOver', 'http/addOver'));
    });
    // 後快照做完才看：被拒後若重新整理，這時頁面早就換過了
    expect(await page.evaluate(() => window.__e636), '頁面沒有重新整理').toBe(1);
  });
});

test('legacy switches return after a refusal', async () => {
  await withPage(limitedCtx, async (page) => {
    const take = await openLegacy(page, '/adminPage/http?legacy=1');
    await expectNothingChanged(() => expectSwitchReturns(page, take, `input[lay-filter="enable"][value="${keepId}"]`, 'http/setEnable', true));
  });
  const { decompose } = await ok(await post('conf/pageData'));
  await withPage(limitedCtx, async (page) => {
    const take = await openLegacyConf(page);
    await expectNothingChanged(() => expectSwitchReturns(page, take, 'input[lay-filter="decompose"]', 'conf/decompose', decompose));
  });
});

test('root legacy check, reload, start and batch input still work', async () => {
  /** 恰送出 route 並出現一則含 text 的結果 */
  const expectResult = async (take, route, text) => {
    const { requests, notices } = await take();
    expect(requests).toEqual([route]);
    expect(notices).toHaveLength(1);
    expect(notices[0].text).toContain(text);
  };

  await withPage(rootCtx, async (page) => {
    const take = await openLegacyConf(page);

    clearCalls();
    await button(page, 'check()').click();
    await expectResult(take, 'conf/checkDetail', 'test is successful');
    expect(calls().filter((line) => line.split(' ').includes('-t')).length, calls().join(' | ')).toBeGreaterThan(0);
    await closeDialogs(page);

    clearCalls();
    await button(page, 'reload()').click();
    await expectResult(take, 'conf/reload', messages['confStr.reloadSuccess']);
    expect(calls().filter((line) => line.includes('-s reload')).length, calls().join(' | ')).toBeGreaterThan(0);
    await closeDialogs(page);

    await chooseStart(page, take);
    clearCalls();
    await button(page, 'runCmdOver()').click();
    await expectResult(take, 'conf/runCmd', 'test is successful');
    expect(calls()).toContain(`-c ${MAIN_CONF} -p ${WORK_DIR}`);
    expect(await ok(await post('conf/getLastCmd', { type: 'cmdStart' }))).toBe('startNormal');
    await page.clock.fastForward(4000);
    expect(await take(), '成功後照舊更新 nginx 狀態').toEqual({ requests: ['conf/nginxStatus'], notices: [] });
  });

  await withPage(rootCtx, async (page) => {
    await openLegacy(page, '/adminPage/http?legacy=1');
    const loaded = page.waitForEvent('load');
    await batchInput(page, 'e636_root 1');
    await loaded;
    await expect(page.locator('.layui-collapse tbody tr').filter({ has: page.getByText('e636_root', { exact: true }) })).toHaveCount(1);
  });
  await ok(await post('http/del', { id: (await httpParam('e636_root')).id }));
  expect(await httpParam('e636_root')).toBeUndefined();
});
