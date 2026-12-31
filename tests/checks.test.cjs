'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { compare } = require('../src/compare.js');
const baseline = require('../examples/before.json');
const current = require('../examples/after.json');
const rules = require('../examples/checks.json');

test('each of the four approved settings passes before and three fail after', () => {
  assert.deepEqual(compare([], baseline, rules).checks.map(c => c.passed), [true, true, true, true]);
  const report = compare(baseline, current, rules);
  assert.deepEqual(report.checks.map(c => c.passed), [false, false, false, true]);
  assert.equal(report.checks[0].failures[0].actual, 'enabledForReportingButNotEnforced');
  assert.equal(report.checks[1].failures[0].expected, 'AND');
  assert.equal(report.checks[2].failures[0].path, 'conditions.users.excludeGroups');
});

test('rules still detect an unchanged but noncompliant configuration', () => {
  const { changes, checks } = compare(current, current, rules);
  assert.equal(changes.length, 0);
  assert.equal(checks.filter(c => !c.passed).length, 3);
});

test('missing policies and fields are explicit failures, even when expecting null', () => {
  const custom = structuredClone(rules);
  custom.rules[0].expect = { 'conditions.absent': null };
  assert.deepEqual(compare([], [], custom).checks[0].failures, [{ path: 'policy', missing: true }]);
  assert.deepEqual(compare([], baseline, custom).checks[0].failures,
    [{ path: 'conditions.absent', missing: true, expected: null }]);
});

test('ambiguous or malformed checks cannot silently pass', () => {
  const rule = rules.rules[0];
  for (const input of [null, {}, { version: 2, rules: [rule] }, { version: 1, rules: [] },
    ...[[rule, rule], [{ ...rule, expect: {} }], [{ ...rule, expect: { 'a..b': 1 } }],
      [{ ...rule, expected: true }]].map(items => ({ version: 1, rules: items }))]) {
    assert.throws(() => compare([], [], input));
  }
});

test('matrix shows exactly two changed outcomes in either direction', () => {
  for (const [a, b] of [[baseline, current], [current, baseline]]) {
    const { changes } = compare(a, b);
    const matrices = changes.filter(c => c.matrix);
    assert.equal(matrices.length, 1);
    const matrix = matrices[0].matrix;
    assert.equal(matrix.length, 4);
    assert.equal(matrix.filter(row => row.before !== row.after).length, 2);
    for (const row of matrix) {
      const { mfa, compliantDevice } = row;
      const expected = [mfa && compliantDevice, mfa || compliantDevice];
      assert.deepEqual([row.before, row.after], a === baseline ? expected : expected.reverse());
    }
  }
});

test('no simulation for other factors, unsupported controls or concurrent edits', () => {
  for (const extra of [
    { termsOfUse: ['id'] }, { authenticationStrength: { id: 'strong' } }, { unknown: true },
    { customAuthenticationFactors: ['id'] }, { builtInControls: ['mfa', 'domainJoinedDevice'] }
  ]) {
    const a = structuredClone(baseline.value[2]);
    Object.assign(a.grantControls, extra);
    const b = structuredClone(a);
    b.grantControls.operator = 'OR';
    assert.equal(compare([a], [b]).changes[0].matrix, undefined);
  }
  const altered = structuredClone(current.value[2]);
  altered.conditions.users.excludeRoles = ['exception'];
  assert.equal(compare([baseline.value[2]], [altered]).changes[0].matrix, undefined);
});

test('CLI enforces checks independently of severity filters', () => {
  for (const [file, status] of [['before', 0], ['after', 2]]) {
    const path = 'examples/' + file + '.json';
    const res = spawnSync(process.execPath, ['src/cli.cjs', path, path, '--checks',
      'examples/checks.json', '--json', '--fail-on', 'high'], { cwd: __dirname + '/..', encoding: 'utf8' });
    assert.equal(res.status, status);
    assert.equal(JSON.parse(res.stdout).checks.length, 4);
  }
});
