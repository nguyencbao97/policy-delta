/* Shared by the offline viewer and Node CLI. No I/O or tenant access. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PolicyDelta = factory();
})(globalThis, function () {
  'use strict';

  const states = new Set(['enabled', 'disabled', 'enabledForReportingButNotEnforced']);
  const metadata = new Set(['createdDateTime', 'modifiedDateTime']);
  const priorityOrder = { high: 0, review: 1, info: 2 };
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isText = value => typeof value === 'string' && value.trim().length > 0;
  const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;

  // Graph assignments and control lists are unordered. Keep other arrays in
  // sequence so future order-sensitive fields are still compared faithfully.
  const unordered = new Set([
    'conditions.clientAppTypes', 'conditions.signInRiskLevels', 'conditions.userRiskLevels',
    'conditions.servicePrincipalRiskLevels', 'conditions.insiderRiskLevels',
    'grantControls.builtInControls', 'grantControls.termsOfUse',
    'grantControls.customAuthenticationFactors', 'grantControls.authenticationStrength.allowedCombinations',
    ...['include', 'exclude'].flatMap(prefix => [
      ...['Users', 'Roles', 'Groups'].map(key => 'conditions.users.' + prefix + key),
      'conditions.platforms.' + prefix + 'Platforms',
      'conditions.applications.' + prefix + 'Applications',
      'conditions.locations.' + prefix + 'Locations',
      'conditions.clientApplications.' + prefix + 'ServicePrincipals',
      'conditions.users.' + prefix + 'GuestsOrExternalUsers.externalTenants.members'
    ]),
    'conditions.applications.includeUserActions',
    'conditions.applications.includeAuthenticationContextClassReferences'
  ]);

  function canonical(value, path = '', depth = 0) {
    if (depth > 40) throw new Error('Policy nesting exceeds 40 levels.');
    if (unordered.has(path) && value != null && !Array.isArray(value)) {
      throw new Error('Expected a list in ' + path + '.');
    }
    if (Array.isArray(value)) {
      if (unordered.has(path)) {
        if (!value.every(isText)) throw new Error('Expected strings in ' + path + '.');
        return [...value].sort();
      }
      return value.map(item => canonical(item, path + '[]', depth + 1));
    }
    if (!isObject(value)) return value;
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      if (key.startsWith('@odata.') || (!depth && metadata.has(key))) continue;
      // Escape literal dots, keeping unknown fields distinct from nested paths.
      const segment = key.replaceAll('~', '~0').replaceAll('.', '~1') || '~2';
      result[key] = canonical(value[key], depth ? path + '.' + segment : segment, depth + 1);
    }
    return result;
  }

  function snapshot(data, label) {
    if (data?.['@odata.nextLink']) {
      throw new Error(label + ' has more pages. Combine all Graph pages before comparing.');
    }
    const policies = Array.isArray(data) ? data : data?.value;
    if (!Array.isArray(policies)) throw new Error(label + ' must be a policy array or a Graph value array.');
    if (data['@odata.count'] != null && data['@odata.count'] !== policies.length) {
      throw new Error(label + ' count differs from the number of policies. Check the export.');
    }
    const index = new Map();
    for (const [i, policy] of policies.entries()) {
      const at = label + ' policy ' + (i + 1);
      if (!isObject(policy) || !isText(policy.id) || policy.id !== policy.id.trim()) {
        throw new Error(at + ' needs a nonempty id without surrounding spaces.');
      }
      if (!isText(policy.displayName)) throw new Error(at + ' needs a displayName.');
      if (!states.has(policy.state)) throw new Error(at + ' has a missing or unsupported state.');
      if (!isObject(policy.conditions)) throw new Error(at + ' needs a conditions object.');
      if (policy.grantControls != null && !isObject(policy.grantControls)) {
        throw new Error(at + ' has invalid grantControls.');
      }
      if (index.has(policy.id)) throw new Error(at + ' has a duplicate id.');
      index.set(policy.id, canonical(policy));
    }
    return index;
  }

  function fieldsChanged(before, after, path = '') {
    if (before === after) return [];
    if (isObject(before) && isObject(after)) {
      const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
      return keys.flatMap(key => {
        const segment = key.replaceAll('~', '~0').replaceAll('.', '~1') || '~2';
        return fieldsChanged(before[key], after[key], path ? path + '.' + segment : segment);
      });
    }
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    // Missing and explicitly null remain distinguishable in JSON output.
    const field = { path: path || 'policy' };
    if (before !== undefined) field.before = before;
    if (after !== undefined) field.after = after;
    return [field];
  }

  function finding(priority, headline, guidance) {
    return { priority, headline, guidance };
  }

  function describe(before, after, fields) {
    if (!after) return finding(before.state === 'enabled' ? 'high' : 'info',
      before.state === 'enabled' ? 'Enabled policy removed' : 'Inactive policy removed',
      'Check that both exports cover the same tenant and scope. Confirm whether a replacement policy exists.');
    if (!before) return finding(after.state === 'enabled' ? 'review' : 'info',
      after.state === 'enabled' ? 'New policy enabled' : 'New inactive policy',
      'Check which users and apps this policy targets, then verify the rollout plan with the policy owner.');

    if (before.state === 'enabled' && after.state !== 'enabled') {
      const reporting = after.state === 'enabledForReportingButNotEnforced';
      return finding('high', reporting ? 'Enforcement changed to report-only' : 'Policy disabled',
        reporting
          ? 'This policy no longer enforces its controls. Confirm the change was approved and check whether another policy covers the same sign-ins.'
          : 'Check the approval for disabling this policy and verify coverage for the affected users and apps.');
    }
    if (fields.every(field => field.path === 'displayName')) return finding('info', 'Policy renamed',
      'The policy ID is unchanged. Update references that use the old display name.');
    if (after.state !== 'enabled') return finding('info', 'Inactive policy updated',
      'Review these settings before enabling the policy.');
    if (before.state !== 'enabled') return finding('review', 'Policy enabled',
      'Check the intended rollout scope and review recent sign-in results for unexpected interruptions.');

    const oldGrant = before.grantControls;
    const newGrant = after.grantControls;
    const oldControls = Array.isArray(oldGrant?.builtInControls) ? oldGrant.builtInControls : [];
    const newControls = Array.isArray(newGrant?.builtInControls) ? newGrant.builtInControls : [];
    if (oldGrant?.operator === 'AND' && newGrant?.operator === 'OR' &&
        new Set(newControls).size > 1) {
      return finding('high', 'Grant changed from AND to OR',
        'One of the listed controls can now satisfy this grant. Check whether the policy should still require all of them.');
    }
    if (oldControls.some(control => !newControls.includes(control))) {
      return finding('high', 'Grant control removed',
        'Check for a replacement requirement, such as an authentication strength. Review the remaining controls together.');
    }
    for (const key of ['excludeGroups', 'excludeUsers', 'excludeRoles']) {
      const prior = before.conditions.users?.[key];
      const current = after.conditions.users?.[key];
      const existing = new Set(Array.isArray(prior) ? prior : []);
      if (Array.isArray(current) && current.some(id => !existing.has(id))) {
        const type = { excludeGroups: 'Group', excludeUsers: 'User', excludeRoles: 'Role' }[key];
        return finding('review', type + ' exclusion added',
          'Verify the excluded identities, the business reason for the exception and when it should be reviewed.');
      }
    }
    return finding('review', 'Policy settings updated',
      'Review all changed fields against the approved configuration and check the affected assignments.');
  }

  // Only model an isolated grant expression. A matching assignment is assumed.
  // Other policies, authentication strength and session controls are out of scope.
  function grantMatrix(a, b, fields) {
    if (a?.state !== 'enabled' || b?.state !== 'enabled' ||
        fields.length !== 1 || fields[0].path !== 'grantControls.operator') return;
    const grant = b.grantControls;
    const controls = grant.builtInControls;
    if (!['AND', 'OR'].includes(a.grantControls.operator) || !['AND', 'OR'].includes(grant.operator) ||
        JSON.stringify(controls) !== '["compliantDevice","mfa"]') return;
    for (const [key, value] of Object.entries(grant)) {
      if (['operator', 'builtInControls'].includes(key) || value == null) continue;
      if (['customAuthenticationFactors', 'termsOfUse'].includes(key) && Array.isArray(value) && !value.length) continue;
      return;
    }
    const rows = [];
    for (const mfa of [false, true]) {
      for (const compliantDevice of [false, true]) {
        const passes = operator => operator === 'AND' ? mfa && compliantDevice : mfa || compliantDevice;
        rows.push({ mfa, compliantDevice, before: passes(a.grantControls.operator), after: passes(grant.operator) });
      }
    }
    return rows;
  }

  // Evaluate the current snapshot independently of the diff. A quiet diff can
  // still violate an approved baseline if the same drift exists in both files.
  function validateChecks(index, config) {
    if (config?.version !== 1 || !Array.isArray(config.rules) || !config.rules.length ||
        Object.keys(config).some(key => !['version', 'rules'].includes(key))) {
      throw new Error('Checks require version 1 and a nonempty rules array.');
    }
    const names = new Set();
    return config.rules.map((rule, i) => {
      if (!isText(rule?.name) || names.has(rule.name) || !isText(rule.policyId) ||
          !isObject(rule.expect) || !Object.keys(rule.expect).length ||
          Object.keys(rule).some(key => !['name', 'policyId', 'expect'].includes(key))) {
        throw new Error('Check ' + (i + 1) + ' needs a unique name, policyId and nonempty expect object.');
      }
      names.add(rule.name);
      const policy = index.get(rule.policyId);
      const failures = [];
      for (const [path, target] of Object.entries(rule.expect)) {
        if (!/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)*$/.test(path) ||
            path.split('.').length > 40 || metadata.has(path)) {
          throw new Error('Invalid check field in rule ' + (i + 1) + '.');
        }
        const expected = canonical(target, path, 1);
        if (!policy) continue;
        const actual = path.split('.').reduce((obj, key) =>
          isObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined, policy);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push({ path, expected, ...(actual === undefined ? { missing: true } : { actual }) });
        }
      }
      if (!policy) failures.push({ path: 'policy', missing: true });
      return { name: rule.name, policyId: rule.policyId, passed: !failures.length, failures };
    });
  }

  function compare(beforeData, afterData, checks) {
    const before = snapshot(beforeData, 'Baseline');
    const after = snapshot(afterData, 'Current snapshot');
    const changes = [];
    const summary = {
      before: before.size, after: after.size, added: 0, removed: 0,
      modified: 0, unchanged: 0, high: 0, review: 0, info: 0
    };
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(id);
      const b = after.get(id);
      const fields = fieldsChanged(a, b);
      if (fields.length === 0) {
        summary.unchanged++;
        continue;
      }
      const kind = !a ? 'added' : !b ? 'removed' : 'modified';
      const description = describe(a, b, fields);
      summary[kind]++;
      summary[description.priority]++;
      const change = { id, name: (b || a).displayName, kind, ...description, fields };
      const matrix = grantMatrix(a, b, fields);
      if (matrix) change.matrix = matrix;
      changes.push(change);
    }
    changes.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] ||
      compareText(a.name, b.name) || compareText(a.id, b.id));
    const report = { summary, changes };
    if (checks !== undefined) report.checks = validateChecks(after, checks);
    return report;
  }
  return { compare };
});
