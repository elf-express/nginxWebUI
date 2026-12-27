/**
 * E-834：日誌清單端點（log/list），以及 tailData、down 只認清單裡的識別值、不收路徑。
 * JUnit 直接呼叫 controller，測不到登入、CSRF、creditKey 與遠端轉發這些過濾器規則，
 * 也測不到 down 回 null 時實際送出的 HTTP 狀態與內容，所以對打包後的 server 發真的請求。
 * 遠端節點用本機的假 HTTP 服務；nginxPath、手動日誌、節點與暫存檔都在 finally 還原。
 */
const { test, expect, request } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, TEST_DATA_DIR, BASE_URL, apiPost, loginAs, pageRecords } = require('./helpers');
const { fixturePass } = require('./test-env');
const { startRemoteStub } = require('./e547-remote-stub');

const LIST = '/adminPage/log/list';
let root, messages, dir;

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(TEST_DATA_DIR, 'e834-'));
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).not.toBeNull();
  messages = (await (await root.get('/adminPage/i18n')).json()).obj.messages;
});

test.afterEach(async () => {
  await root?.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function post(route, form = {}) {
  return (await apiPost(root, '/adminPage/' + route, { form })).json();
}

async function ok(response) {
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.obj;
}

/** nginxPath 指向內容是 conf 的暫存設定檔，跑完還原 */
async function withNginxConf(conf, run) {
  const original = (await ok(await root.get('/adminPage/conf/pageData'))).nginxPath;
  const file = path.join(dir, 'nginx.conf');
  fs.writeFileSync(file, conf);
  try {
    expect((await post('conf/saveCmd', { nginxPath: file })).success).toBe(true);
    await run();
  } finally {
    expect((await post('conf/saveCmd', { nginxPath: original })).success).toBe(true);
  }
}

const tailData = (id) => post('log/tailData', { id, guid: randomUUID() });
const download = (id) => root.get('/adminPage/log/down', { params: { id } });

/** 未登入 context 打 login/getCredit，拿到該帳號自己的 creditKey（同 105） */
async function creditKeyFor(anonymous, { name, pass }) {
  const encoded = (text) => Buffer.from(text).toString('base64');
  const twice = (value) => encoded(encoded(value));
  await anonymous.get('/adminPage/login/getRemoteCode');
  const credit = await ok(await anonymous.post('/adminPage/login/getCredit', {
    form: { name: twice(name), pass: twice(pass), code: twice(TEST_CAPTCHA), auth: '' },
  }));
  return credit.creditKey;
}

test('list returns four keys and manual logs in pageData order', async () => {
  const paths = ['b.log', 'c-error.log', 'a.log'].map((name) => path.join(dir, name));
  const stored = () => pageRecords(root, '/adminPage/log', 1000);
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  try {
    for (const file of paths) expect((await post('log/addOver', { path: file })).success).toBe(true);

    const { logs } = await ok(await root.get(LIST));

    for (const log of logs) expect(Object.keys(log).sort()).toEqual(['id', 'path', 'role', 'source']);
    // 別的測試可能留下手動日誌，只比對自己的 3 筆
    const own = (rows) => rows.filter((row) => paths.includes(row.path)).map((row) => row.id);
    expect(own(logs)).toHaveLength(3);
    expect(own(logs)).toEqual(own(await stored()));
    expect(logs.filter((log) => paths.includes(log.path)).every((log) => log.source === 'manual')).toBe(true);

    expect(await ok(await apiPost(root, LIST))).toEqual({ logs });
    // 沒有 session 也沒有 creditKey 時拿不到，證明下一個請求是靠 creditKey 通過
    expect(await (await anonymous.post(LIST)).text()).not.toContain(dir);
    const creditKey = await creditKeyFor(anonymous, { name: TEST_ADMIN, pass: TEST_PASS });
    const credited = await request.newContext({ baseURL: BASE_URL });
    try {
      expect(await ok(await credited.post(LIST, { form: { creditKey } }))).toEqual({ logs });
    } finally {
      await credited.dispose();
    }
  } finally {
    await anonymous.dispose();
    const ids = (await stored()).filter((row) => paths.includes(row.path)).map((row) => row.id);
    if (ids.length) expect((await post('log/del', { id: ids.join(',') })).success).toBe(true);
  }
});

test('auto logs come from the saved nginx conf', async () => {
  const access = path.join(dir, 'site.log');
  const error = path.join(dir, 'fail.log');
  fs.writeFileSync(access, 'access line\n');
  fs.writeFileSync(error, 'error line\n');
  await withNginxConf(`error_log ${error} warn;\nevents {}\nhttp {\n  access_log ${access};\n}\n`, async () => {
    const { logs } = await ok(await root.get(LIST));

    expect(logs.slice(0, 2)).toEqual([
      { id: expect.stringMatching(/^auto-/), path: access, source: 'auto', role: 'access' },
      { id: expect.stringMatching(/^auto-/), path: error, source: 'auto', role: 'error' },
    ]);
    expect(logs.slice(2).filter((log) => log.source === 'auto')).toEqual([]);
    const data = await tailData(logs[0].id);
    expect(data.success, JSON.stringify(data)).toBe(true);
    expect(data.obj).toEqual({ state: 'ready', path: access, lines: ['access line'], limit: 500, role: 'access' });
    expect((await tailData(logs[1].id)).obj.role).toBe('error');
    const file = await download(logs[0].id);
    expect(file.status()).toBe(200);
    expect(await file.text()).toBe('access line\n');
  });
});

test('a path or an unknown auto id is rejected', async () => {
  const listed = path.join(dir, 'site.log');
  fs.writeFileSync(listed, 'listed line\n');
  await withNginxConf(`events {}\nhttp {\n  access_log ${listed};\n}\n`, async () => {
    // 連清單裡日誌自己的路徑也不收，只收它的 id
    for (const id of ['/etc/hosts', 'auto-0000000000000000', listed]) {
      const data = await tailData(id);
      expect(data.success, id).toBe(false);
      expect(data.msg, id).toBe(messages['logStr.invalidId']);
      expect(data.obj ?? null, id).toBeNull();
      const file = await download(id);
      expect(file.status(), id).toBe(404);
      expect(await file.text(), id).not.toMatch(/localhost|listed line/);
    }
  });
});

test('remote mode forwards list to the node', async () => {
  const answer = { success: true, obj: { logs: [{ id: 'auto-node', path: '/node/access.log', source: 'auto', role: 'access' }] } };
  const stub = await startRemoteStub({
    handlers: {
      [LIST]: (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(answer));
      },
    },
  });
  let nodeId;
  try {
    expect((await post('remote/addOver', {
      protocol: 'http', ip: stub.host, port: stub.port, descr: path.basename(dir),
      name: 'stub-user', pass: fixturePass('stub-password'), code: TEST_CAPTCHA,
    })).success).toBe(true);
    const nodes = (await (await root.get('/adminPage/remote/allTable')).json()).data;
    nodeId = nodes.find((node) => node.ip === stub.host && node.port === stub.port).id;
    expect((await post('remote/change', { id: nodeId })).success).toBe(true);

    expect(await (await root.get(LIST)).json()).toEqual(answer);

    const forwarded = stub.calls.filter((call) => call.path === LIST);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].method).toBe('POST');
    expect(forwarded[0].form.creditKey).toBe('e547-stub');
  } finally {
    try {
      expect((await post('remote/change', { id: 'local' })).success).toBe(true);
      if (nodeId) expect((await post('remote/del', { id: nodeId })).success).toBe(true);
    } finally {
      await stub.close();
    }
  }
});
