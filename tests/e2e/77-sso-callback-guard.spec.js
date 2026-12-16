const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { BASE_URL, TEST_DATA_DIR, login, csrfPost } = require('./helpers');

const sso = '/adminPage/sso';
let page;
let original;
let messages;

async function pageData() {
  return (await (await page.request.get(sso + '/pageData')).json()).obj;
}

async function save(form) {
  expect((await (await csrfPost(page, sso + '/save', { form })).json()).success).toBe(true);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ baseURL: BASE_URL });
  await login(page);
  const { clientSecretSet, ...fields } = await pageData();
  // pageData omits the stored callback URL; the form always displays the current origin.
  const db = new DatabaseSync(path.join(TEST_DATA_DIR, 'sqlite.db'), { readOnly: true });
  try {
    const row = db.prepare('SELECT value FROM setting WHERE key = ?').get('sso_callbackUrl');
    original = { ...fields, callbackUrl: row?.value ?? '', clientSecret: '' };
  } finally {
    db.close();
  }
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterAll(async () => {
  try {
    if (original) await save(original);
  } finally {
    await page?.close();
  }
});

test('saving blocked token url shows urlInvalid', async () => {
  const before = await pageData();
  await page.goto(sso);
  await page.locator('#app #tokenUrl').fill('http://0.0.0.0/t');
  await page.locator('#app button[type=submit], #app button.ant-btn-primary').first().click();
  const expected = messages['ssoStr.urlInvalid'].replace('{0}', messages['ssoStr.tokenAddr']);
  await expect(page.locator('.ant-message-error')).toHaveText(expected);
  expect((await pageData()).tokenUrl).toBe(before.tokenUrl);
});

test('incomplete settings reject callback', async ({ request }) => {
  await save({ codeUrl: BASE_URL + '/auth', clientID: 'incomplete', tokenUrl: '',
    userinfoUrl: '', jsonpath: '', clientSecret: '', callbackUrl: '' });
  const response = await request.get(sso + '/code?code=x&state=y');
  expect(await response.json()).toMatchObject({ success: false, msg: messages['ssoStr.notConfigured'] });
});
