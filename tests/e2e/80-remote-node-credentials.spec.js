const { test, expect } = require('@playwright/test');
const { login, csrfPost, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const remote = '/adminPage/remote';

async function post(page, action, form) {
  const response = await csrfPost(page, remote + '/' + action, { form });
  expect(response.status()).toBe(200);
  const result = await response.json();
  expect(result.success).toBe(true);
  return result.obj;
}

test('api node calls carry credit key in body', async ({ page }) => {
  await login(page);
  const stub = await startRemoteStub();
  let id;
  try {
    await post(page, 'addOver', {
      protocol: 'http', ip: stub.host, port: stub.port, descr: 'e566-post',
      name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA,
    });
    stub.calls.length = 0;
    const { data } = await (await page.request.get(remote + '/allTable')).json();
    const row = data.find(node => node.ip === stub.host && node.port === stub.port);
    id = row.id;
    expect(row.status).toBe(1);
    expect(await post(page, 'content', { id })).toBe('worker_processes 1;');
    await post(page, 'cmdOver', { remoteId: id, cmd: 'check' });
    await post(page, 'asyc', { fromId: 'local', remoteId: id, asycData: 'basic' });

    expect(stub.calls.map(call => call.path)).toEqual([
      remote + '/version', remote + '/readContent', '/adminPage/conf/checkBase',
      remote + '/version', remote + '/setAsycPack',
    ]);
    for (const call of stub.calls) {
      expect(call.method).toBe('POST');
      expect(call.url).toBe(call.path);
      expect(call.form.creditKey).toBe('e547-stub');
    }
  } finally {
    try {
      if (id) await post(page, 'del', { id });
    } finally {
      await stub.close();
    }
  }
});

async function readRemoteCode(request, codeId) {
  const params = codeId ? { codeId } : {};
  const response = await request.get('/adminPage/login/getRemoteCode', { params });
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('image/');
}

async function verifyRemoteCode(request, action, codeId) {
  const b64 = value => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
  const form = { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA) };
  if (codeId) form.codeId = codeId;
  if (action === 'getAuth') form.remote = '1';
  const response = await request.post('/adminPage/login/' + action, { form });
  return response.json();
}

test('api remote code by codeId', async ({ request }) => {
  const a = 'a'.repeat(32);
  const b = 'b'.repeat(32);
  await readRemoteCode(request, a);
  await readRemoteCode(request, b);
  expect((await verifyRemoteCode(request, 'getCredit', a)).obj.creditKey).toBeTruthy();
  expect((await verifyRemoteCode(request, 'getCredit', b)).obj.creditKey).toBeTruthy();

  await readRemoteCode(request, a);
  await readRemoteCode(request);
  expect((await verifyRemoteCode(request, 'getAuth', a)).success).toBe(true);
  expect((await verifyRemoteCode(request, 'getCredit', a)).success).toBe(true);
  const unknown = await verifyRemoteCode(request, 'getCredit', 'c'.repeat(32));
  expect(unknown.success).toBe(false);
  expect(unknown.msg).toMatch(/验证码不正确|驗證碼不正確|The captcha is incorrect/);
  expect((await verifyRemoteCode(request, 'getCredit')).success).toBe(true);
});

test('api remote code legacy flow', async ({ request }) => {
  for (const id of [undefined, 'xyz']) {
    await readRemoteCode(request, id);
    expect((await verifyRemoteCode(request, 'getAuth', id)).success).toBe(true);
    expect((await verifyRemoteCode(request, 'getCredit', id)).obj.creditKey).toBeTruthy();
    expect((await verifyRemoteCode(request, 'getCredit', id)).success).toBe(false);
  }
});

const captchaPath = '/adminPage/login/getRemoteCode';

async function withCaptchaNode(page, run) {
  await login(page);
  const stub = await startRemoteStub();
  const form = {
    protocol: 'http', ip: stub.host, port: String(stub.port), descr: 'e595-' + stub.port,
    name: TEST_ADMIN, pass: TEST_PASS, code: TEST_CAPTCHA,
  };
  try {
    await run(stub, form);
  } finally {
    try {
      const { data } = await (await page.request.get(remote + '/allTable')).json();
      const node = data.find(row => row.ip === stub.host && row.port === stub.port);
      if (node) await post(page, 'del', { id: node.id });
    } finally {
      await stub.close();
    }
  }
}

function latestCodeId(stub) {
  const { url } = stub.calls.filter(call => call.path === captchaPath).at(-1);
  const query = url.slice(captchaPath.length);
  expect(query).toMatch(/^\?codeId=[0-9a-f]{32}$/);
  return query.split('=')[1];
}

function expectForwardedId(stub, id) {
  const calls = stub.calls.filter(call => call.path.startsWith('/adminPage/login/') && call.path !== captchaPath);
  expect(calls.map(call => [call.path, call.form.codeId])).toEqual([
    ['/adminPage/login/getAuth', id],
    ['/adminPage/login/getCredit', id],
  ]);
}

test('api src forwards codeId', async ({ page }) => {
  await withCaptchaNode(page, async (stub, form) => {
    async function refresh() {
      const url = stub.base + captchaPath + '?t=123';
      const response = await page.request.get(remote + '/src', { params: { url } });
      expect(response.status()).toBe(200);
      return latestCodeId(stub);
    }
    const first = await refresh();
    const second = await refresh();
    expect(second).not.toBe(first);
    await post(page, 'getAuth', form);
    await post(page, 'addOver', form);
    expectForwardedId(stub, second);
  });
});

test('vue add node still works end to end', async ({ page }) => {
  await withCaptchaNode(page, async (stub, form) => {
    await page.goto(remote);
    await page.locator('[data-action=add-remote]').click();
    for (const field of ['descr', 'ip', 'port', 'name', 'pass']) {
      await page.locator('#remote-' + field).fill(form[field]);
    }
    const submit = dialog => page.locator('.ant-modal-content:has([data-dialog="' + dialog + '"]) .ant-modal-footer .ant-btn-primary');
    const image = page.waitForResponse('**/adminPage/remote/src?*');
    await submit('remote-form').click();
    expect((await image).status()).toBe(200);
    const id = latestCodeId(stub);
    await page.locator('#remote-code').fill(TEST_CAPTCHA);
    const modal = page.locator('.ant-modal:has([data-dialog="remote-captcha"])');
    await expect(modal).toBeVisible();
    await expect(modal).not.toHaveClass(/ant-zoom-(?:enter|appear)/);
    await expect.poll(() => modal.evaluate(async el => {
      const frame = async () => {
        await new Promise(requestAnimationFrame);
        if (el.getAnimations({ subtree: true }).some(a => a.playState !== 'finished')) return null;
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      };
      const first = await frame();
      const second = await frame();
      return !!first && !!second && first.every((value, index) => value === second[index]);
    })).toBe(true);
    await submit('remote-captcha').click();
    await expect(page.locator('#app')).toContainText(stub.host + ':' + stub.port);
    expectForwardedId(stub, id);
  });
});

test('api remote detail never returns stored pass', async ({ page }) => {
  await withCaptchaNode(page, async (stub, form) => {
    const pass = fixturePass('secret');
    await post(page, 'addOver', { ...form, pass });
    const table = await (await page.request.get(remote + '/allTable')).json();
    const node = table.data.find(row => row.ip === stub.host && row.port === stub.port);
    expect(node).toBeDefined();
    expect(JSON.stringify(table)).not.toContain(pass);

    const detail = await (await page.request.get(remote + '/detail', { params: { id: node.id } })).json();
    expect(detail.success).toBe(true);
    expect(detail.obj.id).toBe(node.id);
    expect(JSON.stringify(detail)).not.toContain(pass);
  });
});

async function openHttpWarning(page) {
  await page.goto(remote);
  await page.locator('[data-action=add-remote]').click();
  const warning = page.locator('[data-role=http-warn]');
  await expect(warning).toBeVisible();
  return warning;
}

test('http warning follows protocol', async ({ page }) => {
  await login(page);
  const warning = await openHttpWarning(page);
  await page.locator('.ant-select-selector:has(#remote-protocol)').click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^https$/ }).click();
  await expect(warning).toHaveCount(0);
});

const englishWarning = 'HTTP is not encrypted: the account, password and credential are sent in a recoverable form. Use HTTPS if possible.';

async function checkWarnings(page, translations) {
  await login(page);
  const original = (await (await page.request.get('/adminPage/i18n')).json()).obj.lang;
  async function setLang(lang) {
    const response = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
    expect((await response.json()).success).toBe(true);
  }
  try {
    for (const [lang, expected] of Object.entries(translations)) {
      await setLang(lang);
      const warning = await openHttpWarning(page);
      await expect(warning).toHaveText(expected);
      if (lang === 'en_US') await expect(warning).not.toHaveText(/[\u3400-\u9fff]/);
    }
  } finally {
    await setLang(original);
  }
}

test('english http warning', async ({ page }) => {
  await checkWarnings(page, { en_US: englishWarning });
});

test('http warning in three locales', async ({ page }) => {
  await checkWarnings(page, {
    zh: 'http 连接不加密，账号、密码与凭证会以可还原的形式传送，建议改用 https',
    zh_TW: 'http 連線不加密，帳號、密碼與憑證會以可還原的形式傳送，建議改用 https',
    en_US: englishWarning,
  });
});
