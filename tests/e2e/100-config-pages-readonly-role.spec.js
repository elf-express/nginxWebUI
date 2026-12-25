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

/** The whole rejection response, without the data comparison: for reads of the reply alone. */
function denial(res) {
  return {
    http: res.http,
    success: res.body ? res.body.success : null,
    status: res.body ? res.body.status : null,
    msg: res.body ? res.body.msg : null,
    location: res.location,
  };
}

const DENIED_RESPONSE = (notPermission) => ({
  http: 200, success: false, status: '401', msg: notPermission, location: null,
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
    const denied = DENIED_RESPONSE(instance.messages['loginStr.notPermission']);
    const bad = [];
    for (const [, p, form] of pageWrites20(seeded, 'e647_mixed_')) {
      const mixed = p.replace('adminPage', 'AdminPage').replace('/api/', '/Api/');
      if (mixed === p) { bad.push(p); continue; }
      const res = await instance.post(instance.limited, mixed, form);
      const got = denial(res);
      if (JSON.stringify(got) !== JSON.stringify(denied)) bad.push({ path: mixed, ...got });
    }
    expect(bad).toEqual([]);
  });

  test('trailing slash paths are rejected', async () => {
    const seeded = state.seeded || await fresh('slash');
    const denied = DENIED_RESPONSE(instance.messages['loginStr.notPermission']);
    const bad = [];
    for (const [, p, form] of pageWrites20(seeded, 'e647_slash_')) {
      const slashed = p + '/';
      if (slashed === p) { bad.push(p); continue; }
      const res = await instance.post(instance.limited, slashed, form);
      const got = denial(res);
      if (JSON.stringify(got) !== JSON.stringify(denied)) bad.push({ path: slashed, ...got });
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
      // S0 is the access_log row that a successful addGiudeOver deletes and recreates.
      const { S0 } = await seed(own, 'guide');
      const before = await snapshot(own);
      const res = await own.post(own.limited, '/adminPage/stream/addGiudeOver', { logStatus: 'true' });
      const after = await snapshot(own);
      expect(verdict(res, before, after)).toEqual(DENIED(own.messages['loginStr.notPermission']));
      expect(after.streams.filter((r) => r.name === 'access_log').map(({ id, value }) => ({ id, value })))
        .toEqual([{ id: S0.id, value: 'off' }]);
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
    const readAccount = async () => {
      const accounts = await instance.get(instance.root, '/adminPage/admin/pageData', { curr: 1, limit: 1000 });
      return accounts.body.obj.records.find((r) => r.name === 'e647_limited_api');
    };
    const apiAccount = await readAccount();
    expect(apiAccount.api).toBe(true);
    const setApi = (api) => instance.post(instance.root, '/adminPage/admin/addOver', {
      id: apiAccount.id, name: apiAccount.name, api, type: '1',
    });
    let restored;
    try {
      const off = await setApi('false');
      expect(off.body.success).toBe(true);
      expect((await readAccount()).api).toBe(false);
      const wrong = instance.messages['apiStr.wrongToken'];
      for (const token of [instance.tokens.limited, 'e647-invalid-token']) {
        for (const p of ['/api/basic/getBasic', '/api/basic/insertOrUpdateBasic']) {
          const res = await instance.api(token, p, { name: 'e647_bad', value: '1' });
          expect(res.body.success, p).toBe(false);
          expect(res.body.msg, p).toBe(wrong);
        }
      }
    } finally {
      // Later cases share this account and token, so switch it back even when an assertion failed.
      restored = await setApi('true');
    }
    expect(restored.body.success).toBe(true);
    expect((await readAccount()).api).toBe(true);
    const again = await instance.api(instance.tokens.limited, '/api/basic/getBasic', {});
    expect(again.body.success).toBe(true);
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
    const shared = 'e647_pagedata_';
    // Only upstream/pageData filters by keywords; the other three take no parameters and return every row.
    const pages = [
      ['/adminPage/upstream/pageData', shared, (obj) => obj.records, [seeded.U1, seeded.U2]],
      ['/adminPage/upstream/pageData', seeded.U1.name, (obj) => obj.records, [seeded.U1]],
      ['/adminPage/stream/pageData', shared, (obj) => obj, [seeded.S0, seeded.S1, seeded.S2]],
      ['/adminPage/basic/pageData', shared, (obj) => obj.basicList, [seeded.B1, seeded.B2]],
      ['/adminPage/template/pageData', shared, (obj) => obj.groups.flatMap((g) => g.templates),
        [seeded.T1, seeded.T2]],
    ];
    for (const [p, keywords, rows, wanted] of pages) {
      const query = { curr: 1, limit: 1000, keywords };
      const asRoot = await instance.get(instance.root, p, query);
      const asLimited = await instance.get(instance.limited, p, query);
      expect(asRoot.body.success, p).toBe(true);
      expect(asLimited.body.success, p).toBe(true);
      // Two equal empty lists would prove nothing: the rows created by prepare must be there.
      for (const res of [asRoot, asLimited]) {
        const names = rows(res.body.obj).map(({ id, name }) => ({ id, name }));
        expect(names, p).toEqual(expect.arrayContaining(wanted.map(({ id, name }) => ({ id, name }))));
        // The U1 name matches one row, which proves that the keyword really filtered both replies.
        if (keywords === seeded.U1.name) expect(names.map((r) => r.id), p).toEqual([seeded.U1.id]);
      }
      const strip = (obj) => {
        const copy = JSON.parse(JSON.stringify(obj));
        delete copy.superAdmin;
        return copy;
      };
      expect(strip(asLimited.body.obj), p).toEqual(strip(asRoot.body.obj));
    }
  });

  test('limited reads template and upstream details', async () => {
    const seeded = await fresh('details');
    const read = async (who) => ({
      getTemplate: await instance.post(who, '/adminPage/template/getTemplate', {}),
      allowedDefs: await instance.post(who, '/adminPage/template/allowedDefs', {}),
      templateDetail: await instance.get(who, '/adminPage/template/detail', { id: seeded.T1.id }),
      upstreamDetail: await instance.get(who, '/adminPage/upstream/detail', { id: seeded.U1.id }),
    });
    const asRoot = await read(instance.root);
    const asLimited = await read(instance.limited);
    for (const key of Object.keys(asRoot)) {
      expect(asRoot[key].body.success, key).toBe(true);
      expect(asLimited[key].body.success, key).toBe(true);
      expect(asLimited[key].body.obj, key).toEqual(asRoot[key].body.obj);
    }
    // Both replies being equal is not enough: they must carry the seeded T1 and U1 content.
    expect(asLimited.getTemplate.body.obj.map((r) => r.id))
      .toEqual(expect.arrayContaining([seeded.T1.id, seeded.T2.id]));
    expect(asLimited.allowedDefs.body.obj.length).toBeGreaterThan(0);
    const template = asLimited.templateDetail.body.obj;
    expect(template.template.id).toBe(seeded.T1.id);
    expect(template.paramList.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'e647_details_tp1', value: 'e647-tp1' },
      { name: 'e647_details_tp2', value: 'e647-tp2' },
    ]);
    const upstream = asLimited.upstreamDetail.body.obj;
    expect(upstream.upstream.id).toBe(seeded.U1.id);
    expect(upstream.upstreamServerList.map((s) => `${s.server}:${s.port}`))
      .toEqual(['127.0.0.1:9001', '127.0.0.1:9002']);
  });
});

test.describe('monitor settings', () => {
  test('monitor settings answer 401 to limited', async () => {
    await fresh('monitor');
    const before = await snapshot(instance);
    const status = await instance.post(instance.limited, '/adminPage/upstream/upstreamStatus', {});
    const over = await instance.post(instance.limited, '/adminPage/upstream/upstreamOver', {
      mail: 'x@y.z', upstreamMonitor: 'true',
    });
    const denied = DENIED_RESPONSE(instance.messages['loginStr.notPermission']);
    expect(denial(status), 'upstreamStatus').toEqual(denied);
    expect(denial(over), 'upstreamOver').toEqual(denied);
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

// E-733: rows shown by the four Vue pages. Exact values matter: the specs below compare them whole.
const VUE_PREFIX = 'e647v_';
const VUE_LONG_VALUE = 'x'.repeat(250) + '\n' + 'y'.repeat(250);

/**
 * Create the rows once as root and read them back. Template A (custom group `ro-group`) has one
 * plain row and one reference to B; template L holds the long value. Any mismatch throws.
 */
async function vueData(instance) {
  const post = async (p, form) => {
    const res = await instance.post(instance.root, p, form);
    if (!res.body || !res.body.success) throw new Error(`vueData write failed: ${p} ${res.text}`);
  };
  const read = async (p, params = {}) => {
    const res = await instance.get(instance.root, p, params);
    if (!res.body || !res.body.success || !res.body.obj) throw new Error(`vueData read failed: ${p} ${res.text}`);
    return res.body.obj;
  };
  const pick = (rows, name) => {
    const found = rows.filter((r) => r.name === name);
    if (found.length !== 1) throw new Error(`vueData expected one row named ${name}, got ${found.length}`);
    return found[0];
  };
  const name = (key) => VUE_PREFIX + key;

  for (const [key, port, descr] of [['u1', 9101, VUE_PREFIX + 'descr'], ['u2', 9102, '']]) {
    await post('/adminPage/upstream/addOver', {
      upstreamJson: JSON.stringify({ id: '', name: name(key), proxyType: 0, tactics: '', monitor: 0, descr }),
      upstreamParamJson: '[]',
      upstreamServerJson: JSON.stringify([{ server: '127.0.0.1', port, status: 'none', enable: 1 }]),
    });
  }
  for (const page of ['stream', 'basic']) {
    for (const n of [1, 2]) {
      const key = page[0] + n;
      await post(`/adminPage/${page}/addOver`, { name: name(key), value: `${VUE_PREFIX}${key}_value` });
    }
  }

  const readGroups = async () => (await read('/adminPage/template/pageData')).groups;
  if ((await readGroups()).some((g) => g.groupName === '_custom')) {
    throw new Error('vueData expected no _custom template group before seeding');
  }
  const readTemplate = async (key) => pick((await readGroups()).flatMap((g) => g.templates), name(key));
  const addTemplate = (key, groupName, def, params) => post('/adminPage/template/addOver', {
    id: '', name: name(key), groupName, def, paramJson: JSON.stringify(params),
  });
  await addTemplate('B', '', '', [{ name: name('b_param'), value: 'b-value' }]);
  const refB = await readTemplate('B');
  const plain = { name: name('a_param'), value: 'a-value' };
  const reference = { name: '', value: '', templateValue: refB.id, templateName: refB.name };
  await addTemplate('A', 'ro-group', 'location', [plain, reference]);
  await addTemplate('L', 'media', '', [{ name: name('l_param'), value: VUE_LONG_VALUE }]);
  await post('/adminPage/upstream/upstreamOver', { mail: 'a@b.c', upstreamMonitor: 'false' });

  const templates = { A: await readTemplate('A'), B: await readTemplate('B'), L: await readTemplate('L') };
  const { A } = templates;
  if (A.paramCount !== 2 || A.def !== 'location' || A.groupName !== 'ro-group') {
    throw new Error('vueData template A read back differs: ' + JSON.stringify(A));
  }
  const page = { curr: 1, limit: 1000, keywords: '' };
  const upstreams = (await read('/adminPage/upstream/pageData', page)).records;
  const streams = await read('/adminPage/stream/pageData', page);
  const basics = (await read('/adminPage/basic/pageData', page)).basicList;
  return {
    upstreams: ['u1', 'u2'].map((key) => pick(upstreams, name(key))),
    streams: ['s1', 's2'].map((key) => pick(streams, name(key))),
    basics: ['b1', 'b2'].map((key) => pick(basics, name(key))),
    templates,
    groups: await readGroups(),
    sent: { plain, reference, longValue: VUE_LONG_VALUE },
    detailA: await read('/adminPage/template/detail', { id: A.id }),
  };
}

test.describe('vue pages', () => {
  // Own port: the top level instance keeps 18090 for the whole file, and guide write used 18091.
  let vue;
  let data;

  test.beforeAll(async () => {
    vue = await startInstance(18092);
    data = await vueData(vue);
  });

  test.afterAll(async () => {
    if (vue) await vue.stop();
  });

  test('template detail returns reference fields', async ({}, testInfo) => {
    const { A, B, L } = data.templates;
    const res = await vue.get(vue.limited, '/adminPage/template/detail', { id: A.id });
    await testInfo.attach('template-detail.json', {
      body: JSON.stringify({ detail: res.body, pageDataRows: { A, B, L } }, null, 2),
      contentType: 'application/json',
    });
    expect(res.body.success).toBe(true);
    expect(res.body.obj).toEqual(data.detailA);
    expect(res.body.obj.template.id).toBe(A.id);
    expect(res.body.obj.paramList).toHaveLength(2);
    const [plain, reference] = res.body.obj.paramList;
    expect({ name: plain.name, value: plain.value }).toEqual(data.sent.plain);
    expect(plain.templateValue ?? null).toBeNull();
    expect(reference.templateValue).toBe(B.id);
    expect(reference.templateName).toBe(data.sent.reference.templateName);
  });
});
