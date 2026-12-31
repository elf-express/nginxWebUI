// The weekly workflow that opens PRs for newer upstream pins (E-984): what starts it, what it
// may write, when it goes on to write, and that its gh calls stay in the repository it runs in.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { read, jobs, steps, mapping, runScript } = require('./workflow-runner');

const pins = read('dependency-pins.yml');
const build = read('build.yml');
const { bouncer, crs } = jobs(pins);
const defaultShell = mapping(pins, 0).defaults?.run?.shell;

// An `echo "::error::…"` line may name a gh command without running it. Quotes, parentheses and
// backticks are not accepted in it, so nothing inside can be a command.
const isMessage = line => /^\s*echo "::(?:error|notice)::[^"`()]*"$/.test(line);

// The `gh pr …` and `gh workflow run …` commands of a job, each on one line: a command split
// with trailing backslashes is joined first, so its options are not missed.
function ghCommands(job) {
  return steps(job)
    .flatMap(step => (step.run ?? '').replace(/\\\n\s*/g, ' ').split('\n'))
    .filter(line => !isMessage(line))
    .flatMap(line => line.match(/\bgh (?:pr|workflow run)\b.*/g) ?? []);
}

const starting = (commands, start) => commands.filter(command => command.startsWith(start));

// Runs one step offline with the workflow's default shell. `commands` maps a command name to the
// bash script that stands in for it. `outputs` is what the step wrote to $GITHUB_OUTPUT.
function runStep(step, commands, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-pins-step-'));
  try {
    const output = path.join(dir, 'output');
    fs.writeFileSync(output, '');
    for (const [name, script] of Object.entries(commands)) {
      fs.writeFileSync(path.join(dir, name), `#!/bin/bash\n${script}`, { mode: 0o755 });
    }
    const result = runScript({ ...step, shell: step.shell ?? defaultShell }, {
      cwd: dir,
      env: {
        PATH: dir + path.delimiter + process.env.PATH, RUNNER_TEMP: dir, GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: 'example/project', ...env,
      },
    });
    const lines = fs.readFileSync(output, 'utf8').split('\n').filter(Boolean);
    return {
      status: result.status,
      log: result.stdout + result.stderr,
      outputs: Object.fromEntries(lines.map(line => line.split(/=(.*)/, 2))),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Stand-ins for the plan step. `node` answers with $FAKE_PLAN and $FAKE_TAKEN; without FAKE_TAKEN the
// lookup fails with exit 2, as dependency-pins.js does. Any call that is not expected exits 99.
const PLAN_COMMANDS = {
  gh: '[ "$*" = "api repos/crowdsecurity/cs-nginx-bouncer/releases/latest" ] || exit 99\necho "{}"\n',
  curl: '[ "$1 $2 $3 $4" = "-fL --retry 3 -o" ] || exit 99\necho "{}" > "$5"\n',
  node: `[ "$1" = "$RUNNER_TEMP/dependency-pins.js" ] || exit 99
case "$2 $3" in
  "bouncer-plan --release" | "crs-plan --index") [ -s "$4" ] || exit 99; echo "$FAKE_PLAN" ;;
  "taken --branch")
    [ "$4" = "$FAKE_BRANCH" ] || exit 99
    [ -n "\${FAKE_TAKEN:-}" ] || exit 2
    echo "$FAKE_TAKEN" ;;
  *) exit 99 ;;
esac
`,
};

// The plan step writes outputs only for a new version whose branch is known not to be taken.
function assertPlanDecides(job, plan, outputs) {
  const step = steps(job).find(({ id }) => id === 'plan');
  const decide = (answer, taken) => {
    const env = { FAKE_PLAN: JSON.stringify(answer), FAKE_BRANCH: plan.branch };
    if (taken !== undefined) env.FAKE_TAKEN = JSON.stringify({ taken });
    return runStep(step, PLAN_COMMANDS, env);
  };
  for (const [name, result, expected] of [
    ['nothing newer', decide({ action: 'none' }), { status: 0, outputs: {} }],
    ['taken', decide(plan, true), { status: 0, outputs: {} }],
    ['not taken', decide(plan, false), { status: 0, outputs }],
    ['lookup failed', decide(plan), { status: 2, outputs: {} }],
  ]) {
    assert.deepEqual({ status: result.status, outputs: result.outputs }, expected, `${plan.branch}, ${name}: ${result.log}`);
  }
}

// Every step after the plan step is skipped unless the plan step wrote a branch.
function assertGated(job) {
  const all = steps(job);
  const later = all.slice(all.findIndex(({ id }) => id === 'plan') + 1);
  assert.ok(later.length > 0 && later.length < all.length);
  for (const step of later) assert.equal(step.if, "steps.plan.outputs.branch != ''", step.name);
}

test('pins run weekly and by hand', () => {
  const { on } = mapping(pins, 0);
  assert.deepEqual(Object.keys(on), ['schedule', 'workflow_dispatch']);
  assert.deepEqual(on.schedule, [{ cron: '17 2 * * 1' }]);
  // bash with pipefail: without it a failed command at the start of a pipe goes unnoticed
  assert.equal(defaultShell, 'bash');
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

  // and those jobs reach their writing steps only when there is a PR to open
  assertGated(bouncer);
  assertGated(crs);
  const update = { action: 'update', version: 'v1.2.6', branch: 'chore/e-984-bouncer-v1.2.6' };
  assertPlanDecides(bouncer, update, { version: update.version, branch: update.branch });
  const remind = { action: 'remind', branch: 'chore/e-984-crs-4.31' };
  assertPlanDecides(crs, remind, { branch: remind.branch });
});

test('only the bouncer job dispatches build', () => {
  const dispatches = starting(ghCommands(bouncer), 'gh workflow run');
  assert.equal(dispatches.length, 1);
  assert.match(dispatches[0], /^gh workflow run build\.yml --ref "\$BRANCH"/);
  assert.deepEqual(starting(ghCommands(crs), 'gh workflow run'), []);

  // a failed start stays red and says what to do: later runs skip this version, its PR is already open
  const start = steps(bouncer).find(step => step.run?.includes('gh workflow run'));
  const dispatch = exit => runStep(start, { gh: `exit ${exit}\n` }, { BRANCH: 'chore/e-984-bouncer-v1.2.6' });
  assert.deepEqual(dispatch(0), { status: 0, log: '', outputs: {} });
  const failed = dispatch(4);
  assert.notEqual(failed.status, 0);
  assert.match(failed.log, /^::error::[^\n]*gh workflow run build\.yml --ref chore\/e-984-bouncer-v1\.2\.6\n$/);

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
