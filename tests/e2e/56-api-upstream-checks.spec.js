/**
 * E-528：對外 token API 補上 E-527 的檢查 —— TCP/UDP 反向代理必須指向 TCP/UDP 負載均衡（以合併後的結果判斷），
 * 被 TCP/UDP 反向代理引用的負載均衡不可刪除；並確認已無呼叫點的 HTTP 參數頁 addTemplate 路由已移除。
 */
const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, apiPost, adminIdByName } = require('./helpers');
const { fixturePass } = require('./test-env');

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

const API_ADMIN = { name: 'e528-api', pass: fixturePass('e528-api-pass') };
const HINT = /TCP\/UDP/;

test.describe('對外 API 的 TCP/UDP 負載均衡檢查（E-528）', () => {
  let root; // 超管 session：建立 API 帳號、打後台路由
  let api; // 帶 token header 的對外 API context
  let apiAdminId;
  const serverIds = [];
  const upstreamIds = [];

  const call = async (path, form) => (await api.post(path, { form })).json();

  test.beforeAll(async () => {
    root = await request.newContext({ baseURL: BASE_URL });
    await root.get('/adminPage/login/getCode');
    const loggedIn = await (await root.post('/adminPage/login/login', {
      form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), authCode: b64('') },
    })).json();
    expect(loggedIn.success).toBe(true);

    const added = await (await apiPost(root, '/adminPage/admin/addOver', { form: { name: API_ADMIN.name, api: 'true', type: '0' } })).json();
    expect(added.success).toBe(true);
    apiAdminId = await adminIdByName(root, API_ADMIN.name);
    expect(apiAdminId).toBeTruthy();
    const changed = await (await apiPost(root, '/adminPage/admin/changePassOver', { form: { id: apiAdminId, pass: API_ADMIN.pass, auth: 'false' } })).json();
    expect(changed.success).toBe(true);

    const anonymous = await request.newContext({ baseURL: BASE_URL });
    const token = await (await anonymous.post('/token/getToken', { form: { name: API_ADMIN.name, pass: API_ADMIN.pass } })).json();
    await anonymous.dispose();
    expect(token.success, JSON.stringify(token)).toBe(true);
    api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { token: token.obj.token } });
  });

  test.afterAll(async () => {
    for (const id of serverIds) await call('/api/server/delete', { id });
    for (const id of upstreamIds) await call('/api/upstream/delete', { id });
    if (apiAdminId) await apiPost(root, '/adminPage/admin/del', { form: { id: apiAdminId } });
    await api?.dispose();
    await root.dispose();
  });

  async function newUpstream(name, proxyType) {
    const res = await call('/api/upstream/insertOrUpdate', { name, proxyType });
    expect(res.success, JSON.stringify(res)).toBe(true);
    upstreamIds.push(res.obj.id);
    return res.obj.id;
  }

  async function listens() {
    const page = await call('/api/server/getPage', { current: 1, limit: 1000 });
    return page.obj.records.map((s) => s.listen);
  }

  test('TCP 反向代理的負載均衡是空的、不存在、或 HTTP 類型時，API 拒絕且不寫入', async () => {
    const httpUpstream = await newUpstream('e528_http_up', 0);

    for (const proxyUpstreamId of ['', 'e528-no-such-upstream', httpUpstream]) {
      const res = await call('/api/server/insertOrUpdate', { listen: '15281', proxyType: 1, proxyUpstreamId });
      expect(res.success, `proxyUpstreamId=${proxyUpstreamId}`).toBe(false);
      expect(res.msg).toMatch(HINT);
    }
    // 完全不帶 proxyUpstreamId 也一樣
    const missing = await call('/api/server/insertOrUpdate', { listen: '15281', proxyType: 2 });
    expect(missing.success).toBe(false);
    expect(await listens()).not.toContain('15281');
  });

  test('部分欄位更新以合併後的結果檢查：只帶 id+proxyType 被擋，只帶 id+descr 成功', async () => {
    // HTTP 反向代理照常新增，不檢查負載均衡
    const http = await call('/api/server/insertOrUpdate', { listen: '15282', proxyType: 0 });
    expect(http.success, JSON.stringify(http)).toBe(true);
    serverIds.push(http.obj.id);

    const switched = await call('/api/server/insertOrUpdate', { id: http.obj.id, proxyType: 1 });
    expect(switched.success).toBe(false);
    expect(switched.msg).toMatch(HINT);

    const streamUpstream = await newUpstream('e528_stream_up', 1);
    const tcp = await call('/api/server/insertOrUpdate', { listen: '15283', proxyType: 1, proxyUpstreamId: streamUpstream });
    expect(tcp.success, JSON.stringify(tcp)).toBe(true);
    serverIds.push(tcp.obj.id);

    const described = await call('/api/server/insertOrUpdate', { id: tcp.obj.id, descr: 'e528 descr only' });
    expect(described.success, JSON.stringify(described)).toBe(true);

    const records = (await call('/api/server/getPage', { current: 1, limit: 1000 })).obj.records;
    const savedHttp = records.find((s) => s.id === http.obj.id);
    expect(savedHttp.proxyType).toBe(0);
    const savedTcp = records.find((s) => s.id === tcp.obj.id);
    expect(savedTcp).toMatchObject({ listen: '15283', proxyType: 1, proxyUpstreamId: streamUpstream, descr: 'e528 descr only' });
  });

  test('被 TCP 反向代理引用的負載均衡，API 拒絕刪除並列出引用者；解除引用後可刪', async () => {
    const used = await newUpstream('e528_used_up', 1);
    const tcp = await call('/api/server/insertOrUpdate', { listen: '15284', proxyType: 1, proxyUpstreamId: used });
    expect(tcp.success, JSON.stringify(tcp)).toBe(true);

    const refused = await call('/api/upstream/delete', { id: used });
    expect(refused.success).toBe(false);
    expect(refused.msg).toContain('TCP 15284');
    const names = (await call('/api/upstream/getPage', { current: 1, limit: 1000 })).obj.records.map((u) => u.name);
    expect(names).toContain('e528_used_up');

    expect((await call('/api/server/delete', { id: tcp.obj.id })).success).toBe(true);
    const removed = await call('/api/upstream/delete', { id: used });
    expect(removed.success).toBe(true);
    upstreamIds.splice(upstreamIds.indexOf(used), 1);
    const after = (await call('/api/upstream/getPage', { current: 1, limit: 1000 })).obj.records.map((u) => u.name);
    expect(after).not.toContain('e528_used_up');
  });

  // E-581：負載節點的 port 在 API 入口被明確拒絕，不會寫入
  test('insertOrUpdateServer 的非數字 port 在參數綁定階段回 400，且不寫入節點', async () => {
    const upstreamId = await newUpstream('e581_bad_port_up', 0);

    const res = await api.post('/api/upstream/insertOrUpdateServer', { form: { upstreamId, server: '10.58.1.1', port: '80abc' } });
    expect(res.status()).toBe(400);

    const nodes = (await call('/api/upstream/getServerByUpstreamId', { upstreamId })).obj;
    expect(nodes.map((n) => n.server)).not.toContain('10.58.1.1');
  });

  test('insertOrUpdateServer 的 port 超出 1–65535 時回失敗訊息，且不寫入節點', async () => {
    const upstreamId = await newUpstream('e581_range_port_up', 0);

    const res = await call('/api/upstream/insertOrUpdateServer', { upstreamId, server: '10.58.1.2', port: '70000' });
    expect(res.success).toBe(false);
    expect(res.msg).toContain('port');

    const nodes = (await call('/api/upstream/getServerByUpstreamId', { upstreamId })).obj;
    expect(nodes.map((n) => n.server)).not.toContain('10.58.1.2');
  });

  // E-586：param 會原樣寫進 nginx.conf，含換行與分號的值不可經 API 注入跨行指令
  test('insertOrUpdateServer 的 param 含換行注入時回失敗訊息，且不寫入節點', async () => {
    const upstreamId = await newUpstream('e586_param_up', 0);

    const res = await call('/api/upstream/insertOrUpdateServer', {
      upstreamId, server: '10.58.6.1', port: '8080', param: 'down;\nproxy_pass http://evil;#',
    });
    expect(res.success).toBe(false);
    expect(res.msg).toContain('param');

    const nodes = (await call('/api/upstream/getServerByUpstreamId', { upstreamId })).obj;
    expect(nodes.map((n) => n.server)).not.toContain('10.58.6.1');
  });

  // E-612：upstreamId 指向不存在的 upstream 時不可存成孤兒節點
  test('insertOrUpdateServer 的 upstreamId 不存在時回失敗訊息，且不寫入節點', async () => {
    const upstreamId = 'e612-no-such-upstream';

    const res = await call('/api/upstream/insertOrUpdateServer', { upstreamId, server: '10.58.1.9', port: '8080' });
    expect(res.success).toBe(false);
    expect(res.msg).toMatch(/ upstreamId$/);

    const nodes = (await call('/api/upstream/getServerByUpstreamId', { upstreamId })).obj;
    expect(nodes).toHaveLength(0);
  });

  test('後台 addOver 拒絕不合格的節點 port，不新增 upstream、也不動既有節點（E-581）', async () => {
    const admin = async (form) => (await apiPost(root, '/adminPage/upstream/addOver', { form })).json();
    const upstreamJson = (id, name) => JSON.stringify({ id, name, proxyType: 0, tactics: '' });
    const serversJson = (port) => JSON.stringify([{ server: '10.58.1.3', port, status: 'none', enable: 1 }]);
    const names = async () => (await call('/api/upstream/getPage', { current: 1, limit: 1000 })).obj.records.map((u) => u.name);

    for (const port of ['80abc', 'abc', ' 80']) {
      const res = await admin({ upstreamJson: upstreamJson('', 'e581_admin_bad'), upstreamParamJson: '[]', upstreamServerJson: serversJson(port) });
      expect(res.success, `port=${JSON.stringify(port)}`).toBe(false);
      expect(res.msg).toMatch(/ port$/);
    }
    expect(await names()).not.toContain('e581_admin_bad');

    const id = await newUpstream('e581_admin_keep', 0);
    const added = await call('/api/upstream/insertOrUpdateServer', { upstreamId: id, server: '10.58.1.4', port: '8080' });
    expect(added.success, JSON.stringify(added)).toBe(true);
    const edited = await admin({ upstreamJson: upstreamJson(id, 'e581_admin_renamed'), upstreamParamJson: '[]', upstreamServerJson: serversJson('80abc') });
    expect(edited.success).toBe(false);
    expect(await names()).toContain('e581_admin_keep');
    const nodes = (await call('/api/upstream/getServerByUpstreamId', { upstreamId: id })).obj;
    expect(nodes.map((n) => [n.server, n.port])).toEqual([['10.58.1.4', 8080]]);
  });

  test('HTTP 參數頁的 addTemplate 路由已移除，Stream 的 addTemplate 仍可用', async () => {
    const post = (section) => apiPost(root, `/adminPage/${section}/addTemplate`, { form: { templateId: 'e528-no-such-template' } });

    expect((await post('http')).status()).toBe(404);

    const stream = await post('stream');
    expect(stream.status()).toBe(200);
    expect((await stream.json()).success).toBe(true);
  });
});
