'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const cli = path.join(__dirname, '..', 'src', 'cli.cjs');
const policy = {
  id: '12345678-0000-4000-8000-000000000001',
  displayName: 'Require MFA',
  state: 'enabled',
  conditions: {
    users: { includeUsers: ['All'] },
    applications: { includeApplications: ['All'] },
    clientAppTypes: ['all'],
  },
  grantControls: { operator: 'OR', builtInControls: ['mfa'] },
};

function run(status, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr || result.stdout);
  if (status === 1) {
    assert.equal(result.stdout, '');
    assert.ok(result.stderr);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  } else {
    assert.equal(result.stderr, '');
  }
  return result;
}

function pair(t, changes = { state: 'disabled' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy delta '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const before = path.join(dir, 'before.json');
  const after = path.join(dir, 'after.json');
  fs.writeFileSync(before, '\uFEFF' + JSON.stringify({ value: [policy] }));
  fs.writeFileSync(after, JSON.stringify([{ ...policy, ...changes }]));
  return [before, after];
}

test('help, missing paths and invalid arguments', () => {
  assert.match(run(0, '--help').stdout, /--fail-on/);
  assert.match(run(1).stderr, /before and after/i);
  run(1, '--unknown');
  run(1, 'a', 'b', '--fail-on');
  run(1, 'a', 'b', '--fail-on', 'low');
  run(1, 'a', 'b', '--fail-on=high', '--fail-on=any');
});

test('text output accepts UTF-8 BOM, spaces in paths and mixed snapshot formats', t => {
  const { stdout } = run(0, ...pair(t));
  assert.match(stdout, /\[HIGH\] Require MFA/);
  assert.match(stdout, /state.*enabled.*disabled/);
});

test('matched thresholds preserve a parseable report and exit 2', t => {
  const paths = pair(t);
  for (const threshold of ['high', 'review', 'any']) {
    const result = run(2, '--json', ...paths, '--fail-on', threshold);
    const { summary, changes } = JSON.parse(result.stdout);
    assert.equal(summary.high, 1);
    assert.equal(changes[0].id, policy.id);
  }
});

test('unchanged snapshots never trip the gate', t => {
  const result = run(0, ...pair(t, {}), '--fail-on=any');
  assert.match(result.stdout, /No policy changes/);
});

test('the gate distinguishes review from informational changes', t => {
  const paths = pair(t, { displayName: 'Renamed MFA policy' });
  run(0, ...paths, '--fail-on=review');
  run(2, ...paths, '--fail-on=any');
  fs.writeFileSync(paths[0], '[]');
  assert.match(run(0, ...paths, '--fail-on=high').stdout, /\[REVIEW\].*\(added\)/);
  run(2, ...paths, '--fail-on=review');
  assert.match(run(2, ...paths.reverse(), '--fail-on=high').stdout, /\[HIGH\].*\(removed\)/);
});

test('hostile labels cannot write terminal controls and survive JSON round trips', t => {
  const displayName = 'MFA\x1B[2J\nInjected\u009b\u202e';
  const paths = pair(t, { displayName, state: 'disabled' });
  const text = run(0, ...paths).stdout;
  const json = run(0, ...paths, '--json').stdout;
  for (const output of [text, json]) assert.doesNotMatch(output, /[\x1b\u009b\u202e]|\nInjected/);
  assert.equal(JSON.parse(json).changes[0].name, displayName);
});

test('file, parsing and validation errors stay off stdout', t => {
  const [before, after] = pair(t);
  fs.writeFileSync(after, '{"private label": broken}');
  const { stderr } = run(1, before, after, '--json', '--fail-on', 'any');
  assert.match(stderr, /Invalid JSON.*after\.json/);
  assert.doesNotMatch(stderr, /private label/);
  fs.writeFileSync(after, '{}');
  run(1, before, after);
  fs.writeFileSync(after, Buffer.from([0xff, 0xfe]));
  assert.match(run(1, before, after).stderr, /UTF-8/);
  fs.unlinkSync(after);
  assert.match(run(1, before, after).stderr, /after\.json/);
  run(1, before, path.dirname(after));
});

test('the 5 MiB per-file boundary is inclusive', t => {
  const [before, after] = pair(t, {});
  const input = fs.readFileSync(after, 'utf8');
  fs.writeFileSync(after, input.padEnd(5 * 1024 * 1024));
  run(0, before, after);
  fs.appendFileSync(after, ' ');
  assert.match(run(1, before, after).stderr, /5 MiB/);
});
