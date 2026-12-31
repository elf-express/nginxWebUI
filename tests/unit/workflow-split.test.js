// How the work is split between the workflows (E-741): release.yml only publishes, after
// checking the tag and the ci check of the tagged commit; it runs no tests. build.yml only
// tests, and its ci check sums up the three test groups.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { read, jobs, needs, steps, mapping, renderAll, runScript } = require('./workflow-runner');

const repoRoot = path.resolve(__dirname, '../..');
const release = read('release.yml');
const build = read('build.yml');
const VERIFIED_SHA = '${{ needs.verify.outputs.sha }}';

const isCheckout = step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@');
const byName = (job, name) => steps(job).find(step => step.name === name);
const byUses = (job, action) => steps(job).filter(step => typeof step.uses === 'string' && step.uses.startsWith(action + '@'));

// Problems that would let a release job publish something other than the commit verify
// resolved, or publish when verify did not pass. [] when the workflow is fine.
function releaseProblems(text) {
  const problems = [];
  const all = jobs(text);
  const verify = all.verify;
  if (!verify) return ['verify missing'];
  if (needs(verify).length) problems.push('verify needs');
  const verifyCheckouts = steps(verify).filter(isCheckout);
  if (verifyCheckouts.length !== 1 || (verifyCheckouts[0].with || {}).ref !== undefined ||
      (verifyCheckouts[0].with || {})['fetch-depth'] !== 0) problems.push('verify checkout');
  if (steps(verify).some(step => step.run !== undefined && step.shell !== 'bash')) problems.push('verify shell');
  if (verify.if !== undefined || steps(verify).some(step => step.if !== undefined)) problems.push('verify if');
  for (const [name, job] of Object.entries(all)) {
    if (name === 'verify') continue;
    if (!needs(job).includes('verify')) problems.push(`${name} needs`);
    if (job.if !== undefined) problems.push(`${name} if`);
    const checkouts = steps(job).filter(isCheckout);
    if (checkouts.length !== 1 || (checkouts[0].with || {}).ref !== VERIFIED_SHA) problems.push(`${name} checkout`);
  }
  return problems;
}

module.exports = { releaseProblems };

test('release workflow runs only on version tags and manual runs', () => {
  const top = mapping(release, 0);
  assert.deepEqual(Object.keys(top.on), ['push', 'workflow_dispatch']);
  assert.deepEqual(top.on.push, { tags: ['v*'] });
  assert.deepEqual(Object.keys(top.on.workflow_dispatch.inputs), ['tag']);
  assert.equal(top.on.workflow_dispatch.inputs.tag.required, true);
  assert.deepEqual(top.concurrency, { group: 'nginxwebui-publish', 'cancel-in-progress': false });
});

test('release workflow has no test job and no check named ci', () => {
  const all = jobs(release);
  assert.deepEqual(Object.keys(all), ['verify', 'release', 'github_release']);
  assert.deepEqual(Object.values(all).map(job => job.name),
    ['Verify release tag', 'Release image (${{ matrix.image.name }})', 'GitHub Release']);
  assert.deepEqual(Object.values(all).map(needs), [[], ['verify'], ['verify', 'release']]);
  for (const forbidden of ['npm ci', 'npm test', 'npm run', 'playwright', 'continue-on-error']) {
    assert.ok(!release.includes(forbidden), forbidden);
  }
  assert.deepEqual(all.verify.permissions, { contents: 'read', checks: 'read' });
});

test('release workflow builds the JAR even when the image already exists', () => {
  const { release: job, github_release: publish } = jobs(release);
  const names = steps(job).map(step => step.name);
  const upload = byUses(job, 'actions/upload-artifact');
  assert.equal(upload.length, 1);
  for (const step of [byName(job, 'Set up JDK 17'), byName(job, 'Restore Maven repository'), byName(job, 'Build JAR'), upload[0]]) {
    assert.ok(step);
    assert.equal(step.if, 'matrix.image.needs_mvn', step.name);
  }
  for (const name of ['Set up Docker Buildx', 'Build and Push (amd64)']) {
    assert.equal(byName(job, name).if, "steps.exists.outputs.PUBLISHED == 'false'", name);
  }
  assert.equal(byName(job, 'Build JAR').run, 'mvn clean package -DskipTests -q');
  assert.equal(release.match(/(?<![\w-])mvn\b/g).length, 1);
  assert.ok(names.indexOf('Build JAR') < names.indexOf(upload[0].name));
  assert.ok(names.indexOf(upload[0].name) < names.indexOf('Set up Docker Buildx'));
  assert.equal(upload[0].with.name, 'nginxwebui-jar');
  assert.equal(upload[0].with.path, 'target/nginxWebUI-*.jar');
  assert.equal(upload[0].with['if-no-files-found'], 'error');
  assert.equal(upload[0].with.overwrite, true);
  const download = byUses(publish, 'actions/download-artifact');
  assert.equal(download.length, 1);
  assert.deepEqual(download[0].with, { name: 'nginxwebui-jar', path: 'dist' });
});

test('release image is built from the workspace that holds the uploaded JAR', () => {
  const job = jobs(release).release;
  assert.deepEqual(job.strategy.matrix.image, [
    { name: 'nginxwebui', dockerfile: 'Dockerfile', context: '.', needs_mvn: true },
    { name: 'nginxwebui-crowdsec', dockerfile: 'docker/crowdsec/Dockerfile', context: 'docker/crowdsec', needs_mvn: false }
  ]);
  const build = byName(job, 'Build and Push (amd64)');
  assert.equal(build.with.context, '${{ matrix.image.context }}');
  assert.equal(build.with.file, '${{ matrix.image.dockerfile }}');
  const uploaded = byUses(job, 'actions/upload-artifact')[0].with.path;
  const copied = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8').match(/^COPY (\S+) \/home\/nginxWebUI\.jar$/m);
  assert.ok(copied);
  assert.equal(uploaded, copied[1]);
  const ignore = fs.readFileSync(path.join(repoRoot, '.dockerignore'), 'utf8').split(/\r?\n/);
  assert.ok(ignore.includes('!' + uploaded));
});

test('release jobs all use the commit resolved by verify', () => {
  assert.deepEqual(releaseProblems(release), []);
});

// Replaces part of one job's checkout step; fails when the expected text is not there.
function editCheckout(text, job, replace) {
  const start = text.indexOf(`\n  ${job}:\n`);
  assert.ok(start >= 0, job);
  const next = text.slice(start + 1).search(/\n  [A-Za-z0-9_-]+:\n/);
  const end = next < 0 ? text.length : start + 1 + next;
  const segment = text.slice(start, end);
  const checkout = segment.match(/      - name: Checkout\n        uses: actions\/checkout@[^\n]*\n        with:\n          ref: \$\{\{ needs\.verify\.outputs\.sha \}\}\n/);
  assert.ok(checkout, `${job} checkout`);
  const edited = segment.replace(checkout[0], replace(checkout[0]));
  assert.notEqual(edited, segment);
  return text.slice(0, start) + edited + text.slice(end);
}

const variants = {
  'the run commit': step => step.replace(VERIFIED_SHA, '${{ github.sha }}'),
  'the short tag name': step => step.replace(VERIFIED_SHA, '${{ inputs.tag || github.ref_name }}'),
  'no ref': step => step.replace(/        with:\n          ref: [^\n]*\n/, ''),
  'no checkout': () => ''
};
for (const job of ['release', 'github_release']) {
  for (const [how, replace] of Object.entries(variants)) {
    test(`release job check catches ${job} using ${how}`, () => {
      assert.deepEqual(releaseProblems(editCheckout(release, job, replace)), [`${job} checkout`]);
    });
  }
}

const GROUPS = ['build', 'e2e', 'image'];

test('build workflow runs only on dev, hotfix and pull requests', () => {
  assert.deepEqual(mapping(build, 0).on, {
    push: { branches: ['dev', 'hotfix/**'] },
    pull_request: { branches: ['dev', 'release'] },
    workflow_dispatch: null
  });
});

test('build workflow has only the three test groups and ci', () => {
  const all = jobs(build);
  assert.deepEqual(Object.keys(all), [...GROUPS, 'ci']);
  assert.deepEqual(all.e2e.strategy.matrix.suite, [
    '1/12', '2/12', '3/12', '4/12', '5/12', '6/12', '7/12', '8/12', '9/12', '10/12', '11/12', '12/12', 'pg'
  ]);
  const sqlite = byName(all.e2e, 'Playwright E2E (SQLite shard ${{ matrix.suite }})');
  assert.equal(sqlite.env.E2E_SHARD, '${{ matrix.suite }}');
  assert.equal(sqlite.run, 'npm run test:fast');
  for (const group of GROUPS) assert.deepEqual(needs(all[group]), [], group);
  assert.deepEqual(needs(all.ci), GROUPS);
  assert.equal(all.ci.if, 'always()');
  assert.equal(all.ci.name, 'ci');
  for (const forbidden of ['nginxwebui-jar', 'needs.verify', 'packages: write', 'contents: write']) {
    assert.ok(!build.includes(forbidden), forbidden);
  }
});

test('build workflow keeps its step conditions and has no job condition except ci', () => {
  const all = jobs(build);
  const conditions = job => steps(job).filter(step => step.if !== undefined).map(step => step.if);
  for (const group of GROUPS) assert.equal(all[group].if, undefined, group);
  assert.deepEqual(conditions(all.build), []);
  assert.deepEqual(conditions(all.e2e), ["matrix.suite != 'pg'", "matrix.suite == 'pg'", 'failure()']);
  assert.deepEqual(conditions(all.image), ['always()']);
});

// Runs the ci step with the given results. `needs` only holds the three test groups, so a
// ci that still reads another job's result (or no longer reads a group) is caught.
function runCi(results) {
  const ci = jobs(build).ci;
  assert.equal(steps(ci).length, 1);
  const [step] = steps(ci);
  const known = Object.fromEntries(GROUPS.map(group => [group, { result: results[group] }]));
  const needsContext = new Proxy(known, {
    get(target, key) {
      if (typeof key === 'string' && !(key in target)) throw new Error(`ci reads needs.${key}`);
      return target[key];
    }
  });
  const context = {
    needs: needsContext,
    github: { event_name: 'push', ref: 'refs/heads/dev', sha: 'a'.repeat(40) }
  };
  const env = renderAll(step.env, context);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-check-'));
  try {
    return runScript(step, { cwd, env: { PATH: process.env.PATH, ...env } });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

const allSucceeded = Object.fromEntries(GROUPS.map(group => [group, 'success']));

test('ci passes when all three groups succeed', () => {
  assert.equal(runCi(allSucceeded).status, 0);
});

for (const group of GROUPS) {
  for (const result of ['failure', 'cancelled', 'skipped']) {
    test(`ci fails when ${group} is ${result}`, () => {
      assert.notEqual(runCi({ ...allSucceeded, [group]: result }).status, 0);
    });
  }
}
