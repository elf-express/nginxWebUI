/**
 * E-1014: the upgrade endpoints of the real jar, against a stand-in upgrader and a fake GitHub.
 * Port 18157 is used by no other spec; only one instance runs at a time.
 */
const { test, expect, request } = require('@playwright/test');
const { spawn } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { PROJECT_ROOT, TEST_ADMIN, TEST_CAPTCHA, TEST_PASS, fixturePass, projectVersion } = require('./helpers');
const { startInstance } = require('./fixtures/e647-instance');
const { startUpgrader } = require('./fixtures/e1014-upgrader');

const PORT = 18157;
const BASE = `http://localhost:${PORT}`;
const START = '/adminPage/update/start';
const STATUS = '/adminPage/update/status';
const NEW_VERSION = '99.0.0';
const BACKUP_PATH = '/home/nginxWebUI/upgradeBackup/e1014';
/** The app looks at the job every 2 seconds */
const SOON = { timeout: 15000 };

let dir;
let github;
let upgrader;
let instance;

/** Answers like the GitHub API for the latest release */
async function startGithub() {
  const release = {
    tag_name: `v${NEW_VERSION}`,
    html_url: `https://github.com/elf-express/nginxWebUI/releases/tag/v${NEW_VERSION}`,
  };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(release));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return server;
}

/** installed: the mark that the Compose file of a deployment with an upgrader sets */
function launch({ installed }) {
  return startInstance(PORT, [
    `--project.upgradeDir=${dir}`,
    `--project.releaseUrl=http://127.0.0.1:${github.address().port}/latest`,
    ...(installed ? ['--project.upgraderInstalled=true'] : []),
  ]);
}

/** The login endpoints take every field as base64 of base64 */
const b64 = (value) => Buffer.from(Buffer.from(value).toString('base64')).toString('base64');

async function loginAsRoot() {
  const api = await request.newContext({ baseURL: BASE });
  await api.get('/adminPage/login/getCode');
  const response = await api.post('/adminPage/login/login', {
    form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA), authCode: b64('') },
  });
  expect((await response.json()).success).toBe(true);
  return api;
}

async function rootCreditKey(api) {
  await api.get('/adminPage/login/getRemoteCode');
  const response = await api.post('/adminPage/login/getCredit', {
    form: { name: b64(TEST_ADMIN), pass: b64(TEST_PASS), code: b64(TEST_CAPTCHA) },
  });
  const { creditKey } = (await response.json()).obj;
  expect(creditKey).toBeTruthy();
  return creditKey;
}

/** End the process and run the same command on the same data directory; sessions do not survive it. */
async function restart() {
  const { proc } = instance;
  const exited = once(proc, 'exit');
  proc.kill('SIGTERM');
  await exited;
  instance.proc = spawn(proc.spawnfile, proc.spawnargs.slice(1), { cwd: PROJECT_ROOT, stdio: 'ignore' });
  // Without a listener a failed start is an uncaught error; the poll below reports it instead
  instance.proc.on('error', () => {});
  await expect.poll(
    () => fetch(`${BASE}/adminPage/login`).then((response) => response.status, () => 0),
    { timeout: 60000, message: 'the restarted app answers' },
  ).toBe(200);
  await instance.root.dispose();
  instance.root = await loginAsRoot();
}

async function expectNewVersion() {
  await expect.poll(
    async () => (await instance.get(instance.root, '/adminPage/shell/bootstrap')).body.obj.update?.version,
    SOON,
  ).toBe(NEW_VERSION);
}

function refusedWith(key) {
  const msg = instance.messages[key];
  expect(msg, key).toBeTruthy();
  return { success: false, msg };
}

function expectLoginRedirect(response) {
  expect(response.status()).toBe(302);
  expect(new URL(response.headers().location, BASE).pathname).toBe('/adminPage/login');
}

const startForm = (changes) => ({ version: NEW_VERSION, password: TEST_PASS, ...changes });

async function start(changes) {
  return (await instance.post(instance.root, START, startForm(changes))).body;
}

async function startJob() {
  const body = await start();
  expect(body).toMatchObject({ success: true, obj: { jobId: expect.any(String) } });
  return body.obj.jobId;
}

async function status() {
  const { body } = await instance.get(instance.root, STATUS);
  expect(body.success).toBe(true);
  return body.obj;
}

const sent = (op) => upgrader.requests.filter((received) => received.op === op);

/** Wait until the app has sent the next request by itself */
async function expectPhase(phase) {
  await expect.poll(() => upgrader.progress.phase, SOON).toBe(phase);
}

/** Take a job from prepared to executing */
async function execute() {
  upgrader.advance({ phase: 'prepared', backupPath: BACKUP_PATH });
  await expectPhase('executing');
}

/** Take a job from executing to the last step, where the upgrader replaces itself */
async function confirm() {
  upgrader.advance({ phase: 'executed' });
  await expectPhase('selfReplacing');
}

async function succeed() {
  await confirm();
  upgrader.advance({ phase: 'done', result: 'success' });
}

async function addProxy(serverName) {
  const response = await instance.post(instance.root, '/adminPage/server/addOver', {
    serverJson: JSON.stringify({ proxyType: 0, serverName, listen: '18158', enable: true, def: 0 }),
    serverParamJson: '[]',
    locationJson: '[]',
  });
  expect(response.http).toBe(200);
  return response.body;
}

async function proxyNames() {
  const { body } = await instance.get(instance.root, '/adminPage/server/pageData', { curr: 1, limit: 1000 });
  return body.obj.records.map((row) => row.serverName);
}

test.beforeAll(async () => {
  test.setTimeout(120000);
  // Not below the repository: the path of a socket must be short
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e1014-'));
  github = await startGithub();
  upgrader = await startUpgrader(dir);
  instance = await launch({ installed: true });
});

test.beforeEach(async () => {
  upgrader.requests.length = 0;
  upgrader.refusals = {};
  await expectNewVersion();
});

test.afterAll(async () => {
  try {
    await instance?.stop();
  } finally {
    await upgrader?.close();
    github?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('start needs the password of a signed-in super admin', async () => {
  const anonymous = await request.newContext({ baseURL: BASE });
  const noRedirect = { maxRedirects: 0 };
  const tokenOnly = { headers: { token: instance.tokens.root }, ...noRedirect };
  try {
    const creditKey = await rootCreditKey(anonymous);
    // The whole answer: success, status and msg, no other key
    const notPermitted = { ...refusedWith('loginStr.notPermission'), status: '401' };

    expect(await start({ password: fixturePass('e1014-wrong') })).toMatchObject(refusedWith('loginStr.backError2'));
    expect((await instance.post(instance.limited, START, startForm())).body).toEqual(notPermitted);
    const byCreditKey = await anonymous.post(START, { form: startForm({ creditKey }), ...noRedirect });
    expect(await byCreditKey.json()).toEqual(notPermitted);
    const byToken = await anonymous.post(START, { form: startForm(), ...tokenOnly });
    expectLoginRedirect(byToken);
    expect(sent('prepare')).toEqual([]);

    const jobId = await startJob();
    expect(sent('prepare')).toEqual([expect.objectContaining({ jobId, version: NEW_VERSION })]);
    await execute();

    // The same accounts learn nothing about the running job either
    const answers = [
      await (await instance.limited.get(STATUS, noRedirect)).text(),
      await (await anonymous.get(`${STATUS}?creditKey=${encodeURIComponent(creditKey)}`, noRedirect)).text(),
    ];
    for (const answer of answers) expect(JSON.parse(answer)).toEqual(notPermitted);
    const statusByToken = await anonymous.get(STATUS, tokenOnly);
    expectLoginRedirect(statusByToken);
    for (const answer of [...answers, await statusByToken.text()]) {
      for (const hidden of [jobId, BACKUP_PATH, NEW_VERSION, projectVersion(), 'steps']) expect(answer).not.toContain(hidden);
    }
    await succeed();
  } finally {
    await anonymous.dispose();
  }
});

test('refuses the current version', async () => {
  expect(await start({ version: projectVersion() })).toMatchObject(refusedWith('upgradeStr.versionMismatch'));
  expect(sent('prepare')).toEqual([]);
});

test('reports a refused prepare', async () => {
  upgrader.refusals.prepare = 'release';
  expect(await start()).toMatchObject(refusedWith('upgradeStr.release'));
  expect(sent('prepare')).toHaveLength(1);
  expect(await addProxy('e1014-refused.example.test')).toMatchObject({ success: true });
  expect(await proxyNames()).toContain('e1014-refused.example.test');
  await expectNewVersion();

  // Nothing of the refused job is left: the next one starts, and only that one is executed
  upgrader.refusals = {};
  const jobId = await startJob();
  await execute();
  expect(sent('execute')).toEqual([expect.objectContaining({ jobId })]);
  await succeed();
});

test('refuses changes while running', async () => {
  const before = await proxyNames();
  await startJob();
  expect(await addProxy('e1014-running.example.test')).toMatchObject(refusedWith('upgradeStr.running'));
  expect(await start()).toMatchObject(refusedWith('upgradeStr.running'));
  expect(sent('prepare')).toHaveLength(1);

  await execute();
  expect(await addProxy('e1014-running.example.test')).toMatchObject(refusedWith('upgradeStr.running'));
  expect(await proxyNames()).toEqual(before);

  await succeed();
  // Unlocked by the next look at the job, 2 seconds at most
  await expect.poll(async () => (await addProxy('e1014-running.example.test')).success, { timeout: 5000 }).toBe(true);
  expect((await proxyNames()).sort()).toEqual([...before, 'e1014-running.example.test'].sort());
});

test('keeps the job over a restart', async () => {
  test.setTimeout(120000);
  const jobId = await startJob();
  await execute();
  expect(await status()).toMatchObject({ jobId, state: 'running' });

  await restart();
  expect(await addProxy('e1014-restart.example.test')).toMatchObject(refusedWith('upgradeStr.running'));
  expect(await proxyNames()).not.toContain('e1014-restart.example.test');
  expect(await status()).toMatchObject({ jobId, state: 'running' });

  await succeed();
  await expect.poll(async () => (await status()).state, SOON).toBe('success');
  expect((await status()).jobId).toBe(jobId);
  for (const op of ['prepare', 'execute', 'confirm']) {
    expect(sent(op), op).toEqual([expect.objectContaining({ jobId })]);
  }
});

test('returns each of the four results', async () => {
  const step = (key, state, message = null) => ({ key, node: null, state, message });
  const backup = step('backup', 'done');
  const cases = [
    {
      reach: async () => {},
      end: { result: 'stopped', failedStep: 'pull', reason: 'pull' },
      shown: { reason: 'pull', backupPath: null, steps: [step('backup', 'failed', 'pull'), step('upgradeSelf', 'waiting'), step('verifySelf', 'waiting')] },
    },
    {
      reach: execute,
      end: { result: 'rolledBack', failedStep: 'health', reason: 'health' },
      shown: {
        reason: 'health',
        steps: [backup, step('upgradeSelf', 'done'), step('verifySelf', 'failed', 'health'), step('rollbackSelf', 'restored')],
      },
    },
    {
      reach: execute,
      end: { result: 'failed', failedStep: 'rollback', reason: 'rollback' },
      shown: {
        reason: 'rollback',
        steps: [backup, step('upgradeSelf', 'failed'), step('verifySelf', 'waiting'), step('rollbackSelf', 'failed', 'rollback')],
      },
    },
    {
      // The upgrader could not replace itself: a success with a warning
      reach: async () => {
        await execute();
        await confirm();
      },
      end: { result: 'success', warnings: ['upgraderOld'] },
      shown: { warnings: ['upgraderOld'], steps: [backup, step('upgradeSelf', 'done'), step('verifySelf', 'done')] },
    },
  ];
  for (const { reach, end, shown } of cases) {
    await test.step(end.result, async () => {
      const jobId = await startJob();
      await reach();
      upgrader.advance({ phase: 'done', ...end });
      // Every field, null ones too
      expect(await status()).toEqual({
        jobId, state: end.result, from: projectVersion(), to: NEW_VERSION, reason: null, warnings: [], backupPath: BACKUP_PATH,
        nodes: null, syncPaused: false, installed: true, codeRequired: false, ...shown,
      });
    });
  }
});

// Last, because it replaces the instance with one that has no upgrader: keep this case at the end
test('tells missing from unreachable', async () => {
  test.setTimeout(120000);
  await upgrader.close();
  expect((await status()).installed).toBe(true);
  expect(await start()).toMatchObject(refusedWith('upgradeStr.unreachable'));
  await upgrader.open();
  expect(sent('prepare')).toEqual([]);

  const jobId = await startJob();
  await upgrader.close();
  upgrader.advance({ phase: 'prepared', backupPath: BACKUP_PATH });
  expect(await status()).toMatchObject({ jobId, state: 'running', installed: true });
  await upgrader.open();
  await expectPhase('executing');
  expect(await status()).toMatchObject({ jobId, state: 'running', installed: true });
  expect(sent('execute')).toEqual([expect.objectContaining({ jobId })]);
  await succeed();

  await instance.stop();
  // Without the files of the finished job, an app that ignores the missing mark would be free to ask the upgrader
  for (const file of ['web.json', 'progress.json']) fs.rmSync(path.join(dir, file));
  upgrader.requests.length = 0;
  instance = await launch({ installed: false });
  await expectNewVersion();
  expect((await status()).installed).toBe(false);
  expect(await start()).toMatchObject(refusedWith('upgradeStr.notInstalled'));
  expect(upgrader.requests).toEqual([]);
});
