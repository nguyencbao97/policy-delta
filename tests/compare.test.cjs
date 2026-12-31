'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compare } = require('../src/compare.js');
const baseline = require('../examples/before.json');
const current = require('../examples/after.json');

const reportOnly = 'enabledForReportingButNotEnforced';
function policy(overrides = {}) {
  return {
    id: 'p1', displayName: 'Require MFA', state: 'enabled',
    conditions: { users: { includeUsers: ['All'] } },
    grantControls: { operator: 'OR', builtInControls: ['mfa'] },
    ...overrides,
  };
}

function changed(before, after) {
  const result = compare([policy(before)], [policy(after)]);
  assert.equal(result.changes.length, 1);
  return result.changes[0];
}

test('the demo counts changed policies once and sorts by priority', () => {
  const { summary, changes } = compare(baseline, current);
  assert.deepEqual(summary, {
    before: 12, after: 12, added: 1, removed: 1, modified: 3, unchanged: 8,
    high: 2, review: 2, info: 1,
  });
  assert.deepEqual(changes.map(c => c.priority), ['high', 'high', 'review', 'review', 'info']);
  assert.equal(new Set(changes.map(c => c.id)).size, changes.length);
});

test('incomplete Graph exports and malformed envelopes are rejected', () => {
  assert.throws(() => compare({ value: [], '@odata.nextLink': 'page2' }, []), /page/i);
  assert.throws(() => compare([], { value: [], '@odata.count': 1 }), /count/i);
  for (const input of [null, {}, '[]', { value: {} }]) {
    assert.throws(() => compare(input, []), /array/i);
  }
  assert.deepEqual(compare([], { value: [], '@odata.count': 0 }).changes, []);
});

test('invalid identity, state, object and assignment types fail validation', () => {
  assert.throws(() => compare([policy(), policy()], []), /duplicate/i);
  for (const invalid of [
    { id: '' }, { id: ' p1' }, { id: 7 }, { displayName: ' ' }, { state: 'active' },
    { conditions: null }, { conditions: [] }, { grantControls: false },
    { grantControls: { builtInControls: 'mfa' } },
    { conditions: { users: { excludeGroups: 'one' } } },
    { conditions: { clientAppTypes: ['browser', 42] } },
    { conditions: { users: { includeGroups: [''] } } },
  ]) {
    assert.throws(() => compare([], [policy(invalid)]), Error, JSON.stringify(invalid));
  }
});

test('excessively nested extensions fail with a bounded depth error', () => {
  let extension = true;
  for (let i = 0; i < 50; i++) extension = { child: extension };
  assert.throws(() => compare([policy({ extension })], []), /nesting|depth/i);
});

test('metadata and known list ordering are ignored without mutating input', () => {
  const before = policy({
    modifiedDateTime: '2026-06-15T01:00:00Z',
    conditions: {
      applications: { includeApplications: ['b', 'a'] },
      users: { excludeGroups: ['g2', 'g1'] },
      signInRiskLevels: ['medium', 'high'],
    },
    grantControls: { operator: 'AND', builtInControls: ['mfa', 'compliantDevice'] },
  });
  const copy = structuredClone(before);
  const after = policy({
    '@odata.context': 'example',
    createdDateTime: '2026-06-10T01:00:00Z',
    conditions: {
      signInRiskLevels: ['high', 'medium'],
      users: { excludeGroups: ['g1', 'g2'] },
      applications: { includeApplications: ['a', 'b'] },
    },
    grantControls: { builtInControls: ['compliantDevice', 'mfa'], operator: 'AND' },
  });
  assert.equal(compare([before], [after]).summary.unchanged, 1);
  assert.deepEqual(before, copy);
});

test('unknown ordered lists and nested metadata remain visible', () => {
  const before = { extension: { sequence: [2, 1], modifiedDateTime: 'a' } };
  const after = { extension: { sequence: [1, 2], modifiedDateTime: 'b' } };
  const { fields, priority } = changed(before, after);
  assert.equal(priority, 'review');
  assert.deepEqual(fields.map(f => f.path), ['extension.modifiedDateTime', 'extension.sequence']);
});

test('a rename retains identity, but a different ID means removal and addition', () => {
  assert.equal(changed({}, { displayName: 'New name' }).priority, 'info');
  const { changes } = compare([policy()], [policy({ id: 'replacement' })]);
  assert.deepEqual(changes.map(c => [c.kind, c.priority]), [['removed', 'high'], ['added', 'review']]);
  const [removed, added] = changes;
  assert.equal(removed.fields[0].before.id, 'p1');
  assert.equal(added.fields[0].after.id, 'replacement');
  assert.ok(!Object.hasOwn(removed.fields[0], 'after'));
  assert.ok(!Object.hasOwn(added.fields[0], 'before'));
});

test('explicit null differs from an omitted property in both directions', () => {
  const property = { sessionControls: null };
  assert.deepEqual(changed({}, property).fields, [{ path: 'sessionControls', after: null }]);
  assert.deepEqual(changed(property, {}).fields, [{ path: 'sessionControls', before: null }]);
  assert.equal(changed({}, { grantControls: null }).priority, 'high');
});

test('enforcement loss outranks a simultaneous rename or scope change', () => {
  for (const state of ['disabled', reportOnly]) {
    const result = changed({}, { state, displayName: 'Pilot', conditions: {} });
    assert.equal(result.priority, 'high');
    assert.deepEqual(result.fields.map(f => f.path), ['conditions.users', 'displayName', 'state']);
    assert.equal(changed({ state }, {}).priority, 'review');
    const inactive = [policy({ state })];
    assert.equal(compare([], inactive).changes[0].priority, 'info');
    assert.equal(compare(inactive, []).changes[0].priority, 'info');
  }
  assert.equal(changed({ state: 'disabled' }, { state: reportOnly }).priority, 'info');
});

test('grant logic distinguishes multiple alternatives from a single control', () => {
  const grant = (operator, ...builtInControls) => ({ grantControls: { operator, builtInControls } });
  const required = grant('AND', 'mfa', 'compliantDevice');
  const either = grant('OR', 'mfa', 'compliantDevice');
  assert.equal(changed(required, either).priority, 'high');
  assert.equal(changed(either, required).priority, 'review');
  assert.equal(changed(required, grant('AND', 'mfa')).priority, 'high');
  assert.equal(changed(grant('AND', 'mfa'), grant('OR', 'mfa')).priority, 'review');
});

test('exclusion notices identify additions even when the list size is unchanged', () => {
  for (const type of ['Group', 'Role', 'User']) {
    const scope = id => ({ conditions: { users: { ['exclude' + type + 's']: [id] } } });
    const result = changed(scope('original'), scope('replacement'));
    assert.equal(result.priority, 'review');
    assert.match(result.headline, new RegExp(type + ' exclusion', 'i'));
    assert.doesNotMatch(changed(scope('original'), {}).headline, /exclusion added/i);
  }
});

test('opaque keys do not shadow object internals or collide with nested paths', () => {
  const extension = JSON.parse('{"__proto__":{"testMarker":true},"constructor":1,"a.b":1,"a":{"b":2},"a~1b":3}');
  const result = changed({ extension: {} }, { extension });
  const paths = result.fields.map(f => f.path);
  assert.equal(new Set(paths).size, 5);
  assert.ok(paths.includes('extension.__proto__'));
  assert.ok(paths.includes('extension.constructor'));
  assert.equal(Object.prototype.testMarker, undefined);
});

test('ties resolve by ID, independently of input order or inherited property names', () => {
  const policies = ['toString', 'constructor', '__proto__'].map(id => policy({ id }));
  const first = compare([], policies);
  const second = compare([], [...policies].reverse());
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(first.changes.map(c => c.id), ['__proto__', 'constructor', 'toString']);
});
