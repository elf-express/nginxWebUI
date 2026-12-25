// "Require a successful ci check" in release.yml (E-741 step 1.2).
// A fake `gh` serves one file per page and really applies the step's --jq filter to each
// page with `jq -r`, the way `gh api --paginate --jq` does; a failing page writes
// `gh: HTTP 502` to stderr and exits 1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const workflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/release.yml'), 'utf8');
const bash = process.env.BASH || 'bash';
const repo = 'example/project';
const sha = '0123456789abcdef0123456789abcdef01234567';
const FAIL = Symbol('HTTP 502');

function query(commit) {
  return `api --paginate repos/${repo}/commits/${commit}/check-runs?check_name=ci&filter=latest&per_page=100 --jq`;
}

function link(id) {
  return `https://github.com/${repo}/actions/runs/${id}1/job/${id}`;
}

function row(id, { status = 'completed', conclusion = 'success', slug = 'github-actions', url } = {}) {
  return { id, status, conclusion, app: slug === null ? null : { slug }, html_url: url === undefined ? link(id) : url };
}

function page(...rows) {
  return { total_count: rows.length, check_runs: rows };
}

function run(t, pages, commit = sha) {
  const step = workflow.match(/      - name: Require a successful ci check[\s\S]*?        run: \|\n((?:          [^\n]*\n|\n)+)/);
  assert.ok(step, 'release.yml must have a "Require a successful ci check" step');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'release-ci-check-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const dir = path.join(cwd, 'pages');
  fs.mkdirSync(dir);
  pages.forEach((p, i) => {
    const file = path.join(dir, String(i + 1).padStart(3, '0'));
    fs.writeFileSync(p === FAIL ? file + '.fail' : file, p === FAIL ? '' : typeof p === 'string' ? p : JSON.stringify(p));
  });
  fs.writeFileSync(path.join(cwd, 'calls'), '');
  fs.writeFileSync(path.join(cwd, 'gh'), `#!/bin/bash
# Records the call without the filter, then serves each page through jq like gh does.
[ "$#" -eq 5 ] && [ "$4" = --jq ] || { echo "unexpected gh call: $*" >&2; exit 99; }
echo "$1 $2 $3 $4" >> "$FAKE_DIR/calls"
for p in "$FAKE_DIR"/pages/*; do
  case "$p" in
    *.fail) echo "gh: HTTP 502" >&2; exit 1 ;;
  esac
  jq -r "$5" "$p" || exit 1
done
`, { mode: 0o755 });
  const result = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step[1].replace(/^          /gm, '')], {
    cwd, encoding: 'utf8', timeout: 30000,
    env: { PATH: cwd + path.delimiter + process.env.PATH, FAKE_DIR: cwd, SHA: commit, GH_TOKEN: 'token-for-test',
      GITHUB_REPOSITORY: repo }
  });
  if (result.error) throw result.error;
  const calls = fs.readFileSync(path.join(cwd, 'calls'), 'utf8').split('\n').filter(Boolean);
  assert.deepEqual(calls, [query(commit)]);
  return { status: result.status, out: result.stdout + result.stderr };
}

function passes(t, pages, adopted, commit = sha) {
  const result = run(t, pages, commit);
  assert.equal(result.status, 0, result.out);
  assert.ok(result.out.includes(`ci on ${commit}: completed/success ${link(adopted)}`), result.out);
}

function rejects(t, pages, expected, commit = sha) {
  const result = run(t, pages, commit);
  assert.notEqual(result.status, 0, result.out);
  for (const text of [commit, ...expected, 'Re-run all jobs']) assert.ok(result.out.includes(text), `missing ${text}: ${result.out}`);
  return result;
}

function failsClosed(t, pages, expected = []) {
  const result = rejects(t, pages, [`Could not read ci on ${sha}`, ...expected]);
  assert.ok(!result.out.includes('has no ci check'), result.out);
}

test('release ci check passes: a single successful ci', t => {
  passes(t, [page(row(20))], 20);
});

test('release ci check passes: v5.10.8, all three ci successful', t => {
  passes(t, [page(row(156934725608), row(156996515820), row(156995227308))], 156996515820,
    'dbb71a9219a26e0717c350589d788edf433d831d');
});

test('release ci check passes: a rerun that succeeded after a failure', t => {
  passes(t, [page(row(10, { conclusion: 'failure' }), row(20))], 20);
});

test('release ci check passes: the newest ci on the second page', t => {
  passes(t, [page(row(10, { conclusion: 'failure' })), page(row(20))], 20);
});

test('release ci check passes: an empty second page', t => {
  passes(t, [page(row(20)), page()], 20);
});

test('release ci check passes: a newer failed ci from another app', t => {
  passes(t, [page(row(10), row(20, { conclusion: 'failure', slug: 'other-ci' }))], 10);
});

test('release ci check passes: a row without an app or a link', t => {
  passes(t, [page(row(20), { id: 30, status: 'queued', conclusion: null, app: null, html_url: null })], 20);
});

test('release ci check rejects v5.2.9, which has no ci', t => {
  const commit = 'fccdab2d7af9c9a5bde02c8fe7b142d431ed1e25';
  rejects(t, [page()], [`${commit} has no ci check`], commit);
});

test('release ci check rejects v5.10.4, newest failed and two older ones successful', t => {
  const commit = '56342a2e83934c33b73297b719139b02972fdfc0';
  rejects(t, [page(row(155739721309), row(155757837471, { conclusion: 'failure' }), row(155753199662))],
    ['completed/failure', link(155757837471)], commit);
});

for (const conclusion of ['failure', 'cancelled', 'skipped', 'neutral', 'timed_out']) {
  test(`release ci check rejects conclusion ${conclusion} with its link`, t => {
    rejects(t, [page(row(20, { conclusion }))], [`completed/${conclusion}`, link(20)]);
  });
}

for (const [status, conclusion] of [['queued', null], ['in_progress', null], ['in_progress', 'success']]) {
  test(`release ci check rejects status ${status}/${conclusion} without waiting`, t => {
    const result = rejects(t, [page(row(20, { status, conclusion }))], [`${status}/${conclusion ?? 'none'}`, link(20)]);
    assert.ok(!result.out.includes('Invalid check-runs response'), result.out);
  });
}

test('release ci check rejects a ci that only another app created', t => {
  rejects(t, [page(row(20, { slug: 'other-ci' }))], [`${sha} has no ci check`]);
});

for (const [name, pages] of [['query error', [FAIL]], ['a later page failing after a success', [page(row(20)), FAIL]]]) {
  test(`release ci check fails closed on ${name}`, t => {
    failsClosed(t, pages, ['gh: HTTP 502']);
  });
}

test('release ci check fails closed on invalid JSON', t => {
  failsClosed(t, ['{"check_runs": [']);
});

// The broken row is id 10 and the success before it is id 20, so picking the newest row alone
// would still adopt 20: only validating every page catches these.
const without = key => { const r = row(10); delete r[key]; return page(r); };
const malformed = {
  'no check_runs': { total_count: 1 },
  'check_runs as text': { total_count: 1, check_runs: 'ci' },
  'check_runs as an empty object': { total_count: 0, check_runs: {} },
  'check_runs as an object holding a success': { total_count: 1, check_runs: { ci: row(10) } },
  'a row without id': without('id'),
  'a row without status': without('status'),
  'a row without app': without('app'),
  'a row without conclusion': without('conclusion'),
  'a row with a non-text conclusion': page({ ...row(10), conclusion: 1 }),
  'a success without html_url': without('html_url'),
  'a success with an unusable html_url': page(row(10, { url: '' }))
};
for (const [shape, bad] of Object.entries(malformed)) {
  for (const [where, pages] of [['the only page', [bad]], ['the page after a success', [page(row(20)), bad]]]) {
    test(`release ci check fails closed on ${shape}, ${where}`, t => {
      failsClosed(t, pages, ['Invalid check-runs response']);
    });
  }
}
