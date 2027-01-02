/**
 * E-1011：「管理員管理」頁的 SMTP 設定卡片，以及負載均衡監控、主備兩個視窗通往它的提示與連結。
 * 保護的是跨頁、跨端點的結果：卡片一次存兩個端點、收件人由三個視窗共用、連結要把焦點帶到卡片。
 * 單元測試抓不到：它的後端是假的，也沒有版面與跨頁焦點。
 * 只能用隔離的 SQLite 跑：API 不回傳密碼也不能清掉它，比對與還原要直接讀寫資料庫。
 */
const { test, expect } = require('@playwright/test');
const { TEST_CAPTCHA, TEST_DATA_DIR, csrfPost, fixturePass, login } = require('./helpers');
const { withDb } = require('./e955-ha-helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const ADMIN = '/adminPage/admin';
const REMOTE = '/adminPage/remote';
const UPSTREAM = '/adminPage/upstream';
const SMTP = {
  mail_host: 'smtp.e1011.test', mail_port: '2525', mail_from: 'nwui@e1011.test', mail_user: 'e1011-user', mail_ssl: 'false', mail_interval: '7',
};
/** 卡片上可以直接打字的 SMTP 欄位（密碼另外填） */
const TEXT_FIELDS = ['mail_host', 'mail_port', 'mail_from', 'mail_user', 'mail_interval'];
const MAIL = 'ops@e1011.test, oncall@e1011.test';
const PASS = fixturePass('e1011-smtp');
const KEYS = [...Object.keys(SMTP), 'mail_pass', 'mail', 'nginxMonitor', 'upstreamMonitor'];
const IN_KEYS = `key IN (${KEYS.map(() => '?').join(',')})`;
const CJK = /[㐀-鿿]/;

let messages;
let savedRows;
/** 這一案登記的假節點 */
let stub;
let nodeId;

const readRows = () => withDb(TEST_DATA_DIR, (db) => db.prepare(`SELECT * FROM setting WHERE ${IN_KEYS}`).all(...KEYS));

/** 把 KEYS 換成 rows；給空陣列就是從沒設定過 */
function replaceRows(rows) {
  withDb(TEST_DATA_DIR, (db) => {
    db.exec('BEGIN IMMEDIATE');
    db.prepare(`DELETE FROM setting WHERE ${IN_KEYS}`).run(...KEYS);
    for (const row of rows) {
      const columns = Object.keys(row);
      db.prepare(`INSERT INTO setting(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(...Object.values(row));
    }
    db.exec('COMMIT');
  });
}

const savedPassword = () => readRows().find((row) => row.key === 'mail_pass')?.value ?? '';

function t(key, ...args) {
  if (messages[key] === undefined) throw new Error(`no message ${key}`);
  return messages[key].replace(/\{(\d+)\}/g, (whole, index) => args[index] ?? whole);
}

async function post(page, url, form = {}) {
  const body = await (await csrfPost(page, url, { form })).json();
  expect(body.success, `${url}: ${body.msg}`).toBe(true);
  return body.obj;
}

const loadMessages = async (page) => {
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
};
const saveSmtp = (page, changes = {}) => post(page, `${ADMIN}/updateMailSetting`, { ...SMTP, mail_pass: PASS, ...changes });
const saveRecipients = (page, mail, nginxMonitor) => post(page, `${REMOTE}/nginxOver`, { mail, nginxMonitor });
const readRecipients = (page) => post(page, `${REMOTE}/nginxStatus`);
const readUpstream = (page) => post(page, `${UPSTREAM}/upstreamStatus`);

async function findNode(page) {
  const { data } = await (await page.request.get(`${REMOTE}/allTable`)).json();
  return data.find((row) => row.ip === stub.host && row.port === stub.port)?.id;
}

async function addNode(page) {
  stub = await startRemoteStub();
  await post(page, `${REMOTE}/addOver`, {
    protocol: 'http', name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA,
    descr: 'e1011-standby', ip: stub.host, port: stub.port, parentId: '',
  });
  nodeId = await findNode(page);
  expect(nodeId, 'the node was added').toBeTruthy();
}

const cardOf = (page) => page.locator('#smtp-card');
const selected = (scope, id) => scope.locator(`.ant-select:has(#${id}) .ant-select-selection-item`);

async function openCard(page) {
  await page.goto(ADMIN);
  const card = cardOf(page);
  await expect(card).toBeVisible();
  await expect(card.locator('#mail_host')).toBeVisible();
  return card;
}

async function pick(page, scope, id, text) {
  await scope.locator(`.ant-select:has(#${id}) .ant-select-selector`).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: text }).click();
  await expect(selected(scope, id)).toHaveText(text);
}

async function fillSmtp(card) {
  for (const id of TEXT_FIELDS) await card.locator(`#${id}`).fill(SMTP[id]);
  await card.locator('#mail_pass').fill(PASS);
}

/** 按「測試發送」並在確認視窗按提交 */
async function sendTest(page, card) {
  await card.locator('#smtp-test').click();
  const confirm = page.locator('.ant-modal-confirm:visible');
  await expect(confirm).toContainText(t('remoteStr.testSend'));
  await confirm.locator('.ant-btn-primary').click();
  await expect(confirm).toBeHidden();
}

async function openHaDialog(page) {
  await page.goto(REMOTE);
  await page.locator(`button[data-action="ha-enable"][data-row-id="${nodeId}"]`).click();
  const dialog = page.getByRole('dialog').filter({ has: page.locator('#ha-vip') });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openMonitor(page) {
  await page.goto(UPSTREAM);
  await page.locator('.spa-toolbar [data-action=monitor]').click();
  const dialog = page.getByRole('dialog').filter({ has: page.locator('#monitor-mail') });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 從別頁按連結過來：到了卡片、捲進畫面、焦點在卡片 */
async function expectArrivedAtCard(page) {
  await expect(page).toHaveURL(/\/adminPage\/admin#smtp-card$/);
  await expect(cardOf(page)).toBeFocused();
  await expect(cardOf(page)).toBeInViewport();
  await expect(cardOf(page).locator('#mail_host')).toBeVisible();
}

async function withLang(page, lang, body) {
  const setLang = (value) => post(page, '/adminPage/login/changeLang', { lang: value });
  const original = (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
  try {
    await setLang(lang);
    await loadMessages(page);
    await body();
  } finally {
    await setLang(original);
  }
}

/** 缺字時前端會直接顯示鍵名；英文畫面另外不可以有中文 */
async function expectTranslated(scope, lang, where) {
  const text = await scope.evaluate((root) => [
    root.textContent,
    ...[...root.querySelectorAll('[placeholder]')].map((el) => el.getAttribute('placeholder')),
    ...[...root.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label')),
  ].join('\n'));
  expect(text, `${lang} ${where}`).not.toMatch(/\b[a-z]\w*Str\.\w/);
  if (lang === 'en_US') expect(text, `${lang} ${where}`).not.toMatch(CJK);
}

/** 頁面沒有橫向捲軸，scope 在畫面內，裡面的元素也沒有超出 scope */
async function expectNoOverflow(page, scope, where) {
  await expect(scope).toBeVisible();
  const measure = () => scope.evaluate((root) => {
    const box = root.getBoundingClientRect();
    const outside = [...root.querySelectorAll('*')].filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && (rect.right > box.right + 1 || rect.left < box.left - 1);
    });
    return {
      page: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      scope: box.left < 0 || box.right > window.innerWidth,
      inside: outside.map((el) => `${el.tagName}#${el.id}.${el.getAttribute('class')}`),
    };
  });
  // 開關剛切換時，裡面的文字還在從左外側滑進來（被開關裁掉，看不到），等它停
  await expect.poll(measure, { message: where }).toEqual({ page: false, scope: false, inside: [] });
}

test.beforeEach(async ({ page }) => {
  savedRows = readRows();
  await login(page);
  await loadMessages(page);
});

test.afterEach(async ({ page }) => {
  try {
    // 新增成功但查編號失敗時，節點還是要刪
    if (stub && !nodeId) nodeId = await findNode(page);
    if (nodeId) await post(page, `${REMOTE}/del`, { id: nodeId });
  } finally {
    nodeId = undefined;
    await stub?.close();
    stub = undefined;
    // beforeEach 沒讀到就沒有東西可還原
    if (savedRows) replaceRows(savedRows);
    savedRows = undefined;
  }
});

test.describe('smtp card', () => {
  test('saves everything and shows it again after a reload', async ({ page }) => {
    replaceRows([]);
    await post(page, `${UPSTREAM}/upstreamOver`, { mail: '', upstreamMonitor: 'false' });
    const card = await openCard(page);
    await expect(card.locator('#mail_pass-hint')).toHaveText(t('mailStr.passUnset'));
    await expect(card.locator('#smtp-hint')).toHaveText(t('mailStr.noRecipientHint'));

    await fillSmtp(card);
    await pick(page, card, 'mail_ssl', t('commonStr.close'));
    await card.locator('#mail_recipient').fill(MAIL);
    await card.locator('#mail_master').click();
    await card.locator('#smtp-save').click();
    await expect(card.locator('#smtp-alert')).toHaveText(t('mailStr.saved'));

    await page.reload();
    for (const id of TEXT_FIELDS) await expect(card.locator(`#${id}`)).toHaveValue(SMTP[id]);
    await expect(selected(card, 'mail_ssl')).toHaveText(t('commonStr.close'));
    await expect(card.locator('#mail_recipient')).toHaveValue(MAIL);
    await expect(card.locator('#mail_master')).toBeChecked();
    await expect(card.locator('#smtp-hint')).toHaveText(t('mailStr.willSend'));
    await expect(card.locator('#mail_pass')).toHaveValue('');
    await expect(card.locator('#mail_pass-hint')).toHaveText(t('mailStr.passSet'));
    expect(savedPassword() === PASS, 'the password typed on the card is the saved one').toBe(true);
    expect(await readUpstream(page)).toEqual({ mail: MAIL, upstreamMonitor: 'false' });
  });

  test('blank password keeps the saved one', async ({ page }) => {
    await saveSmtp(page);
    // 監控開關是開的：卡片的開關關著存檔也不可以把它關掉
    await post(page, `${UPSTREAM}/upstreamOver`, { mail: MAIL, upstreamMonitor: 'true' });
    await saveRecipients(page, MAIL, 'false');
    const before = savedPassword();
    expect(before !== '', 'a password is saved before the test').toBe(true);

    const card = await openCard(page);
    await expect(card.locator('#mail_pass')).toHaveValue('');
    await card.locator('#mail_port').fill('2626');
    await card.locator('#smtp-save').click();
    await expect(card.locator('#smtp-alert')).toContainText(t('mailStr.saved'));
    await expect(card.locator('#smtp-alert')).toContainText(t('mailStr.passKept'));

    expect(await post(page, `${ADMIN}/getMailSetting`)).toMatchObject({ mail_port: '2626', mail_passSet: true });
    expect(savedPassword() === before, 'the saved password is unchanged').toBe(true);
    expect((await readUpstream(page)).upstreamMonitor).toBe('true');
  });

  test('names the recipients and the switch when only they are not saved', async ({ page }) => {
    await saveSmtp(page);
    await saveRecipients(page, 'old@e1011.test', 'false');
    await page.route(`**${REMOTE}/nginxOver`, (route) => route.fulfill({ json: { success: false, msg: 'e1011' } }));
    const card = await openCard(page);
    await card.locator('#mail_port').fill('2727');
    await card.locator('#mail_recipient').fill(MAIL);
    await card.locator('#mail_master').click();
    await card.locator('#smtp-save').click();

    const alert = card.locator('#smtp-alert');
    await expect(alert).toContainText(t('mailStr.savePartial'));
    await expect(alert.locator('li')).toHaveText([t('mailStr.recipientsSwitchNotSaved')]);
    await expect(alert).toBeFocused();
    await expect(card.locator('#mail_recipient')).toHaveValue(MAIL);
    await expect(card.locator('#mail_master')).toBeChecked();
    expect((await post(page, `${ADMIN}/getMailSetting`)).mail_port).toBe('2727');
    expect(await readRecipients(page)).toEqual({ mail: 'old@e1011.test', nginxMonitor: 'false' });
  });

  test('test mail goes to the recipients in the field', async ({ page }) => {
    await saveSmtp(page);
    await saveRecipients(page, 'old@e1011.test', 'false');
    const sent = [];
    await page.route(`**${ADMIN}/testMail`, (route) => {
      sent.push(new URLSearchParams(route.request().postData()).get('mail'));
      return route.fulfill({ json: { success: true } });
    });
    const card = await openCard(page);
    await card.locator('#mail_recipient').fill(MAIL);
    await sendTest(page, card);
    await expect(card.locator('#smtp-alert')).toHaveText(t('remoteStr.sendSuccess'));
    expect(sent).toEqual([MAIL]);
    expect((await readRecipients(page)).mail).toBe('old@e1011.test');
  });

  test('test mail failure shows the reason', async ({ page }) => {
    test.setTimeout(120_000);
    // 本機立即拒絕連線的埠：不碰外網，也不會卡住
    await saveSmtp(page, { mail_host: '127.0.0.1', mail_port: '1' });
    await saveRecipients(page, MAIL, 'false');
    const card = await openCard(page);
    const response = page.waitForResponse(`**${ADMIN}/testMail`, { timeout: 60_000 });
    await sendTest(page, card);
    const body = await (await response).json();
    expect(body.success).toBe(false);
    const prefix = `${t('commonStr.error')}:`;
    expect(body.msg.startsWith(prefix), body.msg).toBe(true);
    const reason = body.msg.slice(prefix.length).trim();
    expect(reason).not.toBe('');
    await expect(card.locator('#smtp-alert')).toHaveText(t('mailStr.testFailed', reason));
    await expect(card.locator('#smtp-alert')).toBeFocused();
  });

  test('the switch needs recipients before anything is sent', async ({ page }) => {
    await saveSmtp(page);
    await saveRecipients(page, '', 'false');
    const requests = [];
    page.on('request', (request) => {
      if (/\/(updateMailSetting|nginxOver)$/.test(request.url())) requests.push(request.url());
    });
    const card = await openCard(page);
    await card.locator('#mail_master').click();
    await card.locator('#smtp-save').click();
    await expect(card.locator('#mail_recipient-help')).toHaveText(t('mailStr.needRecipient'));
    await expect(card.locator('#mail_recipient')).toBeFocused();
    expect(requests).toEqual([]);
    expect(await readRecipients(page)).toEqual({ mail: '', nginxMonitor: 'false' });
  });

  test('shows the switch and recipients saved before the upgrade', async ({ page }) => {
    // 舊畫面用同一個端點存
    await saveRecipients(page, MAIL, 'true');
    const card = await openCard(page);
    await expect(card.locator('#mail_master')).toBeChecked();
    await expect(card.locator('#mail_recipient')).toHaveValue(MAIL);
  });
});

test.describe('links to the card', () => {
  test('the failover dialog without recipients leads to the card', async ({ page }) => {
    await saveRecipients(page, '', 'false');
    await addNode(page);
    const dialog = await openHaDialog(page);
    await expect(dialog.locator('#ha-mail')).toContainText(t('remoteStr.haMail'));
    await expect(dialog.locator('#ha-goto')).toHaveText(t('mailStr.goToCard'));
    await dialog.locator('#ha-goto').click();
    await expectArrivedAtCard(page);
  });

  test('the failover dialog shows the recipients', async ({ page }) => {
    await saveRecipients(page, MAIL, 'false');
    await addNode(page);
    const dialog = await openHaDialog(page);
    await expect(dialog.locator('#ha-mail')).toHaveText(t('mailStr.recipientIs', MAIL));
    await expect(dialog).not.toContainText(t('remoteStr.haMail'));
    await expect(dialog.locator('#ha-goto')).toHaveCount(0);
  });

  test('the upstream monitor keeps the recipients and only saves its switch', async ({ page }) => {
    await post(page, `${UPSTREAM}/upstreamOver`, { mail: MAIL, upstreamMonitor: 'false' });
    await saveRecipients(page, MAIL, 'false');
    const dialog = await openMonitor(page);
    await expect(dialog.locator('#monitor-mail')).toHaveValue(MAIL);
    await expect(dialog.locator('#monitor-mail')).not.toBeEditable();
    // 舊視窗有「設置SMTP」按鈕；antd 會在兩個中文字的按鈕裡插空白
    const labels = await dialog.locator('.ant-modal-footer button').allTextContents();
    expect(labels.map((label) => label.replace(/\s/g, '')))
      .toEqual(['commonStr.close', 'remoteStr.testMail', 'commonStr.submit'].map((key) => t(key).replace(/\s/g, '')));
    await expect(dialog.getByRole('button', { name: /SMTP/i })).toHaveCount(0);
    await expect(dialog.locator('#up-goto')).toHaveCount(0);

    await pick(page, dialog, 'monitor-switch', t('commonStr.open'));
    await dialog.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(dialog).toBeHidden();
    expect(await readUpstream(page)).toEqual({ mail: MAIL, upstreamMonitor: 'true' });
    expect(await readRecipients(page)).toEqual({ mail: MAIL, nginxMonitor: 'false' });
  });

  test('the upstream monitor without recipients leads to the card', async ({ page }) => {
    await post(page, `${UPSTREAM}/upstreamOver`, { mail: '', upstreamMonitor: 'false' });
    const dialog = await openMonitor(page);
    await expect(dialog.locator('#up-hint')).toHaveText(t('mailStr.noRecipientHint'));
    await expect(dialog.locator('#up-goto')).toHaveText(t('mailStr.goToCard'));

    // 沒有收件人卻打開監控：後端擋下，視窗不關
    await pick(page, dialog, 'monitor-switch', t('commonStr.open'));
    await dialog.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(page.locator('.ant-message-error')).toHaveText(t('remoteStr.emailTips'));
    await expect(dialog).toBeVisible();
    expect(await readUpstream(page)).toEqual({ mail: '', upstreamMonitor: 'false' });

    await dialog.locator('#up-goto').click();
    await expectArrivedAtCard(page);
  });

  test('the remote page has no monitor button', async ({ page }) => {
    await page.goto(REMOTE);
    await expect(page.locator('.spa-toolbar [data-action=cmd]')).toBeVisible();
    await expect(page.locator('[role=switch][data-row-id=local]')).toBeEnabled();
    await expect(page.locator('[data-action=monitor]')).toHaveCount(0);
  });
});

test.describe('texts and narrow screens', () => {
  for (const [lang, title, link] of [
    ['zh', 'SMTP 设置', '前往 SMTP 设置'],
    ['zh_TW', 'SMTP 設定', '前往 SMTP 設定'],
    ['en_US', 'SMTP settings', 'Go to SMTP settings'],
  ]) {
    test(`no text is missing (${lang})`, async ({ page }) => {
      test.setTimeout(120_000);
      await addNode(page);
      await withLang(page, lang, async () => {
        replaceRows([]);
        let release;
        const held = new Promise((resolve) => { release = resolve; });
        await page.route(`**${ADMIN}/getMailSetting`, async (route) => {
          await held;
          await route.continue();
        }, { times: 1 });
        await page.goto(ADMIN);
        const card = cardOf(page);
        await expect(card.locator('#smtp-loading')).toHaveText(t('mailStr.loading'));
        await expectTranslated(card, lang, 'loading');
        release();
        await expect(card.locator('#mail_host')).toBeVisible();
        await expect(card.locator('#smtp-title')).toHaveText(title);
        await expectTranslated(card, lang, 'not set');

        await card.locator('#mail_master').click();
        await card.locator('#smtp-save').click();
        await expect(card.locator('#smtp-alert')).toHaveText(t('mailStr.noFill'));
        await expect(card.locator('#mail_recipient-help')).toHaveText(t('mailStr.needRecipient'));
        await expectTranslated(card, lang, 'incomplete');

        await page.route(`**${REMOTE}/nginxOver`, (route) => route.fulfill({ json: { success: false, msg: 'e1011' } }), { times: 1 });
        await fillSmtp(card);
        await card.locator('#mail_recipient').fill(MAIL);
        await card.locator('#smtp-save').click();
        await expect(card.locator('#smtp-alert li')).toHaveText([t('mailStr.recipientsSwitchNotSaved')]);
        await expectTranslated(card, lang, 'partly saved');

        await card.locator('#smtp-save').click();
        await expect(card.locator('#smtp-alert')).toContainText(t('mailStr.passKept'));
        await expectTranslated(card, lang, 'saved');

        await card.locator('#mail_master').click();
        await expect(card.locator('#smtp-hint')).toHaveText(t('mailStr.switchOffHint'));
        await expectTranslated(card, lang, 'switch off');

        for (const [mail, state] of [[MAIL, 'with recipients'], ['', 'without recipients']]) {
          await saveRecipients(page, mail, 'false');
          const ha = await openHaDialog(page);
          await expect(ha.locator('#ha-mail')).toBeVisible();
          await expectTranslated(ha.locator('.ha-fields'), lang, `failover ${state}`);
          if (!mail) await expect(ha.locator('#ha-goto')).toHaveText(link);
          const monitor = await openMonitor(page);
          await expectTranslated(monitor, lang, `upstream monitor ${state}`);
          if (!mail) await expect(monitor.locator('#up-goto')).toHaveText(link);
        }

        await page.route(`**${ADMIN}/getMailSetting`, (route) => route.fulfill({ status: 500 }));
        await page.goto(ADMIN);
        await expect(card.locator('#smtp-error')).toContainText(t('mailStr.loadFailed'));
        await expect(card.locator('#smtp-retry')).toBeVisible();
        await expectTranslated(card, lang, 'not loaded');
      });
    });
  }

  for (const lang of ['zh', 'zh_TW', 'en_US']) {
    test(`nothing overflows at 360px (${lang})`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 360, height: 800 });
      await addNode(page);
      await withLang(page, lang, async () => {
        replaceRows([]);
        const card = await openCard(page);
        await card.locator('#mail_master').click();
        await card.locator('#smtp-save').click();
        await expect(card.locator('#mail_recipient-help')).toBeVisible();
        await expectNoOverflow(page, card, 'card with errors');

        await fillSmtp(card);
        await card.locator('#mail_recipient').fill(MAIL);
        await card.locator('#smtp-save').click();
        await expect(card.locator('#smtp-alert')).toHaveText(t('mailStr.saved'));
        await expectNoOverflow(page, card, 'saved card');

        for (const [mail, state] of [[MAIL, 'with recipients'], ['', 'without recipients']]) {
          await saveRecipients(page, mail, 'false');
          const ha = await openHaDialog(page);
          await expect(ha.locator('#ha-mail')).toBeVisible();
          await expectNoOverflow(page, ha, `failover ${state}`);
          const monitor = await openMonitor(page);
          await expectNoOverflow(page, monitor, `upstream monitor ${state}`);
        }
      });
    });
  }
});
