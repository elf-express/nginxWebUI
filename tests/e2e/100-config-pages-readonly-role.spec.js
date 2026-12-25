/**
 * E-647 (E-724): config page writes are super-admin only.
 * Task 2 covers the 20 page writes against an isolated instance; Task 3 (same file)
 * covers API tokens, reads and monitor settings. Payloads rechecked against 4660d101.
 */
const { test, expect } = require('@playwright/test');
const { startInstance, seed, snapshot, prepare } = require('./fixtures/e647-instance');

let instance;
let state;

test.beforeAll(async () => {
  instance = await startInstance();
  state = { instance, before: null, seeded: null };
  state.before = await snapshot(instance);
});

test.afterAll(async () => {
  await instance.stop();
});

async function fresh(caseId) {
  try {
    await prepare(state, caseId);
  } catch (firstError) {
    await instance.stop();
    instance = await startInstance();
    state = { instance, before: null, seeded: null };
    state.before = await snapshot(instance);
    await prepare(state, caseId);
  }
  return state.seeded;
}

function verdict(res, before, after) {
  return {
    http: res.http,
    success: res.body ? res.body.success : null,
    status: res.body ? res.body.status : null,
    msg: res.body ? res.body.msg : null,
    changed: JSON.stringify(before) !== JSON.stringify(after),
  };
}

const DENIED = (notPermission) => ({
  http: 200, success: false, status: '401', msg: notPermission, changed: false,
});

function pageWrites(seeded, tag) {
  const module = seeded.M;
  return [
    ['upstream/addOver', '/adminPage/upstream/addOver', {
      upstreamJson: JSON.stringify({ id: '', name: tag + 'add', proxyType: 0, tactics: '' }),
      upstreamParamJson: '[]',
      upstreamServerJson: JSON.stringify([{ server: '127.0.0.1', port: 9003, status: 'none', enable: 1 }]),
    }],
    ['upstream/saveBlock', '/adminPage/upstream/saveBlock', {
      name: tag + 'blk', proxyType: 0, rawContent: 'server 127.0.0.1:9003;',
    }],
    ['upstream/del', '/adminPage/upstream/del', { id: seeded.U1.id }],
    ['upstream/setMonitor', '/adminPage/upstream/setMonitor', { id: seeded.U1.id, monitor: '1' }],
    ['upstream/setOrder', '/adminPage/upstream/setOrder', { id: seeded.U1.id, count: '1' }],
    ['upstream/editDescr', '/adminPage/upstream/editDescr', { id: seeded.U1.id, descr: 'e647-after' }],
    ['upstream/upstreamStatus', '/adminPage/upstream/upstreamStatus', {}],
    ['upstream/upstreamOver', '/adminPage/upstream/upstreamOver', { mail: 'x@y.z', upstreamMonitor: 'true' }],
    ['stream/addOver', '/adminPage/stream/addOver', { name: tag + 'sadd', value: 'off' }],
    ['stream/saveBlock', '/adminPage/stream/saveBlock', {
      header: 'server', rawContent: 'listen 19562;\nproxy_pass 127.0.0.1:9000;',
    }],
    ['stream/addTemplate', '/adminPage/stream/addTemplate', { templateId: seeded.T1.id }],
    ['stream/del', '/adminPage/stream/del', { id: seeded.S1.id }],
    ['stream/setOrder', '/adminPage/stream/setOrder', { id: seeded.S2.id, count: '-1' }],
    ['basic/addOver', '/adminPage/basic/addOver', {
      id: seeded.B1.id, name: seeded.B1.name, value: tag + 'new-value',
    }],
    ['basic/setOrder', '/adminPage/basic/setOrder', { id: seeded.B2.id, count: '-1' }],
    ['basic/del', '/adminPage/basic/del', { id: seeded.B1.id }],
    ['basic/setModuleEnable', '/adminPage/basic/setModuleEnable', {
      id: module.id, enable: module.enable ? '0' : '1',
    }],
    ['template/addOver', '/adminPage/template/addOver', {
      id: seeded.T1.id, name: seeded.T1.name,
      paramJson: JSON.stringify([{ name: tag + 'tp', value: 'e647-new' }]),
    }],
    ['template/del', '/adminPage/template/del', { id: seeded.T1.id }],
  ];
}

function pageWrites20(seeded, tag) {
  return [...pageWrites(seeded, tag),
    ['stream/addGiudeOver', '/adminPage/stream/addGiudeOver', { logStatus: 'true' }]];
}

const PAGE_WRITE_KEYS = [
  'upstream/addOver', 'upstream/saveBlock', 'upstream/del', 'upstream/setMonitor', 'upstream/setOrder',
  'upstream/editDescr', 'upstream/upstreamStatus', 'upstream/upstreamOver', 'stream/addOver',
  'stream/saveBlock', 'stream/addTemplate', 'stream/del', 'stream/setOrder', 'basic/addOver',
  'basic/setOrder', 'basic/del', 'basic/setModuleEnable', 'template/addOver', 'template/del',
];

test.describe('page writes', () => {
  for (let i = 0; i < PAGE_WRITE_KEYS.length; i++) {
    test(`limited is rejected: ${PAGE_WRITE_KEYS[i]}`, async () => {
      const seeded = await fresh('w' + i);
      const [key, p, form] = pageWrites(seeded, 'e647_w' + i + '_')[i];
      const before = await snapshot(instance);
      const res = await instance.post(instance.limited, p, form);
      const after = await snapshot(instance);
      expect(verdict(res, before, after), key).toEqual(DENIED(instance.messages['loginStr.notPermission']));
      if (key === 'upstream/upstreamStatus') expect(res.text).not.toContain('a@b.c');
    });
  }

  test('mixed case paths are rejected', async () => {
    const seeded = state.seeded || await fresh('mixed');
    const bad = [];
    for (const [, p, form] of pageWrites20(seeded, 'e647_mixed_')) {
      const mixed = p.replace('adminPage', 'AdminPage').replace('/api/', '/Api/');
      if (mixed === p) { bad.push(p); continue; }
      const res = await instance.post(instance.limited, mixed, form);
      if (!res.body || res.body.success !== false || res.body.status !== '401') bad.push(mixed);
    }
    expect(bad).toEqual([]);
  });

  test('trailing slash paths are rejected', async () => {
    const seeded = state.seeded || await fresh('slash');
    const bad = [];
    for (const [, p, form] of pageWrites20(seeded, 'e647_slash_')) {
      const slashed = p + '/';
      if (slashed === p) { bad.push(p); continue; }
      const res = await instance.post(instance.limited, slashed, form);
      if (!res.body || res.body.success !== false || res.body.status !== '401') bad.push(slashed);
    }
    expect(bad).toEqual([]);
  });

  test('root add control', async () => {
    const seeded = await fresh('rootadd');
    const before = await snapshot(instance);
    const tag = 'e647_rootadd_';
    const forms = [
      ['/adminPage/upstream/addOver', {
        upstreamJson: JSON.stringify({ id: '', name: tag + 'u', proxyType: 0, tactics: '', monitor: 0 }),
        upstreamParamJson: '[]',
        upstreamServerJson: JSON.stringify([{ server: '127.0.0.1', port: 9021, status: 'none', enable: 1 }]),
      }],
      ['/adminPage/stream/addOver', { name: tag + 's', value: '19021' }],
      ['/adminPage/basic/addOver', { name: tag + 'b', value: '3' }],
      ['/adminPage/template/addOver', { id: '', name: tag + 't', groupName: '', def: '', paramJson: '[]' }],
    ];
    for (const [p, form] of forms) {
      const res = await instance.post(instance.root, p, form);
      expect(res.body.success, p).toBe(true);
    }
    const after = await snapshot(instance);
    expect(after.upstreams.length).toBe(before.upstreams.length + 1);
    expect(after.streams.length).toBe(before.streams.length + 1);
    expect(after.basics.length).toBe(before.basics.length + 1);
    expect(after.templates.length).toBe(before.templates.length + 1);
    expect(seeded).toBeTruthy();
  });

  test('set order control', async () => {
    const seeded = await fresh('order');
    const cases = [
      ['/adminPage/upstream/setOrder', seeded.U1.id, '1', (s) => s.upstreams.map((r) => r.name),
        [seeded.U2.name, seeded.U1.name]],
      ['/adminPage/stream/setOrder', seeded.S2.id, '-1', (s) => s.streams.map((r) => r.name),
        [seeded.S1.name, seeded.S2.name]],
      ['/adminPage/basic/setOrder', seeded.B2.id, '-1', (s) => s.basics.map((r) => r.name),
        [seeded.B1.name, seeded.B2.name]],
    ];
    for (const [p, id, count, names, pair] of cases) {
      const orderBefore = names(await snapshot(instance));
      expect(pair.every((n) => orderBefore.includes(n)), p).toBe(true);
      const denied = await instance.post(instance.limited, p, { id, count });
      expect(denied.body.success, p).toBe(false);
      expect(names(await snapshot(instance)), p).toEqual(orderBefore);
      const allowed = await instance.post(instance.root, p, { id, count });
      expect(allowed.body.success, p).toBe(true);
      const orderAfter = names(await snapshot(instance));
      expect(orderAfter.indexOf(pair[1]), p).toBeLessThan(orderAfter.indexOf(pair[0]));
    }
  });
});

test.describe('guide write', () => {
  test('limited is rejected: stream/addGiudeOver', async () => {
    const own = await startInstance(18091);
    try {
      const before = await snapshot(own);
      const res = await own.post(own.limited, '/adminPage/stream/addGiudeOver', { logStatus: 'true' });
      const after = await snapshot(own);
      expect(verdict(res, before, after)).toEqual(DENIED(own.messages['loginStr.notPermission']));
    } finally {
      await own.stop();
      await own.stop();
    }
  });
});

const API_WRITE_KEYS = [
  'upstream/insertOrUpdate', 'upstream/delete', 'upstream/insertOrUpdateServer',
  'basic/insertOrUpdateBasic', 'basic/delBasic', 'basic/insertOrUpdateStream', 'basic/delStream',
  'param/insertOrUpdate', 'param/del',
];

async function apiWrites(seeded, tag) {
  return [
    ['/api/upstream/insertOrUpdate', { id: seeded.U1.id, name: tag + 'au' }],
    ['/api/upstream/delete', { id: seeded.U1.id }],
    ['/api/upstream/insertOrUpdateServer', { upstreamId: seeded.U1.id, server: '127.0.0.1', port: '9004' }],
    ['/api/basic/insertOrUpdateBasic', { id: seeded.B1.id, name: seeded.B1.name, value: tag + 'new-value' }],
    ['/api/basic/delBasic', { id: seeded.B1.id }],
    ['/api/basic/insertOrUpdateStream', { id: seeded.S1.id, name: seeded.S1.name, value: tag + 'new-value' }],
    ['/api/basic/delStream', { id: seeded.S1.id }],
    ['/api/param/insertOrUpdate', { upstreamId: seeded.U1.id, name: tag + 'ap', value: 'e647-new' }],
    ['/api/param/del', { id: seeded.P1.id }],
  ];
}

test.describe('api writes', () => {
  for (let i = 0; i < API_WRITE_KEYS.length; i++) {
    test(`limited token is rejected: ${API_WRITE_KEYS[i]}`, async () => {
      const seeded = await fresh('a' + i);
      const writes = await apiWrites(seeded, 'e647_a' + i + '_');
      const [p, form] = writes[i];
      const before = await snapshot(instance);
      const res = await instance.api(instance.tokens.limited, p, form);
      const after = await snapshot(instance);
      expect(verdict(res, before, after), p).toEqual(DENIED(instance.messages['loginStr.notPermission']));
      expect(res.body.msg, p).not.toBe(instance.messages['apiStr.wrongToken']);
    });
  }

  test('limited token can still read', async () => {
    const seeded = await fresh('aread');
    const page = await instance.api(instance.tokens.limited, '/api/upstream/getPage', { curr: '1', limit: '100' });
    expect(page.body.success).toBe(true);
    const basic = await instance.api(instance.tokens.limited, '/api/basic/getBasic', {});
    expect(basic.body.success).toBe(true);
    const stream = await instance.api(instance.tokens.limited, '/api/basic/getStream', {});
    expect(stream.body.success).toBe(true);
    const list = await instance.api(instance.tokens.limited, '/api/param/getList', { upstreamId: seeded.U1.id });
    expect(list.body.success).toBe(true);
    expect((list.body.obj || []).some((r) => r.name === seeded.P1.name)).toBe(true);
    const servers = await instance.api(instance.tokens.limited, '/api/upstream/getServerByUpstreamId', {
      upstreamId: seeded.U1.id,
    });
    expect(servers.body.success).toBe(true);
    expect((servers.body.obj || []).length).toBe(2);
  });

  test('root token can still rename an upstream', async () => {
    const seeded = await fresh('arename');
    const res = await instance.api(instance.tokens.root, '/api/upstream/insertOrUpdate', {
      id: seeded.U1.id, name: seeded.U1.name + '_renamed', proxyType: '0',
    });
    expect(res.body.success).toBe(true);
    const after = await snapshot(instance);
    expect(after.upstreams.some((r) => r.id === seeded.U1.id && r.name.endsWith('_renamed'))).toBe(true);
  });

  test('disabled or invalid token stays wrongToken', async () => {
    const seeded = await fresh('atoken');
    expect(seeded).toBeTruthy();
    const valid = await instance.api(instance.tokens.limited, '/api/basic/getBasic', {});
    expect(valid.body.success).toBe(true);
    const accounts = await instance.get(instance.root, '/adminPage/admin/pageData', { curr: 1, limit: 1000 });
    const apiAccount = accounts.body.obj.records.find((r) => r.name === 'e647_limited_api');
    const off = await instance.post(instance.root, '/adminPage/admin/addOver', {
      id: apiAccount.id, name: apiAccount.name, api: 'false', type: '1',
    });
    expect(off.body.success).toBe(true);
    const wrong = instance.messages['apiStr.wrongToken'];
    for (const token of [instance.tokens.limited, 'e647-invalid-token']) {
      for (const p of ['/api/basic/getBasic', '/api/basic/insertOrUpdateBasic']) {
        const res = await instance.api(token, p, { name: 'e647_bad', value: '1' });
        expect(res.body.success, p).toBe(false);
        expect(res.body.msg, p).toBe(wrong);
      }
    }
  });
});

test.describe('reads', () => {
  test('limited opens the four pages and legacy pages', async ({ browser }) => {
    await fresh('pages');
    const ctx = await instance.browser(browser, instance.limited);
    try {
      for (const p of ['/adminPage/upstream', '/adminPage/stream', '/adminPage/basic', '/adminPage/template',
        '/adminPage/upstream?legacy=1', '/adminPage/stream?legacy=1', '/adminPage/basic?legacy=1',
        '/adminPage/template?legacy=1']) {
        const res = await ctx.request.get(p, { maxRedirects: 0 });
        expect(res.status(), p).toBe(200);
        expect(res.headers()['content-type'] || '', p).toContain('text/html');
        expect(res.headers()['location'] ?? null, p).toBeNull();
      }
    } finally {
      await ctx.close();
    }
  });

  test('limited and root read the same pageData', async () => {
    const seeded = await fresh('pagedata');
    for (const p of ['/adminPage/upstream/pageData', '/adminPage/stream/pageData',
      '/adminPage/basic/pageData', '/adminPage/template/pageData']) {
      const asRoot = await instance.get(instance.root, p, { curr: 1, limit: 1000 });
      const asLimited = await instance.get(instance.limited, p, { curr: 1, limit: 1000 });
      expect(asRoot.body.success, p).toBe(true);
      expect(asLimited.body.success, p).toBe(true);
      const strip = (obj) => {
        const copy = JSON.parse(JSON.stringify(obj));
        delete copy.superAdmin;
        return copy;
      };
      expect(strip(asLimited.body.obj), p).toEqual(strip(asRoot.body.obj));
    }
    expect(seeded).toBeTruthy();
  });

  test('limited reads template and upstream details', async () => {
    const seeded = await fresh('details');
    for (const who of [instance.root, instance.limited]) {
      const t = await instance.post(who, '/adminPage/template/getTemplate', {});
      expect(t.body.success).toBe(true);
      const allowed = await instance.post(who, '/adminPage/template/allowedDefs', {});
      expect(allowed.body.success).toBe(true);
      const u = await instance.get(who, '/adminPage/upstream/detail', { id: seeded.U1.id });
      expect(u.body.success).toBe(true);
    }
  });
});

test.describe('monitor settings', () => {
  test('monitor settings answer 401 to limited', async () => {
    await fresh('monitor');
    const before = await snapshot(instance);
    const status = await instance.post(instance.limited, '/adminPage/upstream/upstreamStatus', {});
    const over = await instance.post(instance.limited, '/adminPage/upstream/upstreamOver', {
      mail: 'x@y.z', upstreamMonitor: 'false',
    });
    expect(status.body.status).toBe('401');
    expect(over.body.status).toBe('401');
    expect(status.text).not.toContain('a@b.c');
    const after = await snapshot(instance);
    expect(after.mail).toBe(before.mail);
    expect(after.upstreamMonitor).toBe(before.upstreamMonitor);
  });

  test('root reads monitor settings', async () => {
    await fresh('monroot');
    const status = await instance.post(instance.root, '/adminPage/upstream/upstreamStatus', {});
    expect(status.body.success).toBe(true);
    expect(status.body.obj.mail).toBe('a@b.c');
  });
});
