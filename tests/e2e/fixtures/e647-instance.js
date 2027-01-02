/**
 * E-647 shared isolated instance for the config-pages role specs (E-724, E-733, E-734).
 * One instance per spec run segment on port 18090 with its own data directory, so the
 * role checks never share state with the helpers.js app on 18080. No SMTP is configured.
 * Seed payload details must be rechecked against Linear comment 4660d101 before host runs.
 */
const { request } = require('@playwright/test');
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { JAR_PATH, TEST_CAPTCHA, TEST_ADMIN, TEST_PASS, apiCsrfHeaders } = require('../helpers');

const PORT = 18090;
const PREFIX = 'e647_';

const b64 = (v) => Buffer.from(Buffer.from(v).toString('base64')).toString('base64');
const newPass = () => `E647-${randomBytes(9).toString('hex')}`;

function waitForReady(baseURL, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (Date.now() - start > timeoutMs) return reject(new Error('e647 instance failed to start'));
      const req = http.get(baseURL, () => resolve());
      req.on('error', () => setTimeout(check, 500));
      req.end();
    };
    setTimeout(check, 1000);
  });
}

async function readResponse(res) {
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch (e) { /* non-JSON body stays null */ }
  const headers = res.headers();
  return {
    http: res.status(),
    location: headers['location'] ?? null,
    type: headers['content-type'] ?? null,
    text,
    body,
  };
}

async function loginOn(baseURL, name, pass) {
  const api = await request.newContext({ baseURL });
  let success = false;
  try {
    await api.get('/adminPage/login/getCode');
    const res = await api.post('/adminPage/login/login', {
      form: { name: b64(name), pass: b64(pass), code: b64(TEST_CAPTCHA), authCode: b64('') },
    });
    success = Boolean((await res.json()).success);
  } finally {
    if (!success) await api.dispose().catch(() => {});
  }
  return success ? api : null;
}

async function getToken(baseURL, name, pass) {
  const anonymous = await request.newContext({ baseURL });
  try {
    const res = await anonymous.post('/token/getToken', { form: { name, pass } });
    const body = await res.json();
    if (!body.success) throw new Error('getToken failed for ' + name);
    return body.obj.token;
  } finally {
    await anonymous.dispose();
  }
}

async function createAccount(instance, { name, pass, type, api }) {
  const added = await instance.post(instance.root, '/adminPage/admin/addOver', { name, api, type });
  if (!added.body || !added.body.success) throw new Error('create account failed: ' + name);
  const list = await instance.get(instance.root, '/adminPage/admin/pageData', { curr: 1, limit: 1000 });
  const record = list.body.obj.records.find((r) => r.name === name);
  if (!record) throw new Error('created account not readable: ' + name);
  const changed = await instance.post(instance.root, '/adminPage/admin/changePassOver', {
    id: record.id, pass, auth: 'false',
  });
  if (!changed.body || !changed.body.success) throw new Error('set password failed: ' + name);
  return record.id;
}

const REPO_ROOT = path.resolve(__dirname, '../../..');
const INSTANCE_DATA = path.resolve(__dirname, '..', 'test-data', 'e647');

/**
 * Stop the process, wait until it has ended and only then remove the data directory: a server that is
 * still running would write into it again. A process that could not be spawned has no pid: nothing to end.
 */
async function endProcessAndRemoveData(proc, dataDir) {
  const ended = () => !proc?.pid || proc.exitCode !== null || proc.signalCode !== null;
  const waitForEnd = async (ms) => {
    const deadline = Date.now() + ms;
    while (!ended() && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 100); });
    return ended();
  };
  if (!ended()) proc.kill('SIGTERM');
  if (!await waitForEnd(10000)) {
    proc.kill('SIGKILL');
    if (!await waitForEnd(5000)) throw new Error(`instance process ${proc.pid} did not end`);
  }
  const dir = path.resolve(dataDir);
  if (path.dirname(dir) !== INSTANCE_DATA) throw new Error(`not an instance data directory: ${dir}`);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** extraArgs: more start parameters, after the usual ones */
async function startInstance(port = PORT, extraArgs = []) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dataDir = path.join(__dirname, '..', 'test-data', 'e647', stamp).replace(/\\/g, '/');
  fs.mkdirSync(dataDir, { recursive: true });
  let proc = null;
  let instance = null;
  try {
    const jar = process.env.E647_JAR
      ? (path.isAbsolute(process.env.E647_JAR) ? process.env.E647_JAR : path.join(REPO_ROOT, process.env.E647_JAR))
      : JAR_PATH;
    const baseURL = `http://localhost:${port}`;
    const javaBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
    proc = spawn(javaBin, [
      '-jar', '-Dfile.encoding=UTF-8',
      `-Dgeoip.dir=${dataDir}/geoip/`,
      '-Dnginxwebui.nginxTestTimeoutSeconds=10',
      jar,
      `--server.port=${port}`,
      `--project.home=${dataDir}/`,
      `--init.admin=${TEST_ADMIN}`,
      `--init.pass=${TEST_PASS}`,
      '--init.api=true',
      `--project.testCaptcha=${TEST_CAPTCHA}`,
      '--project.skipSeedFetch=true',
      '--project.skipKillSelf=true',
      '--project.skipGeoipFetch=true',
      '--project.skipAsnMetaSync=true',
      ...extraArgs,
    ], { cwd: REPO_ROOT, stdio: 'pipe' });
    // Without a listener a missing java is an uncaught error; waitForReady reports the failed start instead.
    proc.on('error', () => {});
    proc.stdout.on('data', () => {});
    proc.stderr.on('data', () => {});
    await waitForReady(baseURL);

    instance = {
      baseURL,
      dataDir,
      proc,
      messages: null,
      root: null,
      limited: null,
      limitedApi: null,
      tokens: { root: null, limited: null },
      stopped: false,
      _tokenContexts: new Map(),
      _passes: new Map(),

      _csrfCache: new Map(),
      async post(who, p, form = {}) {
        let headers = this._csrfCache.get(who);
        if (!headers) {
          headers = await apiCsrfHeaders(who);
          this._csrfCache.set(who, headers);
        }
        return readResponse(await who.post(p, { form, headers, maxRedirects: 0 }));
      },
      async get(who, p, params = {}) {
        const query = new URLSearchParams(params).toString();
        return readResponse(await who.get(query ? `${p}?${query}` : p, { maxRedirects: 0 }));
      },
      async api(token, p, form = {}) {
        let ctx = this._tokenContexts.get(token);
        if (!ctx) {
          ctx = await request.newContext({ baseURL, extraHTTPHeaders: { token } });
          this._tokenContexts.set(token, ctx);
        }
        return readResponse(await ctx.post(p, { form, maxRedirects: 0 }));
      },
      async browser(browser, who) {
        const storageState = await who.storageState();
        return browser.newContext({ baseURL, storageState });
      },
      async stop() {
        if (this.stopped) return;
        this.stopped = true;
        for (const ctx of [this.root, this.limited, this.limitedApi]) {
          if (ctx) await ctx.dispose().catch(() => {});
        }
        for (const ctx of this._tokenContexts.values()) await ctx.dispose().catch(() => {});
        await endProcessAndRemoveData(this.proc, this.dataDir);
      },
    };

    instance.root = await loginOn(baseURL, TEST_ADMIN, TEST_PASS);
    if (!instance.root) throw new Error('e647 root login failed');
    const i18n = await instance.get(instance.root, '/adminPage/i18n');
    instance.messages = i18n.body.obj.messages;

    const limitedPass = newPass();
    const limitedApiPass = newPass();
    instance._passes.set('limited', limitedPass);
    instance._passes.set('limitedApi', limitedApiPass);
    await createAccount(instance, { name: PREFIX + 'limited', pass: limitedPass, type: '1', api: 'false' });
    await createAccount(instance, { name: PREFIX + 'limited_api', pass: limitedApiPass, type: '1', api: 'true' });
    instance.limited = await loginOn(baseURL, PREFIX + 'limited', limitedPass);
    instance.limitedApi = await loginOn(baseURL, PREFIX + 'limited_api', limitedApiPass);
    if (!instance.limited || !instance.limitedApi) throw new Error('e647 limited login failed');
    instance.tokens.root = await getToken(baseURL, TEST_ADMIN, TEST_PASS);
    instance.tokens.limited = await getToken(baseURL, PREFIX + 'limited_api', limitedApiPass);
    return instance;
  } catch (err) {
    try {
      if (instance) await instance.stop();
      else await endProcessAndRemoveData(proc, dataDir);
    } catch (cleanupErr) {
      console.warn(`e647 instance cleanup failed: ${cleanupErr.message}`);
    }
    throw err;
  }
}

/** Read every config row back as root; the shape is compared whole by the specs. */
async function snapshot(instance) {
  const page = async (p) => {
    const res = await instance.get(instance.root, p, { curr: 1, limit: 1000 });
    if (!res.body || !res.body.success) throw new Error('snapshot read failed: ' + p);
    return res.body.obj;
  };
  // A failed read must stop the case: two nulls would compare equal and fake changed:false.
  const detail = async (p, id) => {
    const res = await instance.get(instance.root, p, { id });
    if (!res.body || !res.body.success || !res.body.obj) {
      throw new Error(`snapshot detail failed: ${p} id=${id} http=${res.http}`);
    }
    return res.body.obj;
  };
  const upstreams = await page('/adminPage/upstream/pageData');
  const upstreamDetails = [];
  for (const row of upstreams.records) {
    upstreamDetails.push(await detail('/adminPage/upstream/detail', row.id));
  }
  const streamRows = await page('/adminPage/stream/pageData');
  const basicObj = await page('/adminPage/basic/pageData');
  const basicRows = await instance.api(instance.tokens.root, '/api/basic/getBasic', {});
  if (!basicRows.body || !basicRows.body.success) throw new Error('snapshot getBasic failed');
  const templateObj = await page('/adminPage/template/pageData');
  const templateRows = [];
  for (const group of templateObj.groups || []) {
    for (const item of group.templates || []) templateRows.push(item);
  }
  const templateDetails = [];
  for (const row of templateRows) {
    templateDetails.push(await detail('/adminPage/template/detail', row.id));
  }
  const status = await instance.post(instance.root, '/adminPage/upstream/upstreamStatus', {});
  if (!status.body || !status.body.success || !status.body.obj) {
    throw new Error('snapshot upstreamStatus failed: http=' + status.http);
  }
  const mail = status.body.obj.mail ?? '';
  const monitor = String(status.body.obj.upstreamMonitor) === 'true';
  return {
    upstreams: upstreams.records,
    upstreamDetails,
    streams: streamRows,
    basics: basicRows.body.obj,
    modules: (basicObj.moduleList || []).map((m) => ({ id: m.id, name: m.name, enable: m.enable })),
    templates: templateRows,
    templateDetails,
    mail,
    upstreamMonitor: monitor,
  };
}

/**
 * Create the per-case starting rows in comment 4660d101 order and read them back.
 * U1 then U2 with nothing between; S0 is the unique non-block access_log row;
 * P1 id is recorded at creation because deleting U1 leaves P1 behind.
 */
async function seed(instance, caseId) {
  const tag = PREFIX + caseId + '_';
  const must = (res, what) => {
    if (!res.body || !res.body.success) throw new Error('seed failed at ' + what + ': ' + res.text);
    return res.body.obj;
  };
  must(await instance.post(instance.root, '/adminPage/upstream/addOver', {
    upstreamJson: JSON.stringify({ id: '', name: tag + 'u1', proxyType: 0, tactics: '', monitor: 0, descr: 'e647-before' }),
    upstreamParamJson: JSON.stringify([{ name: tag + 'p1', value: 'e647-p1' }]),
    upstreamServerJson: JSON.stringify([
      { server: '127.0.0.1', port: 9001, status: 'none', enable: 1 },
      { server: '127.0.0.1', port: 9002, status: 'none', enable: 1 },
    ]),
  }), 'upstream u1');
  must(await instance.post(instance.root, '/adminPage/upstream/addOver', {
    upstreamJson: JSON.stringify({ id: '', name: tag + 'u2', proxyType: 0, tactics: '', monitor: 0 }),
    upstreamParamJson: '[]',
    upstreamServerJson: JSON.stringify([{ server: '127.0.0.1', port: 9003, status: 'none', enable: 1 }]),
  }), 'upstream u2');
  const streamPage = await instance.get(instance.root, '/adminPage/stream/pageData', { curr: 1, limit: 1000 });
  const existingLog = (streamPage.body.obj || []).filter((r) => r.name === 'access_log');
  if (existingLog.length === 1) {
    must(await instance.post(instance.root, '/adminPage/stream/addOver', {
      id: existingLog[0].id, name: 'access_log', value: 'off',
    }), 'stream s0 reuse');
  } else if (existingLog.length === 0) {
    must(await instance.post(instance.root, '/adminPage/stream/addOver', { name: 'access_log', value: 'off' }), 'stream s0');
  }
  must(await instance.post(instance.root, '/adminPage/stream/addOver', { name: tag + 's1', value: 'e647-s1' }), 'stream s1');
  must(await instance.post(instance.root, '/adminPage/stream/addOver', { name: tag + 's2', value: 'e647-s2' }), 'stream s2');
  must(await instance.post(instance.root, '/adminPage/basic/addOver', { name: tag + 'b1', value: 'e647-b1' }), 'basic b1');
  must(await instance.post(instance.root, '/adminPage/basic/addOver', { name: tag + 'b2', value: 'e647-b2' }), 'basic b2');
  must(await instance.post(instance.root, '/adminPage/template/addOver', {
    id: '', name: tag + 't1', groupName: '', def: '',
    paramJson: JSON.stringify([
      { name: tag + 'tp1', value: 'e647-tp1' },
      { name: tag + 'tp2', value: 'e647-tp2' },
    ]),
  }), 'template t1');
  const byName = (rows, name) => rows.find((r) => r.name === name);
  const templatePage = await instance.get(instance.root, '/adminPage/template/pageData', { curr: 1, limit: 1000 });
  const templateRows = [];
  for (const group of templatePage.body.obj.groups || []) {
    for (const item of group.templates || []) templateRows.push(item);
  }
  const t1Row = byName(templateRows, tag + 't1');
  must(await instance.post(instance.root, '/adminPage/template/addOver', {
    id: '', name: tag + 't2', groupName: '', def: '',
    paramJson: JSON.stringify([{ name: '', value: '', templateValue: t1Row.id, templateName: t1Row.name }]),
  }), 'template t2');
  must(await instance.post(instance.root, '/adminPage/upstream/upstreamOver', {
    mail: 'a@b.c', upstreamMonitor: 'false',
  }), 'monitor settings');
  const after = await snapshot(instance);
  const s0Rows = after.streams.filter((r) => r.name === 'access_log');
  if (s0Rows.length !== 1) throw new Error('seed s0 is not the unique access_log row');
  const u1Row = byName(after.upstreams, tag + 'u1');
  const paramList = await instance.api(instance.tokens.root, '/api/param/getList', { upstreamId: u1Row.id });
  const p1Row = (paramList.body.obj || []).find((r) => r.name === tag + 'p1');
  if (!p1Row) throw new Error('seed p1 not readable');
  const module = after.modules.length > 0 ? after.modules[0] : null;
  return {
    U1: u1Row,
    U2: byName(after.upstreams, tag + 'u2'),
    P1: p1Row,
    S0: s0Rows[0],
    S1: byName(after.streams, tag + 's1'),
    S2: byName(after.streams, tag + 's2'),
    B1: byName(after.basics, tag + 'b1'),
    B2: byName(after.basics, tag + 'b2'),
    T1: t1Row,
    T2: byName(after.templates, tag + 't2'),
    M: module,
  };
}

/** Delete every row whose id is not in keepIds, plus orphan params of deleted upstreams. */
async function cleanupTo(instance, before, now) {
  const keep = {
    upstreams: new Set(before.upstreams.map((r) => r.id)),
    streams: new Set(before.streams.map((r) => r.id)),
    basics: new Set(before.basics.map((r) => r.id)),
    templates: new Set(before.templates.map((r) => r.id)),
  };
  for (const row of now.upstreams) {
    if (keep.upstreams.has(row.id)) continue;
    const params = await instance.api(instance.tokens.root, '/api/param/getList', { upstreamId: row.id });
    await instance.post(instance.root, '/adminPage/upstream/del', { id: row.id });
    for (const param of params.body.obj || []) {
      await instance.api(instance.tokens.root, '/api/param/del', { id: param.id });
    }
  }
  for (const row of now.streams) {
    if (!keep.streams.has(row.id)) await instance.post(instance.root, '/adminPage/stream/del', { id: row.id });
  }
  // Kept rows that seed mutated (the reused access_log) must get their original values back.
  for (const beforeRow of before.streams) {
    const current = now.streams.find((r) => r.id === beforeRow.id);
    if (current && (current.name !== beforeRow.name || current.value !== beforeRow.value)) {
      await instance.post(instance.root, '/adminPage/stream/addOver', {
        id: beforeRow.id, name: beforeRow.name, value: beforeRow.value,
      });
    }
  }
  for (const row of now.basics) {
    if (!keep.basics.has(row.id)) await instance.post(instance.root, '/adminPage/basic/del', { id: row.id });
  }
  for (const beforeRow of before.basics) {
    const current = now.basics.find((r) => r.id === beforeRow.id);
    if (current && (current.name !== beforeRow.name || current.value !== beforeRow.value)) {
      await instance.post(instance.root, '/adminPage/basic/addOver', {
        id: beforeRow.id, name: beforeRow.name, value: beforeRow.value,
      });
    }
  }
  for (const row of now.templates) {
    if (!keep.templates.has(row.id)) await instance.post(instance.root, '/adminPage/template/del', { id: row.id });
  }
  for (const beforeModule of before.modules) {
    const current = now.modules.find((m) => m.id === beforeModule.id);
    if (current && String(current.enable) !== String(beforeModule.enable)) {
      await instance.post(instance.root, '/adminPage/basic/setModuleEnable', {
        id: beforeModule.id, name: beforeModule.name, enable: beforeModule.enable,
      });
    }
  }
  await instance.post(instance.root, '/adminPage/upstream/upstreamOver', {
    mail: before.mail ?? '', upstreamMonitor: before.upstreamMonitor ? 'true' : 'false',
  });
}

/**
 * Delete the previous case's P1 by its recorded id. Once U1 is gone, neither upstream/detail
 * nor snapshot can see P1, so read the params of U1 back here and throw if any are left.
 */
async function cleanupOrphanParams(instance, prev) {
  if (!prev) return;
  const removed = await instance.api(instance.tokens.root, '/api/param/del', { id: prev.P1.id });
  if (!removed.body || !removed.body.success) throw new Error('cleanup of recorded P1 failed: ' + prev.P1.id);
  const left = await instance.api(instance.tokens.root, '/api/param/getList', { upstreamId: prev.U1.id });
  if (!left.body || !left.body.success) throw new Error('cleanup param read back failed: ' + prev.U1.id);
  if ((left.body.obj || []).length > 0) throw new Error('orphan params left on ' + prev.U1.id);
}

/** First differing path between two snapshots, with both values, for failure logs. */
function firstDiff(before, after, path = '') {
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  if (typeof before !== 'object' || before === null || typeof after !== 'object' || after === null) {
    return `${path || '(root)'}: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`;
  }
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  for (const key of keys) {
    const found = firstDiff(before[key], after[key], path ? `${path}.${key}` : key);
    if (found) return found;
  }
  return `${path || '(root)'}: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`;
}

/**
 * Restore to state.before by recorded ids (never by name prefix alone), then seed.
 * On failure the caller restarts the instance once with a fresh data directory.
 */
async function prepare(state, caseId) {
  const { instance, before, seeded: prev } = state;
  const now = await snapshot(instance);
  await cleanupTo(instance, before, now);
  await cleanupOrphanParams(instance, prev);
  const restored = await snapshot(instance);
  const diff = firstDiff(before, restored);
  if (diff) {
    throw new Error('prepare restore does not match before snapshot at ' + diff);
  }
  state.seeded = await seed(instance, caseId);
  return state.seeded;
}

module.exports = { startInstance, seed, snapshot, prepare, PREFIX };
