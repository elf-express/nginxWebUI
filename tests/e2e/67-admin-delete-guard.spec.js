const { test, expect } = require('@playwright/test');
const {
  TEST_ADMIN, TEST_PASS, login, loginAs, apiPost, createLimitedAdmin, adminIdByName,
} = require('./helpers');
const { fixturePass } = require('./test-env');

const url = '/adminPage/admin';
let root;
let messages;
let cleanupIds;

test.beforeEach(async () => {
  cleanupIds = [];
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterEach(async () => {
  try {
    if (cleanupIds.length) expect((await remove(cleanupIds.join(','))).success).toBe(true);
  } finally {
    await root?.dispose();
  }
});

async function remove(id) {
  return (await apiPost(root, url + '/del', { form: { id } })).json();
}

async function limited(name) {
  const account = { name, pass: fixturePass('e559-limited-pass') };
  const id = await createLimitedAdmin(root, account);
  cleanupIds.push(id);
  return { ...account, id };
}

async function checkRootLogin() {
  const session = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(session).not.toBeNull();
  await session.dispose();
}

test('pageData lists accounts without secrets', async () => {
  const result = await (await root.get(url + '/pageData')).json();
  expect(result.success).toBe(true);
  expect(result.obj.count).toBeGreaterThanOrEqual(1);
  expect(result.obj.records).toContainEqual(expect.objectContaining({ name: TEST_ADMIN, type: 0 }));
  for (const row of result.obj.records) {
    for (const key of ['pass', 'token', 'tokenTimeout', 'autoKey']) {
      expect(row).not.toHaveProperty(key);
    }
  }
});

test('super admin cannot delete self via API', async () => {
  const id = await adminIdByName(root, TEST_ADMIN);
  expect(id).toBeTruthy();
  expect(await remove(id)).toMatchObject({ success: false, msg: messages['adminStr.cannotDelSelf'] });
  await checkRootLogin();
});

test('batch with self is rejected as a whole', async () => {
  const id = await adminIdByName(root, TEST_ADMIN);
  const other = await limited('e559-batch');
  const result = await remove(other.id + ',, ' + id + ' ,' + other.id);
  expect(result).toMatchObject({ success: false, msg: messages['adminStr.cannotDelSelf'] });
  expect(await adminIdByName(root, TEST_ADMIN)).toBe(id);
  expect(await adminIdByName(root, other.name)).toBe(other.id);
});

async function detail(id) {
  const result = await (await root.get(url + '/detail?id=' + id)).json();
  expect(result.success).toBe(true);
  return result.obj.admin;
}

async function saveAdmin(form) {
  expect((await (await apiPost(root, url + '/addOver', { form })).json()).success).toBe(true);
}

// 測試實例只有預設超管。保留原 session，在 finally 先還原測試帳號再清理臨時超管。
async function withTemporarySupers(names, check) {
  const id = await adminIdByName(root, TEST_ADMIN);
  const { name, api, type } = await detail(id);
  expect(type).toBe(0);
  for (const tempName of names) {
    await saveAdmin({ name: tempName, api: false, type: 0 });
    const tempId = await adminIdByName(root, tempName);
    expect(tempId).toBeTruthy();
    cleanupIds.push(tempId);
  }
  try {
    await saveAdmin({ id, name, api, type: 1 });
    expect((await detail(id)).type).toBe(1);
    await check(cleanupIds);
  } finally {
    await saveAdmin({ id, name, api, type });
    expect((await remove(cleanupIds.join(','))).success).toBe(true);
    cleanupIds = [];
    expect(await detail(id)).toMatchObject({ type: 0, api });
    await checkRootLogin();
  }
}

test('cannot delete the last super admin', async () => {
  await withTemporarySupers(['e559-last'], async ([id]) => {
    expect(await remove(id)).toMatchObject({ success: false, msg: messages['adminStr.cannotDelLastSuper'] });
    expect(await adminIdByName(root, 'e559-last')).toBe(id);
  });
});

test('concurrent deletions leave one super admin', async () => {
  await withTemporarySupers(['e559-first', 'e559-second'], async (ids) => {
    const results = await Promise.all(ids.map(remove));
    expect(results.filter(result => result.success)).toHaveLength(1);
    expect(results).toContainEqual(expect.objectContaining({
      success: false, msg: messages['adminStr.cannotDelLastSuper'],
    }));
    expect((await detail(ids[results.findIndex(result => !result.success)])).type).toBe(0);
  });
});

test('deleting another limited account still works', async () => {
  const other = await limited('e559-delete');
  expect((await remove(' ' + other.id + ' ,,missing')).success).toBe(true);
  expect(await adminIdByName(root, other.name)).toBeNull();
  cleanupIds = [];
});

test('legacy page shows the same block', async ({ page }) => {
  const id = await adminIdByName(root, TEST_ADMIN);
  const other = await limited('e559-legacy');
  await login(page);
  await page.goto(url + '?legacy=1&limit=1000');
  for (const value of [id, other.id]) {
    const input = 'input[name="ids"][value="' + value + '"]';
    await page.locator(input + ' + .layui-form-checkbox').click();
    await expect(page.locator(input)).toBeChecked();
  }
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: messages['commonStr.delAll'] }).click();
  await expect(page.locator('.layui-layer-msg')).toContainText(messages['adminStr.cannotDelSelf']);
  await page.reload();
  for (const value of [id, other.id]) {
    await expect(page.locator('input[name="ids"][value="' + value + '"]')).toHaveCount(1);
  }
});

test('restricted admin gets 401 on pageData', async () => {
  const other = await limited('e559-restricted');
  const api = await loginAs(other.name, other.pass);
  expect(api).not.toBeNull();
  try {
    const result = await (await api.get(url + '/pageData')).json();
    expect(result).toMatchObject({ success: false, status: '401' });
    expect(result.obj ?? null).toBeNull();
  } finally {
    await api.dispose();
  }
});
