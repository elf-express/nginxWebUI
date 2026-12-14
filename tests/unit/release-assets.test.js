const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const workflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/build.yml'), 'utf8');
const job = workflow.split('\n  github_release:')[1].split('\n  ci:')[0];
const jar = 'nginxWebUI-1.2.3.jar';
const published = { tag_name: 'v1.2.3', draft: false, assets: [{ name: jar, state: 'uploaded', size: 42 }] };
const query = 'api --paginate --slurp repos/example/project/releases?per_page=100';
const create = 'release create v1.2.3 dist/' + jar + ' --repo example/project --title nginxWebUI v1.2.3 --verify-tag --generate-notes';

function run(t, { files = [jar], data = '[[]]', error = '', version = '1.2.3', empty = false } = {}) {
  const step = job.match(/      - name: Publish GitHub Release with JAR[\s\S]*?        run: \|\n((?:          [^\n]*\n|\n)+)/);
  assert.ok(step);
  assert.doesNotMatch(job, /gh release (upload|edit|delete)|--clobber/);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'release-assets-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'dist'));
  for (const name of files) fs.writeFileSync(path.join(cwd, 'dist', name), empty ? '' : 'data');
  fs.writeFileSync(path.join(cwd, 'calls'), '');
  fs.writeFileSync(path.join(cwd, 'gh'), `#!/bin/bash
echo "$*" >> calls
case "$1" in
  api) echo "$DATA"; [[ "$ERROR" != query ]] ;;
  release) [[ "$ERROR" != upload ]] ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
  const result = spawnSync('bash', ['-c', step[1].replace(/^          /gm, '')], {
    cwd, encoding: 'utf8', env: { PATH: cwd + path.delimiter + process.env.PATH,
      TAG: 'v1.2.3', VERSION: version, GITHUB_REPOSITORY: 'example/project', DATA: data, ERROR: error }
  });
  if (result.error) throw result.error;
  return { status: result.status, calls: fs.readFileSync(path.join(cwd, 'calls'), 'utf8').trim().split('\n').filter(Boolean) };
}

for (const [name, options] of Object.entries({
  empty: { empty: true }, missing: { files: [] }, wrong: { files: ['wrong.jar'] }, extra: { files: [jar, 'other.jar'] },
  mismatch: { version: '2.0.0' }
})) {
  test('release rejects ' + name + ' before querying GitHub', t => {
    assert.deepEqual(run(t, options), { status: 1, calls: [] });
  });
}

for (const [name, release, status] of [
  ['published', published, 0],
  ['missing asset', { ...published, assets: [] }, 1],
  ['partial upload', { ...published, assets: [{ name: jar, state: 'starter', size: 0 }] }, 1],
  ['zero size', { ...published, assets: [{ name: jar, state: 'uploaded', size: 0 }] }, 1],
  ['invalid size', { ...published, assets: [{ name: jar, state: 'uploaded', size: '0' }] }, 1],
  ['existing draft', { ...published, draft: true }, 1]
]) {
  test('release rerun leaves untouched: ' + name, t => {
    const data = JSON.stringify([[{ ...published, tag_name: 'v1.2.30' }], [release]]);
    assert.deepEqual(run(t, { data }), { status, calls: [query] });
  });
}

test('release stops on multiple matches for the same tag', t => {
  const data = JSON.stringify([[published], [{ ...published, draft: true }]]);
  assert.deepEqual(run(t, { data }), { status: 1, calls: [query] });
});

for (const options of [
  { data: JSON.stringify([[{ ...published, assets: null }]]) },
  { error: 'query' }, { data: 'invalid' }, { data: '[]' }, { data: '[[{}]]' }]) {
  test('release fails closed on ' + JSON.stringify(options), t => {
    const result = run(t, options);
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.calls, [query]);
  });
}

for (const error of ['', 'upload']) {
  test('release creates with JAR in one command, failure=' + (error || 'none'), t => {
    assert.deepEqual(run(t, { error }), { status: error ? 1 : 0, calls: [query, create] });
  });
}
