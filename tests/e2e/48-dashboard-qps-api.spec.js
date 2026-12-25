/**
 * E-485：首頁全站 QPS 的 API 契約。E2E 的獨立 server 沒有 nginx，監控端點不會套用，
 * 一律回 unavailable 與原因代碼，不帶 data；重試與停用只收 POST 並要 CSRF token。
 * 監控狀態存在共用的資料庫裡，改過狀態的測試結束時一律按重試還原成 pending。
 */
const { test, expect } = require('@playwright/test');
const http = require('http');
const path = require('path');
const { randomUUID } = require('crypto');
const { TEST_DATA_DIR, login, csrfHeaders, csrfPost, projectVersion } = require('./helpers');
const { fixturePass } = require('./test-env');

const QPS = '/adminPage/dashboard/qps';
const RETRY = '/adminPage/dashboard/qpsRetry';
const DISABLE = '/adminPage/dashboard/qpsDisable';
// 沒有 nginx 時 pending 狀態可能的原因：排程還沒做過預檢是 pendingChanges，做過之後是 nginxNotRunning
const PENDING_REASONS = ['pendingChanges', 'nginxNotRunning'];
// URL-safe 且長度 32 以上的字串，監控 token 的格式
const TOKEN_LIKE = /[A-Za-z0-9_-]{32,}/;

/** 讀 JSON 並確認 success，回傳 obj */
async function okObj(res) {
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

/** 不可用的區段只有 status 與 reason 兩個鍵，沒有 data */
function expectUnavailable(section, reasons) {
  expect(Object.keys(section).sort()).toEqual(['reason', 'status']);
  expect(section.status).toBe('unavailable');
  expect(reasons).toContain(section.reason);
}

async function getQps(page) {
  return okObj(await page.request.get(QPS));
}

async function retry(page) {
  return okObj(await csrfPost(page, RETRY));
}

async function disable(page) {
  return okObj(await csrfPost(page, DISABLE));
}

/** 從測試用 SQLite 讀監控 token；讀不到回 null */
function readMonitorToken() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(TEST_DATA_DIR, 'sqlite.db'), { readOnly: true, timeout: 5000 });
  try {
    const row = db.prepare('SELECT value FROM setting WHERE key = ?').get('qpsMonitorToken');
    return row ? row.value : null;
  } finally {
    db.close();
  }
}

test.describe('首頁 QPS API（E-485）', () => {
  test('未登入時三個端點都導向登入頁，不回資料', async ({ playwright, baseURL }) => {
    const anon = await playwright.request.newContext({ baseURL });
    try {
      const responses = [
        await anon.get(QPS, { maxRedirects: 0 }),
        await anon.post(RETRY, { maxRedirects: 0 }),
        await anon.post(DISABLE, { maxRedirects: 0 }),
      ];
      for (const res of responses) {
        expect(res.status()).toBe(302);
        expect(res.headers()['location']).toMatch(/\/adminPage\/login$/);
        expect(await res.text()).not.toContain('reason');
      }
    } finally {
      await anon.dispose();
    }
  });

  test.describe('已登入', () => {
    test.beforeEach(async ({ page }) => {
      await login(page);
    });

    test('GET qps 回 unavailable 與 pending 類原因，只有 status 與 reason', async ({ page }) => {
      const res = await page.request.get(QPS);
      const text = await res.text();
      const obj = await okObj(res);
      expectUnavailable(obj, PENDING_REASONS);
      expect(text).not.toMatch(TOKEN_LIKE);
    });

    test('回應不含資料庫裡的監控 token', async ({ page }) => {
      test.skip(process.env.E2E_DB === 'postgresql', '只在 SQLite 模式讀得到測試資料庫');
      const token = readMonitorToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{32,128}$/);
      try {
        const texts = [
          await (await page.request.get(QPS)).text(),
          await (await page.request.get('/adminPage/dashboard/snapshot?seconds=3600')).text(),
          await (await csrfPost(page, DISABLE)).text(),
          await (await csrfPost(page, RETRY)).text(),
        ];
        for (const text of texts) {
          expect(text).not.toContain(token);
        }
      } finally {
        await retry(page);
      }
    });

    test('重試與停用用 GET 回 405，POST 不帶 token 回 403，狀態不變', async ({ page }) => {
      // 先讓原因固定下來，避免排程在中途做預檢改變原因
      const before = await retry(page);
      expectUnavailable(before, ['nginxNotRunning']);
      for (const action of [RETRY, DISABLE]) {
        const get = await page.request.get(action, { maxRedirects: 0 });
        expect(get.status()).toBe(405);
        expect(get.headers()['allow']).toBe('POST');

        const missing = await page.request.post(action, { maxRedirects: 0 });
        expect(missing.status()).toBe(403);

        const wrong = await page.request.post(action, { headers: { 'X-CSRF-Token': 'not-the-token' }, maxRedirects: 0 });
        expect(wrong.status()).toBe(403);
      }
      expect(await getQps(page)).toEqual(before);
    });

    test('snapshot 的 qps 區段與 GET qps 相同，帶站台篩選也相同', async ({ page }) => {
      const serverName = `e485-qps-${randomUUID().slice(0, 8)}.e2e.test`;
      const serverJson = JSON.stringify({ proxyType: 0, serverName, listen: '18992', enable: true, def: 0 });
      await okObj(await csrfPost(page, '/adminPage/server/addOver', { form: { serverJson, serverParamJson: '[]', locationJson: '[]' } }));
      const servers = await okObj(await page.request.get('/adminPage/dashboard/servers'));
      const created = servers.find((s) => s.name === serverName);
      expect(created, JSON.stringify(servers)).toBeTruthy();
      try {
        const qps = await retry(page);
        expectUnavailable(qps, ['nginxNotRunning']);
        const all = await okObj(await page.request.get('/adminPage/dashboard/snapshot?seconds=3600'));
        const one = await okObj(await page.request.get(`/adminPage/dashboard/snapshot?seconds=3600&serverId=${encodeURIComponent(created.id)}`));
        expect(one.serverId).toBe(created.id);
        expect(all.qps).toEqual(qps);
        expect(one.qps).toEqual(qps);
        expect(await getQps(page)).toEqual(qps);
      } finally {
        await okObj(await csrfPost(page, '/adminPage/server/del', { form: { id: created.id } }));
      }
    });

    test('停用後回 disabled，重試後回到 nginxNotRunning', async ({ page }) => {
      try {
        const disabled = await disable(page);
        expectUnavailable(disabled, ['disabled']);
        expect(await getQps(page)).toEqual(disabled);
        // 已停用時再停用不改變結果
        expect(await disable(page)).toEqual(disabled);

        const retried = await retry(page);
        expectUnavailable(retried, ['nginxNotRunning']);
        expect(await getQps(page)).toEqual(retried);
      } finally {
        await retry(page);
      }
    });

    test('切到遠端節點時回 remoteNode，重試與停用不改本機狀態', async ({ page }) => {
      // 本機回環的假遠端節點：回應新增節點及切換前的版本探測
      const stub = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/adminPage/remote/version')) {
          res.end(JSON.stringify({ version: projectVersion(), nginx: 0 }));
        } else if (req.url.startsWith('/adminPage/login/getCredit')) {
          res.end(JSON.stringify({ success: true, obj: { creditKey: 'e485-loopback-only', system: 'Linux' } }));
        } else {
          res.statusCode = 404;
          res.end('{}');
        }
      });
      await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
      const port = stub.address().port;
      let remoteId;
      try {
        await okObj(await csrfPost(page, '/adminPage/remote/addOver', {
          form: { ip: '127.0.0.1', port, protocol: 'http', name: 'stub', pass: fixturePass('stub'), code: '', auth: '', descr: `e485-${randomUUID()}` },
        }));
        const remotes = await (await page.request.get('/adminPage/remote/allTable')).json();
        remoteId = remotes.data.find((r) => r.ip === '127.0.0.1' && r.port === port).id;

        const local = await retry(page);
        expectUnavailable(local, ['nginxNotRunning']);

        await okObj(await csrfPost(page, '/adminPage/remote/change', { form: { id: remoteId } }));
        expectUnavailable(await getQps(page), ['remoteNode']);
        expectUnavailable(await disable(page), ['remoteNode']);
        await okObj(await csrfPost(page, '/adminPage/remote/change', { form: { id: 'local' } }));
        // 停用沒有執行：本機仍是 nginxNotRunning
        expect(await getQps(page)).toEqual(local);

        const disabled = await disable(page);
        expectUnavailable(disabled, ['disabled']);
        await okObj(await csrfPost(page, '/adminPage/remote/change', { form: { id: remoteId } }));
        expectUnavailable(await retry(page), ['remoteNode']);
        await okObj(await csrfPost(page, '/adminPage/remote/change', { form: { id: 'local' } }));
        // 重試沒有執行：本機仍是 disabled
        expect(await getQps(page)).toEqual(disabled);
      } finally {
        await csrfPost(page, '/adminPage/remote/change', { form: { id: 'local' } });
        if (remoteId) await csrfPost(page, '/adminPage/remote/del', { form: { id: remoteId } });
        await retry(page);
        await new Promise((resolve) => stub.close(resolve));
      }
    });
  });
});
