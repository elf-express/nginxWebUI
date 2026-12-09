/**
 * E-529：仍被 TCP/UDP 反向代理引用的 TCP/UDP 負載均衡不可改成 HTTP 類型（API insertOrUpdate、後台 addOver、後台 saveBlock），
 * API 不帶 proxyType 的部分欄位更新不擋；反向代理 proxyType 只接受 0、1、2，負載均衡只接受 0、1。
 * E-530：改類型被擋時用專用訊息（不是刪除的那一則）；後台 setEnable 只更新 enable，夾帶的其他欄位忽略。
 */
const { test, expect, request } = require('@playwright/test');
const { BASE_URL, TEST_ADMIN, TEST_PASS, TEST_CAPTCHA, apiPost } = require('./helpers');

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');

const API_ADMIN = { name: 'e529-api', pass: 'E529-api-pass' };

test.describe('負載均衡類型降級檢查與 proxyType 合法值（E-529）', () => {
  let root; // 超管 session：建立 API 帳號、打後台路由
  let api; // 帶 token header 的對外 API context
  let apiAdminId;
  const serverIds = [];
  const upstreamIds = [];

  const call = async (path, form) => (await api.post(path, { form })).json();
  const admin = async (path, form) => (await apiPost(root, path, { form })).json();

  test.beforeAll(async () => {
    root = await request.newContext({ baseURL: BASE_URL });
    await root.get('/adminPage/login/getCode');
    const loggedIn = await (await root.post('/adminPage/login/login', {
      form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), authCode: b64('') },
    })).json();
    expect(loggedIn.success).toBe(true);

    const added = await admin('/adminPage/admin/addOver', { name: API_ADMIN.name, api: 'true', type: '0' });
    expect(added.success).toBe(true);
    const html = await (await root.get('/adminPage/admin?limit=1000')).text();
    const match = html.match(new RegExp(`value="([^"]+)">\\s*</td>\\s*<td>${API_ADMIN.name}</td>`));
    expect(match).toBeTruthy();
    apiAdminId = match[1];
    const changed = await admin('/adminPage/admin/changePassOver', { id: apiAdminId, pass: API_ADMIN.pass, auth: 'false' });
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

  async function newTcpServer(listen, proxyUpstreamId) {
    const res = await call('/api/server/insertOrUpdate', { listen, proxyType: 1, proxyUpstreamId });
    expect(res.success, JSON.stringify(res)).toBe(true);
    serverIds.push(res.obj.id);
    return res.obj.id;
  }

  async function upstreamById(id) {
    const page = await call('/api/upstream/getPage', { current: 1, limit: 1000 });
    return page.obj.records.find((u) => u.id === id);
  }

  const addOverForm = (id, name, proxyType) => ({
    upstreamJson: JSON.stringify({ id, name, proxyType, tactics: '' }),
    upstreamParamJson: '[]',
    upstreamServerJson: '[]',
  });

  test('被 TCP 反向代理引用的負載均衡：API、後台一般編輯、後台區塊編輯都不能改成 HTTP', async () => {
    const used = await newUpstream('e529_used_up', 1);
    await newTcpServer('15291', used);

    const viaApi = await call('/api/upstream/insertOrUpdate', { id: used, name: 'e529_used_up', proxyType: 0 });
    const viaAddOver = await admin('/adminPage/upstream/addOver', addOverForm(used, 'e529_used_up', 0));
    const viaBlock = await admin('/adminPage/upstream/saveBlock', {
      id: used, name: 'e529_used_up', proxyType: 0, rawContent: 'server 127.0.0.1:18291;', convertLegacy: true,
    });

    for (const [entry, res] of [['api', viaApi], ['addOver', viaAddOver], ['saveBlock', viaBlock]]) {
      expect(res.success, entry).toBe(false);
      expect(res.msg, entry).toContain('TCP 15291');
    }
    expect(await upstreamById(used)).toMatchObject({ name: 'e529_used_up', proxyType: 1 });

    // E-530：三個入口同一則「無法改成 HTTP 類型」訊息，和刪除被擋的訊息不同
    expect(viaAddOver.msg).toBe(viaApi.msg);
    expect(viaBlock.msg).toBe(viaApi.msg);
    expect(viaApi.msg).toContain('HTTP');
    const refusedDelete = await call('/api/upstream/delete', { id: used });
    expect(refusedDelete.success).toBe(false);
    expect(refusedDelete.msg).toContain('TCP 15291');
    expect(refusedDelete.msg).not.toBe(viaApi.msg);
    expect(refusedDelete.msg).not.toContain('HTTP');
  });

  test('後台 setEnable 只更新 enable，夾帶的 proxyType 等欄位被忽略（E-530）', async () => {
    const streamUpstream = await newUpstream('e530_enable_up', 1);
    const tcp = await newTcpServer('15301', streamUpstream);
    const serverById = async () => (await call('/api/server/getPage', { current: 1, limit: 1000 })).obj.records.find((s) => s.id === tcp);
    expect((await serverById()).enable).toBe(true);

    const res = await admin('/adminPage/server/setEnable', { id: tcp, enable: 0, proxyType: 3, proxyUpstreamId: 'e530-no-such', listen: '15302' });

    expect(res.success).toBe(true);
    expect(await serverById()).toMatchObject({ enable: false, proxyType: 1, proxyUpstreamId: streamUpstream, listen: '15301' });

    // 前端開關實際送的參數（只有 id 與 enable）照常運作
    expect((await admin('/adminPage/server/setEnable', { id: tcp, enable: 1 })).success).toBe(true);
    expect((await serverById()).enable).toBe(true);
  });

  test('API 不帶 proxyType 的部分欄位更新成功，類型不變', async () => {
    const used = await newUpstream('e529_partial_up', 1);
    await newTcpServer('15292', used);

    const res = await call('/api/upstream/insertOrUpdate', { id: used, name: 'e529_partial_up', descr: 'e529 descr only' });

    expect(res.success, JSON.stringify(res)).toBe(true);
    expect(await upstreamById(used)).toMatchObject({ proxyType: 1, descr: 'e529 descr only' });
  });

  test('沒被引用的 TCP/UDP 負載均衡照常改成 HTTP', async () => {
    const viaApi = await newUpstream('e529_free_api', 1);
    const viaAddOver = await newUpstream('e529_free_addover', 1);
    const viaBlock = await newUpstream('e529_free_block', 1);

    expect((await call('/api/upstream/insertOrUpdate', { id: viaApi, name: 'e529_free_api', proxyType: 0 })).success).toBe(true);
    expect((await admin('/adminPage/upstream/addOver', addOverForm(viaAddOver, 'e529_free_addover', 0))).success).toBe(true);
    const block = await admin('/adminPage/upstream/saveBlock', {
      id: viaBlock, name: 'e529_free_block', proxyType: 0, rawContent: 'server 127.0.0.1:18293;', convertLegacy: true,
    });
    expect(block.success, JSON.stringify(block)).toBe(true);

    for (const id of [viaApi, viaAddOver, viaBlock]) {
      expect((await upstreamById(id)).proxyType).toBe(0);
    }
  });

  test('反向代理 proxyType 不是 0、1、2 時，API 與後台都拒絕且不寫入', async () => {
    const streamUpstream = await newUpstream('e529_stream_up', 1);

    for (const proxyType of [3, -1]) {
      const viaApi = await call('/api/server/insertOrUpdate', { listen: '15294', proxyType, proxyUpstreamId: streamUpstream });
      expect(viaApi.success, `api proxyType=${proxyType}`).toBe(false);
      const viaAdmin = await admin('/adminPage/server/addOver', {
        serverJson: JSON.stringify({ proxyType, proxyUpstreamId: streamUpstream, listen: '15294', enable: true }),
        serverParamJson: '[]',
        locationJson: '[]',
      });
      expect(viaAdmin.success, `admin proxyType=${proxyType}`).toBe(false);
      expect(viaAdmin.msg).toBe(viaApi.msg);
    }
    const listens = (await call('/api/server/getPage', { current: 1, limit: 1000 })).obj.records.map((s) => s.listen);
    expect(listens).not.toContain('15294');

    // 既有的 TCP 反向代理也不能被改成非法值
    const tcp = await newTcpServer('15295', streamUpstream);
    expect((await call('/api/server/insertOrUpdate', { id: tcp, proxyType: 3 })).success).toBe(false);
    const saved = (await call('/api/server/getPage', { current: 1, limit: 1000 })).obj.records.find((s) => s.id === tcp);
    expect(saved.proxyType).toBe(1);
  });

  test('負載均衡 proxyType 不是 0、1 時，API 與後台一般編輯都拒絕且不寫入', async () => {
    const viaApi = await call('/api/upstream/insertOrUpdate', { name: 'e529_bad_api', proxyType: 2 });
    const viaAddOver = await admin('/adminPage/upstream/addOver', addOverForm('', 'e529_bad_addover', 3));

    expect(viaApi.success).toBe(false);
    expect(viaAddOver.success).toBe(false);
    expect(viaAddOver.msg).toBe(viaApi.msg);
    const names = (await call('/api/upstream/getPage', { current: 1, limit: 1000 })).obj.records.map((u) => u.name);
    expect(names).not.toContain('e529_bad_api');
    expect(names).not.toContain('e529_bad_addover');
  });
});
