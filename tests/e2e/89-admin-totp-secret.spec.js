// E-613 / E-563: admin TOTP secrets stay out of lists, details, URLs and test artifacts.
const fs = require('fs');
const crypto = require('crypto');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, login, loginAs, createLimitedAdmin,
  apiPost, apiCsrfHeaders, csrfPost, pageRecords,
} = require('./helpers');
const { fixturePass } = require('./test-env');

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

function totpNow(base32Key, step = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...base32Key.toUpperCase().replace(/=+$/, '')]
    .map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + step));
  const hash = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hash[hash.length - 1] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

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

  async function ok(res) {
    const body = await res.json();
    expect(body.success).toBe(true);
    return body.obj;
  }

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
    await ok(await apiPost(root, url + '/changePassOver', { form: { id: A.id, pass: '', auth: 'true' } }));
    K = await secretOf(A.id);

    await createAccount(C);
    await ok(await apiPost(root, url + '/changePassOver', { form: { id: C.id, pass: '', auth: 'true' } }));
    KC = await secretOf(C.id);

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
    const legacyRow = (page, name) => page.locator('.layui-body .layui-table tbody tr').filter({
      has: page.locator('td:nth-child(2)').getByText(name, { exact: true }),
    });
    const qrLayer = (page) => page.locator('.layui-layer').filter({ has: page.locator('#qrDiv') });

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

    async function openLegacy(page) {
      await page.goto(url + '?legacy=1');
      await expect(legacyRow(page, A.name)).toBeVisible();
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
      await expect(selected('admin-pass-auth')).toHaveText(messages['commonStr.yes']);
      await expect(modal(page).locator('#admin-pass')).toHaveValue('');
      await modal(page).press('Escape');
      await expect(modal(page)).toHaveCount(0);
    });

    test('legacy page prints no key and fetches the QR by id', async ({ page }) => {
      test.setTimeout(150_000);
      const html = await (await root.get(url + '?legacy=1')).text();
      expect(html.includes(K)).toBe(false);

      const requests = [];
      page.on('request', (req) => requests.push(req));
      await page.setViewportSize({ width: 1366, height: 650 });
      await openLegacy(page);
      const rowA = legacyRow(page, A.name);
      const rowB = legacyRow(page, B.name);
      expect((await rowA.innerText()).includes(messages['adminStr.totpKeyHidden'])).toBe(true);
      const qrButton = rowA.locator('button[onclick^="qr("]');
      const testButton = rowA.locator('button[onclick^="test("]');
      expect(await qrButton.getAttribute('onclick')).toBe(`qr('${A.id}')`);
      expect(await testButton.getAttribute('onclick')).toBe(`test('${A.id}')`);
      expect((await rowB.innerText()).includes(messages['adminStr.totpKeyHidden'])).toBe(false);
      await expect(rowB.locator('button[onclick^="qr("], button[onclick^="test("]')).toHaveCount(0);

      await qrButton.click();
      await expect(qrLayer(page)).toBeVisible();
      await expect.poll(() => page.locator('#qrImg').getAttribute('src').then((s) => (s || '').startsWith('data:image/png;base64,'))).toBe(true);
      expect(await page.locator('#qrKey').evaluate((el, k) => el.textContent === k, K)).toBe(true);
      // E-620: the key line must fit inside the layer, and the layer must stay centred in a short window
      await expect(page.locator('#qrImg')).toHaveJSProperty('naturalWidth', 300);
      const fit = await qrLayer(page).evaluate(async (layer) => {
        await Promise.all(layer.getAnimations().map((animation) => animation.finished));
        const content = layer.querySelector('.layui-layer-content');
        const keyBottom = layer.querySelector('#qrKey').getBoundingClientRect().bottom;
        return {
          keyInLayer: keyBottom <= content.getBoundingClientRect().bottom,
          keyInWindow: keyBottom <= window.innerHeight,
          noOverflow: content.scrollHeight <= content.clientHeight,
        };
      });
      expect(fit).toEqual({ keyInLayer: true, keyInWindow: true, noOverflow: true });
      await qrLayer(page).locator('.layui-layer-close').click();
      await expect(qrLayer(page)).toHaveCount(0);
      expect(await page.locator('#qrImg').getAttribute('src')).toBe('');
      expect(await page.locator('#qrKey').textContent()).toBe('');

      await testButton.click();
      await page.locator('#codeInput').fill(await validCode(K));
      await page.locator('#codeDiv button[onclick="testOver()"]').click();
      await expect(page.locator('.layui-layer-msg')).toContainText(messages['adminStr.testSuccess']);

      const origin = new URL(page.url()).origin;
      for (const path of ['/totpSecret', '/testAuth']) {
        const sent = requests.filter((req) => new URL(req.url()).pathname === url + path);
        expect(sent.length).toBe(1);
        const req = sent[0];
        expect(req.method()).toBe('POST');
        expect(new URL(req.url()).origin).toBe(origin);
        const csrf = (await req.allHeaders())['x-csrf-token'];
        expect(Boolean(csrf)).toBe(true);
        const params = new URLSearchParams(req.postData() || '');
        expect(params.getAll('id')).toEqual([A.id]);
        if (path === '/totpSecret') {
          const keys = [...new Set(params.keys())].sort();
          expect(['id', '_csrf,id'].includes(keys.join(','))).toBe(true);
          if (params.has('_csrf')) expect(params.get('_csrf') === csrf).toBe(true);
        } else {
          expect(/^\d{6}$/.test(params.get('code'))).toBe(true);
          expect(params.has('key')).toBe(false);
        }
      }
      for (const req of requests) {
        const target = req.url();
        expect(target.includes(K) || target.includes('secret=')).toBe(false);
      }
    });

    test('legacy page keeps only the latest QR response', async ({ page }) => {
      const routes = [];
      const isSecret = (req) => new URL(req.url()).pathname === url + '/totpSecret';
      const forId = (id) => (req) => isSecret(req) && new URLSearchParams(req.postData() || '').get('id') === id;
      await page.route('**/adminPage/admin/totpSecret', (route) => { routes.push(route); });
      await openLegacy(page);

      const sentA = page.waitForRequest(forId(A.id), { timeout: 5000 });
      await legacyRow(page, A.name).locator('button[onclick^="qr("]').click();
      await sentA;
      const sentC = page.waitForRequest(forId(C.id), { timeout: 5000 });
      await legacyRow(page, C.name).locator('button[onclick^="qr("]').click();
      await sentC;
      await expect.poll(() => routes.length).toBe(2);

      await routes[1].continue();
      await expect.poll(() => page.locator('#qrKey').evaluate((el) => el.textContent.length > 0)).toBe(true);
      const answeredA = page.waitForResponse((res) => forId(A.id)(res.request()));
      await routes[0].continue();
      await answeredA;
      await page.waitForTimeout(500);

      await expect(qrLayer(page)).toHaveCount(1);
      expect(await page.locator('#qrKey').evaluate((el, k) => el.textContent === k, KC)).toBe(true);
      await qrLayer(page).locator('.layui-layer-close').click();
      await expect.poll(async () => (await page.locator('#qrImg').getAttribute('src')) === ''
        && (await page.locator('#qrKey').textContent()) === '').toBe(true);
    });

    test('legacy password dialog clears the password field', async ({ page }) => {
      const tricky = 'e563 <b>x</b>';
      await page.route('**/adminPage/admin/detail*', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.obj.admin.name = tricky;
        await route.fulfill({ response, json });
      });
      await openLegacy(page);
      await page.evaluate(() => window.$('#pass').val('x'));
      await legacyRow(page, A.name).locator('button[onclick^="changePass("]').click();
      await expect(page.locator('#passDiv')).toBeVisible();
      expect(await page.locator('#pass').inputValue()).toBe('');
      expect(await page.locator('#auth').inputValue()).toBe('true');
      expect(await page.locator('#adminName').textContent()).toBe(tricky);
      await expect(page.locator('#adminName b')).toHaveCount(0);
    });
  });

  test('enabled account still logs in and rebinding rotates the key', async () => {
    test.setTimeout(150_000);
    const first = await loginAs(A.name, A.pass, await validCode(K));
    expect(first).not.toBeNull();
    await first.dispose();

    await ok(await apiPost(root, url + '/changePassOver', { form: { id: A.id, pass: '', auth: 'false' } }));
    await ok(await apiPost(root, url + '/changePassOver', { form: { id: A.id, pass: '', auth: 'true' } }));
    const K2 = await secretOf(A.id);
    expect(K2 === K).toBe(false);

    const stale = await loginAs(A.name, A.pass, await validCode(K, nearby(K2)));
    expect(stale).toBeNull();
    const fresh = await loginAs(A.name, A.pass, await validCode(K2));
    expect(fresh).not.toBeNull();
    await fresh.dispose();
  });
});
