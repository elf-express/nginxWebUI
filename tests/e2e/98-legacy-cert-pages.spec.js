/**
 * E-725：三個舊頁（/adminPage/protectionCert?legacy=1 的憑證分頁、/adminPage/cert、/adminPage/server?legacy=1）
 * 的憑證 id 跳脫（I4）、空 pem／key 的憑證編輯（B2）與憑證路徑照字面顯示（B6）。
 * 不依賴其他 spec 的資料；網域與檔案前綴 b2-、i4-、e725-；API 帳號密碼在執行時以 randomBytes 產生。
 * 每則結束時還原改過的 id 與欄位，再刪自己建的憑證、server、帳號與檔案。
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

const X = '<img src=x onerror=window.__x=1>';
const EVIDENCE_DIR = path.join(TEST_DATA_DIR, 'e725-evidence');

/** 兩個舊憑證頁的差別集中在這裡 */
const LEGACY = {
  protection: {
    name: 'protectionCert?legacy=1',
    url: '/adminPage/protectionCert?legacy=1',
    param: 'certKeywords',
    tab: 5,
    dialog: '#certWindowDiv',
    hidId: '#certHidId',
    checkbox: 'input[name="certIds"]',
  },
  cert: {
    name: 'cert',
    url: '/adminPage/cert',
    param: 'keywords',
    tab: null,
    dialog: '#windowDiv',
    hidId: '#id',
    checkbox: 'input[name="ids"]',
  },
};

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

/**
 * 依序跑每一輪，互不牽連。每輪 { info, run(row, defer) }：run 可往 row 補上看到的值，用 defer(fn) 登記這一輪的收尾（例如解除 page.route）。
 * 一輪丟例外時記下訊息、在 finally 跑完它的收尾，再跑下一輪；全部跑完先寫證據檔，最後有失敗才丟出彙總錯誤。
 */
async function runRounds(file, rounds) {
  const records = [];
  for (const [index, { info, run }] of rounds.entries()) {
    const row = { round: index + 1, ...info };
    const cleanups = [];
    try {
      await run(row, (fn) => cleanups.push(fn));
      row.result = 'passed';
    } catch (e) {
      row.result = 'failed';
      row.error = String(e && e.message ? e.message : e).split('\n').slice(0, 6).join('\n');
    } finally {
      for (const fn of cleanups.reverse()) {
        try {
          await fn();
        } catch (e) {
          row.cleanupError = String(e && e.message ? e.message : e);
        }
      }
    }
    records.push(row);
  }
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, file), JSON.stringify(records, null, 2));
  const failed = records.filter((r) => r.result !== 'passed' || r.cleanupError);
  if (failed.length) {
    throw new Error(`${file}: ${failed.length}/${records.length} rounds failed\n`
      + failed.map((r) => `round ${r.round} (${r.page ?? ''}): ${r.error ?? r.cleanupError}`).join('\n'));
  }
}

/** 資料裡的 HTML 沒有被執行，也沒有變成元素；同 94:310-313 */
async function expectInert(page) {
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
}

/** obj 裡某個鍵的形式：absent（obj 沒有這個鍵）、null、blank（空字串）或 value，連同原值 */
function formOf(obj, k) {
  if (!Object.prototype.hasOwnProperty.call(obj, k)) return { form: 'absent' };
  const value = obj[k];
  if (value === null) return { form: 'null', value };
  if (value === '') return { form: 'blank', value };
  return { form: 'value', value };
}

/** 開一個舊憑證頁並用搜尋參數縮小清單；舊防護與憑證頁另切到憑證分頁 */
async function openLegacy(page, legacy, keywords) {
  const target = new URL(legacy.url, BASE_URL);
  target.searchParams.set(legacy.param, keywords);
  await page.goto(target.href);
  if (legacy.tab !== null) await page.locator('.layui-tab-title li').nth(legacy.tab).click();
}

/** 一輪裡收集頁面的 pageerror，收尾時解除 */
function collectPageErrors(page, row, defer) {
  row.pageErrors = [];
  const onError = (e) => row.pageErrors.push(e.message);
  page.on('pageerror', onError);
  defer(() => page.off('pageerror', onError));
}

/** 先把看到的值記下（彼此不擋），再交給斷言 */
async function observe(page, legacy, row, { dialogOpened }) {
  row.windowX = await page.evaluate(() => (window.__x === undefined ? 'undefined' : window.__x));
  row.imgCount = await page.locator('img[src="x"]').count();
  row.dialogOpened = dialogOpened === null ? '不適用' : dialogOpened;
  row.hidId = await page.locator(legacy.hidId).inputValue().catch((e) => `讀取失敗：${e.message}`);
  row.domain = await page.locator('#domain').inputValue().catch((e) => `讀取失敗：${e.message}`);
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

test.describe('legacy cert ids are escaped', () => {
  const DOMAIN = { attr: 'i4-attr.example.com', js: 'i4-js.example.com' };
  const HOSTILE = { attr: `f">${X}`, js: "f');window.__x=1;('" };

  /**
   * 每則自己的資源：超管 context、API 帳號與一筆明帶 pem、key 的憑證（經 /api/cert/addOver）。
   * 結束時（含失敗）由 withCleanup 刪憑證、刪帳號並核對都已不存在，再釋放 context。
   */
  async function setupI4(cleanup, domain) {
    const root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    cleanup('dispose root', () => root.dispose());
    const account = {
      name: `e725-i4-${randomBytes(4).toString('hex')}`,
      pass: `E725-${randomBytes(12).toString('hex')}`,
      type: '0',
    };
    const adminIds = [];
    cleanup('delete api admin', () => deleteAdmins(root, adminIds, account.name));
    const { api: tokenApi } = await createApiAdmin(root, adminIds, account);
    cleanup('dispose token api', () => tokenApi.dispose());
    const added = await (await tokenApi.post('/api/cert/addOver', {
      form: { type: '0', dnsType: 'ali', domain, pem: '/h/i4.pem', key: '/h/i4.key' },
    })).json();
    expect(added.success, JSON.stringify(added)).toBe(true);
    cleanup('delete cert', () => deleteCerts(root, [added.obj.id]));
    return added.obj.id;
  }

  /** 換掉 id 之後的前提：用含標記的 id 讀 cert/detail，domain、pem、key 就是建立時的值 */
  async function expectPremise(page, id, domain) {
    const detail = await (await page.request.get('/adminPage/cert/detail', { params: { id } })).json();
    expect(detail.obj, `premise: cert/detail for ${JSON.stringify(id)}`).toMatchObject({ domain, pem: '/h/i4.pem', key: '/h/i4.key' });
  }

  test('hostile cert id stays inside the value attribute on both legacy pages', async ({ page }) => {
    test.setTimeout(180000);
    await withCleanup('i4-attr-cleanup.json', async (cleanup) => {
      const id = await setupI4(cleanup, DOMAIN.attr);
      await login(page);
      await withRawFields('cert', [{ id, fields: { id: HOSTILE.attr } }], async () => {
        await expectPremise(page, HOSTILE.attr, DOMAIN.attr);
        await runRounds('i4-attr-pages.json', Object.values(LEGACY).map((legacy) => ({
          info: { scenario: 'I4-1', page: legacy.name },
          run: async (row, defer) => {
            collectPageErrors(page, row, defer);
            await openLegacy(page, legacy, 'i4-attr');
            await observe(page, legacy, row, { dialogOpened: null });
            const checkbox = page.locator('tbody tr', { hasText: DOMAIN.attr }).locator(legacy.checkbox);
            row.checkboxValue = await checkbox.getAttribute('value', { timeout: 5000 }).catch((e) => `讀取失敗：${e.message}`);
            await expect(checkbox).toHaveValue(HOSTILE.attr);
            await expectInert(page);
          },
        })));
      });
    });
  });

  test('hostile cert id stays inside the onclick string on both legacy pages', async ({ page }) => {
    test.setTimeout(180000);
    await withCleanup('i4-js-cleanup.json', async (cleanup) => {
      const id = await setupI4(cleanup, DOMAIN.js);
      await login(page);
      await withRawFields('cert', [{ id, fields: { id: HOSTILE.js } }], async () => {
        await expectPremise(page, HOSTILE.js, DOMAIN.js);
        await runRounds('i4-js-pages.json', Object.values(LEGACY).map((legacy) => ({
          info: { scenario: 'I4-2', page: legacy.name },
          run: async (row, defer) => {
            collectPageErrors(page, row, defer);
            await openLegacy(page, legacy, 'i4-js');
            const edit = page.locator('tbody tr', { hasText: DOMAIN.js }).locator('button[onclick*="edit("]');
            await edit.click({ timeout: 5000 });
            const dialogOpened = await page.locator(legacy.dialog).waitFor({ state: 'visible', timeout: 5000 })
              .then(() => true, () => false);
            await observe(page, legacy, row, { dialogOpened });
            expect(dialogOpened, `${legacy.dialog} visible`).toBe(true);
            await expect(page.locator(legacy.hidId)).toHaveValue(HOSTILE.js);
            await expect(page.locator('#domain')).toHaveValue(DOMAIN.js);
            await expectInert(page);
          },
        })));
      });
    });
  });
});

test.describe('legacy cert edit with empty pem or key', () => {
  /** 五筆憑證，都是 type=0、dnsType=ali；丁經後台的 cert/addOver，其餘經 /api/cert/addOver */
  const B2 = {
    none: { label: '甲', domain: 'b2-none.example.com', form: {} },
    pem: { label: '乙', domain: 'b2-pem.example.com', form: { pem: '/h/a.pem' } },
    key: { label: '丙', domain: 'b2-key.example.com', form: { key: '/h/a.key' } },
    blank: { label: '丁', domain: 'b2-blank.example.com', form: { pem: '', key: '' }, viaAdmin: true },
    full: { label: '戊', domain: 'b2-full.example.com', form: { pem: '/h/a.pem', key: '/h/a.key' } },
  };
  /** 各筆缺值的欄位與預期的檔名值 */
  const MISSING = { none: ['pem', 'key'], pem: ['key'], key: ['pem'] };
  const NAMES = {
    none: { pemPath: '', keyPath: '' },
    pem: { pemPath: 'a.pem', keyPath: '' },
    key: { pemPath: '', keyPath: 'a.key' },
    blank: { pemPath: '', keyPath: '' },
    full: { pemPath: 'a.pem', keyPath: 'a.key' },
  };

  /**
   * 每則自己的資源：超管 context、API 帳號與五筆憑證。結束時（含失敗）由 withCleanup 刪憑證、刪帳號並核對都已不存在，再釋放 context。
   * 回傳五筆的 { label, id, domain }。
   */
  async function seedB2(cleanup, page) {
    const root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    cleanup('dispose root', () => root.dispose());
    const account = {
      name: `e725-b2-${randomBytes(4).toString('hex')}`,
      pass: `E725-${randomBytes(12).toString('hex')}`,
      type: '0',
    };
    const adminIds = [];
    cleanup('delete api admin', () => deleteAdmins(root, adminIds, account.name));
    const { api: tokenApi } = await createApiAdmin(root, adminIds, account);
    cleanup('dispose token api', () => tokenApi.dispose());
    await login(page);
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

  /**
   * 先等 handler 處理完已命中的請求（上限 5 秒；沒有命中就等到逾時，不先記），再把紀錄寫進這一列：
   * 命中且 fulfill 剛好一次才記 sentForms（實際回給頁面的形式），否則記 null；
   * 同樣只在剛好一次時，這輪取到的實際回應形式與回給頁面的形式相同才加註「與實際相同」；
   * 再斷言命中一次、fulfill 一次、沒有錯誤、回給頁面的形式等於要重播的形式。
   */
  async function expectReplayed(target, record, intended) {
    const settled = await expect.poll(() => record.hits > 0 && record.hits === record.fulfilled + record.errors.length, { timeout: 5000 })
      .toBe(true).then(() => true, () => false);
    target.replaySettled = settled;
    target.replay = JSON.parse(JSON.stringify(record));
    const once = record.hits === 1 && record.fulfilled === 1 && record.errors.length === 0;
    target.sentForms = once ? record.servedForms[0] : null;
    const real = once ? record.realForms[0] : null;
    if (real && real.pem === target.sentForms.pem && real.key === target.sentForms.key) target.note = '與實際相同';
    expect(record.errors, 'replay errors').toEqual([]);
    expect(record.hits, 'replay hits').toBe(1);
    expect(record.fulfilled, 'replay fulfilled').toBe(1);
    expect(record.servedForms[0], 'replay served forms').toEqual(intended);
  }

  /** 按這一列的編輯，等對話框一次（上限 5 秒），把看到的值記進 obs */
  async function openEdit(page, legacy, cert, obs) {
    await page.locator('tbody tr', { hasText: cert.domain }).locator('button[onclick*="edit("]').click({ timeout: 5000 });
    obs.dialogOpened = await page.locator(legacy.dialog).waitFor({ state: 'visible', timeout: 5000 })
      .then(() => true, () => false);
    const read = (selector, fn) => page.locator(selector).evaluate(fn).catch((e) => `讀取失敗：${e.message}`);
    obs.hidId = await read(legacy.hidId, (el) => el.value);
    obs.domain = await read('#domain', (el) => el.value);
    obs.pemPath = await read('#pemPath', (el) => el.textContent);
    obs.keyPath = await read('#keyPath', (el) => el.textContent);
    return obs;
  }

  /** 打開了這一筆，檔名值正確；#type1 在 type=0 時是隱藏的，所以只比 textContent，不檢查是否可見 */
  async function expectOpened(page, legacy, cert, { pemPath, keyPath }, dialogOpened) {
    expect(dialogOpened, `${legacy.dialog} visible`).toBe(true);
    await expect(page.locator(legacy.hidId)).toHaveValue(cert.id);
    await expect(page.locator('#domain')).toHaveValue(cert.domain);
    await expect(page.locator('#pemPath')).toHaveJSProperty('textContent', pemPath);
    await expect(page.locator('#keyPath')).toHaveJSProperty('textContent', keyPath);
  }

  /** 預期送給頁面的形式：實際回應的形式，再套上重播改的鍵；重播輪實際送出的形式由 handler 另記 */
  function sentForms(actual, forms = {}) {
    return { pem: forms.pem ?? actual.pem.form, key: forms.key ?? actual.key.form };
  }

  /** 一頁的一輪：重新載入頁面、（重播時先攔回應）按這一列的編輯、打開了這一筆、檔名值正確、沒有執行標記 */
  function editRound(page, { scenario, legacy, cert, actual, forms }) {
    const replay = forms !== undefined;
    const sent = sentForms(actual, forms);
    const info = { scenario, page: legacy.name, cert: cert.label, source: replay ? '重播' : '實際' };
    if (replay) info.intendedForms = sent;
    else info.sentForms = sent;
    return {
      info,
      run: async (row, defer) => {
        collectPageErrors(page, row, defer);
        let replayed = null;
        if (replay) {
          replayed = await replayDetail(page, cert.id, forms);
          defer(replayed.stop);
        }
        await openLegacy(page, legacy, 'b2-');
        const obs = await openEdit(page, legacy, cert, row);
        if (replay) await expectReplayed(row, replayed.record, sent);
        await expectOpened(page, legacy, cert, NAMES[cert.key], obs.dialogOpened);
        await expectInert(page);
      },
    };
  }

  /** 實際回應一輪，缺值的欄位重播成 absent、null 各一輪 */
  function threeRounds(page, scenario, legacy, cert, actual) {
    const missing = (form) => Object.fromEntries(MISSING[cert.key].map((k) => [k, form]));
    return [
      editRound(page, { scenario, legacy, cert, actual }),
      editRound(page, { scenario, legacy, cert, actual, forms: missing('absent') }),
      editRound(page, { scenario, legacy, cert, actual, forms: missing('null') }),
    ];
  }

  /** 建五筆、讀實際回應，交給 run；收尾結果寫 <file> */
  async function withB2(file, page, run) {
    await withCleanup(file, async (cleanup) => {
      const certs = await seedB2(cleanup, page);
      for (const [key, cert] of Object.entries(certs)) cert.key = key;
      const actual = {};
      for (const [key, cert] of Object.entries(certs)) actual[key] = await detailForm(page, cert.id);
      await run(certs, actual);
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

  test('legacy protection cert tab opens a cert without pem and key', async ({ page }) => {
    test.setTimeout(180000);
    await withB2('b2-1-cleanup.json', page, async (certs, actual) => {
      await runRounds('b2-1.json', threeRounds(page, 'B2-1', LEGACY.protection, certs.none, actual.none));
    });
  });

  test('legacy cert page opens a cert without pem and key', async ({ page }) => {
    test.setTimeout(180000);
    await withB2('b2-2-cleanup.json', page, async (certs, actual) => {
      await runRounds('b2-2.json', threeRounds(page, 'B2-2', LEGACY.cert, certs.none, actual.none));
    });
  });

  test('both legacy pages open a cert that lacks only key', async ({ page }) => {
    test.setTimeout(180000);
    await withB2('b2-3-cleanup.json', page, async (certs, actual) => {
      await runRounds('b2-3.json', Object.values(LEGACY)
        .flatMap((legacy) => threeRounds(page, 'B2-3', legacy, certs.pem, actual.pem)));
    });
  });

  test('both legacy pages open a cert that lacks only pem', async ({ page }) => {
    test.setTimeout(180000);
    await withB2('b2-4-cleanup.json', page, async (certs, actual) => {
      await runRounds('b2-4.json', Object.values(LEGACY)
        .flatMap((legacy) => threeRounds(page, 'B2-4', legacy, certs.key, actual.key)));
    });
  });

  test('both legacy pages open a cert with blank pem and key', async ({ page }) => {
    test.setTimeout(180000);
    await withB2('b2-5-cleanup.json', page, async (certs, actual) => {
      await runRounds('b2-5.json', Object.values(LEGACY).map((legacy) => editRound(page, {
        scenario: 'B2-5', legacy, cert: certs.blank, actual: actual.blank, forms: { pem: 'blank', key: 'blank' },
      })));
    });
  });

  test('both legacy pages open the blank-params cert as the server returns it', async ({ page }) => {
    test.setTimeout(180000);
    await withB2('b2-5-actual-cleanup.json', page, async (certs, actual) => {
      await runRounds('b2-5-actual.json', Object.values(LEGACY).map((legacy) => editRound(page, {
        scenario: 'B2-5 實際', legacy, cert: certs.blank, actual: actual.blank,
      })));
    });
  });

  test('both legacy pages open a cert with pem and key', async ({ page }) => {
    test.setTimeout(180000);
    await withB2('b2-6-cleanup.json', page, async (certs, actual) => {
      await runRounds('b2-6.json', Object.values(LEGACY).map((legacy) => editRound(page, {
        scenario: 'B2-6', legacy, cert: certs.full, actual: actual.full,
      })));
    });
  });

  test('no file name is left over after opening a full cert', async ({ page }) => {
    test.setTimeout(180000);
    await withB2('b2-leftover-cleanup.json', page, async (certs, actual) => {
      const rounds = [];
      for (const legacy of Object.values(LEGACY)) {
        for (const key of ['none', 'pem', 'key']) {
          for (const form of ['absent', 'null']) {
            const cert = certs[key];
            const forms = Object.fromEntries(MISSING[key].map((k) => [k, form]));
            rounds.push({
              info: {
                scenario: '檢查重點 1', page: legacy.name, first: certs.full.label, cert: cert.label,
                source: '重播', intendedForms: sentForms(actual[key], forms),
              },
              run: async (row, defer) => {
                collectPageErrors(page, row, defer);
                const replayed = await replayDetail(page, cert.id, forms);
                defer(replayed.stop);
                await openLegacy(page, legacy, 'b2-');
                row.full = await openEdit(page, legacy, certs.full, {});
                // 戊不在重播範圍：它的 cert/detail 只放行，不算命中
                row.full.replayHitsBefore = replayed.record.hits;
                expect(replayed.record.hits, 'replay hits before the target cert').toBe(0);
                await expectOpened(page, legacy, certs.full, NAMES.full, row.full.dialogOpened);
                await page.evaluate(() => window.layer.closeAll());
                await expect(page.locator(legacy.dialog)).toBeHidden({ timeout: 5000 });
                row.next = await openEdit(page, legacy, cert, {});
                await expectReplayed(row, replayed.record, row.intendedForms);
                await expectOpened(page, legacy, cert, NAMES[key], row.next.dialogOpened);
                await expectInert(page);
              },
            });
          }
        }
      }
      await runRounds('b2-leftover.json', rounds);
    });
  });
});

test.describe('legacy server page shows cert paths as text', () => {
  // 手動檔不能放在系統暫存目錄（94:14）；每則自己寫檔，結束時整個目錄刪掉
  const PEM_DIR = path.join(TEST_DATA_DIR, 'e725-pem');
  const SERVER_URL = '/adminPage/server?legacy=1';

  /** 每則自己的超管 context（清理用）與登入的頁面；目錄刪除最先登記，所以最後才執行 */
  async function setupB6(cleanup, page) {
    const root = await loginAs(TEST_ADMIN, TEST_PASS);
    expect(root).not.toBeNull();
    cleanup('dispose root', () => root.dispose());
    cleanup('remove pem dir', () => fs.rmSync(PEM_DIR, { recursive: true, force: true }));
    await login(page);
    return root;
  }

  /** 後台 cert/addOver 建一筆手動憑證（type=1，同 94:36-40），收尾時刪掉並核對已不存在 */
  async function addManualCert(cleanup, root, page, domain, files) {
    const added = await (await csrfPost(page, '/adminPage/cert/addOver', { form: { type: '1', domain, ...files } })).json();
    expect(added.success, `${domain} ${JSON.stringify(added)}`).toBe(true);
    cleanup(`delete cert ${domain}`, () => deleteCerts(root, [added.obj.id]));
    return added.obj.id;
  }

  /** 舊頁 server 清單裡名稱完全相同的那幾筆 */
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

  /** layui 下拉的操作法，同 94-server-cert-upload.spec.js:117-121 */
  async function pickLayui(page, id, value) {
    const widget = page.locator(`#${id} + .layui-form-select`);
    await widget.locator('input').click();
    await widget.locator(`dd[lay-value="${value}"]`).click();
  }

  /** 開舊頁、按新增、SSL 選「是」 */
  async function openAddWithSsl(page) {
    await page.goto(SERVER_URL);
    await page.locator('[onclick="add()"]').click();
    await expect(page.locator('#windowDiv')).toBeVisible();
    await pickLayui(page, 'ssl', '1');
  }

  /** 開舊頁（以名稱縮小清單），按這筆的編輯，等表單打開 */
  async function openEditServer(page, keywords, id) {
    const target = new URL(SERVER_URL, BASE_URL);
    target.searchParams.set('keywords', keywords);
    await page.goto(target.href);
    await editServer(page, id);
  }

  async function editServer(page, id) {
    await page.locator(`button[onclick="edit('${id}', false)"]`).click();
    await expect(page.locator('#windowDiv')).toBeVisible();
  }

  async function expectPaths(page, { pem, key }) {
    await expect(page.locator('#pemPath')).toHaveJSProperty('textContent', pem);
    await expect(page.locator('#keyPath')).toHaveJSProperty('textContent', key);
  }

  test('cert picker options are literal', async ({ page }) => {
    const hostile = { id: `f">${X}`, domain: `</option></select>${X}` };
    await withCleanup(null, async (cleanup) => {
      const root = await setupB6(cleanup, page);
      const files = copyPemPair(PEM_DIR, 'e725-picker.pem', 'e725-picker.key');
      const id = await addManualCert(cleanup, root, page, 'e725-picker.example.com', files);
      // 含標記的網域過不了存檔的網域檢查，直接改資料
      await withRawFields('cert', [{ id, fields: { id: hostile.id, domain: hostile.domain } }], async () => {
        await page.goto(SERVER_URL);
        // 先記錄再斷言：基線上這個值沒有實測過，不當作判定依據
        const windowX = await page.evaluate(() => (window.__x === undefined ? 'undefined' : String(window.__x)));
        fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
        fs.writeFileSync(path.join(EVIDENCE_DIR, 'b6-1-window-x.txt'), `${windowX}\n`);
        const matched = await page.locator('#certId option')
          .evaluateAll((els, value) => els.filter((el) => el.getAttribute('value') === value).map((el) => el.textContent), hostile.id);
        expect(matched, 'option whose value is the hostile id, and its text').toEqual([hostile.domain]);
        await expectInert(page);
      });
    });
  });

  test('picked cert paths are written as text', async ({ page }) => {
    await withCleanup(null, async (cleanup) => {
      const root = await setupB6(cleanup, page);
      const files = copyPemPair(PEM_DIR, `${X}.pem`, `${X}.key`);
      const id = await addManualCert(cleanup, root, page, 'e725-pick.example.com', files);
      await openAddWithSsl(page);
      await page.locator('[onclick="selectCert()"]').click();
      await expect(page.locator('#certDiv')).toBeVisible();
      await pickLayui(page, 'certId', id);
      await page.locator('[onclick="selectCertOver()"]').click();
      await expect(page.locator('#certDiv')).toBeHidden();
      await expectInert(page);
      await expectPaths(page, files);
    });
  });

  test('edited server paths are written as text', async ({ page }) => {
    await withCleanup(null, async (cleanup) => {
      const root = await setupB6(cleanup, page);
      const files = copyPemPair(PEM_DIR, `${X}.pem`, `${X}.key`);
      const id = await addServer(cleanup, root, page, 'e725-edit.test', '18725');
      // 照 Spec 的前提直接寫資料，不經存檔檢查，避免和憑證檔檢查互相牽動
      await withRawFields('server', [{ id, fields: { pem: files.pem, key: files.key } }], async () => {
        await openEditServer(page, 'e725-edit', id);
        await expectInert(page);
        await expectPaths(page, files);
      });
    });
  });

  test('file picker paths are written as text', async ({ page }) => {
    await withCleanup(null, async (cleanup) => {
      await setupB6(cleanup, page);
      const { pem: picked } = copyPemPair(PEM_DIR, `${X}.pem`, `${X}.key`);
      await openAddWithSsl(page);
      // 檔案選擇器是共用元件、不在本單範圍：這裡只代替它把路徑交給舊頁傳進來的回呼（同 94:371-378）
      await page.evaluate((value) => { window.rootSelect.selectOne = (callback) => callback(value); }, picked);
      for (const ext of ['pem', 'key']) {
        await expect(page.locator(`#${ext}Path`)).not.toHaveJSProperty('textContent', picked);
        await expect(page.locator(`#${ext}`)).not.toHaveValue(picked);
      }
      const keyPathBefore = await page.locator('#keyPath').evaluate((el) => el.textContent);
      await page.locator('[onclick="selectPem()"]').click();
      await expectInert(page);
      await expect(page.locator('#pemPath')).toHaveJSProperty('textContent', picked);
      await expect(page.locator('#pem')).toHaveValue(picked);
      await expect(page.locator('#keyPath')).toHaveJSProperty('textContent', keyPathBefore);
      await page.locator('[onclick="selectKey()"]').click();
      await expectInert(page);
      await expect(page.locator('#keyPath')).toHaveJSProperty('textContent', picked);
      await expect(page.locator('#key')).toHaveValue(picked);
    });
  });

  test('server without cert paths opens with empty paths', async ({ page }) => {
    await withCleanup(null, async (cleanup) => {
      const root = await setupB6(cleanup, page);
      const id = await addServer(cleanup, root, page, 'e725-empty.test', '18726');
      await openEditServer(page, 'e725-empty', id);
      await expect(page.locator('#serverName')).toHaveValue('e725-empty.test');
      await expectPaths(page, { pem: '', key: '' });
    });
  });

  test('server form clears paths when the next server has none', async ({ page }) => {
    const FULL = { pem: '/h/left.pem', key: '/h/left.key' };
    await withCleanup(null, async (cleanup) => {
      const root = await setupB6(cleanup, page);
      const fullId = await addServer(cleanup, root, page, 'e725-left-full.test', '18727');
      const emptyId = await addServer(cleanup, root, page, 'e725-left-empty.test', '18728');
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

        await openEditServer(page, 'e725-left', fullId);
        await expectPaths(page, FULL);
        await page.evaluate(() => window.layer.closeAll());
        await expect(page.locator('#windowDiv')).toBeHidden({ timeout: 5000 });
        // 不重新載入，直接編輯沒有路徑的那筆
        await editServer(page, emptyId);
        await expect(page.locator('#serverName')).toHaveValue('e725-left-empty.test');
        await expectPaths(page, { pem: '', key: '' });
      });
    });
  });
});
