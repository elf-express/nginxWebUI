/**
 * E-561（D-U8）：SMTP 密碼不再回傳明文，getMailSetting 只回 mail_passSet；
 * 舊頁（upstream?legacy=1、remote）密碼欄留空送出時後端保留原密碼。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, apiPost, loginAs, createLimitedAdmin, login } = require('./helpers');
const { fixturePass } = require('./test-env');

const SECRET = 'e561-secret';
const LIMITED = { name: 'e561-limited', pass: fixturePass('e561-limited-pass') };
const BASE = { mail_host: 'smtp.e561.local', mail_port: '2525', mail_from: 'e561@example.com', mail_user: 'e561-user', mail_ssl: 'false', mail_interval: '7' };

let root;
let original;
let messages;

async function getSetting(api) {
  const body = await (await api.post('/adminPage/admin/getMailSetting', { headers: await csrf(api) })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}
async function csrf(api) {
  // 與 helpers.apiPost 相同：token 沒有時先讀一次後台首頁
  const find = async () => (await api.storageState()).cookies.find((c) => c.name === 'NWUI_CSRF');
  if (!(await find())) await api.get('/adminPage/monitor');
  return { 'X-CSRF-Token': (await find()).value };
}
async function saveSetting(api, form) {
  const body = await (await apiPost(api, '/adminPage/admin/updateMailSetting', { form })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
}

test.beforeAll(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  original = await getSetting(root);
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterAll(async () => {
  // 盡力還原：六欄還原原值；密碼若原本已設定只能保留本檔設的值（API 不回明文），原本未設定也無法清空
  await saveSetting(root, {
    mail_host: original.mail_host ?? '', mail_port: original.mail_port ?? '', mail_from: original.mail_from ?? '',
    mail_user: original.mail_user ?? '', mail_ssl: original.mail_ssl ?? 'true', mail_interval: original.mail_interval ?? '',
    mail_pass: '',
  });
  await root.dispose();
});

test.beforeEach(async () => {
  await saveSetting(root, { ...BASE, mail_pass: SECRET });
});

test('getMailSetting no longer returns password', async () => {
  const res = await root.post('/adminPage/admin/getMailSetting', { headers: await csrf(root) });
  const text = await res.text();
  expect(text).not.toContain(SECRET);
  const body = JSON.parse(text);
  expect(body.obj).not.toHaveProperty('mail_pass');
  expect(body.obj.mail_passSet).toBe(true);
  expect(body.obj.mail_host).toBe(BASE.mail_host);
});

async function keepsPasswordWhenBlank(page, path, monitorKey) {
  await login(page);
  await page.goto(path);
  await page.getByRole('button', { name: messages[monitorKey], exact: true }).click();
  await page.getByRole('button', { name: messages['remoteStr.setSmtp'], exact: true }).click();
  await expect(page.locator('#mail_host')).toHaveValue(BASE.mail_host);
  await expect(page.locator('#mail_pass')).toHaveValue('');
  await page.locator('#mail_port').fill('2626');
  await page.locator('#mailSelectDiv').getByRole('button').first().click();
  await expect(page.locator('#mailSelectDiv')).toBeHidden();

  const after = await getSetting(root);
  expect(after.mail_passSet).toBe(true);
  expect(after.mail_port).toBe('2626');
}

test('legacy upstream smtp dialog keeps password when blank', async ({ page }) => {
  await keepsPasswordWhenBlank(page, '/adminPage/upstream?legacy=1', 'upstreamStr.upstreamMonitor');
});

test('remote legacy page smtp dialog keeps password when blank', async ({ page }) => {
  await keepsPasswordWhenBlank(page, '/adminPage/remote?legacy=1', 'remoteStr.nginxMonitor');
});

test('restricted admin still cannot read mail setting', async () => {
  const id = await createLimitedAdmin(root, LIMITED);
  try {
    const limited = await loginAs(LIMITED.name, LIMITED.pass);
    expect(limited).not.toBeNull();
    const text = await (await apiPost(limited, '/adminPage/admin/getMailSetting', { form: {} })).text();
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text).status).toBe('401');
    await limited.dispose();
  } finally {
    await apiPost(root, '/adminPage/admin/del', { form: { id } });
  }
});

test('remote vue page smtp dialog keeps password when blank', async ({ page }) => {
  await login(page);
  await page.goto('/adminPage/remote');
  const monitor = page.locator('[data-action=monitor]');
  await expect(monitor).toBeVisible();
  await monitor.click();
  await page.getByRole('button', { name: messages['remoteStr.setSmtp'], exact: true }).click();
  const smtp = page.locator('.ant-modal-content:has(#mail_pass)');
  await expect(smtp.locator('#mail_pass')).toHaveValue('');
  await smtp.locator('#mail_port').fill('2626');
  await smtp.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(smtp).toBeHidden();
  expect(await getSetting(root)).toMatchObject({ mail_passSet: true, mail_port: '2626' });
});
