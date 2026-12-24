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
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, login, apiPost, loginAs, adminIdByName,
} = require('./helpers');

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
 * 單項失敗仍跑其餘各項。收尾結果寫成證據檔 <file>；run 失敗時丟出原錯（附上收尾失敗），否則有收尾失敗才丟錯。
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
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, file), JSON.stringify(results, null, 2));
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
