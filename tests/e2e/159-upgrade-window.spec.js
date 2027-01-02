/**
 * E-1016：線上升版視窗。一般與精簡頁首的提示都只開視窗；升版中重新整理、斷線、重新登入後接回；
 * 各種結果與三種語言的文字。欄寬、溢出、焦點、真的登入轉址與關閉動畫只有真的瀏覽器才驗得到。
 * 升版端點一律用 page.route 替身，不會真的升版。設 E1016_SCREENSHOTS 時存下每個畫面的截圖。
 */
const { test, expect } = require('@playwright/test');
const {
  TEST_ADMIN, TEST_PASS, apiPost, createLimitedAdmin, login, loginAs, newSessionAs, projectVersion,
} = require('./helpers');
const { fixturePass } = require('./test-env');

const PAGE = '/adminPage/basic';
const FROM = projectVersion();
const TO = '9.9.9';
const URL_TO = 'https://github.com/elf-express/nginxWebUI/releases/tag/v9.9.9';
const PRIMARY = '192.168.25.181';
const STANDBY = '192.168.25.182';
const BACKUP = '/backup/20270102-0210';
const JOB = 'e1016-job-1';
const JOB_KEY = 'nwu-upgrade-job';
const LIMITED = { name: 'e1016-limited', pass: fixturePass('e1016-limited') };
const WIDE = { width: 1600, height: 900 };
const NARROW = { width: 390, height: 844 };

const nodes = (primary, standby) => [
  { ip: PRIMARY, role: 'primary', version: primary }, { ip: STANDBY, role: 'standby', version: standby },
];
const step = (key, state, node = null, message = null) => ({ key, node, state, message });
const single = {
  jobId: null, state: 'idle', from: null, to: null, steps: [], reason: null, warnings: [], backupPath: null, nodes: null,
  syncPaused: false, installed: true, codeRequired: false,
};
const pair = { ...single, nodes: nodes(FROM, FROM) };
const missing = { ...single, installed: false };
const job = (init) => ({ ...single, jobId: JOB, state: 'running', from: FROM, to: TO, ...init });
const haJob = (init) => job({ nodes: nodes(FROM, FROM), ...init });
const haSteps = (...states) => [
  step('backup', states[0]), step('upgradeStandby', states[1], STANDBY), step('verifyStandby', states[2], STANDBY),
  step('upgradePrimary', states[3], PRIMARY), step('verifyPrimary', states[4], PRIMARY),
];
const singleSteps = (...states) => [step('backup', states[0]), step('upgradeSelf', states[1]), step('verifySelf', states[2])];
const running = haJob({ steps: haSteps('done', 'done', 'done', 'running', 'waiting') });
const success = haJob({ state: 'success', nodes: nodes(TO, TO), steps: haSteps('done', 'done', 'done', 'done', 'done') });
const backupFailed = (ip) => haJob({
  state: 'stopped', reason: 'space', steps: [step('backup', 'failed', ip, 'space'), ...haSteps('waiting', 'waiting', 'waiting', 'waiting', 'waiting').slice(1)],
});

const json = (obj) => ({ json: { success: true, obj } });
const dictionary = async (page) => (await (await page.request.get('/adminPage/i18n')).json()).obj;
const fill = (m, key, ...args) => {
  const text = m['shellStr.' + key];
  expect(text, key).toBeTruthy();
  return text.replace(/\{(\d+)\}/g, (_, index) => args[index]);
};
/** antd 會在兩個中文字的按鈕文字間插入空白 */
const label = (text) => new RegExp(`^${[...text].join('\\s*')}$`);

const contexts = [];
const errors = [];
let root, limitedId, lang;

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).toBeTruthy();
  lang = (await (await root.get('/adminPage/i18n')).json()).obj.lang;
  limitedId = await createLimitedAdmin(root, LIMITED);
});

test.beforeEach(() => { errors.length = 0; });

test.afterEach(async () => {
  for (const context of contexts.splice(0)) {
    for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  }
  expect(errors).toEqual([]);
});

test.afterAll(async () => {
  try {
    if (limitedId) await apiPost(root, '/adminPage/admin/del', { form: { id: limitedId } });
  } finally {
    await root?.dispose();
  }
});

async function setLang(value) {
  expect((await (await apiPost(root, '/adminPage/login/changeLang', { form: { lang: value } })).json()).success).toBe(true);
}

/**
 * 登入好的頁面，加上三個替身；外框資料只改 update。回傳的 stub 可以中途改：
 * status 是狀態端點的內容，answer 有設時改由它回應，start 是送出端點的回應（可回 Promise）。
 */
async function openSession(browser, { account = { name: TEST_ADMIN, pass: TEST_PASS }, size = WIDE, status = single, answer = null } = {}) {
  const context = await newSessionAs(browser, account.name, account.pass);
  contexts.push(context);
  context.on('weberror', (error) => errors.push(error.error().message));
  const page = await context.newPage();
  await page.setViewportSize(size);
  const stub = {
    update: { version: TO, url: URL_TO }, status, answer, start: () => json({ jobId: JOB }),
    reads: 0, posts: [], forms: [],
  };
  page.on('request', (request) => {
    if (request.method() === 'POST') stub.posts.push(new URL(request.url()).pathname);
  });
  await page.route('**/adminPage/shell/bootstrap', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.obj.update = stub.update;
    await route.fulfill({ response, json: body });
  });
  await page.route('**/adminPage/update/status', async (route) => {
    await (stub.answer ? stub.answer(route) : route.fulfill(json(stub.status)));
    stub.reads += 1;
  });
  await page.route('**/adminPage/update/start', async (route) => {
    stub.forms.push(Object.fromEntries(new URLSearchParams(route.request().postData())));
    await route.fulfill(await stub.start());
  });
  const { messages } = await dictionary(page);
  return { context, page, stub, m: messages };
}

const header = (page) => page.locator('#adminShellApp header');
const win = (page, title) => page.getByRole('dialog', title === undefined ? {} : { name: title, exact: true });
const button = (scope, text) => scope.getByRole('button', { name: label(text) });
const buttons = (page) => win(page).locator('.shell-upgrade-foot > *');
const rows = (page) => win(page).locator('.shell-upgrade-steps > li');
const notices = (page) => win(page).getByRole('note');
const link = (page) => win(page).locator('a[data-shell-update-link]');
const rememberedJob = (page) => page.evaluate((key) => localStorage.getItem(key), JOB_KEY);
const updatePosts = (stub) => stub.posts.filter((path) => path.startsWith('/adminPage/update/'));

async function openPage(page) {
  await page.goto(PAGE);
  await expect(page.locator('body[data-admin-shell="active"]')).toHaveCount(1);
}

/** 提示：寬畫面是頁首的按鈕，窄畫面是「更多」選單的一列 */
async function showNotice(page, m) {
  if (page.viewportSize().width >= 1280) return header(page).locator('button[data-shell-update]');
  await header(page).getByRole('button', { name: m['shellStr.more'], exact: true }).click();
  return page.locator('.shell-more-dropdown [data-shell-update]');
}

async function openWindow(page, m) {
  await (await showNotice(page, m)).click();
  await expect(win(page)).toBeVisible();
}

/** 從提示一路按到送出，作業開始執行 */
async function beginUpgrade(page, stub, m) {
  stub.start = () => { stub.status = running; return json({ jobId: JOB }); };
  await openPage(page);
  await openWindow(page, m);
  await button(win(page), m['shellStr.upgradeStart']).click();
  await win(page).getByLabel(m['shellStr.upgradePassword'], { exact: true }).fill(fixturePass('e1016-upgrade'));
  await button(win(page), m['shellStr.upgradeConfirm']).click();
  await expectRunning(page, m);
}

/** 還在執行：標題是進度、只有「不影響升級」的說明、沒有按鈕 */
async function expectRunning(page, m) {
  await expect(win(page, fill(m, 'upgradeRunning', TO))).toBeVisible();
  await expect(notices(page)).toHaveText([m['shellStr.upgradeKeepsGoing']]);
  await expect(rows(page)).toHaveCount(5);
  await expect(buttons(page)).toHaveCount(0);
}

async function expectReleaseLink(page, text) {
  await expect(link(page)).toHaveCount(1);
  await expect(link(page)).toHaveText(label(text));
  await expect(link(page)).toHaveAttribute('href', URL_TO);
  await expect(link(page)).toHaveAttribute('target', '_blank');
  await expect(link(page)).toHaveAttribute('rel', 'noopener noreferrer');
}

/** 這個視窗的主要按鈕是設計的墨黑，不是全站的藍；按鈕和連結兩種都要 */
async function expectInk(target) {
  await expect(target).toHaveCSS('background-color', 'rgb(20, 20, 19)');
  await expect(target).toHaveCSS('color', 'rgb(255, 255, 255)');
  await target.hover();
  await expect(target).toHaveCSS('background-color', 'rgb(61, 61, 58)');
}

async function capture(page, name) {
  if (process.env.E1016_SCREENSHOTS) {
    await page.screenshot({ path: '.superpowers/sdd/e1016-' + name + '.png', animations: 'disabled' });
  }
}

/** 視窗在畫面內，內容沒有水平溢出 */
async function expectFits(page, name) {
  await expect.poll(() => win(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth
      && [element, ...element.querySelectorAll('*')].every((item) => getComputedStyle(item).display === 'inline' || item.scrollWidth <= item.clientWidth + 1);
  }), { message: name + ' fits' }).toBe(true);
}

test.describe('notice', () => {
  const kinds = [
    ['installed', { status: single }],
    ['not installed', { status: missing }],
    ['old backend answering 405', { answer: (route) => route.fulfill({ status: 405, body: '' }) }],
  ];
  for (const [form, size] of [['wide', WIDE], ['compact', NARROW]]) {
    for (const [kind, init] of kinds) {
      test(`${form} header opens the window without any post: ${kind}`, async ({ browser }) => {
        const { context, page, stub, m } = await openSession(browser, { size, ...init });
        await openPage(page);
        await expect.poll(() => stub.reads).toBe(1);
        const notice = await showNotice(page, m);
        await expect(notice).toHaveText(fill(m, 'upgradeNotice', TO));
        await expect(page.locator('#adminShellApp header a[data-shell-update-link], .shell-more-dropdown a[data-shell-update-link]')).toHaveCount(0);
        if (kind === 'installed') await capture(page, 'notice-' + form);
        stub.posts.length = 0;
        await notice.click();
        await expect(win(page, m['shellStr.upgradeTitle'])).toBeVisible();
        // 開窗時在背景再查一次；查完畫面也不變
        await expect.poll(() => stub.reads).toBe(2);
        if (kind === 'installed') {
          await expect(buttons(page)).toHaveText([label(m['shellStr.upgradeLater']), label(m['shellStr.upgradeStart'])]);
          await expect(button(win(page), m['shellStr.upgradeStart'])).toBeEnabled();
          await expectReleaseLink(page, m['shellStr.upgradeNotes']);
        } else {
          await expect(win(page)).toContainText(m['shellStr.upgradeInstall']);
          await expect(buttons(page)).toHaveText([label(m['shellStr.upgradeClose']), label(m['shellStr.upgradeInstructions'])]);
          await expect(button(win(page), m['shellStr.upgradeStart'])).toHaveCount(0);
          await expectReleaseLink(page, m['shellStr.upgradeInstructions']);
        }
        await expectInk(buttons(page).last());
        await expectFits(page, kind);
        expect(stub.posts).toEqual([]);
        expect(context.pages()).toHaveLength(1);
        expect(new URL(page.url()).pathname).toBe(PAGE);

        // Esc 關得掉，焦點回到打開它的地方
        await page.keyboard.press('Escape');
        await expect(win(page)).toBeHidden();
        const opener = form === 'wide' ? notice : header(page).getByRole('button', { name: m['shellStr.more'], exact: true });
        await expect(opener).toBeFocused();
        expect(updatePosts(stub)).toEqual([]);
      });
    }
  }
});

test('a refused password can be tried again and nothing is stored', async ({ browser }) => {
  const { page, stub, m } = await openSession(browser, { status: { ...pair, codeRequired: true } });
  const wrong = fixturePass('e1016-wrong');
  const right = fixturePass('e1016-right');
  const refused = m['loginStr.backError2'];
  expect(refused).toBeTruthy();
  await openPage(page);
  await openWindow(page, m);
  await button(win(page), m['shellStr.upgradeStart']).click();
  await expect(win(page, fill(m, 'upgradeConfirmTitle', TO))).toBeVisible();
  const password = win(page).getByLabel(m['shellStr.upgradePassword'], { exact: true });
  const code = win(page).getByLabel(m['shellStr.upgradeCode'], { exact: true });
  const confirm = button(win(page), m['shellStr.upgradeConfirm']);
  const alert = win(page).getByRole('alert');
  await expect(password).toBeFocused();
  await expect(password).toHaveCSS('border-top-color', 'rgb(198, 97, 63)');
  await expect(password).toHaveCSS('outline-color', 'rgb(198, 97, 63)');
  await expect(password).toHaveAttribute('type', 'password');
  await expect(confirm).toBeDisabled();
  await password.fill(wrong);
  await expect(confirm).toBeDisabled();
  await code.fill('000000');
  await expect(confirm).toBeEnabled();

  let answer;
  stub.start = () => new Promise((resolve) => { answer = resolve; });
  await code.press('Enter');
  // 送出中：欄位已清空、按鈕停用，再按 Enter 也不會多送
  await expect.poll(() => stub.forms.length).toBe(1);
  await expect(password).toHaveValue('');
  await expect(code).toHaveValue('');
  await expect(win(page).locator('.shell-upgrade-foot button:disabled')).toHaveCount(2);
  await code.press('Enter');
  answer({ json: { success: false, msg: refused } });
  await expect(alert).toHaveText(refused);
  const [field, error, next] = [await password.boundingBox(), await alert.boundingBox(), await code.boundingBox()];
  expect(error.y).toBeGreaterThanOrEqual(field.y + field.height);
  expect(error.y + error.height).toBeLessThanOrEqual(next.y);
  await expect(password).toBeFocused();
  await expect(password).toHaveCSS('border-top-color', 'rgb(255, 77, 79)');
  expect(await rememberedJob(page)).toBeNull();

  stub.start = () => { stub.status = running; return json({ jobId: JOB }); };
  await password.fill(right);
  await expect(alert).toHaveCount(0);
  await code.fill('123456');
  await confirm.click();
  await expectRunning(page, m);
  expect(stub.forms).toEqual([{ version: TO, password: wrong, code: '000000' }, { version: TO, password: right, code: '123456' }]);
  expect(updatePosts(stub)).toEqual(['/adminPage/update/start', '/adminPage/update/start']);
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(stored).not.toContain(wrong);
  expect(stored).not.toContain(right);
  expect(await rememberedJob(page)).toBe(JOB);

  // 送出鈕不見了，焦點要接回視窗，Esc 才關得掉；關掉不影響升級，點提示再開
  await expect(win(page).locator('.shell-upgrade-job')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(win(page)).toBeHidden();
  expect(await rememberedJob(page)).toBe(JOB);
  await openWindow(page, m);
  await expectRunning(page, m);
});

test('a reload during the upgrade brings the same job back, and so does one after it', async ({ browser }) => {
  const { page, stub, m } = await openSession(browser, { status: pair });
  await beginUpgrade(page, stub, m);
  await page.reload();
  await expectRunning(page, m);
  expect(await rememberedJob(page)).toBe(JOB);

  // 升完後後端已是新版，沒有提示了；重新整理仍要看到結果
  stub.update = null;
  stub.status = success;
  await page.reload();
  await expect(win(page, fill(m, 'upgradeDone', TO))).toBeVisible();
  await expect(link(page)).toHaveCount(0);
  await expect(header(page).locator('[data-shell-update]')).toHaveCount(0);
  await button(win(page), m['shellStr.upgradeClose']).click();
  await expect(win(page)).toBeHidden();
  expect(await rememberedJob(page)).toBeNull();
  const reads = stub.reads;
  await openPage(page);
  await expect(header(page)).toBeVisible();
  await expect(win(page)).toHaveCount(0);
  expect(stub.reads).toBe(reads);
  expect(updatePosts(stub)).toEqual(['/adminPage/update/start']);
});

test('only waits while the connection is lost and follows the same job afterwards', async ({ browser }) => {
  test.setTimeout(120000);
  const { page, stub, m } = await openSession(browser, { status: pair });
  await beginUpgrade(page, stub, m);
  const progress = await rows(page).allInnerTexts();
  for (const [name, answer] of [
    ['abort', (route) => route.abort()],
    ['502', (route) => route.fulfill({ status: 502, body: 'Bad Gateway' })],
    ['405', (route) => route.fulfill({ status: 405, body: '' })],
    ['html', (route) => route.fulfill({ contentType: 'text/html', body: '<html><body>starting</body></html>' })],
    ['json that is not a status', (route) => route.fulfill(json({}))],
  ]) {
    stub.answer = answer;
    await expect(notices(page), name).toHaveText([m['shellStr.upgradeReconnect']], { timeout: 15000 });
    await expect(win(page, fill(m, 'upgradeRunning', TO)), name).toBeVisible();
    expect(await rows(page).allInnerTexts(), name).toEqual(progress);
    await expect(buttons(page), name).toHaveCount(0);
    expect(await rememberedJob(page), name).toBe(JOB);
    stub.answer = null;
    await expect(notices(page), name).toHaveText([m['shellStr.upgradeKeepsGoing']], { timeout: 15000 });
  }

  // 看著升完：提示消失、頁首換成新版號；關窗過程中標題不閃回開始畫面
  stub.status = success;
  const done = fill(m, 'upgradeDone', TO);
  await expect(win(page, done)).toBeVisible({ timeout: 15000 });
  await expect(header(page).locator('[data-shell-update]')).toHaveCount(0);
  await expect(header(page).locator('.shell-brand')).toContainText(TO);
  await win(page).evaluate((element) => {
    window.__titles = [];
    new MutationObserver(() => window.__titles.push(element.querySelector('.ant-modal-title')?.textContent))
      .observe(element, { subtree: true, childList: true, characterData: true });
  });
  await button(win(page), m['shellStr.upgradeClose']).click();
  await expect(win(page)).toBeHidden();
  expect((await page.evaluate(() => window.__titles)).filter((title) => title !== done)).toEqual([]);
  expect(await rememberedJob(page)).toBeNull();
  expect(updatePosts(stub)).toEqual(['/adminPage/update/start']);
});

test('an expired session goes to the login page and the job comes back after logging in', async ({ browser }) => {
  const { context, page, stub, m } = await openSession(browser, { status: pair });
  await beginUpgrade(page, stub, m);
  // 拿掉 session 後交給真的伺服器，回的就是既有的登入轉址
  await context.clearCookies();
  stub.answer = (route) => route.continue();
  await page.waitForURL((url) => url.pathname === '/adminPage/login', { timeout: 15000 });
  expect(await rememberedJob(page)).toBe(JOB);
  stub.answer = null;
  await login(page);
  const title = fill(m, 'upgradeRunning', TO);
  await expect(win(page, title)).toBeVisible({ timeout: 15000 });
  await expect(win(page, title).locator('.shell-upgrade-steps > li')).toHaveCount(5);
  expect(await rememberedJob(page)).toBe(JOB);
  stub.status = success;
  await expect(win(page, fill(m, 'upgradeDone', TO))).toBeVisible({ timeout: 15000 });
  expect(updatePosts(stub)).toEqual(['/adminPage/update/start']);
});

/** 每個畫面要看到的內容；沒有寫的部分代表不能出現 */
function screens(m, code) {
  const s = (key, ...args) => fill(m, key, ...args);
  const colon = code === 'en_US' ? ': ' : '：';
  const done = s('upgradeStateDone');
  const failed = s('upgradeStateFailed');
  const haRows = (...states) => [
    [states[0], s('upgradeStepBackupHa')], [states[1], s('upgradeStepUpgradeStandby', STANDBY)], [states[2], s('upgradeStepVerifyStandby')],
    [states[3], s('upgradeStepUpgradePrimary', PRIMARY)], [states[4], s('upgradeStepVerifyPrimary')],
  ];
  const log = [s('upgradeLog'), s('upgradeClose')];
  const close = [s('upgradeClose')];
  const current = [s('upgradeCurrent') + FROM, s('upgradeNew') + TO];
  const progress = haRows(done, done, done, s('upgradeStateRunning'), s('upgradeStateWaiting'));
  const doneRows = haRows(done, done, done, done, done);
  const unchanged = [s('upgradeNoChange')];
  const warned = (name, warnings, standby, texts) => [name, {
    status: { ...success, warnings, nodes: nodes(TO, standby), syncPaused: standby === null },
    title: s('upgradeDone', TO), rows: doneRows, notices: texts, buttons: log,
    absent: [s('upgradeDoneHa', TO), failed, s('upgradeStateRestored'), s('upgradeRolledBack', FROM), s('upgradeStopped')],
  }];
  return [
    ['01-stopped-backup-primary', { status: backupFailed(PRIMARY), title: s('upgradeStoppedHa', FROM), rows: [[failed, s('upgradeStepBackupPrimary', PRIMARY) + colon + s('upgradeReasonSpace')]], notices: unchanged, buttons: log }],
    ['02-stopped-backup-standby', { status: backupFailed(STANDBY), title: s('upgradeStoppedHa', FROM), rows: [[failed, s('upgradeStepBackupStandby', STANDBY) + colon + s('upgradeReasonSpace')]], notices: unchanged, buttons: log }],
    ['04-start-pair', { status: pair, title: s('upgradeTitle'), versions: current, text: s('upgradeIntroHa'), notices: [s('upgradeIntroVip')], buttons: [s('upgradeNotes'), s('upgradeLater'), s('upgradeStart')], link: s('upgradeNotes') }],
    ['05-progress-pair', { status: running, title: s('upgradeRunning', TO), rows: progress, notices: [s('upgradeKeepsGoing')], buttons: [] }],
    ['06-success-pair', { status: success, title: s('upgradeDone', TO), rows: doneRows, notices: [s('upgradeDoneHa', TO)], buttons: close }],
    ['07-rolled-back', {
      status: haJob({ state: 'rolledBack', reason: 'health', steps: [
        step('backup', 'done'), step('upgradeStandby', 'failed', STANDBY, 'health'), step('verifyStandby', 'waiting', STANDBY),
        step('upgradePrimary', 'waiting', PRIMARY), step('verifyPrimary', 'waiting', PRIMARY), step('rollbackStandby', 'restored', STANDBY),
      ] }),
      title: s('upgradeRolledBack', FROM),
      rows: [[done, s('upgradeStepBackupHa')], [failed, s('upgradeStepUpgradeStandby', STANDBY) + colon + s('upgradeReasonHealth')], [s('upgradeStateRestored'), s('upgradeStepRollbackStandby', FROM)]],
      notices: [s('upgradePrimaryUntouched')], buttons: log,
    }],
    ['08-reconnect', { status: running, offline: true, title: s('upgradeRunning', TO), rows: progress, notices: [s('upgradeReconnect')], buttons: [], absent: [s('upgradeKeepsGoing')] }],
    ['09-compose-pair', { status: haJob({ state: 'stopped', reason: 'compose', steps: [step('backup', 'failed', null, 'compose')] }), title: s('upgradeComposeTitle', TO), text: s('upgradeComposeHa'), notices: unchanged, buttons: [s('upgradeClose'), s('upgradeInstructions')], link: s('upgradeInstructions') }],
    ['09-compose-single', { status: job({ state: 'stopped', reason: 'compose', steps: [step('backup', 'failed', null, 'compose')] }), title: s('upgradeComposeTitle', TO), text: s('upgradeComposeSingle'), notices: unchanged, buttons: [s('upgradeClose'), s('upgradeInstructions')], link: s('upgradeInstructions') }],
    ['10-failed-primary', {
      status: haJob({ state: 'failed', reason: 'rollback', backupPath: BACKUP, nodes: nodes(null, TO), steps: [
        step('backup', 'done'), step('upgradeStandby', 'done', STANDBY), step('verifyStandby', 'done', STANDBY),
        step('upgradePrimary', 'failed', PRIMARY, 'start'), step('verifyPrimary', 'waiting', PRIMARY), step('rollbackPrimary', 'failed', PRIMARY, 'rollback'),
      ] }),
      title: s('upgradeFailedPrimary'),
      rows: [...doneRows.slice(0, 3), [failed, s('upgradeStepUpgradePrimary', PRIMARY) + colon + s('upgradeReasonStart')], [failed, s('upgradeStepRollbackPrimary', FROM)]],
      notices: [s('upgradeVipOnStandby', STANDBY) + (code === 'en_US' ? ' ' : '') + s('upgradeBackupPath', BACKUP)], buttons: log,
    }],
    warned('11-warning-old-primary', ['upgraderOldPrimary'], TO, [s('upgradeWarnUpgraderOldPrimary')]),
    warned('11-2-warning-confirm-lost', ['confirmLost'], null, [s('upgradeWarnConfirmLost')]),
    warned('11-warning-confirm-timeout', ['confirmTimeout'], TO, [s('upgradeWarnConfirmTimeout')]),
    warned('11-3-warning-both', ['upgraderOld', 'confirmLost'], null, [s('upgradeWarnUpgraderOld'), s('upgradeWarnConfirmLost')]),
    ['12-mixed', { status: { ...pair, syncPaused: true, nodes: nodes(FROM, TO) }, title: s('upgradeMixedTitle'), versions: [s('upgradePrimaryNode', PRIMARY) + FROM, s('upgradeStandbyNode', STANDBY) + TO], text: s('upgradeMixedWhy'), notices: [s('upgradeMixedHow')], buttons: [s('upgradeLater'), s('upgradePrimaryOnly')], absent: [s('upgradeIntroHa'), s('upgradeStart')] }],
    ['12-stopped-mixed', {
      status: haJob({ state: 'stopped', reason: 'vip', syncPaused: true, nodes: nodes(FROM, TO), steps: [step('backup', 'done'), step('upgradeStandby', 'done', STANDBY), step('verifyStandby', 'failed', STANDBY, 'vip')] }),
      title: s('upgradeStopped'), versions: [s('upgradePrimaryNode', PRIMARY) + FROM, s('upgradeStandbyNode', STANDBY) + TO],
      rows: [[failed, s('upgradeStepVerifyStandby') + colon + s('upgradeReasonVip')]], notices: unchanged, buttons: log,
      absent: [s('upgradeStoppedHa', FROM), s('upgradeStoppedHa', TO)],
    }],
    ['13-not-installed', { status: missing, title: s('upgradeTitle'), versions: current, text: s('upgradeInstall'), notices: [], buttons: [s('upgradeClose'), s('upgradeInstructions')], link: s('upgradeInstructions') }],
    ['15-start-single', { status: single, title: s('upgradeTitle'), versions: current, text: s('upgradeIntroSingle'), notices: [], buttons: [s('upgradeLater'), s('upgradeStart')], link: s('upgradeNotes') }],
    ['17-progress-single', { status: job({ steps: singleSteps('done', 'running', 'waiting') }), title: s('upgradeRunning', TO), rows: [[done, s('upgradeStepBackup')], [s('upgradeStateRunning'), s('upgradeStepUpgradeSelf')], [s('upgradeStateWaiting'), s('upgradeStepVerifySelf')]], notices: [s('upgradeKeepsGoing')], buttons: [] }],
    ['18-stopped-single', { status: job({ state: 'stopped', reason: 'space', steps: [step('backup', 'failed', null, 'space'), ...singleSteps('waiting', 'waiting', 'waiting').slice(1)] }), title: s('upgradeStoppedSingle', FROM), rows: [[failed, s('upgradeStepBackup') + colon + s('upgradeReasonSpace')]], notices: unchanged, buttons: log }],
  ];
}

async function expectScreen(page, name, screen) {
  await expect(win(page, screen.title), name).toBeVisible();
  await expect(notices(page), name).toHaveText(screen.notices, { timeout: 15000 });
  await expect(rows(page), name).toHaveText((screen.rows ?? []).map(([state, text]) => state + text));
  await expect(win(page).locator('.shell-upgrade-versions > div'), name).toHaveText(screen.versions ?? []);
  await expect(buttons(page), name).toHaveText(screen.buttons.map(label));
  if (screen.text) await expect(win(page).locator('.shell-upgrade-text').first(), name).toHaveText(screen.text);
  if (screen.link) await expectReleaseLink(page, screen.link);
  else await expect(link(page), name).toHaveCount(0);
  for (const text of screen.absent ?? []) await expect(win(page), name).not.toContainText(text);
}

/** 使用者看得到或螢幕閱讀器會念的字：沒有鍵名，英文沒有中日韓文字與全形標點 */
async function expectWords(page, name, code) {
  const words = await win(page).evaluate((element) => [
    element.innerText, document.querySelector('[data-shell-update]')?.textContent ?? '',
    ...[...element.querySelectorAll('*')].flatMap((item) => ['aria-label', 'placeholder', 'title'].map((key) => item.getAttribute(key) ?? '')),
  ].join('\n'));
  expect(words, name).not.toMatch(/shellStr\.|commonStr\.|\{\d\}/);
  if (code === 'en_US') expect(words, name).not.toMatch(/[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/);
}

/** 狀態欄照最長的字撐寬、不換行，說明欄左緣對齊 */
async function expectAligned(page, name) {
  const cells = await rows(page).evaluateAll((items) => items.map((item) => {
    const [state, text] = item.children;
    const range = document.createRange();
    range.selectNodeContents(state);
    return { lines: range.getClientRects().length, stateRight: range.getBoundingClientRect().right, textLeft: text.getBoundingClientRect().left };
  }));
  for (const cell of cells) {
    expect(cell.lines, name).toBe(1);
    expect(cell.stateRight, name).toBeLessThan(cell.textLeft);
    expect(Math.abs(cell.textLeft - cells[0].textLeft), name).toBeLessThan(1);
  }
}

test.describe('languages', () => {
  test.afterAll(async () => { await setLang(lang); });

  for (const code of ['zh', 'zh_TW', 'en_US']) {
    async function check(page, name) {
      await expectWords(page, name, code);
      await expectAligned(page, name);
      await capture(page, `${code}-${name}`);
      await page.setViewportSize(NARROW);
      await expectFits(page, name);
      if (code === 'en_US') await capture(page, `${code}-narrow-${name}`);
      await page.setViewportSize(WIDE);
    }

    test(`every screen has its text in ${code}`, async ({ browser }) => {
      test.setTimeout(240000);
      await setLang(code);
      const { page, stub, m } = await openSession(browser);
      await openPage(page);
      for (const [name, screen] of screens(m, code)) {
        const { jobId } = screen.status;
        stub.status = screen.status;
        stub.answer = null;
        await page.evaluate(([key, id]) => (id ? localStorage.setItem(key, id) : localStorage.removeItem(key)), [JOB_KEY, jobId]);
        await openPage(page);
        // 記住的作業會自己開視窗，其他的點提示
        if (!jobId) await openWindow(page, m);
        if (screen.offline) {
          await expect(win(page, screen.title), name).toBeVisible();
          stub.answer = (route) => route.abort();
        }
        await expectScreen(page, name, screen);
        await check(page, name);
      }

      // 密碼畫面：有兩步驗證的，以及密碼打錯的
      await page.evaluate((key) => localStorage.removeItem(key), JOB_KEY);
      stub.answer = null;
      for (const codeRequired of [true, false]) {
        const name = codeRequired ? '03-password-code' : '16-password-error';
        stub.status = { ...pair, codeRequired };
        await openPage(page);
        await openWindow(page, m);
        await button(win(page), m['shellStr.upgradeStart']).click();
        await expect(win(page, fill(m, 'upgradeConfirmTitle', TO)), name).toBeVisible();
        await expect(win(page), name).toContainText(fill(m, 'upgradePasswordFor', TEST_ADMIN));
        await expect(buttons(page), name).toHaveText([label(m['shellStr.upgradeCancel']), label(m['shellStr.upgradeConfirm'])]);
        const password = win(page).getByLabel(m['shellStr.upgradePassword'], { exact: true });
        const otp = win(page).getByLabel(m['shellStr.upgradeCode'], { exact: true });
        await password.fill(fixturePass('e1016-wrong'));
        if (codeRequired) {
          await expect(otp).toHaveAttribute('placeholder', m['shellStr.upgradeCodeHint']);
        } else {
          await expect(otp).toHaveCount(0);
          stub.start = () => ({ json: { success: false, msg: m['loginStr.backError2'] } });
          await password.press('Enter');
          await expect(win(page).getByRole('alert')).toHaveText(m['loginStr.backError2']);
        }
        await check(page, name);
      }
      expect(updatePosts(stub)).toEqual(['/adminPage/update/start']);
    });

    test(`a limited account can only read about the release in ${code}`, async ({ browser }) => {
      await setLang(code);
      const { page, stub, m } = await openSession(browser, { account: LIMITED, status: running });
      await openPage(page);
      await openWindow(page, m);
      const name = '14-limited';
      await expectScreen(page, name, {
        title: m['shellStr.upgradeTitle'], versions: [m['shellStr.upgradeCurrent'] + FROM, m['shellStr.upgradeNew'] + TO], text: m['shellStr.upgradeSuperOnly'],
        notices: [], buttons: [m['shellStr.upgradeClose'], m['shellStr.upgradeNotes']], link: m['shellStr.upgradeNotes'], absent: [m['shellStr.upgradeStart']],
      });
      await check(page, name);
      expect(stub.reads).toBe(0);
      expect(updatePosts(stub)).toEqual([]);
    });
  }
});
