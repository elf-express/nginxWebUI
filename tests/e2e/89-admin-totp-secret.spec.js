// E-613 / E-563: admin TOTP secrets stay out of lists, details, URLs and test artifacts.
const fs = require('fs');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, loginAs, createLimitedAdmin,
  adminIdByName, apiPost, apiCsrfHeaders, csrfPost, pageRecords,
} = require('./helpers');
const { fixturePass } = require('./test-env');
const { totpNow, waitForWindowAfter } = require('./fixtures/e768-totp');
const { enableTotp } = require('./fixtures/e1007-totp');

// E-613: keep failure screenshots, but mask the TOTP key and QR code (Eddie, 2026-12-17)
const SECRET_MASKS = ['.totp-qr', '.totp-secret', '#qrImg', '#qrKey', '[data-e613-mask]'];
test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  try {
    // let dialog open animations finish so the recorded boxes match the screenshot
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) if (/[A-Z2-7]{32}/.test(n.nodeValue) && n.parentElement) n.parentElement.setAttribute('data-e613-mask', '');
    });
    const mask = SECRET_MASKS.map((s) => page.locator(s));
    const boxes = [];
    for (const sel of SECRET_MASKS) for (const el of await page.locator(sel).all()) { const b = await el.boundingBox(); if (b) boxes.push({ sel, ...b }); }
    const png = testInfo.outputPath('e613-masked-failure.png');
    const json = testInfo.outputPath('e613-mask-boxes.json');
    await page.screenshot({ path: png, mask, maskColor: '#FF00FF', scale: 'css', animations: 'disabled' });
    fs.writeFileSync(json, JSON.stringify(boxes));
    await testInfo.attach('e613-masked-failure', { path: png, contentType: 'image/png' });
    await testInfo.attach('e613-mask-boxes', { path: json, contentType: 'application/json' });
  } catch (e) {
    await testInfo.attach('e613-masked-failure-error', { body: String(e && e.name), contentType: 'text/plain' });
  }
});

const url = '/adminPage/admin';
const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');
const APP_URL = 'https://apps.apple.com/cn/app/google-authenticator/id388497605';
const WRONG = ['111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888'];

const nearby = (key) => [-3, -2, -1, 0, 1, 2, 3].map((step) => totpNow(key, step));

/** 取當期有效碼；碼是 000000 或落在 avoid 內就等下一個時間窗，最多等 2 次 */
async function validCode(key, avoid = []) {
  for (let i = 0; i <= 2; i++) {
    const code = totpNow(key);
    if (code !== '000000' && !avoid.includes(code)) return code;
    if (i < 2) await new Promise((r) => setTimeout(r, 30000 - (Date.now() % 30000) + 200));
  }
  throw new Error('no usable TOTP code within two time steps');
}

const wrongCode = (key) => WRONG.find((code) => !nearby(key).includes(code));

async function ok(res) {
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.success).toBe(true);
  return body.obj;
}

test.describe('admin TOTP secret', () => {
  test.describe.configure({ mode: 'serial' });

  const previousNoCopyPrompt = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  test.beforeAll(() => { process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1'; });

  const A = { name: 'e563-totp-a', pass: fixturePass('e563-a-pass-1') };
  const B = { name: 'e563-totp-b', pass: fixturePass('e563-b-pass-1') };
  const C = { name: 'e563-totp-c', pass: fixturePass('e563-c-pass-1') };
  const GROUP = 'e563-group';
  const createdAdmins = [];
  const createdGroups = [];
  const contexts = [];
  let root;
  let groupId;
  let rootCreditKey;
  let K;
  let KC;
  let autoKey;
  let token;
  let messages;
  // E-768: a code is accepted once per time window, so the next login of A needs a later window
  let lastWindowOfA;

  async function secretOf(id) {
    return (await ok(await apiPost(root, url + '/totpSecret', { form: { id } }))).key;
  }

  async function createAccount(account) {
    account.id = await createLimitedAdmin(root, account);
    createdAdmins.push(account.id);
    return account.id;
  }

  test.beforeAll(async () => {
    test.setTimeout(150_000);
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    contexts.push(root);

    await createAccount(A);
    await ok(await apiPost(root, url + '/addOver', { form: { id: A.id, name: A.name, type: '1', api: 'true' } }));
    K = await enableTotp(root, A.id);

    await createAccount(C);
    KC = await enableTotp(root, C.id);

    await ok(await apiPost(root, '/adminPage/remote/addGroupOver', { form: { name: GROUP, parentId: '' } }));
    const rows = (await (await root.get('/adminPage/remote/allTable')).json()).data;
    groupId = rows.find((row) => row.type === 1 && row.descr === GROUP)?.id;
    expect(Boolean(groupId)).toBe(true);
    createdGroups.push(groupId);
    await createAccount(B);
    await ok(await apiPost(root, url + '/addOver', { form: { id: B.id, name: B.name, api: 'false', type: '1', parentId: groupId } }));

    const anon = await request.newContext({ baseURL: BASE_URL });
    contexts.push(anon);
    await anon.get('/adminPage/login/getRemoteCode');
    rootCreditKey = (await ok(await anon.post('/adminPage/login/getCredit', {
      form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), auth: '' },
    }))).creditKey;

    const aSession = await request.newContext({ baseURL: BASE_URL });
    contexts.push(aSession);
    await aSession.get('/adminPage/login/getCode');
    autoKey = (await ok(await aSession.post('/adminPage/login/login', {
      form: { name: b64(A.name), pass: b64(A.pass), code: b64(TEST_CAPTCHA), authCode: b64(await validCode(K)), remember: '1' },
    }))).autoKey;
    lastWindowOfA = Math.floor(Date.now() / 30000);
    token = (await ok(await aSession.post('/token/getToken', { form: { name: A.name, pass: A.pass } }))).token;
    expect(Boolean(autoKey)).toBe(true);
    expect(Boolean(token)).toBe(true);
  });

  test.afterAll(async () => {
    try {
      if (root) {
        if (createdAdmins.length) await apiPost(root, url + '/del', { form: { id: createdAdmins.join(',') } });
        for (const id of [...createdGroups].reverse()) await apiPost(root, '/adminPage/remote/delGroup', { form: { id } });
      }
    } finally {
      for (const ctx of contexts) await ctx.dispose().catch(() => {});
      if (previousNoCopyPrompt === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
      else process.env.PLAYWRIGHT_NO_COPY_PROMPT = previousNoCopyPrompt;
    }
  });

  test('pageData and detail hide the key, token and autoKey', async () => {
    const res = await root.get(url + '/pageData', { params: { curr: 1, limit: 1000 } });
    const text = await res.text();
    expect(text.includes(K)).toBe(false);
    const records = JSON.parse(text).obj.records;
    const rowA = records.find((row) => row.id === A.id);
    const rowB = records.find((row) => row.id === B.id);
    expect(rowA.keySet).toBe(true);
    expect(rowB.keySet).toBe(false);
    expect('key' in rowA).toBe(false);
    expect('key' in rowB).toBe(false);

    for (const [account, groupIds] of [[A, []], [B, [groupId]]]) {
      const detailText = await (await root.get(url + '/detail', { params: { id: account.id } })).text();
      expect(detailText.includes(K)).toBe(false);
      expect(detailText.includes(autoKey)).toBe(false);
      expect(detailText.includes(token)).toBe(false);
      const { obj } = JSON.parse(detailText);
      expect(Object.keys(obj.admin).sort()).toEqual(['api', 'auth', 'id', 'name', 'type']);
      expect(obj.groupIds).toEqual(groupIds);
    }
  });

  test('totpSecret returns the key only to a local super admin', async () => {
    const i18n = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
    const target = url + '/totpSecret';

    const okRes = await apiPost(root, target, { form: { id: A.id } });
    const okBody = await okRes.json();
    expect(okBody.success).toBe(true);
    expect(Object.keys(okBody.obj).sort()).toEqual(['key', 'qr']);
    expect(okBody.obj.key === K).toBe(true);
    expect(okRes.headers()['cache-control'].includes('no-store')).toBe(true);

    const noKey = await apiPost(root, target, { form: { id: B.id } });
    const noKeyBody = await noKey.json();
    expect(noKeyBody.success).toBe(false);
    expect(noKeyBody.msg).toBe(i18n['adminStr.totpNotEnabled']);
    expect(noKey.headers()['cache-control'].includes('no-store')).toBe(true);

    expect((await root.get(target, { params: { id: A.id } })).status()).toBe(405);
    expect((await root.post(target, { form: { id: A.id } })).status()).toBe(403);

    const put = await root.put(target, { headers: await apiCsrfHeaders(root), form: { id: A.id } });
    const putText = await put.text();
    let putSuccess = false;
    try { putSuccess = JSON.parse(putText).success === true; } catch { putSuccess = false; }
    expect(put.ok() && putSuccess).toBe(false);
    expect(putText.includes(K)).toBe(false);

    const bSession = await loginAs(B.name, B.pass);
    expect(bSession).not.toBeNull();
    contexts.push(bSession);
    const limited = await (await apiPost(bSession, target, { form: { id: A.id } })).json();
    expect(limited.status).toBe('401');
    expect('obj' in limited && limited.obj != null).toBe(false);

    const anon = await request.newContext({ baseURL: BASE_URL });
    contexts.push(anon);
    const credit = await (await anon.post(target, { form: { id: A.id, creditKey: rootCreditKey } })).json();
    expect(credit.status).toBe('401');

    const exempt = await (await root.post(target, { form: { id: A.id, creditKey: rootCreditKey } })).json();
    expect(exempt.success).toBe(true);
  });

  test('qr refuses otpauth content but still renders app links', async () => {
    const refused = await root.get(url + '/qr?url=' + encodeURIComponent('otpauth://totp/x?secret=ABC'));
    expect(refused.status()).toBe(400);
    expect((await refused.body()).length).toBe(0);
    const app = await root.get(url + '/qr?url=' + encodeURIComponent(APP_URL));
    expect(app.status()).toBe(200);
    expect([...(await app.body()).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  test('testAuth checks the stored key of the given account', async () => {
    test.setTimeout(150_000);
    const check = async (form) => (await ok(await apiPost(root, url + '/testAuth', { form })));
    expect(await check({ id: A.id, code: await validCode(K) })).toBe(true);
    const foreign = await validCode(KC, nearby(K));
    expect(await check({ id: C.id, code: foreign })).toBe(true);
    expect(await check({ id: A.id, key: KC, code: foreign })).toBe(false);
    expect(await check({ id: A.id, code: 'abcdef' })).toBe(false);
    expect(await check({ id: B.id, code: '123456' })).toBe(false);
  });

  test.describe('browser', () => {
    const panel = (page) => page.locator('#account-panel');
    const accountRow = (page, name) => panel(page).getByRole('row').filter({
      has: page.getByRole('cell', { name, exact: true }),
    });
    const modal = (page) => page.getByRole('dialog');

    function button(scope, key) {
      const label = messages[key];
      const name = /^\p{Script=Han}{2}$/u.test(label) ? new RegExp(label.split('').join('\\s*')) : label;
      return scope.getByRole('button', { name, exact: true });
    }

    async function openVue(page) {
      await page.goto(url);
      await expect(page.locator('#app h1')).toHaveText(messages['menuStr.admin']);
      await expect(accountRow(page, A.name)).toBeVisible();
    }

    test.beforeEach(async ({ page }) => {
      await login(page);
      messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
    });

    test('Vue list hides the key until the QR dialog is opened', async ({ page }) => {
      const requests = [];
      page.on('request', (req) => requests.push(req));
      const secretRequests = () => requests.filter((req) => new URL(req.url()).pathname === url + '/totpSecret');
      await openVue(page);
      expect(await page.evaluate((k) => document.body.textContent.includes(k), K)).toBe(false);
      const rowA = accountRow(page, A.name);
      const rowB = accountRow(page, B.name);
      expect((await rowA.innerText()).includes(messages['adminStr.totpKeyHidden'])).toBe(true);
      expect((await rowB.innerText()).includes(messages['adminStr.totpKeyHidden'])).toBe(false);
      await expect(button(rowB, 'adminStr.qr')).toHaveCount(0);
      await expect(button(rowB, 'commonStr.test')).toHaveCount(0);

      expect(secretRequests().length).toBe(0);
      await button(rowA, 'adminStr.qr').click();
      const image = modal(page).locator('img.totp-qr');
      await expect(image).toHaveJSProperty('naturalWidth', 300);
      expect(secretRequests().length).toBe(1);
      expect(new URLSearchParams(secretRequests()[0].postData() || '').get('id')).toBe(A.id);
      const src = await image.getAttribute('src');
      expect(src.startsWith('data:image/png;base64,')).toBe(true);
      expect((await modal(page).textContent()).includes(K)).toBe(true);

      const handle = await image.elementHandle();
      await modal(page).press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect.poll(() => handle.evaluate((el) => el.isConnected)).toBe(false);
      expect(await page.evaluate((k) => document.body.innerText.includes(k), K)).toBe(false);
      expect(await page.evaluate((k) => document.body.textContent.includes(k), K)).toBe(false);
      expect(await page.evaluate((s) => [...document.querySelectorAll('img')].some((img) => img.getAttribute('src') === s), src)).toBe(false);
      for (const req of requests) {
        const target = req.url();
        expect(target.includes(K) || target.includes('secret=') || target.includes('otpauth')).toBe(false);
      }
    });

    test('Vue test dialog sends the account id', async ({ page }) => {
      test.setTimeout(150_000);
      const posts = [];
      page.on('request', (req) => { if (new URL(req.url()).pathname === url + '/testAuth') posts.push(req.postData() || ''); });
      await openVue(page);
      await button(accountRow(page, A.name), 'commonStr.test').click();
      const dialog = modal(page);
      await dialog.getByLabel(messages['loginStr.authCode'], { exact: true }).fill(await validCode(K));
      await button(dialog, 'commonStr.submit').click();
      await expect(page.locator('.ant-message-success')).toHaveText(messages['adminStr.testSuccess']);
      expect(posts.length).toBe(1);
      const sent = new URLSearchParams(posts[0]);
      expect(sent.get('id')).toBe(A.id);
      expect(sent.has('key')).toBe(false);
      await dialog.getByLabel(messages['loginStr.authCode'], { exact: true }).fill(wrongCode(K));
      await button(dialog, 'commonStr.submit').click();
      await expect(page.locator('.ant-message-warning')).toHaveText(messages['adminStr.testFail']);
    });

    test('Vue edit and password dialogs still load their fields', async ({ page }) => {
      await openVue(page);
      const selected = (id) => modal(page).locator(`.ant-form-item:has(#${id}) .ant-select-selection-item`);

      await button(accountRow(page, A.name), 'commonStr.edit').click();
      await expect(modal(page).locator('#admin-account-name')).toHaveValue(A.name);
      await expect(selected('admin-account-api')).toHaveText(messages['commonStr.yes']);
      await expect(selected('admin-account-type')).toHaveText(messages['adminStr.limitUser']);
      await modal(page).press('Escape');
      await expect(modal(page)).toHaveCount(0);

      await button(accountRow(page, B.name), 'commonStr.edit').click();
      await expect(modal(page).getByText(GROUP, { exact: true })).toBeVisible();
      await modal(page).press('Escape');
      await expect(modal(page)).toHaveCount(0);

      await button(accountRow(page, A.name), 'commonStr.editPass').click();
      await expect(modal(page).locator('#admin-pass-name')).toHaveValue(A.name);
      await expect(modal(page).getByText(messages['adminStr.twoStep'], { exact: true })).toHaveCount(0);
      await expect(modal(page).getByRole('combobox')).toHaveCount(0);
      for (const key of ['adminStr.passNew', 'loginStr.repeatPass']) {
        await expect(modal(page).getByLabel(messages[key], { exact: true })).toHaveValue('');
      }
      await modal(page).press('Escape');
      await expect(modal(page)).toHaveCount(0);
    });

    test('Vue QR dialog ignores a late response', async ({ page }) => {
      const routes = [];
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const showsKey = (key) => modal(page).locator('.totp-secret').evaluate((el, k) => el.textContent.includes(k), key);
      await page.route('**/adminPage/admin/totpSecret', (route) => { routes.push(route); });
      await openVue(page);

      await button(accountRow(page, A.name), 'adminStr.qr').click();
      await expect.poll(() => routes.length).toBe(1);
      await modal(page).press('Escape');
      await expect(modal(page)).toHaveCount(0);
      await button(accountRow(page, C.name), 'adminStr.qr').click();
      await expect.poll(() => routes.length).toBe(2);

      await routes[1].continue();
      await expect(modal(page).locator('.totp-secret')).toBeVisible();
      expect(await showsKey(KC)).toBe(true);
      const answeredA = page.waitForResponse((res) => res.request() === routes[0].request());
      await routes[0].continue();
      await answeredA;
      await page.waitForTimeout(500);

      await expect(modal(page)).toHaveCount(1);
      expect(await showsKey(KC)).toBe(true);
      await expect(page.locator('.ant-message-error')).toHaveCount(0);
      expect(pageErrors.length).toBe(0);
    });

  });

  test('enabled account still logs in and rebinding rotates the key', async () => {
    test.setTimeout(240_000);
    await waitForWindowAfter(lastWindowOfA);
    const first = await loginAs(A.name, A.pass, await validCode(K));
    lastWindowOfA = Math.floor(Date.now() / 30000);
    expect(first).not.toBeNull();
    await first.dispose();

    await ok(await apiPost(root, url + '/totpDisable', { form: { id: A.id } }));
    const K2 = await enableTotp(root, A.id);
    expect((await secretOf(A.id)) === K2).toBe(true);
    expect(K2 === K).toBe(false);

    const stale = await loginAs(A.name, A.pass, await validCode(K, nearby(K2)));
    expect(stale).toBeNull();
    await waitForWindowAfter(lastWindowOfA);
    const fresh = await loginAs(A.name, A.pass, await validCode(K2));
    lastWindowOfA = Math.floor(Date.now() / 30000);
    expect(fresh).not.toBeNull();
    await fresh.dispose();
  });
});

// E-1007：驗過碼才開啟、關閉自己的要驗碼、改密碼不動兩步驗證。每支自己準備帳號，互不影響
test.describe('two-step verification endpoints', () => {
  const SECRET = /[A-Z2-7]{32}/;
  const previousNoCopyPrompt = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  const names = [];
  const contexts = [];
  let root;
  let i18n;

  test.beforeAll(async () => {
    process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
    root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    i18n = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
  });

  test.beforeEach(() => { test.setTimeout(150_000); });

  test.afterEach(async () => {
    for (const ctx of contexts.splice(0)) await ctx.dispose();
    for (const name of names.splice(0)) {
      const id = await adminIdByName(root, name);
      if (id) await ok(await apiPost(root, url + '/del', { form: { id } }));
    }
  });

  test.afterAll(async () => {
    await root?.dispose();
    if (previousNoCopyPrompt === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
    else process.env.PLAYWRIGHT_NO_COPY_PROMPT = previousNoCopyPrompt;
  });

  /** 業務失敗：HTTP 200、不快取、訊息與 status 照介面表 */
  async function expectRefused(res, key, status = '500') {
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']?.includes('no-store')).toBe(true);
    const text = await res.text();
    expect(SECRET.test(text), 'secret in response').toBe(false);
    const body = JSON.parse(text);
    expect(body.success).toBe(false);
    expect(body.status).toBe(status);
    expect(body.msg).toBe(i18n[key]);
  }

  const act = (api, action, form) => apiPost(api, `${url}/${action}`, { form });
  const setup = async (id) => ok(await act(root, 'totpSetup', { id }));
  const secretOf = async (id) => (await ok(await act(root, 'totpSecret', { id }))).key;
  const authOf = async (id) => (await pageRecords(root, url, 1000)).find((row) => row.id === id).auth;

  function newAccount(label) {
    const account = { name: `e1007-${label}-${Date.now()}`, pass: fixturePass(`e1007-${label}`) };
    names.push(account.name);
    return account;
  }

  async function createAccount(label, { superAdmin = false } = {}) {
    const account = newAccount(label);
    account.id = await createLimitedAdmin(root, account);
    if (superAdmin) await ok(await act(root, 'addOver', { id: account.id, name: account.name, api: 'false', type: '0' }));
    return account;
  }

  async function session(name, pass, authCode) {
    const api = await loginAs(name, pass, authCode);
    expect(api !== null, 'signed in').toBe(true);
    contexts.push(api);
    return api;
  }

  async function expectLoginRefused(name, pass, authCode) {
    const api = await loginAs(name, pass, authCode);
    if (api) contexts.push(api);
    expect(api === null, 'login refused').toBe(true);
  }

  async function anonymous() {
    const api = await request.newContext({ baseURL: BASE_URL });
    contexts.push(api);
    return api;
  }

  test('totp endpoints separate csrf, exemption and permission', async () => {
    const enabled = await createAccount('enabled');
    const pending = await createAccount('pending');
    const limited = await session(pending.name, pending.pass);
    const anon = await anonymous();
    await anon.get('/adminPage/login/getRemoteCode');
    const { creditKey } = await ok(await anon.post('/adminPage/login/getCredit', {
      form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), auth: '' },
    }));
    const key = await enableTotp(root, enabled.id);
    expect(SECRET.test(key)).toBe(true);
    const batch = await setup(pending.id);
    const rows = async () => JSON.stringify(await pageRecords(root, url, 1000));
    const before = await rows();

    // 送的都是放行就會成功的內容，攔截失效時資料或批次一定會變
    const endpoints = [
      ['totpSetup', () => ({ id: pending.id }), 'commonStr.requestFailed'],
      ['totpEnable', () => ({ id: pending.id, setupId: batch.setupId, code: totpNow(batch.key) }), 'commonStr.requestFailed'],
      ['totpDisable', () => ({ id: enabled.id }), 'adminStr.totpNotEnabled'],
    ];
    for (const [action, form, missingKey] of endpoints) {
      await test.step(action, async () => {
        const target = `${url}/${action}`;
        const read = async (res) => {
          const text = await res.text();
          expect(SECRET.test(text), 'secret in response').toBe(false);
          return JSON.parse(text);
        };
        for (const headers of [{}, { 'X-CSRF-Token': 'e1007-wrong-token' }]) {
          const res = await root.post(target, { headers, form: form() });
          expect(res.status()).toBe(403);
          await read(res);
        }
        await expectRefused(await root.post(target, { form: { ...form(), id: 'e1007-no-such-id', creditKey } }), missingKey);
        const credit = await read(await anon.post(target, { form: { ...form(), creditKey }, maxRedirects: 0 }));
        expect(credit.status).toBe('401');
        const get = await root.get(target, { params: form() });
        expect(get.status()).toBe(405);
        await read(get);
        expect((await read(await apiPost(limited, target, { form: form() }))).status).toBe('401');
      });
    }

    expect((await rows()) === before, 'account list unchanged').toBe(true);
    expect((await secretOf(enabled.id)) === key, 'key unchanged').toBe(true);
    // 原本的批次還能用，代表上面沒有請求開過新批次
    await ok(await act(root, 'totpEnable', { id: pending.id, setupId: batch.setupId, code: totpNow(batch.key) }));
  });

  test('setup enables only with the code of the same batch', async () => {
    const account = await createAccount('setup');
    const older = await setup(account.id);
    const newer = await setup(account.id);
    expect(older.key === newer.key).toBe(false);
    const enable = (setupId, code) => act(root, 'totpEnable', { id: account.id, setupId, code });

    await expectRefused(await enable(older.setupId, totpNow(older.key)), 'adminStr.totpLoadFailed', '410');
    await expectRefused(await enable(older.setupId, totpNow(newer.key)), 'adminStr.totpLoadFailed', '410');
    await expectRefused(await enable(newer.setupId, wrongCode(newer.key)), 'loginStr.backError6');
    await expectRefused(await enable(newer.setupId, await validCode(older.key, nearby(newer.key))), 'loginStr.backError6');
    expect(await authOf(account.id)).toBe(false);

    const enabled = await enable(newer.setupId, totpNow(newer.key));
    expect(SECRET.test(await enabled.text()), 'secret in response').toBe(false);
    await ok(enabled);
    expect(await authOf(account.id)).toBe(true);
    expect((await secretOf(account.id)) === newer.key).toBe(true);
    await expectLoginRefused(account.name, account.pass);
    await session(account.name, account.pass, totpNow(newer.key));
  });

  test('own account needs a code to turn it off', async () => {
    const account = await createAccount('self-off', { superAdmin: true });
    const key = await enableTotp(root, account.id);
    const own = await session(account.name, account.pass, totpNow(key));

    await expectRefused(await act(own, 'totpDisable', { id: account.id }), 'loginStr.backError6');
    await expectRefused(await act(own, 'totpDisable', { id: account.id, code: wrongCode(key) }), 'loginStr.backError6');
    expect(await authOf(account.id)).toBe(true);
    await ok(await act(own, 'totpDisable', { id: account.id, code: totpNow(key) }));
    expect(await authOf(account.id)).toBe(false);
    await session(account.name, account.pass);

    await enableTotp(root, account.id);
    expect(await authOf(account.id)).toBe(true);
    await ok(await act(root, 'totpDisable', { id: account.id }));
    expect(await authOf(account.id)).toBe(false);
  });

  test('self marks only the signed-in account', async () => {
    const other = await createAccount('self', { superAdmin: true });
    const own = await session(other.name, other.pass);
    const list = async (api) => (await api.get(url + '/pageData', { params: { curr: 1, limit: 1000 } })).text();

    for (const [api, name] of [[root, TEST_ADMIN], [own, other.name]]) {
      const rows = JSON.parse(await list(api)).obj.records;
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual(['api', 'auth', 'id', 'keySet', 'name', 'self', 'type']);
      }
      expect(rows.filter((row) => row.self !== false).map((row) => [row.name, row.self])).toEqual([[name, true]]);
    }

    const key = await enableTotp(root, other.id);
    for (const api of [root, own]) expect((await list(api)).includes(key)).toBe(false);
  });

  test('new account signs in with the password set at creation', async () => {
    const withPass = newAccount('with-pass');
    const withoutPass = newAccount('without-pass');
    const fields = ({ name }) => ({ name, api: 'false', type: '1' });
    await ok(await act(root, 'addOver', { ...fields(withPass), pass: withPass.pass }));
    await session(withPass.name, withPass.pass);

    await ok(await act(root, 'addOver', fields(withoutPass)));
    await expectLoginRefused(withoutPass.name, withoutPass.pass);
    await expectLoginRefused(withoutPass.name, '');

    const id = await adminIdByName(root, withPass.name);
    const replaced = fixturePass('e1007-edit-pass');
    await ok(await act(root, 'addOver', { ...fields(withPass), id, pass: replaced }));
    await expectLoginRefused(withPass.name, replaced);
    await session(withPass.name, withPass.pass);
  });

  test('changing the password keeps two-step verification', async () => {
    const account = await createAccount('pass');
    const change = async (label, auth) => {
      const pass = fixturePass(`e1007-${label}`);
      await ok(await act(root, 'changePassOver', { id: account.id, pass, auth }));
      return pass;
    };

    // 帶 auth 也不會改變兩步驗證，兩個方向都要看
    const first = await change('pass-1', 'true');
    expect(await authOf(account.id)).toBe(false);
    await session(account.name, first);

    const key = await enableTotp(root, account.id);
    const second = await change('pass-2', 'false');
    expect(await authOf(account.id)).toBe(true);
    expect((await secretOf(account.id)) === key).toBe(true);
    await expectLoginRefused(account.name, first, totpNow(key));
    await expectLoginRefused(account.name, second);
    await session(account.name, second, totpNow(key));
  });
});
