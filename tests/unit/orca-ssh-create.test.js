const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');

const script = join(__dirname, '../../scripts/orca-vm/ssh-create.sh');
const options = { skip: process.platform === 'win32' };
const target = { label: 'fixture.invalid', host: 'fixture.invalid', port: 22, username: 'tester' };

function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'orca-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const log = join(home, 'args');
  const projectRoot = join(home, 'project with spaces');
  const source = join(home, 'source');
  const config = join(home, '.config/orca-vm/nginxwebui');
  const state = join(config, 'ssh-state.json');
  const env = {
    HOME: home, PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  fs.mkdirSync(bin);
  fs.mkdirSync(config, { recursive: true });
  // Login shells can reset PATH in /etc/profile. Keep the local doubles first.
  fs.writeFileSync(join(home, '.bash_profile'), 'export PATH="$HOME/bin:$PATH"\n');
  function stub(name, body) {
    fs.writeFileSync(join(bin, name), '#!/usr/bin/env bash\n' + body + '\n', { mode: 0o755 });
  }
  stub('ssh', 'printf "%s\\n" "$@" >> "$HOME/args"\nexec bash -c "${!#}"');

  function configure(repoUrl) {
    fs.writeFileSync(state, JSON.stringify({ host: target.host, username: target.username, projectRoot, repoUrl }));
  }
  function git(cwd, ...args) {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function advance(message) {
    fs.writeFileSync(join(source, 'tracked'), message);
    git(source, 'add', 'tracked');
    git(source, 'commit', '-m', message);
    return git(source, 'rev-parse', 'HEAD');
  }
  function init() {
    fs.mkdirSync(source);
    git(source, 'init', '-b', 'dev');
    configure(source);
    return advance('initial');
  }
  function run() {
    return spawnSync('bash', [script], {
      cwd: home, encoding: 'utf8', env: { ...env, PATH: bin + ':' + env.PATH },
    });
  }
  const head = (ref = 'HEAD') => git(projectRoot, 'rev-parse', ref);
  function clone() {
    const initial = init();
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(head(), initial);
    return initial;
  }
  return { log, projectRoot, state, stub, configure, init, advance, run, head, clone, git };
}

function expectFailure(result, message) {
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.includes(message), result.stderr);
}

test('stops before dialling when the state file is missing', options, t => {
  const f = fixture(t);

  const result = f.run();

  expectFailure(result, `missing in ${f.state}: host username projectRoot`);
  assert.equal(fs.existsSync(f.log), false);
});

test('defaults to the nginxWebUI repo on dev', options, t => {
  // Arrange
  const f = fixture(t);
  f.configure();
  fs.mkdirSync(f.projectRoot);
  const file = join(f.projectRoot, 'mine');
  fs.writeFileSync(file, 'keep');

  // Act
  const result = f.run();

  // Assert
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  const args = fs.readFileSync(f.log, 'utf8').split('\n');
  assert.ok(args.includes('BatchMode=yes'));
  assert.ok(args.includes('StrictHostKeyChecking=yes'));
  assert.ok(args.some(arg => arg.includes('repo_url=https://github.com/elf-express/nginxWebUI.git repo_ref=dev')));
  assert.deepEqual(fs.readdirSync(f.projectRoot), ['mine']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

test('clones, then only fast-forwards, and prints one JSON object', options, t => {
  // Arrange
  const f = fixture(t);
  const initial = f.init();

  // Act
  const result = f.run();

  // Assert
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    schemaVersion: 1, connection: { type: 'ssh', projectRoot: f.projectRoot, target },
  });
  assert.equal(f.head(), initial);

  const next = f.advance('second');
  const updated = f.run();
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(f.head(), next);

  const file = join(f.projectRoot, 'tracked');
  fs.writeFileSync(file, 'local');
  f.advance('third');
  const dirty = f.run();
  assert.equal(dirty.status, 0, dirty.stderr);
  assert.match(dirty.stderr, /has uncommitted changes; leaving the checkout as it is/);
  assert.equal(f.head(), next);
  assert.equal(fs.readFileSync(file, 'utf8'), 'local');
});

test('leaves an untracked file that git status is configured to hide', options, t => {
  // Arrange
  const f = fixture(t);
  const initial = f.clone();
  f.git(f.projectRoot, 'config', 'status.showUntrackedFiles', 'no');
  const file = join(f.projectRoot, 'hidden');
  fs.writeFileSync(file, 'local');
  f.advance('second');

  // Act
  const result = f.run();

  // Assert
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /has uncommitted changes; leaving the checkout as it is/);
  assert.equal(f.head(), initial);
  assert.equal(fs.readFileSync(file, 'utf8'), 'local');
});

test('stops before fetching when git status fails without output', options, t => {
  // Arrange
  const f = fixture(t);
  const initial = f.clone();
  f.stub('git', 'for arg; do [[ "$arg" == status ]] && exit 128; done\nPATH=${PATH#*:} exec git "$@"');
  f.advance('second');

  // Act
  const result = f.run();

  // Assert
  expectFailure(result, 'git status failed in');
  assert.equal(f.head(), initial);
  assert.equal(f.head('origin/dev'), initial);
});

test('stops before cloning when the target directory cannot be listed', options, t => {
  // Arrange
  const f = fixture(t);
  f.init();
  fs.mkdirSync(f.projectRoot);
  f.stub('ls', 'exit 2');

  // Act
  const result = f.run();

  // Assert
  expectFailure(result, 'cannot read');
  assert.deepEqual(fs.readdirSync(f.projectRoot), []);
});
