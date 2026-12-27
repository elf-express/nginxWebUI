/**
 * E-725／E-811：憑證分頁的編輯表單遇到空 pem／key 的憑證（B2），以及伺服器表單遇到沒有憑證路徑的伺服器（B6）。
 * 不依賴其他 spec 的資料；網域與檔案前綴 b2-、e811-；API 帳號密碼在執行時以 randomBytes 產生。
 * 每則結束時還原改過的欄位，再刪自己建的憑證、server、帳號與檔案。
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, login, csrfPost, apiPost, loginAs, adminIdByName,
} = require('./helpers');
const { copyPemPair } = require('./fixtures/e553-pem');

const EVIDENCE_DIR = path.join(TEST_DATA_DIR, 'e725-evidence');

// 手動檔不能放在系統暫存目錄（94:14）；每則自己寫檔，結束時整個目錄刪掉
const PEM_DIR = path.join(TEST_DATA_DIR, 'e811-pem');

/** 建一個 API 帳號（id 放進 adminIds 供清理），回傳帶 token header 的 context 與 token；寫法同 94:167-185 */
async function createApiAdmin(root, adminIds, { name, pass, type }) {
  const added = await (await apiPost(root, '/adminPage/admin/addOver', { form: { name, api: 'true', type } })).json();
  expect(added.success, JSON.stringify(added)).toBe(true);
  const id = await adminIdByName(root, name);
  expect(id).toBeTruthy();
  adminIds.push(id);
  const changed = await (await apiPost(root, '/adminPage/admin/changePassOver', { form: { id, pass, auth: 'false' } })).json();
  expect(changed.success).toBe(true);
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    const token = await (await anonymous.post('/token/getToken', { form: { name, pass } })).json();
    expect(token.success, JSON.stringify(token)).toBe(true);
    const api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: token.obj.token } });
    return { api, token: token.obj.token };
  } finally {
    await anonymous.dispose();
  }
}

/**
 * 直接改 SQLite 的欄位（含 id；API 產不出含標記的值）。rows 是一或多筆 { id, fields }。
 * 先讀原值再改，跑 run，finally 照相反順序全部改回；每筆改動與還原的列數都必須是 1，還原時一筆失敗也繼續還原其餘各筆。
 */
async function withRawFields(table, rows, run) {
  const withDb = (fn) => {
    const db = new DatabaseSync(TEST_DATA_DIR + '/sqlite.db');
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      return fn(db);
    } finally {
      db.close();
    }
  };
  const applied = [];
  try {
    for (const { id, fields } of rows) {
      const columns = Object.keys(fields);
      const original = withDb((db) => db.prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE id = ?`).get(id));
      expect(original, `${table} ${id} not found`).toBeTruthy();
      const before = Object.fromEntries(columns.map((c) => [c, original[c]]));
      const changes = withDb((db) => db
        .prepare(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
        .run(...columns.map((c) => fields[c]), id).changes);
      expect(changes, `update ${table} ${id}`).toBe(1);
      applied.push({ currentId: 'id' in fields ? fields.id : id, before });
    }
    await run();
  } finally {
    const errors = [];
    for (const { currentId, before } of applied.reverse()) {
      try {
        const columns = Object.keys(before);
        const changes = withDb((db) => db
          .prepare(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
          .run(...columns.map((c) => before[c]), currentId).changes);
        if (changes !== 1) errors.push(`restore ${table} ${currentId}: ${changes} rows`);
      } catch (e) {
        errors.push(`restore ${table} ${currentId}: ${e.message}`);
      }
    }
    if (errors.length) throw new Error(errors.join('\n'));
  }
}

/** obj 裡某個鍵的形式：absent（obj 沒有這個鍵）、null、blank（空字串）或 value，連同原值 */
function formOf(obj, k) {
  if (!Object.prototype.hasOwnProperty.call(obj, k)) return { form: 'absent' };
  const value = obj[k];
  if (value === null) return { form: 'null', value };
  if (value === '') return { form: 'blank', value };
  return { form: 'value', value };
}

/** 收集頁面的 pageerror；測試最後核對是空的 */
function collectPageErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/**
 * 一則測試的資源收尾。run(cleanup) 用 cleanup(label, fn) 登記收尾；不論 run 成功或失敗，都照相反順序逐項執行，
 * 單項失敗仍跑其餘各項。收尾結果寫成證據檔 <file>（file 為 null 時不寫檔，收尾失敗照樣丟錯）；
 * run 失敗時丟出原錯（附上收尾失敗），否則有收尾失敗才丟錯。
 */
async function withCleanup(file, run) {
  const tasks = [];
  let failure = null;
  try {
    await run((label, fn) => tasks.push({ label, fn }));
  } catch (e) {
    failure = e;
  }
  const results = [];
  for (const { label, fn } of tasks.reverse()) {
    try {
      await fn();
      results.push({ label, result: 'ok' });
    } catch (e) {
      results.push({ label, result: 'failed', error: String(e && e.message ? e.message : e).split('\n')[0] });
    }
  }
  if (file) {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(path.join(EVIDENCE_DIR, file), JSON.stringify(results, null, 2));
  }
  const failedCleanups = results.filter((r) => r.result !== 'ok').map((r) => `${r.label}: ${r.error}`);
  if (failure) {
    if (failedCleanups.length && failure instanceof Error) failure.message += `\ncleanup failed:\n${failedCleanups.join('\n')}`;
    throw failure;
  }
  if (failedCleanups.length) throw new Error(`cleanup failed:\n${failedCleanups.join('\n')}`);
}

/** 刪自己建的憑證，再核對每一筆的 cert/detail 都已沒有資料 */
async function deleteCerts(root, ids) {
  if (!ids.length) return;
  const result = await (await apiPost(root, '/adminPage/cert/del', { form: { id: ids.join(',') } })).json();
  expect(result.success, `cert/del ${JSON.stringify(result)}`).toBe(true);
  for (const id of ids) {
    const detail = await (await root.get('/adminPage/cert/detail', { params: { id } })).json();
    expect(detail.obj ?? null, `cert ${id} still exists`).toBeNull();
  }
}

/** 刪自己建的帳號，再核對帳號清單裡已沒有這個名稱 */
async function deleteAdmins(root, ids, name) {
  if (ids.length) {
    const result = await (await apiPost(root, '/adminPage/admin/del', { form: { id: ids.join(',') } })).json();
    expect(result.success, `admin/del ${JSON.stringify(result)}`).toBe(true);
  }
  expect(await adminIdByName(root, name), `admin ${name} still exists`).toBeNull();
}

/** 每則自己的超管 context（清理用）與登入的頁面；目錄刪除最先登記，所以最後才執行 */
async function setupRoot(cleanup, page) {
  const root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  cleanup('dispose root', () => root.dispose());
  cleanup('remove pem dir', () => fs.rmSync(PEM_DIR, { recursive: true, force: true }));
  await login(page);
  return root;
}

/** 後台 cert/addOver 建一筆 pem、key 都有的手動憑證（type=1，同 94:36-40），檔名是 <name>.pem、<name>.key；收尾時刪掉並核對已不存在 */
async function addManualCert(cleanup, root, page, name) {
  const domain = `${name}.example.com`;
  const files = copyPemPair(PEM_DIR, `${name}.pem`, `${name}.key`);
  const added = await (await csrfPost(page, '/adminPage/cert/addOver', { form: { type: '1', domain, ...files } })).json();
  expect(added.success, `${domain} ${JSON.stringify(added)}`).toBe(true);
  cleanup(`delete cert ${domain}`, () => deleteCerts(root, [added.obj.id]));
  return { id: added.obj.id, domain };
}

test.describe('cert edit with empty pem or key', () => {
  /** 五筆憑證，都是 type=0、dnsType=ali；丁經後台的 cert/addOver，其餘經 /api/cert/addOver */
  const B2 = {
    none: { label: '甲', domain: 'b2-none.example.com', form: {} },
    pem: { label: '乙', domain: 'b2-pem.example.com', form: { pem: '/h/a.pem' } },
    key: { label: '丙', domain: 'b2-key.example.com', form: { key: '/h/a.key' } },
    blank: { label: '丁', domain: 'b2-blank.example.com', form: { pem: '', key: '' }, viaAdmin: true },
    full: { label: '戊', domain: 'b2-full.example.com', form: { pem: '/h/a.pem', key: '/h/a.key' } },
  };

  /**
   * 每則自己的資源：API 帳號與五筆憑證。結束時（含失敗）由 withCleanup 刪憑證、刪帳號並核對都已不存在。
   * 回傳五筆的 { label, id, domain }。
   */
  async function seedB2(cleanup, root, page) {
    const account = {
      name: `e725-b2-${randomBytes(4).toString('hex')}`,
      pass: `E725-${randomBytes(12).toString('hex')}`,
      type: '0',
    };
    const adminIds = [];
    cleanup('delete api admin', () => deleteAdmins(root, adminIds, account.name));
    const { api: tokenApi } = await createApiAdmin(root, adminIds, account);
    cleanup('dispose token api', () => tokenApi.dispose());
    const certIds = [];
    cleanup('delete certs', () => deleteCerts(root, certIds));
    const certs = {};
    for (const [name, def] of Object.entries(B2)) {
      const form = { type: '0', dnsType: 'ali', domain: def.domain, ...def.form };
      const response = def.viaAdmin
        ? await csrfPost(page, '/adminPage/cert/addOver', { form })
        : await tokenApi.post('/api/cert/addOver', { form });
      const added = await response.json();
      expect(added.success, `${def.label} ${JSON.stringify(added)}`).toBe(true);
      certIds.push(added.obj.id);
      certs[name] = { label: def.label, id: added.obj.id, domain: def.domain };
    }
    return certs;
  }

  /** cert/detail 原始回應裡 pem、key 各自的形式，連同原值 */
  async function detailForm(page, id) {
    const body = await (await page.request.get('/adminPage/cert/detail', { params: { id } })).json();
    expect(body.obj, `cert/detail for ${id}`).toBeTruthy();
    return { pem: formOf(body.obj, 'pem'), key: formOf(body.obj, 'key') };
  }

  /**
   * 攔這一筆的 cert/detail，取真的回應後只把 forms 列的鍵改成指定形式，其餘原樣回給頁面。
   * handler 自己記下命中幾次、真的回應與實際回給頁面的形式、fulfill 成功幾次與錯誤；別筆的請求照常放行，只計數。
   * 回傳 { record, stop }，stop 解除攔截。
   */
  async function replayDetail(page, id, forms) {
    const pattern = '**/adminPage/cert/detail*';
    const record = { hits: 0, fulfilled: 0, passedThrough: 0, realForms: [], servedForms: [], errors: [] };
    const shape = (obj) => ({ pem: formOf(obj, 'pem').form, key: formOf(obj, 'key').form });
    const handler = async (route) => {
      if (new URL(route.request().url()).searchParams.get('id') !== id) {
        record.passedThrough += 1;
        await route.fallback();
        return;
      }
      record.hits += 1;
      try {
        const response = await route.fetch();
        const json = await response.json();
        if (!json || typeof json.obj !== 'object' || json.obj === null) throw new Error(`cert/detail obj missing: ${JSON.stringify(json)}`);
        record.realForms.push(shape(json.obj));
        for (const [k, form] of Object.entries(forms)) {
          if (form === 'absent') delete json.obj[k];
          else if (form === 'null') json.obj[k] = null;
          else if (form === 'blank') json.obj[k] = '';
        }
        const served = shape(json.obj);
        await route.fulfill({ response, json });
        record.fulfilled += 1;
        record.servedForms.push(served);
      } catch (e) {
        record.errors.push(String(e && e.message ? e.message : e));
        await route.abort().catch(() => {});
      }
    };
    await page.route(pattern, handler);
    return { record, stop: () => page.unroute(pattern, handler) };
  }

  /** 開憑證分頁，等列表讀完；回傳語系文字 */
  async function openCertTab(page) {
    await page.goto('/adminPage/protectionCert#cert');
    await expect(page.locator('#app .cert-tab [data-action="cert-add"]')).toBeVisible();
    return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  }

  /**
   * 按這一筆的編輯並等表單打開；給了 forms 就先攔 cert/detail，並核對重播剛好命中一次、實際回給頁面的形式正確。
   * 打開的必須是這一筆，而且沒有錯誤訊息。
   */
  async function openEdit(page, messages, cert, forms) {
    const replayed = forms && await replayDetail(page, cert.id, forms);
    try {
      await page.locator('#app .cert-tab tr.ant-table-row').filter({ hasText: cert.domain }).locator('[data-action="cert-edit"]').click();
      await expect(page.locator('#cert-domain')).toHaveValue(cert.domain);
      if (replayed) {
        await expect.poll(() => replayed.record).toMatchObject({ hits: 1, fulfilled: 1, errors: [] });
        expect(replayed.record.servedForms[0]).toMatchObject(forms);
      }
    } finally {
      await replayed?.stop();
    }
    await expect(page.locator('.ant-message-notice').filter({ hasText: messages['commonStr.errorInfo'] })).toHaveCount(0);
  }

  async function closeEdit(page) {
    await page.locator('[data-action="cert-close"]').click();
    await expect(page.locator('#cert-domain')).toHaveCount(0);
  }

  /** 表單上的 pem、key 檔名；只有手動憑證（type=1）會顯示 */
  async function expectNames(page, pem, key) {
    await expect(page.locator('.pem-path')).toHaveText(pem);
    await expect(page.locator('.key-path')).toHaveText(key);
  }

  /** 建五筆、讀實際回應，連同 cleanup、root 交給 run；收尾結果寫 <file> */
  async function withB2(file, page, run) {
    await withCleanup(file, async (cleanup) => {
      const root = await setupRoot(cleanup, page);
      const certs = await seedB2(cleanup, root, page);
      for (const [key, cert] of Object.entries(certs)) cert.key = key;
      const actual = {};
      for (const [key, cert] of Object.entries(certs)) actual[key] = await detailForm(page, cert.id);
      await run(certs, actual, { cleanup, root });
    });
  }

  test('cert detail forms are recorded for the five certs', async ({ page }) => {
    await withB2('b2-detail-forms-cleanup.json', page, async (certs, actual) => {
      const records = Object.entries(certs).map(([key, cert]) => ({ cert: cert.label, domain: cert.domain, id: cert.id, ...actual[key] }));
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      fs.writeFileSync(path.join(EVIDENCE_DIR, 'b2-detail-forms.json'), JSON.stringify(records, null, 2));
      const empty = ['absent', 'null'];
      expect(empty, '甲 pem').toContain(actual.none.pem.form);
      expect(empty, '甲 key').toContain(actual.none.key.form);
      expect(actual.pem.pem.value, '乙 pem').toBe('/h/a.pem');
      expect(empty, '乙 key').toContain(actual.pem.key.form);
      expect(empty, '丙 pem').toContain(actual.key.pem.form);
      expect(actual.key.key.value, '丙 key').toBe('/h/a.key');
      expect(actual.full.pem.value, '戊 pem').toBe('/h/a.pem');
      expect(actual.full.key.value, '戊 key').toBe('/h/a.key');
    });
  });

  test('cert edit opens with one side missing', async ({ page }) => {
    test.setTimeout(180000);
    const errors = collectPageErrors(page);
    await withB2('b2-edit-cleanup.json', page, async (certs, actual, { cleanup, root }) => {
      const manual = await addManualCert(cleanup, root, page, 'e811-half');
      const messages = await openCertTab(page);
      for (const [cert, forms] of [
        [certs.pem], [certs.pem, { key: 'absent' }], [certs.pem, { key: 'null' }],
        [certs.key], [certs.key, { pem: 'absent' }], [certs.key, { pem: 'null' }],
        [certs.blank], [certs.blank, { pem: 'blank', key: 'blank' }],
      ]) {
        await openEdit(page, messages, cert, forms);
        await closeEdit(page);
      }
      await openEdit(page, messages, manual, { key: 'null' });
      await expectNames(page, 'e811-half.pem', '');
    });
    expect(errors).toEqual([]);
  });

  test('cert form keeps no file name from the previous cert', async ({ page }) => {
    const errors = collectPageErrors(page);
    await withCleanup(null, async (cleanup) => {
      const root = await setupRoot(cleanup, page);
      const full = await addManualCert(cleanup, root, page, 'e811-full');
      const half = await addManualCert(cleanup, root, page, 'e811-half');
      const messages = await openCertTab(page);
      for (const [forms, pem, key] of [
        [{ key: 'null' }, 'e811-half.pem', ''],
        [{ pem: 'null' }, '', 'e811-half.key'],
      ]) {
        await openEdit(page, messages, full);
        await expectNames(page, 'e811-full.pem', 'e811-full.key');
        await closeEdit(page);
        // 不重新載入，直接編輯缺一邊的那筆
        await openEdit(page, messages, half, forms);
        await expectNames(page, pem, key);
        await closeEdit(page);
      }
    });
    expect(errors).toEqual([]);
  });
});

test.describe('server form without cert paths', () => {
  const dialog = (page) => page.locator('.ant-modal:visible').filter({ has: page.locator('[data-dialog="server-form"]') });

  /** server 清單裡名稱完全相同的那幾筆 */
  async function serversNamed(request, serverName) {
    const body = await (await request.get('/adminPage/server/pageData', { params: { keywords: serverName } })).json();
    expect(body.success, JSON.stringify(body)).toBe(true);
    return body.obj.records.filter((r) => r.serverName === serverName);
  }

  /** 用 server/addOver 建一筆停用的 server（同 42:120-121），收尾時刪掉並核對清單已沒有它 */
  async function addServer(cleanup, root, page, serverName, listen) {
    const serverJson = JSON.stringify({ proxyType: 0, serverName, listen, enable: false, def: 0 });
    const added = await (await csrfPost(page, '/adminPage/server/addOver', {
      form: { serverJson, serverParamJson: '[]', locationJson: '[]' },
    })).json();
    expect(added.success, `${serverName} ${JSON.stringify(added)}`).toBe(true);
    const rows = await serversNamed(page.request, serverName);
    expect(rows, `${serverName} saved once`).toHaveLength(1);
    const { id } = rows[0];
    cleanup(`delete server ${serverName}`, async () => {
      const result = await (await apiPost(root, '/adminPage/server/del', { form: { id } })).json();
      expect(result.success, `server/del ${JSON.stringify(result)}`).toBe(true);
      expect(await serversNamed(root, serverName), `${serverName} still exists`).toHaveLength(0);
    });
    return id;
  }

  /** 按這筆的編輯，核對打開的是它，SSL 選「是」（路徑只在開啟 SSL 時顯示） */
  async function editServer(page, id, serverName) {
    await page.locator(`[data-row-key="${id}"] [data-action="edit"]`).click();
    await expect(page.locator('#server-serverName')).toHaveValue(serverName);
    await page.locator('.ant-select').filter({ has: page.locator('#server-ssl') }).locator('.ant-select-selector').click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').nth(1).click();
  }

  async function expectPaths(page, { pem, key }) {
    await expect(dialog(page).locator('.pem-path')).toHaveText(pem);
    await expect(dialog(page).locator('.key-path')).toHaveText(key);
  }

  test('server without cert paths opens with empty paths', async ({ page }) => {
    const errors = collectPageErrors(page);
    await withCleanup(null, async (cleanup) => {
      const root = await setupRoot(cleanup, page);
      const id = await addServer(cleanup, root, page, 'e811-empty.test', '18726');
      await page.goto('/adminPage/server');
      await editServer(page, id, 'e811-empty.test');
      await expectPaths(page, { pem: '', key: '' });
    });
    expect(errors).toEqual([]);
  });

  test('server form clears paths when the next server has none', async ({ page }) => {
    const FULL = { pem: '/h/left.pem', key: '/h/left.key' };
    const errors = collectPageErrors(page);
    await withCleanup(null, async (cleanup) => {
      const root = await setupRoot(cleanup, page);
      const fullId = await addServer(cleanup, root, page, 'e811-left-full.test', '18727');
      const emptyId = await addServer(cleanup, root, page, 'e811-left-empty.test', '18728');
      await withRawFields('server', [
        { id: fullId, fields: FULL },
        { id: emptyId, fields: { pem: null, key: null } },
      ], async () => {
        const forms = {};
        for (const [name, id] of [['full', fullId], ['empty', emptyId]]) {
          const body = await (await page.request.get('/adminPage/server/detail', { params: { id } })).json();
          expect(body.obj && body.obj.server, `server/detail for ${name}`).toBeTruthy();
          forms[name] = { id, pem: formOf(body.obj.server, 'pem'), key: formOf(body.obj.server, 'key') };
        }
        fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
        fs.writeFileSync(path.join(EVIDENCE_DIR, 'b6-server-detail-forms.json'), JSON.stringify(forms, null, 2));
        expect(forms.full.pem.value, 'full pem').toBe(FULL.pem);
        expect(forms.full.key.value, 'full key').toBe(FULL.key);
        expect(forms.empty.pem.form, 'empty pem has no value').not.toBe('value');
        expect(forms.empty.key.form, 'empty key has no value').not.toBe('value');

        await page.goto('/adminPage/server');
        await editServer(page, fullId, 'e811-left-full.test');
        await expectPaths(page, FULL);
        await dialog(page).locator('.ant-modal-footer button').first().click();
        await expect(dialog(page)).toHaveCount(0);
        // 不重新載入，直接編輯沒有路徑的那筆
        await editServer(page, emptyId, 'e811-left-empty.test');
        await expectPaths(page, { pem: '', key: '' });
      });
    });
    expect(errors).toEqual([]);
  });
});
