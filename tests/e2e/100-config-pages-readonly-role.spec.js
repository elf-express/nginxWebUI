/**
 * E-647 (E-724): config page writes are super-admin only.
 * Task 2 covers the 20 page writes against an isolated instance; Task 3 (same file)
 * covers API tokens, reads and monitor settings. Payloads rechecked against 4660d101.
 */
const fs = require('fs');
const path = require('path');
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
  test('limited opens the four pages with and without legacy flag', async ({ browser }) => {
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
        // Boolean, so that a failure does not print the page with its CSRF token.
        expect((await res.text()).includes('id="app"'), p).toBe(true);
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

// Button labels of the write controls, by toolbar and by row. The same table drives both roles: the
// super admin test proves that every label really finds a button, so 0 for the limited role means something.
const VUE_WRITES = {
  upstream: {
    toolbar: ['upstreamStr.addBlock', 'upstreamStr.add', 'upstreamStr.upstreamMonitor', 'commonStr.delAll'],
    row: ['commonStr.edit', 'commonStr.clone', 'commonStr.del', 'commonStr.up', 'commonStr.down'],
  },
  stream: {
    toolbar: ['stream.add', 'blockEditorStr.addDirective', 'httpStr.guide', 'upstreamStr.selectTemplateAsParam',
      'commonStr.delAll'],
    row: ['commonStr.edit', 'commonStr.del', 'commonStr.up', 'commonStr.down'],
  },
  basic: {
    toolbar: ['basicStr.add', 'commonStr.delAll'],
    row: ['commonStr.edit', 'commonStr.del', 'commonStr.up', 'commonStr.down'],
  },
  template: {
    toolbar: ['templateStr.add', 'commonStr.delAll'],
    row: ['commonStr.edit', 'commonStr.del'],
  },
};

/** ant-design-vue puts a space between two Han characters, and an icon adds its own name in front. */
function spaced(text) {
  const escaped = /^\p{Script=Han}{2}$/u.test(text)
    ? text.split('').join('\\s*')
    : text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}$`);
}

// The frame around every page sends these two at its own pace. Both only read: AiFixController.status()
// tells whether AI is configured, LoginController.getLocalType() tells the node chosen in the session.
const FRAME_READS = ['POST /adminPage/ai/status', 'POST /adminPage/login/getLocalType'];

/**
 * Requests as `METHOD path` in order: every GET of the four pages (without the page itself) and of previews,
 * and every other method on /adminPage and /api, whatever the page, because any of those may be a write.
 */
function recordCalls(page) {
  const calls = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    const call = `${request.method()} ${pathname}`;
    const wanted = request.method() === 'GET'
      ? /^\/adminPage\/(?:(?:upstream|stream|basic|template)\/|main\/preview$)/.test(pathname)
      // The server matches these paths in any letter case when it checks permissions.
      : /^\/(?:adminPage|api)\//i.test(pathname) && !FRAME_READS.includes(call);
    if (wanted) calls.push(call);
  });
  return calls;
}

const rowOf = (page, name) => page.locator('#app tr.ant-table-row')
  .filter({ has: page.locator('td', { hasText: new RegExp(`^\\s*${name}\\s*$`) }) });

/** The cell of a row under the column with this title: the selection column moves every index. */
async function cellOf(row, title) {
  const index = await row.evaluate((tr, text) => [...tr.closest('table').querySelectorAll('thead th')]
    .findIndex((th) => th.textContent.trim() === text), title);
  expect(index, `column ${title}`).toBeGreaterThanOrEqual(0);
  return row.locator('td').nth(index);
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

  /** Open a page in its own browser context and wait until its two seeded rows are there. */
  async function withPage(browser, who, key, fn, options = {}) {
    const ctx = await vue.browser(browser, who);
    try {
      const page = await ctx.newPage();
      if (options.viewport) await page.setViewportSize(options.viewport);
      const calls = recordCalls(page);
      await page.addInitScript(() => {
        // Seen at any time since the start, not only when the test looks. The records are read instead of
        // the page: a notice added and removed again in one batch is gone when this runs. Its parent may
        // have come in without it by then, so the removed nodes count as well.
        window.e647NoticeSeen = false;
        const notice = '.config-pages-readonly';
        new MutationObserver((mutations) => {
          for (const node of mutations.flatMap((m) => [...m.addedNodes, ...m.removedNodes])) {
            if (node instanceof Element && (node.matches(notice) || node.querySelector(notice))) {
              window.e647NoticeSeen = true;
            }
          }
        }).observe(document, { childList: true, subtree: true });
      });
      await page.goto('/adminPage/' + key);
      const seeded = key === 'template' ? [data.templates.A, data.templates.B] : data[key + 's'];
      for (const row of seeded) await expect(rowOf(page, row.name)).toBeVisible();
      await fn(page, calls, seeded);
    } finally {
      await ctx.close();
    }
  }

  const button = (scope, key) => scope.getByRole('button', { name: spaced(vue.messages[key]) });
  const viewButton = (page, row) => rowOf(page, row.name).locator('[data-action="tpl-view"]');

  /** Everything that tells a read-only page from a writable one, read in one go. */
  async function pageState(page, key) {
    const labels = [...new Set([...VUE_WRITES[key].toolbar, ...VUE_WRITES[key].row])];
    const writes = [];
    for (const label of labels) {
      if (await button(page.locator('#app'), label).count()) writes.push(label);
    }
    return {
      notices: await page.locator('.config-pages-readonly').count(),
      writes,
      checkboxes: await page.locator('#app .ant-table input[type="checkbox"]').count(),
      selectionCells: await page.locator('#app .ant-table-selection-column').count(),
    };
  }

  async function expectReadOnly(page, key) {
    // Polled as a whole: the notice comes with the role, and only then the zeros are final.
    await expect.poll(() => pageState(page, key), { message: key })
      .toEqual({ notices: 1, writes: [], checkboxes: 0, selectionCells: 0 });
    await expect(page.locator('#app .config-pages-readonly'))
      .toHaveText(vue.messages['spaStr.readOnlyConfigPages']);
    // The recorder does see a notice, so `false` for the super admin means something.
    expect(await page.evaluate(() => window.e647NoticeSeen), key).toBe(true);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }

  /** Open a preview, find the texts in it and close it again. */
  async function expectPreview(page, scope, texts) {
    await button(scope, 'commonStr.preview').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (const text of texts) {
      await expect.poll(() => dialog.locator('.code-text').textContent()).toContain(text);
    }
    await button(dialog, 'commonStr.close').click();
    await expect(dialog).toHaveCount(0);
  }

  async function openView(page, row) {
    await expect(viewButton(page, row)).toHaveCount(1);
    await viewButton(page, row).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test('limited upstream page is read only', async ({ browser }) => {
    await withPage(browser, vue.limited, 'upstream', async (page, calls, [u1, u2]) => {
      await expectReadOnly(page, 'upstream');
      const descr = vue.messages['commonStr.descr'];
      for (const [row, text] of [[u1, u1.descr], [u2, '']]) {
        const cell = await cellOf(rowOf(page, row.name), descr);
        await expect(cell).toHaveText(text);
        await expect(cell.locator('button, a, input')).toHaveCount(0);
      }
      expect(u1.descr).toBe(VUE_PREFIX + 'descr');
      await expectPreview(page, rowOf(page, u1.name), [u1.name, '127.0.0.1:9101']);
      await page.locator('#upstream-keywords').fill(u2.name);
      await button(page.locator('#app .spa-toolbar'), 'commonStr.search').click();
      await expect(rowOf(page, u1.name)).toHaveCount(0);
      await expect(rowOf(page, u2.name)).toBeVisible();
      expect(calls).toEqual([
        'GET /adminPage/upstream/pageData', 'POST /adminPage/main/preview', 'GET /adminPage/upstream/pageData',
      ]);
    });
  });

  test('limited stream page is read only', async ({ browser }) => {
    await withPage(browser, vue.limited, 'stream', async (page, calls, rows) => {
      await expectReadOnly(page, 'stream');
      for (const row of rows) {
        await expect(await cellOf(rowOf(page, row.name), vue.messages['commonStr.value'])).toHaveText(row.value);
        const operation = await cellOf(rowOf(page, row.name), vue.messages['commonStr.operation']);
        await expect(operation.getByRole('button')).toHaveCount(0);
      }
      await expectPreview(page, page.locator('#app .spa-toolbar'), rows.map((row) => row.value));
      expect(calls).toEqual(['GET /adminPage/stream/pageData', 'POST /adminPage/main/preview']);
    });
  });

  test('limited basic page is read only', async ({ browser }) => {
    const { isLinux, moduleList, modulesOnDisk } = (await vue.get(vue.limited, '/adminPage/basic/pageData')).body.obj;
    await withPage(browser, vue.limited, 'basic', async (page, calls, rows) => {
      await expectReadOnly(page, 'basic');
      for (const row of rows) {
        await expect(await cellOf(rowOf(page, row.name), vue.messages['commonStr.value'])).toHaveText(row.value);
        const operation = await cellOf(rowOf(page, row.name), vue.messages['commonStr.operation']);
        await expect(operation.getByRole('button')).toHaveCount(0);
      }
      await expect(page.locator('#app a.spa-legacy-link')).toHaveCount(0);
      await expect(page.locator('#app a[href*="legacy=1"]')).toHaveCount(0);
      // Not toBeHidden: an empty toolbar may be 0px high and would count as hidden while its margin still shows.
      await expect(page.locator('#app .spa-toolbar')).toHaveCSS('display', 'none');
      // Real page: a switch exists only for a module file on this machine, so there may be none.
      await expect(page.locator('#app .module-table')).toHaveCount(isLinux ? 1 : 0);
      const onDisk = moduleList.filter((module) => modulesOnDisk.includes(module.name));
      await expect(page.locator('#app').getByRole('switch')).toHaveCount(isLinux ? onDisk.length : 0);
      await expect(page.locator('#app').getByRole('switch', { disabled: false })).toHaveCount(0);
      // Tells the reader of the log whether this run really saw a disabled switch.
      console.log(`limited basic page: isLinux=${isLinux} modules=${moduleList.length} switches=${onDisk.length}`);
      expect(calls).toEqual(['GET /adminPage/basic/pageData']);
    });
  });

  test('limited template page is read only', async ({ browser }) => {
    await withPage(browser, vue.limited, 'template', async (page, calls, [A, B]) => {
      await expectReadOnly(page, 'template');
      const { messages } = vue;
      for (const [row, count, labels] of [
        [A, '2', [messages['templateStr.defLocationLabel']]],
        [B, String(B.paramCount), []],
      ]) {
        const item = rowOf(page, row.name);
        await expect(await cellOf(item, messages['templateStr.paramCount'])).toHaveText(count);
        const def = await cellOf(item, messages['templateStr.def']);
        await expect(def.locator('.ant-tag')).toHaveText(labels);
        if (!labels.length) await expect(def).toHaveText(messages['templateStr.defNone']);
        await expect(viewButton(page, row)).toHaveAttribute('aria-label', messages['templateStr.view']);
        await expect(item.getByRole('button')).toHaveCount(1);
      }
      expect(B.def || '').toBe('');
      const total = data.groups.reduce((sum, group) => sum + group.templates.length, 0);
      await expect(page.locator('#app tr.ant-table-row')).toHaveCount(total);
      await expect(page.locator('#app tr.ant-table-row [data-action="tpl-view"]')).toHaveCount(total);
      // The page lists every group name it does not know, such as `ro-group`, under the custom group.
      const group = data.groups.find((g) => g.templates.some((row) => row.id === A.id));
      expect(group.groupName).toBe('_custom');
      const header = page.locator('#app .ant-collapse-header')
        .filter({ has: page.getByText(group.displayName, { exact: true }) });
      await header.click();
      await expect(rowOf(page, A.name)).toBeHidden();
      await header.click();
      await expect(rowOf(page, A.name)).toBeVisible();
      expect(calls).toEqual(['GET /adminPage/template/pageData']);
    });
  });

  test('super admin keeps write controls on the four pages', async ({ browser }) => {
    for (const key of Object.keys(VUE_WRITES)) {
      await withPage(browser, vue.root, key, async (page, calls, rows) => {
        for (const label of VUE_WRITES[key].toolbar) {
          await expect(button(page.locator('#app .spa-toolbar'), label), `${key} ${label}`).toBeVisible();
        }
        for (const row of rows) {
          const operation = await cellOf(rowOf(page, row.name), vue.messages['commonStr.operation']);
          for (const label of VUE_WRITES[key].row) {
            await expect(button(operation, label), `${key} ${row.name} ${label}`).toBeVisible();
          }
          await expect(rowOf(page, row.name).locator('input[type="checkbox"]'), key).toHaveCount(1);
        }
        await expect(page.locator('.config-pages-readonly'), key).toHaveCount(0);
        await expect(page.locator('[data-action="tpl-view"]'), key).toHaveCount(0);
        if (key === 'basic') {
          await expect(page.locator('#app a.spa-legacy-link'), key).toHaveCount(0);
          await expect(page.locator('#app a[href*="legacy=1"]'), key).toHaveCount(0);
        }
        expect(await page.evaluate(() => window.e647NoticeSeen), key).toBe(false);
        expect(calls).toEqual([`GET /adminPage/${key}/pageData`]);
      });
    }
  });

  test('monitor button follows the role', async ({ browser }) => {
    for (const [who, allowed] of [[vue.limited, false], [vue.root, true]]) {
      const read = await vue.get(who, '/adminPage/upstream/pageData', { curr: 1, limit: 10, keywords: '' });
      expect(read.body.obj.superAdmin).toBe(allowed);
      await withPage(browser, who, 'upstream', async (page) => {
        const monitor = button(page.locator('#app'), 'upstreamStr.upstreamMonitor');
        await expect(monitor).toHaveCount(allowed ? 1 : 0);
        if (!allowed) return;
        await monitor.click();
        await expect(page.getByRole('dialog').locator('#monitor-mail')).toHaveValue('a@b.c');
      });
    }
  });

  test('view shows real parameters and references', async ({ browser }) => {
    const { messages } = vue;
    const { A, B } = data.templates;
    await withPage(browser, vue.limited, 'template', async (page, calls) => {
      const details = [];
      page.on('request', (request) => {
        const target = new URL(request.url());
        if (target.pathname === '/adminPage/template/detail') details.push(target.searchParams.get('id'));
      });
      const dialog = await openView(page, A);
      await expect(dialog.locator('.ant-modal-title')).toHaveText(messages['templateStr.view']);
      const summary = dialog.locator('.template-summary');
      await expect(summary.locator('th')).toHaveText([
        'templateStr.name', 'templateStr.group', 'templateStr.def', 'templateStr.paramCount',
      ].map((key) => messages[key]));
      await expect(summary.locator('td')).toHaveText([
        A.name, 'ro-group', messages['templateStr.defLocationLabel'], '2',
      ]);
      const rows = dialog.locator('tr.ant-table-row');
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0).locator('td')).toHaveText([data.sent.plain.name, data.sent.plain.value]);
      await expect(rows.nth(0).locator('.ant-tag')).toHaveCount(0);
      const reference = rows.nth(1).locator('td');
      await expect(reference.nth(0).locator('.view-text')).toHaveText(B.name);
      await expect(reference.nth(0).locator('.ant-tag')).toHaveText(messages['templateStr.template']);
      await expect(reference.nth(1)).toHaveText('—');
      await expect(dialog.locator('input, textarea, select, [contenteditable="true"]')).toHaveCount(0);
      await expect(dialog.getByRole('alert')).toHaveCount(0);
      await button(dialog, 'commonStr.close').click();
      await expect(dialog).toHaveCount(0);
      expect(details).toEqual([A.id]);
      expect(calls).toEqual(['GET /adminPage/template/pageData', 'GET /adminPage/template/detail']);
    });
  });

  test('view closes and returns focus', async ({ browser }) => {
    const { A } = data.templates;
    await withPage(browser, vue.limited, 'template', async (page) => {
      for (const [how, close] of [
        ['close button', (dialog) => button(dialog, 'commonStr.close').click()],
        ['Escape', () => page.keyboard.press('Escape')],
        ['X', (dialog) => dialog.locator('.ant-modal-close').click()],
      ]) {
        const dialog = await openView(page, A);
        // The focus must have left the button, or finding it there again proves nothing.
        await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement)), { message: how }).toBe(true);
        await close(dialog);
        await expect(dialog, how).toHaveCount(0);
        await expect(viewButton(page, A), how).toBeFocused();
      }
    });
  });

  test('long value wraps at 375px', async ({ browser }) => {
    const { L } = data.templates;
    await withPage(browser, vue.limited, 'template', async (page) => {
      const dialog = await openView(page, L);
      const cell = dialog.locator('tr.ant-table-row td').nth(1);
      await expect(cell).toHaveText(/x+\s+y+/);
      // Measure after the opening animation: a scaled down dialog would fit anywhere.
      await expect(dialog).not.toHaveClass(/ant-zoom/);
      expect(await cell.evaluate((td) => td.textContent)).toBe(data.sent.longValue);
      const lines = await cell.evaluate((td) => {
        const text = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
        let node = text.nextNode();
        while (node && !node.data.includes('x')) node = text.nextNode();
        const rects = (from, to) => {
          const range = document.createRange();
          range.setStart(node, from);
          range.setEnd(node, to);
          return [...range.getClientRects()].filter((r) => r.width > 0)
            .map(({ left, right, top, bottom }) => ({ left, right, top, bottom }));
        };
        const { left, right, top, bottom } = td.getBoundingClientRect();
        const breakAt = node.data.indexOf('\n');
        return { cell: { left, right, top, bottom }, x: rects(0, breakAt), y: rects(breakAt + 1, node.data.length) };
      });
      expect(new Set(lines.x.map((r) => r.top)).size, 'x lines').toBeGreaterThan(1);
      expect(Math.min(...lines.y.map((r) => r.top)), 'y starts on a new line')
        .toBeGreaterThanOrEqual(Math.max(...lines.x.map((r) => r.bottom)) - 1);
      const outside = [...lines.x, ...lines.y].filter((r) => r.left < lines.cell.left || r.right > lines.cell.right
        || r.top < lines.cell.top || r.bottom > lines.cell.bottom);
      expect(outside, 'lines outside the cell').toEqual([]);
      const box = await dialog.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(667);
      const close = button(dialog, 'commonStr.close');
      await expect(close).toBeInViewport({ ratio: 1 });
      await close.click();
      await expect(dialog).toHaveCount(0);
    }, { viewport: { width: 375, height: 667 } });
  });

  test('super admin edits instead of viewing', async ({ browser }) => {
    const { A } = data.templates;
    await withPage(browser, vue.root, 'template', async (page, calls) => {
      const edit = button(rowOf(page, A.name), 'commonStr.edit');
      await expect(edit).toBeVisible();
      await expect(page.locator('[data-action="tpl-view"]')).toHaveCount(0);
      await edit.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.locator('.ant-modal-title')).toHaveText(vue.messages['templateStr.edit']);
      await expect(dialog.locator('#paramList')).toBeVisible();
      await expect(dialog.locator('.template-summary')).toHaveCount(0);
      // The form asks which levels its parameters allow as soon as it opens; allowedDefs only computes.
      await expect.poll(() => calls).toEqual([
        'GET /adminPage/template/pageData', 'GET /adminPage/template/detail', 'POST /adminPage/template/allowedDefs',
      ]);
    });
  });
});

const INSTANCE_DATA = path.join(__dirname, 'test-data', 'e647');

/**
 * Stop an instance and throw its data directory away. stop() only sends SIGTERM, so wait until the process
 * has ended: a server that is still running would write into the directory again.
 */
async function discard(instance) {
  await instance.stop();
  const { proc } = instance;
  const ended = () => proc.exitCode !== null || proc.signalCode !== null;
  const waitForEnd = async (ms) => {
    const deadline = Date.now() + ms;
    while (!ended() && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 100); });
    return ended();
  };
  if (!await waitForEnd(10000)) {
    proc.kill('SIGKILL');
    if (!await waitForEnd(5000)) throw new Error(`instance process ${proc.pid} did not end`);
  }
  const dir = path.resolve(instance.dataDir);
  if (path.dirname(dir) !== INSTANCE_DATA) throw new Error(`not an instance data directory: ${dir}`);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

test.describe('legacy module switch', () => {
  const M1 = 'ngx_stream_module.so';
  const WRITE = '/adminPage/basic/setModuleEnable';
  let legacy;

  const readModules = async () => {
    const res = await legacy.get(legacy.root, '/adminPage/basic/pageData');
    if (!res.body || !res.body.success) throw new Error('module read failed: ' + res.text);
    return res.body.obj;
  };
  const moduleRow = (obj, name) => {
    const rows = obj.moduleList.filter((m) => m.name === name);
    if (rows.length !== 1) throw new Error(`expected one module ${name}, got ${rows.length}`);
    return rows[0];
  };

  test.beforeAll(async () => { legacy = await startInstance(18093); });
  test.afterAll(async () => { if (legacy) await discard(legacy); });

  test('module endpoint rejects limited', async () => {
    // The real endpoint with a real id: no page and nothing intercepted.
    const module = moduleRow(await readModules(), M1);
    const before = await snapshot(legacy);
    const res = await legacy.post(legacy.limited, WRITE, { id: module.id, enable: module.enable ? 0 : 1 });
    const after = await snapshot(legacy);
    expect(verdict(res, before, after)).toEqual(DENIED(legacy.messages['loginStr.notPermission']));
    expect(denial(res)).toEqual(DENIED_RESPONSE(legacy.messages['loginStr.notPermission']));
    expect(after.modules.find((m) => m.id === module.id)).toEqual(before.modules.find((m) => m.id === module.id));
    expect(before.modules.some((m) => m.id === module.id)).toBe(true);
  });
});
