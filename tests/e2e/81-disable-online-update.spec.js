const fs = require('node:fs');
const path = require('node:path');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, JAR_PATH, TEST_CAPTCHA, login, csrfPost, loginAs, apiPost, createLimitedAdmin,
} = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

async function dictionary(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj;
}

async function setLang(page, lang) {
  const response = await csrfPost(page, '/adminPage/login/changeLang', { form: { lang } });
  expect((await response.json()).success).toBe(true);
}

async function expectDisabled(page, response) {
  const msg = (await dictionary(page)).messages['confStr.updateDisabled'];
  expect(msg).toBeTruthy();
  expect(await response.json()).toMatchObject({ success: false, msg });
  return msg;
}

test.describe('disabled online update API', () => {
  const name = 'e575-' + Date.now().toString(36);
  const pass = 'Limited1234';
  let page, id, lang, stub;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage({ baseURL: BASE_URL });
    await login(page);
    lang = (await dictionary(page)).lang;
    id = await createLimitedAdmin(page.request, { name, pass });
    stub = await startRemoteStub();
  });

  test.afterAll(async () => {
    try {
      if (lang) await setLang(page, lang);
      if (id) {
        const response = await csrfPost(page, '/adminPage/admin/del', { form: { id } });
        expect((await response.json()).success).toBe(true);
      }
    } finally {
      await stub?.close();
      await page?.close();
    }
  });

  test('api update endpoints are disabled for super and limited admins', async () => {
    const limited = await loginAs(name, pass);
    expect(limited).toBeTruthy();
    const jarFiles = () => fs.readdirSync(path.dirname(JAR_PATH)).sort();
    const before = jarFiles();
    try {
      for (const api of [page.request, limited]) {
        const post = api === limited ? apiPost.bind(null, limited) : csrfPost.bind(null, page);
        await expectDisabled(page, await post('/adminPage/main/autoUpdate', { form: { url: stub.base + '/x.jar' } }));
        await expectDisabled(page, await post('/adminPage/conf/update'));
        const response = await api.get('/adminPage/server', { maxRedirects: 0 });
        expect(response.status()).toBe(200);
        expect(response.url()).not.toContain('/login');
      }
      expect(stub.calls).toHaveLength(0);
      expect(jarFiles()).toEqual(before);
    } finally {
      await limited.dispose();
    }
  });

  test('api credit key update is disabled', async () => {
    const b64 = value => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');
    await page.request.get('/adminPage/login/getRemoteCode');
    const credit = await page.request.post('/adminPage/login/getCredit', {
      form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA) },
    });
    const { creditKey } = (await credit.json()).obj;
    expect(creditKey).toBeTruthy();
    const api = await request.newContext({ baseURL: BASE_URL });
    try {
      await expectDisabled(page, await api.post('/adminPage/conf/update', { form: { creditKey } }));
      expect(stub.calls).toHaveLength(0);
    } finally {
      await api.dispose();
    }
  });

  test('english disabled message has no CJK', async () => {
    await setLang(page, 'en_US');
    const msg = await expectDisabled(page, await csrfPost(page, '/adminPage/main/autoUpdate'));
    expect(msg).not.toMatch(/[\u3400-\u9fff]/);
  });
});
