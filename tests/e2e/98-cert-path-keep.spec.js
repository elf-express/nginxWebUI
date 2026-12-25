/**
 * E-727：編輯不是手動上傳的憑證時，空白的 pem、key 保留舊值（B7，11 則），
 * 以及憑證下載不碰 <home>/temp（B4，1 則）。
 * 不依賴其他 spec 的資料；網域前綴 e727-；API 帳號密碼在執行時以 randomBytes 產生。
 * 每則先把送出的表單、回應與 detail 的 type、pem、key 寫進 test-data/e727-evidence/<名稱>.json 再斷言；
 * 提早失敗時已取得的資料照樣寫出，缺的列在 missing，測試維持失敗。
 * 不用 mode: 'serial'：各則各自建資料、各自清理。
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { randomBytes, createHash } = require('node:crypto');
const { test, expect, request } = require('@playwright/test');
const {
  BASE_URL, TEST_ADMIN, TEST_PASS, TEST_DATA_DIR, login, csrfPost, apiPost, loginAs, adminIdByName,
} = require('./helpers');
const { copyPemPair } = require('./fixtures/e553-pem');

const EVIDENCE_DIR = path.join(TEST_DATA_DIR, 'e727-evidence');
const OLD_PEM = '/h/old.cer';
const OLD_KEY = '/h/old.key';
const NEW_PEM = '/h/new.cer';
const NEW_KEY = '/h/new.key';

/** 欄位的原樣：分得出缺欄、null、空字串與空白 */
function field(obj, name) {
  if (obj == null || typeof obj !== 'object') return { present: false };
  if (!Object.prototype.hasOwnProperty.call(obj, name)) return { present: false };
  return { present: true, value: obj[name] };
}

/** 先寫證據再斷言：run(row) 填 row，finally 一律寫檔；expected 列出應取得的鍵，沒取到的進 missing */
async function evidence(name, expected, run) {
  const row = { name };
  try {
    await run(row);
    row.result = 'passed';
  } catch (e) {
    row.result = 'failed';
    row.error = String(e && e.message ? e.message : e).slice(0, 4000);
    throw e;
  } finally {
    row.missing = expected.filter((key) => !(key in row));
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(path.join(EVIDENCE_DIR, name + '.json'), JSON.stringify(row, null, 2) + '\n');
  }
}

const B7_KEYS = ['form', 'status', 'response', 'detail'];

async function json(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch (e) {
    return { unparsable: text.slice(0, 500) };
  }
}

async function messagesOf(page) {
  return (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
}

async function addOver(page, form) {
  return csrfPost(page, '/adminPage/cert/addOver', { form });
}

/** 重查 detail，記下 type、pem、key 的原樣 */
async function detail(page, id, row) {
  const body = await json(await page.request.get('/adminPage/cert/detail', { params: { id } }));
  const obj = body && body.obj;
  row.detail = { success: body.success, type: field(obj, 'type'), pem: field(obj, 'pem'), key: field(obj, 'key') };
  return row.detail;
}

/** 建一筆 type=0、舊值 /h/old.cer、/h/old.key 的憑證，回傳 id */
async function storedAcme(page, domain) {
  const body = await json(await addOver(page, { domain, type: '0', dnsType: 'ali', pem: OLD_PEM, key: OLD_KEY }));
  expect(body.success, 'seed ' + JSON.stringify(body)).toBe(true);
  return body.obj.id;
}

/** 建一筆手動憑證（type=1），兩欄指向 <home>/cert/<網域>/ 底下有效的檔 */
async function storedManual(page, domain) {
  const files = copyPemPair(path.join(TEST_DATA_DIR, 'cert', domain), 'e727.pem', 'e727.key');
  const body = await json(await addOver(page, { domain, type: '1', pem: files.pem, key: files.key }));
  expect(body.success, 'seed ' + JSON.stringify(body)).toBe(true);
  return { id: body.obj.id, ...files };
}

async function removeCerts(page, ids) {
  const list = ids.filter(Boolean);
  if (list.length === 0) return;
  const body = await json(await csrfPost(page, '/adminPage/cert/del', { form: { id: list.join(',') } }));
  expect(body.success, 'cert/del ' + JSON.stringify(body)).toBe(true);
}

/** 送出編輯表單、記下表單、狀態、回應與 detail 的三欄 */
async function submitEdit(page, row, id, form) {
  row.form = { id, ...form };
  const response = await addOver(page, row.form);
  row.status = response.status();
  row.response = await json(response);
  await detail(page, id, row);
  return row.response;
}

function expectPaths(d, type, pem, key) {
  expect(d.success).toBe(true);
  expect(d.type).toEqual({ present: true, value: type });
  expect(d.pem).toEqual({ present: true, value: pem });
  expect(d.key).toEqual({ present: true, value: key });
}

test.describe('E-727 blank certificate paths keep stored values', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  /** 第 1–6、10 列：type=0 的舊憑證，送出 form，預期 pem、key */
  const ACME_ROWS = [
    { n: 1, title: 'blank key keeps stored key while pem updates', form: { type: '0', pem: NEW_PEM, key: '' }, pem: NEW_PEM, key: OLD_KEY },
    { n: 2, title: 'blank pem keeps stored pem while key updates', form: { type: '0', pem: '', key: NEW_KEY }, pem: OLD_PEM, key: NEW_KEY },
    { n: 3, title: 'blank pem and key keep stored paths', form: { type: '0', pem: '', key: '' }, pem: OLD_PEM, key: OLD_KEY },
    { n: 4, title: 'whitespace pem and key keep stored paths', form: { type: '0', pem: '  ', key: '  ' }, pem: OLD_PEM, key: OLD_KEY },
    { n: 5, title: 'omitted pem and key keep stored paths', form: { type: '0' }, pem: OLD_PEM, key: OLD_KEY },
    { n: 6, title: 'blank paths kept when type omitted and stored type is zero', form: { pem: '', key: '' }, pem: OLD_PEM, key: OLD_KEY },
    { n: 10, title: 'non-blank paths overwrite', form: { type: '0', pem: NEW_PEM, key: NEW_KEY }, pem: NEW_PEM, key: NEW_KEY },
  ];

  for (const c of ACME_ROWS) {
    test(`b7-${c.n} ${c.title}`, async ({ page }) => {
      const domain = `e727-${c.n}.example.com`;
      let id = null;
      try {
        await evidence(`b7-${c.n}`, B7_KEYS, async (row) => {
          id = await storedAcme(page, domain);
          const response = await submitEdit(page, row, id, { domain, ...c.form });
          expect(row.status).toBe(200);
          expect(response.success, JSON.stringify(response)).toBe(true);
          expectPaths(row.detail, 0, c.pem, c.key);
        });
      } finally {
        await removeCerts(page, [id]);
      }
    });
  }

  /** 第 7、8 列：手動憑證送空白，照舊 commonStr.IncompleteEntry，三欄不變 */
  const MANUAL_ROWS = [
    { n: 7, title: 'stored manual type still rejects blank paths', form: { pem: '', key: '' } },
    { n: 8, title: 'explicit manual type still rejects blank paths', form: { type: '1', pem: '', key: '' } },
  ];

  for (const c of MANUAL_ROWS) {
    test(`b7-${c.n} ${c.title}`, async ({ page }) => {
      const domain = `e727-${c.n}.example.com`;
      let stored = null;
      try {
        await evidence(`b7-${c.n}`, B7_KEYS, async (row) => {
          stored = await storedManual(page, domain);
          row.before = { pem: stored.pem, key: stored.key };
          const messages = await messagesOf(page);
          const response = await submitEdit(page, row, stored.id, { domain, ...c.form });
          expect(row.status).toBe(200);
          expect(response.success).toBe(false);
          expect(response.msg).toBe(messages['commonStr.IncompleteEntry']);
          expectPaths(row.detail, 1, stored.pem, stored.key);
        });
      } finally {
        await removeCerts(page, [stored && stored.id]);
        fs.rmSync(path.join(TEST_DATA_DIR, 'cert', domain), { recursive: true, force: true });
      }
    });
  }

  /** 第 9 列：手動憑證經 /api/cert/addOver（超管 token）改成 type=0、dnsType=ali、兩欄 "" */
  test('b7-9 api type change from manual keeps stored paths', async ({ page }) => {
    const domain = 'e727-9.example.com';
    const name = 'e727api' + randomBytes(4).toString('hex');
    const pass = 'E727-' + randomBytes(12).toString('hex');
    let stored = null;
    let root = null;
    let adminId = null;
    let api = null;
    try {
      await evidence('b7-9', B7_KEYS, async (row) => {
        stored = await storedManual(page, domain);
        row.before = { pem: stored.pem, key: stored.key };
        root = await loginAs(TEST_ADMIN, TEST_PASS);
        expect(root).not.toBeNull();
        const added = await json(await apiPost(root, '/adminPage/admin/addOver', { form: { name, api: 'true', type: '0' } }));
        expect(added.success, JSON.stringify(added)).toBe(true);
        adminId = await adminIdByName(root, name);
        expect(adminId).toBeTruthy();
        const changed = await json(await apiPost(root, '/adminPage/admin/changePassOver', { form: { id: adminId, pass, auth: 'false' } }));
        expect(changed.success).toBe(true);
        const anonymous = await request.newContext({ baseURL: BASE_URL });
        let token;
        try {
          const got = await json(await anonymous.post('/token/getToken', { form: { name, pass } }));
          expect(got.success, JSON.stringify(got)).toBe(true);
          token = got.obj.token;
        } finally {
          await anonymous.dispose();
        }
        api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token } });
        row.form = { id: stored.id, domain, type: '0', dnsType: 'ali', pem: '', key: '' };
        const response = await api.post('/api/cert/addOver', { form: row.form });
        row.status = response.status();
        row.response = await json(response);
        await detail(page, stored.id, row);
        expect(row.status).toBe(200);
        expect(row.response.success, JSON.stringify(row.response)).toBe(true);
        expectPaths(row.detail, 0, stored.pem, stored.key);
      });
    } finally {
      if (api) await api.dispose();
      if (root) {
        try {
          if (adminId) await apiPost(root, '/adminPage/admin/del', { form: { id: adminId } });
        } finally {
          await root.dispose();
        }
      }
      await removeCerts(page, [stored && stored.id]);
      fs.rmSync(path.join(TEST_DATA_DIR, 'cert', domain), { recursive: true, force: true });
    }
  });

  /** 第 11 列：新增，不帶 id、兩欄 ""；對照筆兩欄不變 */
  test('b7-11 insert stores blank paths as sent', async ({ page }) => {
    const otherDomain = 'e727-11.example.com';
    const domain = 'e727-new.example.com';
    let otherId = null;
    let id = null;
    try {
      await evidence('b7-11', [...B7_KEYS, 'otherBefore', 'otherAfter'], async (row) => {
        otherId = await storedAcme(page, otherDomain);
        row.otherBefore = await detail(page, otherId, {});
        row.form = { domain, type: '0', pem: '', key: '' };
        const response = await addOver(page, row.form);
        row.status = response.status();
        row.response = await json(response);
        id = row.response && row.response.obj ? row.response.obj.id : null;
        await detail(page, id, row);
        row.otherAfter = await detail(page, otherId, {});
        expect(row.status).toBe(200);
        expect(row.response.success, JSON.stringify(row.response)).toBe(true);
        expectPaths(row.detail, 0, '', '');
        expectPaths(row.otherAfter, 0, OLD_PEM, OLD_KEY);
        expect(row.otherAfter).toEqual(row.otherBefore);
      });
    } finally {
      await removeCerts(page, [id, otherId]);
    }
  });
});

/** 解 zip 的中央目錄：回原始項目數 total 與逐項的名稱、位元組（同名項目不會互相覆蓋） */
function zipEntries(bytes) {
  const end = bytes.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('not a zip (length ' + bytes.length + ')');
  const total = bytes.readUInt16LE(end + 10);
  const entries = [];
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < total; i++) {
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    const local = bytes.readUInt32LE(at + 42);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + bytes.readUInt32LE(at + 20));
    entries.push({ name, bytes: Buffer.from(bytes.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(data) : data) });
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return { total, entries };
}

function summary(buffer) {
  return { length: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') };
}

function tempNames() {
  const dir = path.join(TEST_DATA_DIR, 'temp');
  if (!fs.existsSync(dir)) return [];
  if (!fs.statSync(dir).isDirectory()) return { notDirectory: true };
  return fs.readdirSync(dir).sort();
}

test.describe('E-727 certificate download in memory', () => {
  test('download over http leaves home temp untouched', async ({ page }) => {
    await login(page);
    const domain = 'e727-download.example.com';
    let stored = null;
    try {
      await evidence('b4-download', ['tempBefore', 'status', 'contentType', 'contentDisposition', 'total', 'entries', 'tempAfter'], async (row) => {
        stored = await storedManual(page, domain);
        const sources = { 'e727.pem': fs.readFileSync(stored.pem), 'e727.key': fs.readFileSync(stored.key) };
        row.tempBefore = tempNames();
        // 用 Node 的 fetch 送：私鑰位元組不進 Playwright 的 trace；只記名稱、長度與 SHA-256
        const cookies = await page.context().cookies(BASE_URL);
        const target = new URL('/adminPage/cert/download', BASE_URL);
        target.searchParams.set('id', stored.id);
        const response = await fetch(target, {
          headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') },
        });
        const bytes = Buffer.from(await response.arrayBuffer());
        row.status = response.status;
        row.contentType = response.headers.get('content-type');
        row.contentDisposition = response.headers.get('content-disposition');
        const zip = zipEntries(bytes);
        row.total = zip.total;
        row.entries = zip.entries.map((e) => ({ name: e.name, ...summary(e.bytes) }));
        row.tempAfter = tempNames();

        expect(row.status).toBe(200);
        expect(row.contentType.split(';')[0].trim()).toBe('application/octet-stream');
        expect(row.contentDisposition).toContain('cert.zip');
        expect(zip.total).toBe(2);
        expect(zip.entries.length).toBe(2);
        expect(new Set(zip.entries.map((e) => e.name)).size).toBe(2);
        expect(zip.entries.map((e) => e.name).sort()).toEqual(['e727.key', 'e727.pem']);
        for (const entry of zip.entries) {
          expect(entry.bytes.equals(sources[entry.name]), entry.name).toBe(true);
        }
        expect(row.tempAfter).toEqual(row.tempBefore);
      });
    } finally {
      await removeCerts(page, [stored && stored.id]);
      fs.rmSync(path.join(TEST_DATA_DIR, 'cert', domain), { recursive: true, force: true });
    }
  });
});
