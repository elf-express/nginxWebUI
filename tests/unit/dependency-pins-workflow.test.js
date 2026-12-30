// The weekly workflow that opens PRs for newer upstream pins (E-984): what starts it, what it
// may write, and that its gh calls stay in the repository it runs in.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { read, jobs, steps, mapping } = require('./workflow-runner');

const pins = read('dependency-pins.yml');
const build = read('build.yml');
const { bouncer, crs } = jobs(pins);

// The `gh pr …` and `gh workflow run …` commands of a job, each on one line: a command split
// with trailing backslashes is joined first, so its options are not missed.
function ghCommands(job) {
  return steps(job)
    .flatMap(step => (step.run ?? '').replace(/\\\n\s*/g, ' ').split('\n'))
    .flatMap(line => line.match(/\bgh (?:pr|workflow run)\b.*/g) ?? []);
}

const starting = (commands, start) => commands.filter(command => command.startsWith(start));

test('pins run weekly and by hand', () => {
  const { on } = mapping(pins, 0);
  assert.deepEqual(Object.keys(on), ['schedule', 'workflow_dispatch']);
  assert.deepEqual(on.schedule, [{ cron: '17 2 * * 1' }]);
});

test('pins grant write only to the jobs that open PRs', () => {
  // `permissions: {}` as this reader sees it; the ci job of build.yml has the same value
  const none = jobs(build).ci.permissions;
  assert.notEqual(none, undefined);
  assert.deepEqual(mapping(pins, 0).permissions, none);
  assert.deepEqual(Object.keys(jobs(pins)), ['bouncer', 'crs']);
  assert.deepEqual(bouncer.permissions, { contents: 'write', 'pull-requests': 'write', actions: 'write' });
  assert.deepEqual(crs.permissions, { contents: 'write', 'pull-requests': 'write' });
  for (const forbidden of ['secrets.', 'gh pr merge', 'push origin dev']) {
    assert.ok(!pins.includes(forbidden), forbidden);
  }
});

test('only the bouncer job dispatches build', () => {
  const dispatches = starting(ghCommands(bouncer), 'gh workflow run');
  assert.equal(dispatches.length, 1);
  assert.match(dispatches[0], /^gh workflow run build\.yml --ref "\$BRANCH"/);
  assert.deepEqual(starting(ghCommands(crs), 'gh workflow run'), []);

  const reminders = starting(ghCommands(crs), 'gh pr create');
  assert.equal(reminders.length, 1);
  assert.match(reminders[0], / --draft(?: |$)/);
});

test('every gh call targets the running repository', () => {
  for (const [name, job] of Object.entries({ bouncer, crs })) {
    const commands = ghCommands(job);
    for (const command of commands) assert.ok(command.includes(' --repo "$GITHUB_REPOSITORY"'), `${name}: ${command}`);
    const creates = starting(commands, 'gh pr create');
    assert.equal(creates.length, 1, name);
    for (const command of creates) assert.match(command, / --base dev(?: |$)/, name);
  }
});
