// Runs the whole release.yml (E-741 step 1.4): jobs in `needs` order, job and step `if`,
// the matrix, env / `with` / job outputs filled in from the YAML. Nothing injects a SHA or a
// version: they come from the event, the bare origin and verify's outputs.
// `uses:` steps are simulated; `gh`, `mvn` and `docker` are fakes. Artifacts, images and the
// GitHub Release survive into the next attempt of the same run.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { read, jobs, needs, steps, mapping, evaluate, render, renderAll, runScript } = require('./workflow-runner');

const workflow = read('release.yml');
const repo = 'example/project';
const token = 'github-token-for-this-run';
const asset = 'nginxWebUI-1.2.3.jar';
const images = ['nginxwebui', 'nginxwebui-crowdsec'].flatMap(name =>
  ['1.2.3', 'latest'].map(tag => `ghcr.io/elf-express/${name}:${tag}`));
const gitEnv = { GIT_AUTHOR_NAME: 'Release fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Release fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };

const pom = version => `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <parent>
    <artifactId>solon-parent</artifactId>
    <version>3.10.7</version>
  </parent>
  <artifactId>nginxWebUI</artifactId>
  <version>${version}</version>
</project>
`;
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const imageFile = ref => ref.replace(/[/:]/g, '_');
const statusFn = /\b(success|failure|always|cancelled)\s*\(/;
const unwrap = expression => String(expression).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');

const FAKE_GH = `#!/bin/bash
S=$FAKE_STATE
[ "$GH_TOKEN" = "$FAKE_TOKEN" ] || { echo "gh: authentication required" >&2; exit 4; }
if [ "$1" = api ] && [ "$2" = --paginate ] && [ "$4" = --jq ] && [ "$#" -eq 5 ]; then
  sha=$(sed -nE 's#^repos/[^/]+/[^/]+/commits/([0-9a-f]{40})/check-runs[?]check_name=ci&filter=latest&per_page=100$#\\1#p' <<< "$3")
  [ -n "$sha" ] || { echo "unexpected query: $3" >&2; exit 99; }
  echo "$sha" >> "$S/ci-queries"
  shopt -s nullglob
  pages=("$S/ci/$sha"/*)
  [ "\${#pages[@]}" -gt 0 ] || pages=("$S/empty-page")
  for p in "\${pages[@]}"; do jq -r "$5" "$p" || exit 1; done
  exit 0
fi
if [ "$1 $2 $3" = "api --paginate --slurp" ] && [ "$4" = "repos/$GITHUB_REPOSITORY/releases?per_page=100" ]; then
  jq -c '[.]' "$S/releases.json"; exit 0
fi
if [ "$1 $2" = "release create" ]; then
  echo "$*" >> "$S/creates"
  [ ! -e "$S/fail-create" ] || { echo "gh: HTTP 500" >&2; exit 1; }
  name=$(basename "$4")
  cp "$4" "$S/assets/$name"
  jq --arg tag "$3" --arg name "$name" --argjson size "$(wc -c < "$4")" \\
    '. + [{tag_name: $tag, draft: false, assets: [{name: $name, state: "uploaded", size: $size}]}]' \\
    "$S/releases.json" > "$S/releases.tmp" && mv "$S/releases.tmp" "$S/releases.json"
  exit 0
fi
echo "unexpected gh call: $*" >&2; exit 99
`;
const FAKE_MVN = `#!/bin/bash
echo "$*" >> "$FAKE_STATE/mvn-calls"
[ "$*" = "clean package -DskipTests -q" ] || { echo "unexpected mvn call: $*" >&2; exit 99; }
version=$(python3 -c 'import xml.etree.ElementTree as E; print(E.parse("pom.xml").getroot().findtext("{http://maven.apache.org/POM/4.0.0}version"))')
mkdir -p target
printf 'version=%s commit=%s attempt=%s\\n' "$version" "$(git rev-parse HEAD)" "$FAKE_ATTEMPT" > "target/nginxWebUI-$version.jar"
`;
const FAKE_DOCKER = `#!/bin/bash
[ "$1 $2" = "manifest inspect" ] && [ "$#" -eq 3 ] || { echo "unexpected docker call: $*" >&2; exit 99; }
test -e "$FAKE_STATE/images/$(printf %s "$3" | tr '/:' '__')"
`;

function ciRow(id, conclusion = 'success') {
  return { id, status: 'completed', conclusion, app: { slug: 'github-actions' },
    html_url: `https://github.com/${repo}/actions/runs/${id}9/job/${id}` };
}

// origin.git: tag v1.2.3 on the 1.2.3 commit, dev on another commit with version 1.2.4.
function setup(t, { devOnTag = false, tag = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-run-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, 'work');
  const origin = path.join(root, 'origin.git');
  const state = path.join(root, 'state');
  const bin = path.join(root, 'bin');
  for (const dir of [work, state, bin, path.join(state, 'assets'), path.join(state, 'images'), path.join(state, 'ci')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...gitEnv } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(work, 'init', '-q', '-b', 'fixture');
  fs.writeFileSync(path.join(work, 'pom.xml'), pom('1.2.3'));
  fs.writeFileSync(path.join(work, 'Dockerfile'), 'FROM scratch\nCOPY target/nginxWebUI-*.jar /home/nginxWebUI.jar\n');
  fs.mkdirSync(path.join(work, 'docker/crowdsec'), { recursive: true });
  fs.writeFileSync(path.join(work, 'docker/crowdsec/Dockerfile'), 'FROM scratch\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'version 1.2.3');
  const tagged = git(work, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(work, 'pom.xml'), pom('1.2.4'));
  git(work, 'commit', '-q', '-am', 'version 1.2.4');
  const newer = git(work, 'rev-parse', 'HEAD');
  git(work, 'branch', 'fixture-tagged', tagged);
  git(work, 'branch', 'fixture-newer', newer);
  git(root, 'init', '-q', '--bare', origin);
  const refs = ['refs/heads/fixture-newer:refs/heads/release',
    `refs/heads/fixture-${devOnTag ? 'tagged' : 'newer'}:refs/heads/dev`];
  if (!tag) refs.push('refs/heads/fixture-tagged:refs/heads/v1.2.3');
  git(origin, 'fetch', '-q', work, ...refs);
  if (tag) git(origin, 'tag', '-a', 'v1.2.3', tagged, '-m', 'fixture');
  fs.writeFileSync(path.join(state, 'releases.json'), '[]');
  fs.writeFileSync(path.join(state, 'empty-page'), JSON.stringify({ total_count: 0, check_runs: [] }));
  fs.writeFileSync(path.join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'mvn'), FAKE_MVN, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  const dev = devOnTag ? tagged : newer;
  const world = { root, origin, state, bin, git, tagged, newer, dev, artifacts: {}, runs: 0 };
  world.ci = (commit, ...pages) => {
    const dir = path.join(state, 'ci', commit);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    pages.forEach((p, i) => fs.writeFileSync(path.join(dir, String(i + 1).padStart(3, '0')), JSON.stringify(p)));
  };
  world.page = (...rows) => ({ total_count: rows.length, check_runs: rows });
  world.releases = () => JSON.parse(fs.readFileSync(path.join(state, 'releases.json'), 'utf8'));
  world.image = ref => {
    const file = path.join(state, 'images', imageFile(ref));
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  };
  world.asset = () => {
    const file = path.join(state, 'assets', asset);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  };
  return world;
}

const events = {
  tag: world => ({ event_name: 'push', sha: world.tagged, ref: 'refs/tags/v1.2.3', ref_name: 'v1.2.3', inputs: {} }),
  manual: world => ({ event_name: 'workflow_dispatch', sha: world.dev, ref: 'refs/heads/dev', ref_name: 'dev', inputs: { tag: 'v1.2.3' } })
};

function lines(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

// One attempt of the run. Returns what happened in this attempt only.
function attempt(world, event, number) {
  for (const name of ['ci-queries', 'mvn-calls', 'creates']) fs.rmSync(path.join(world.state, name), { force: true });
  const top = mapping(workflow, 0);
  const all = jobs(workflow);
  const github = { ...event, inputs: undefined, repository: repo, token, actor: 'releaser', run_attempt: number,
    workflow: top.name };
  const base = { github, inputs: event.inputs, secrets: { GITHUB_TOKEN: token }, runner: { os: 'Linux', temp: os.tmpdir() } };
  const results = {};
  const needCtx = {};
  const record = { jobs: {}, checkouts: {}, pushes: [], log: '' };
  const done = new Set();
  const order = [];
  while (order.length < Object.keys(all).length) {
    const ready = Object.keys(all).filter(name => !done.has(name) && needs(all[name]).every(n => done.has(n)));
    assert.ok(ready.length, 'needs must form a DAG');
    for (const name of ready) { done.add(name); order.push(name); }
  }
  for (const name of order) {
    const job = all[name];
    const deps = needs(job);
    const depsOk = deps.every(n => results[n] === 'success');
    const jobCtx = { ...base, needs: Object.fromEntries(deps.map(n => [n, needCtx[n]])),
      status: depsOk ? 'success' : 'failure' };
    let runIt = depsOk;
    if (job.if !== undefined) {
      const expr = unwrap(job.if);
      const value = evaluate(expr, jobCtx);
      runIt = statusFn.test(expr) ? !!value && value !== '' : depsOk && !!value && value !== '';
    }
    const matrix = job.strategy && job.strategy.matrix ? job.strategy.matrix : null;
    const variants = matrix ? matrix.image.map(image => ({ image })) : [null];
    if (!runIt) {
      results[name] = 'skipped';
      for (const m of variants) record.jobs[m ? `${name} (${m.image.name})` : name] = 'skipped';
      needCtx[name] = { result: 'skipped', outputs: {} };
      continue;
    }
    let jobOk = true;
    let outputs = {};
    for (const m of variants) {
      const label = m ? `${name} (${m.image.name})` : name;
      const ok = runJob(world, event, number, top, job, { ...jobCtx, matrix: m || {} }, label, record, o => { outputs = o; });
      record.jobs[label] = ok ? 'success' : 'failure';
      jobOk = jobOk && ok;
    }
    results[name] = jobOk ? 'success' : 'failure';
    needCtx[name] = { result: results[name], outputs: jobOk || !matrix ? outputs : {} };
  }
  record.ciQueries = lines(path.join(world.state, 'ci-queries'));
  record.mvn = lines(path.join(world.state, 'mvn-calls'));
  record.creates = lines(path.join(world.state, 'creates'));
  return record;
}

function runJob(world, event, number, top, job, ctx, label, record, setOutputs) {
  const ws = path.join(world.root, `ws-${number}-${label.replace(/[^\w-]+/g, '_')}`);
  fs.mkdirSync(ws);
  const stepCtx = {};
  let ok = true;
  for (const step of steps(job)) {
    const sctx = { ...ctx, steps: stepCtx, status: ok ? 'success' : 'failure' };
    if (step.if !== undefined) {
      const expr = unwrap(step.if);
      const value = evaluate(expr, sctx);
      const truthy = value !== false && value !== null && value !== '' && value !== 0;
      if (!(statusFn.test(expr) ? truthy : ok && truthy)) continue;
    } else if (!ok) continue;
    const env = { PATH: world.bin + path.delimiter + process.env.PATH, HOME: process.env.HOME || world.root,
      ...gitEnv, FAKE_STATE: world.state, FAKE_TOKEN: token, FAKE_ATTEMPT: String(number),
      GITHUB_REPOSITORY: repo, GITHUB_SHA: event.sha, GITHUB_REF: event.ref, GITHUB_REF_NAME: event.ref_name,
      GITHUB_RUN_ATTEMPT: String(number), GITHUB_EVENT_NAME: event.event_name, RUNNER_TEMP: world.root,
      ...renderAll(top.env, sctx), ...renderAll(job.env, sctx), ...renderAll(step.env, sctx) };
    let passed;
    let outputs = {};
    if (step.uses !== undefined) passed = useAction(world, event, step, renderAll(step.with, sctx), ws, label, record, number);
    else {
      const out = path.join(world.root, `out-${crypto.randomUUID()}`);
      fs.writeFileSync(out, '');
      const result = runScript({ ...step, run: render(step.run, sctx) }, { cwd: ws, env: { ...env, GITHUB_OUTPUT: out } });
      record.log += `--- ${label} / ${step.name}\n${result.stdout}${result.stderr}`;
      passed = result.status === 0;
      outputs = Object.fromEntries(lines(out).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    }
    const continueOnError = step['continue-on-error'] !== undefined && render(String(step['continue-on-error']), sctx) === 'true';
    if (step.id) stepCtx[step.id] = { outputs, outcome: passed ? 'success' : 'failure',
      conclusion: passed || continueOnError ? 'success' : 'failure' };
    if (!passed && !continueOnError) ok = false;
  }
  if (job.outputs) setOutputs(renderAll(job.outputs, { ...ctx, steps: stepCtx }));
  return ok;
}

const noop = ['docker/login-action', 'docker/setup-buildx-action', 'actions/setup-java', 'actions/cache/restore'];

function useAction(world, event, step, w, ws, label, record, number) {
  const action = step.uses.split('@')[0];
  if (action === 'actions/checkout') {
    world.git(world.root, 'clone', '-q', world.origin, ws);
    const ref = w.ref || event.sha;
    const result = spawnSync('git', ['checkout', '-q', '--detach', ref], { cwd: ws, encoding: 'utf8' });
    if (result.status !== 0) return false;
    (record.checkouts[label] ||= []).push(world.git(ws, 'rev-parse', 'HEAD'));
    return true;
  }
  if (action === 'actions/upload-artifact') {
    const dir = path.join(ws, path.dirname(w.path));
    const pattern = new RegExp('^' + path.basename(w.path).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => pattern.test(f)) : [];
    if (!files.length && w['if-no-files-found'] === 'error') return false;
    if (world.artifacts[w.name] && w.overwrite !== 'true') return false;
    world.artifacts[w.name] = files.map(f => ({ name: f, data: fs.readFileSync(path.join(dir, f)) }));
    return true;
  }
  if (action === 'actions/download-artifact') {
    const files = world.artifacts[w.name];
    if (!files) return false;
    const dir = path.join(ws, w.path);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(dir, f.name), f.data);
    return true;
  }
  if (action === 'docker/build-push-action') {
    if (!w.context || !w.file || !fs.existsSync(path.join(ws, w.file))) return false;
    const target = path.join(ws, w.context, 'target');
    const jars = fs.existsSync(target) ? fs.readdirSync(target).filter(f => /^nginxWebUI-.*\.jar$/.test(f)) : [];
    const jar = jars.length === 1 ? sha256(path.join(target, jars[0])) : null;
    for (const ref of w.tags.split('\n').map(s => s.trim()).filter(Boolean)) {
      fs.writeFileSync(path.join(world.state, 'images', imageFile(ref)), JSON.stringify({ jar, attempt: number }));
      record.pushes.push(ref);
    }
    return true;
  }
  return noop.includes(action);
}

function run(world, event, number = 1) {
  return attempt(world, events[event](world), number);
}

const allJobs = ['verify', 'release (nginxwebui)', 'release (nginxwebui-crowdsec)', 'github_release'];
const succeeded = r => assert.deepEqual(r.jobs, Object.fromEntries(allJobs.map(j => [j, 'success'])), r.log);

// Only verify ran and failed: no JAR, no image, no GitHub Release.
function stopped(r, message) {
  assert.deepEqual(r.jobs, { verify: 'failure', 'release (nginxwebui)': 'skipped',
    'release (nginxwebui-crowdsec)': 'skipped', github_release: 'skipped' }, r.log);
  assert.deepEqual(r.mvn, []);
  assert.deepEqual(r.pushes, []);
  assert.deepEqual(r.creates, []);
  if (message) assert.ok(r.log.includes(message), r.log);
}

// Published the tagged commit in this attempt.
function published(world, r, number) {
  succeeded(r);
  assert.deepEqual(r.ciQueries, [world.tagged]);
  for (const label of allJobs.slice(1)) assert.deepEqual(r.checkouts[label], [world.tagged], label);
  assert.deepEqual(r.mvn, ['clean package -DskipTests -q']);
  assert.equal(world.asset(), `version=1.2.3 commit=${world.tagged} attempt=${number}\n`);
  const release = world.releases().filter(rel => rel.tag_name === 'v1.2.3');
  assert.equal(release.length, 1);
  assert.deepEqual(release[0].assets.map(a => a.name), [asset]);
}

const assetSha = world => sha256(path.join(world.state, 'assets', asset));

// Attempt 1 of the rerun cases: both images pushed, creating the GitHub Release failed
// without leaving a draft, the artifact holds JAR A.
function failedFirstAttempt(t) {
  const world = setup(t);
  world.ci(world.tagged, world.page(ciRow(20)));
  fs.writeFileSync(path.join(world.state, 'fail-create'), '');
  const first = run(world, 'tag', 1);
  assert.equal(first.jobs.github_release, 'failure', first.log);
  assert.deepEqual(first.pushes.sort(), [...images].sort());
  assert.equal(first.creates.length, 1);
  assert.deepEqual(world.releases(), []);
  assert.equal(world.artifacts['nginxwebui-jar'][0].data.toString(), `version=1.2.3 commit=${world.tagged} attempt=1\n`);
  fs.rmSync(path.join(world.state, 'fail-create'));
  return world;
}

test('release run: a first release uses one JAR for the image and the GitHub Release', t => {
  const world = setup(t);
  world.ci(world.tagged, world.page(ciRow(20)));
  const r = run(world, 'tag');
  published(world, r, 1);
  assert.deepEqual([...r.pushes].sort(), [...images].sort());
  assert.equal(world.image('ghcr.io/elf-express/nginxwebui:1.2.3').jar, assetSha(world));
  assert.equal(world.image('ghcr.io/elf-express/nginxwebui:latest').jar, assetSha(world));
});

test('release run: a first release stops when a later ci page lacks conclusion', t => {
  const world = setup(t);
  const broken = ciRow(10);
  delete broken.conclusion;
  world.ci(world.tagged, world.page(ciRow(20)), world.page(broken));
  stopped(run(world, 'tag'), 'Invalid check-runs response');
});

test('release run: a manual run on a newer dev releases the tag commit', t => {
  const world = setup(t);
  world.ci(world.newer, world.page(ciRow(30, 'failure')));
  world.ci(world.tagged, world.page(ciRow(20)));
  const r = run(world, 'manual');
  published(world, r, 1);
  assert.ok(r.pushes.includes('ghcr.io/elf-express/nginxwebui:1.2.3'));
  assert.ok(!r.pushes.some(ref => ref.endsWith(':1.2.4') || ref.endsWith(':dev')));
});

test('release run: a manual run stops when only the dev commit passed ci', t => {
  const world = setup(t);
  world.ci(world.newer, world.page(ciRow(30)));
  world.ci(world.tagged, world.page(ciRow(20, 'failure')));
  const r = run(world, 'manual');
  stopped(r);
  assert.deepEqual(r.ciQueries, [world.tagged]);
});

test('release run: a manual run with dev and the tag on one commit', t => {
  const world = setup(t, { devOnTag: true });
  assert.equal(world.dev, world.tagged);
  world.ci(world.tagged, world.page(ciRow(20)));
  published(world, run(world, 'manual'), 1);
});

test('release run: a manual run with only a branch named like the tag stops', t => {
  const world = setup(t, { tag: false });
  world.ci(world.tagged, world.page(ciRow(20)));
  const r = run(world, 'manual');
  stopped(r);
  assert.deepEqual(r.ciQueries, []);
});

test('release run: a manual run of a complete version changes nothing', t => {
  const world = setup(t);
  world.ci(world.tagged, world.page(ciRow(20)));
  for (const ref of images) {
    fs.writeFileSync(path.join(world.state, 'images', imageFile(ref)), JSON.stringify({ jar: 'old', attempt: 0 }));
  }
  fs.writeFileSync(path.join(world.state, 'assets', asset), 'old release\n');
  const before = [{ tag_name: 'v1.2.3', draft: false, assets: [{ name: asset, state: 'uploaded', size: 12 }] }];
  fs.writeFileSync(path.join(world.state, 'releases.json'), JSON.stringify(before));
  const r = run(world, 'manual');
  succeeded(r);
  assert.deepEqual(r.mvn, ['clean package -DskipTests -q']);
  assert.deepEqual(r.pushes, []);
  assert.deepEqual(r.creates, []);
  for (const ref of images) assert.deepEqual(world.image(ref), { jar: 'old', attempt: 0 });
  assert.equal(world.asset(), 'old release\n');
  assert.deepEqual(world.releases(), before);
});

test('release run: rerun all jobs after only the GitHub Release failed', t => {
  const world = failedFirstAttempt(t);
  const second = run(world, 'tag', 2);
  published(world, second, 2);
  assert.deepEqual(second.pushes, []);
  assert.equal(world.artifacts['nginxwebui-jar'][0].data.toString(), `version=1.2.3 commit=${world.tagged} attempt=2\n`);
});

test('release run: rerun all jobs stops when ci no longer passes', t => {
  const world = failedFirstAttempt(t);
  world.ci(world.tagged, world.page(ciRow(20), ciRow(40, 'failure')));
  const second = run(world, 'tag', 2);
  stopped(second);
  assert.deepEqual(second.ciQueries, [world.tagged]);
});

test('release run: rerun all jobs stops at a draft left behind', t => {
  const world = failedFirstAttempt(t);
  fs.writeFileSync(path.join(world.state, 'releases.json'), JSON.stringify([{ tag_name: 'v1.2.3', draft: true, assets: [] }]));
  const second = run(world, 'tag', 2);
  assert.equal(second.jobs.github_release, 'failure', second.log);
  assert.equal(second.jobs.verify, 'success');
  assert.deepEqual(second.pushes, []);
  assert.deepEqual(second.creates, []);
  assert.deepEqual(world.releases(), [{ tag_name: 'v1.2.3', draft: true, assets: [] }]);
});
