/**
 * E-603：切到節點後，主控端轉發用的位址與 creditKey 都取自資料庫目前的那一列，不用切換當時的副本；
 * 節點已從資料庫刪除時不轉發，session 仍是遠端，明確切回才是本機（E-1010）。節點用假的 HTTP 服務，key 只用假值。
 */
const { test, expect } = require('@playwright/test');
const { TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, loginAs, apiPost } = require('./helpers');
const { startRemoteStub } = require('./e547-remote-stub');

const FORWARDED = '/adminPage/conf/checkBase';

let root;
let stubs = [];
let nodeIds = [];

test.beforeEach(async () => {
  root = await loginAs(TEST_ADMIN, TEST_PASS);
  expect(root).toBeTruthy();
});

test.afterEach(async () => {
  try {
    await remote('change', { id: 'local' });
    for (const id of nodeIds) await apiPost(root, '/adminPage/remote/del', { form: { id } });
  } finally {
    nodeIds = [];
    for (const stub of stubs) await stub.close();
    stubs = [];
    await root.dispose();
  }
});

async function remote(action, form) {
  const body = await (await apiPost(root, '/adminPage/remote/' + action, { form })).json();
  expect(body.success, `remote/${action} ${body.msg}`).toBe(true);
}

/** 起一個假節點；核發的 key 固定是 creditKey */
async function startNode(creditKey) {
  const stub = await startRemoteStub();
  stubs.push(stub);
  issueKey(stub, creditKey);
  return stub;
}

function issueKey(stub, creditKey) {
  stub.set('/adminPage/login/getCredit', (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, obj: { creditKey, system: 'Linux' } }));
  });
}

/** 新增節點，或帶 id 編輯節點（重新授權） */
function saveNode(stub, descr, id) {
  return remote('addOver', {
    protocol: 'http', ip: stub.host, port: String(stub.port), descr,
    name: 'stub-user', pass: 'stub-password', code: TEST_CAPTCHA, ...(id && { id }),
  });
}

/** 登記節點並切過去，回傳節點 id 與名稱 */
async function switchToNewNode(stub, label) {
  const descr = `e603-${label}-${stub.port}`;
  await saveNode(stub, descr);
  const rows = (await (await root.get('/adminPage/remote/allTable')).json()).data;
  const id = rows.find((row) => row.descr === descr).id;
  nodeIds.push(id);
  await remote('change', { id });
  expect(await localType()).toBe(descr);
  return { id, descr };
}

async function currentNode() {
  return (await (await root.get('/adminPage/shell/bootstrap')).json()).obj.node;
}

async function localType() {
  return (await currentNode()).label;
}

/** 以同一個 session 送一個會轉發的請求，不跟隨轉址 */
function forward() {
  return apiPost(root, FORWARDED, { maxRedirects: 0 });
}

const forwarded = (stub) => stub.calls.filter((call) => call.path === FORWARDED);

test('master forwards latest key', async () => {
  const stub = await startNode('k1');
  const node = await switchToNewNode(stub, 'latest');
  expect((await forward()).status()).toBe(200);
  expect(forwarded(stub).map((call) => call.form.creditKey)).toEqual(['k1']);

  issueKey(stub, 'k2');
  await saveNode(stub, node.descr, node.id);
  expect((await forward()).status()).toBe(200);
  expect(forwarded(stub).map((call) => call.form.creditKey)).toEqual(['k1', 'k2']);
});

test('deleted node stops forwarding until switched back', async () => {
  const stub = await startNode('k1');
  const node = await switchToNewNode(stub, 'deleted');

  // other 一直是本機的 session：刪節點，也用來看本機資料
  const other = await loginAs(TEST_ADMIN, TEST_PASS);
  const localBasics = async () => (await (await other.get('/adminPage/basic/pageData')).json()).obj.basicList;
  try {
    const deleted = await (await apiPost(other, '/adminPage/remote/del', { form: { id: node.id } })).json();
    expect(deleted.success).toBe(true);

    const before = stub.calls.length;
    const basics = await localBasics();
    expect(basics.length).toBeGreaterThan(0);
    // 第二次是使用者重送：第一次就切回本機的話，這筆會寫進本機
    for (const attempt of ['first', 'second']) {
      const response = await apiPost(root, '/adminPage/basic/addOver', { form: { name: `e1010_${attempt}`, value: '1' }, maxRedirects: 0 });
      expect(response.status(), attempt).toBe(302);
      expect(response.headers().location, attempt).toMatch(/\/adminPage\/login\/noServer$/);
      expect(await currentNode(), attempt).toEqual({ kind: 'remote', label: node.descr });
    }
    expect(await localBasics()).toEqual(basics);
    expect(stub.calls).toHaveLength(before);

    await remote('change', { id: 'local' });
    const local = (await (await root.get('/adminPage/i18n')).json()).obj.messages['remoteStr.local'];
    expect(local).toBeTruthy();
    expect(await currentNode()).toEqual({ kind: 'local', label: local });
    expect(stub.calls).toHaveLength(before);
  } finally {
    await other.dispose();
  }
});

test('master forwards to changed port', async () => {
  const oldStub = await startNode('k1');
  const node = await switchToNewNode(oldStub, 'moved');

  const newStub = await startNode('k2');
  await saveNode(newStub, node.descr, node.id);
  const before = oldStub.calls.length;
  expect((await forward()).status()).toBe(200);
  expect(forwarded(newStub).map((call) => call.form.creditKey)).toEqual(['k2']);
  expect(oldStub.calls).toHaveLength(before);
});
