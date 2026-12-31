(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const json = value => JSON.stringify(value, null, 2);
  const title = key => key[0].toUpperCase() + key.slice(1);
  const local = location.protocol === 'file:';
  const demo = JSON.parse($('demo').textContent);
  let report, section, filter, selected;
  const status = item => item.priority || (item.passed ? 'passed' : 'failed');
  const labels = {high: 'High', review: 'Review', info: 'Info', passed: 'Passed', failed: 'Failed'};
  const tag = item => make('span', 'badge ' + status(item), labels[status(item)]);

  function summary() {
    const s = report.summary;
    const errors = report.checks?.filter(c => !c.passed).length;
    const metrics = [
      ['Snapshot size', s.before + ' → ' + s.after, 'Policies before and after'],
      ['Policy changes', report.changes.length, s.modified + ' modified · ' + s.added + ' added · ' + s.removed + ' removed'],
      ['High priority', s.high, s.review + ' for review · ' + s.info + ' informational'],
      ...(report.checks ? [['Baseline checks', errors + ' failed', (report.checks.length - errors) + ' of ' + report.checks.length + ' passed']] :
        [['Unchanged', s.unchanged, 'Matching policy settings']])
    ];
    $('summary').replaceChildren(...metrics.map(([label, value, note]) => {
      const card = make('div', 'metric');
      card.append(make('div', 'eyebrow', label), make('strong', '', value), make('small', '', note));
      return card;
    }));
  }

  function show(data, sources) {
    const result = PolicyDelta.compare(...data);
    report = result;
    $('origin').textContent = sources ? 'Local files' : 'Synthetic demo';
    $('baseline').textContent = (sources || ['before.json'])[0];
    $('current').textContent = sources ? sources[1] : 'after.json';
    $('reset').hidden = !sources;
    $('checks').hidden = !report.checks;
    $('changes').querySelector('span').textContent = report.changes.length;
    $('checks').querySelector('span').textContent = report.checks?.length || 0;
    summary();
    switchTo('changes');
  }

  function switchTo(key) {
    section = key;
    filter = 'all';
    selected = key === 'changes' ? report.changes.find(c => c.matrix) : null;
    for (const id of ['changes', 'checks']) $(id).setAttribute('aria-pressed', String(id === key));
    $('query').value = '';
    $('query').placeholder = key === 'changes' ? 'Search policies' : 'Search checks';
    render();
  }

  function render() {
    const isDiff = section === 'changes';
    const query = $('query').value.trim().toLowerCase();
    const rows = report[section].filter(item =>
      [item.name, item.id, item.policyId, item.headline, ...(item.fields?.map(f => f.path) || [])]
        .filter(Boolean).join(' ').toLowerCase().includes(query));
    const choices = isDiff ? ['all', 'high', 'review', 'info'] : ['all', 'failed', 'passed'];
    $('filters').replaceChildren(...choices.map(key => {
      const count = rows.filter(r => key === 'all' || status(r) === key).length;
      const button = make('button', '', (labels[key] || 'All') + ' ' + count);
      button.setAttribute('aria-pressed', String(filter === key));
      button.onclick = () => {
        filter = key;
        render();
        $('filters').querySelector('[aria-pressed=true]').focus({ preventScroll: true });
      };
      return button;
    }));
    const visible = rows.filter(item => filter === 'all' || filter === status(item));
    if (!visible.includes(selected)) selected = visible[0];
    const picker = $('picker');
    picker.replaceChildren(...visible.map(item => make('option', '', item.name + ' · ' + labels[status(item)])));
    picker.hidden = !visible.length;
    picker.selectedIndex = visible.indexOf(selected);
    picker.onchange = () => {
      selected = visible[picker.selectedIndex];
      render();
    };
    const list = $('list');
    list.replaceChildren();
    for (const item of visible) {
      const button = make('button', 'item');
      const note = isDiff ? item.headline : item.passed ? 'All expected fields match' :
        item.failures.map(f => f.path).join(', ');
      const names = make('span', 'names');
      names.append(make('b', '', item.name), make('small', '', note));
      button.append(names, tag(item));
      button.setAttribute('aria-pressed', String(item === selected));
      button.onclick = () => {
        selected = item;
        picker.selectedIndex = visible.indexOf(item);
        for (const other of list.children) other.setAttribute('aria-pressed', String(other === button));
        detail(item);
        if (matchMedia('(max-width: 830px)').matches) {
          $('detail').focus({ preventScroll: true });
          $('detail').scrollIntoView({ block: 'start' });
        }
      };
      list.append(button);
    }
    if (selected) detail(selected);
    else {
      const empty = !report[section].length;
      list.append(make('p', 'empty', empty ? 'No changes detected' : 'No matching results'));
      $('detail').replaceChildren(make('p', 'empty', empty ?
        'No configuration differences were found in these snapshots.' : 'Try a different search or filter.'));
    }
  }

  function valueText(value) {
    if (value === undefined) return 'Absent';
    if (value === 'enabledForReportingButNotEnforced') return 'Report-only';
    if (value === 'enabled' || value === 'disabled') return title(value);
    if (Array.isArray(value) && !value.length) return 'Empty list';
    return typeof value === 'string' ? value : json(value);
  }

  function diffBlock(path, a, b, checking) {
    const block = make('div', 'field');
    block.append(make('div', 'path', path));
    const pair = make('div', 'pair');
    const names = checking ? ['Expected', 'Actual'] : ['Before', 'After'];
    for (const [index, value] of [a, b].entries()) {
      const cell = make('div');
      cell.append(make('div', 'eyebrow', names[index]), make('pre', 'value', valueText(value)));
      if (index) pair.append(make('div', 'arrow', '→'));
      pair.append(cell);
    }
    block.append(pair);
    return block;
  }

  function matrix(item) {
    const box = make('section', 'matrix');
    const changed = item.matrix.filter(r => r.before !== r.after).length;
    const heading = make('h3', '', 'Grant simulation');
    heading.append(make('span', '', changed + ' outcomes changed'));
    const table = make('table');
    const header = table.createTHead().insertRow();
    for (const label of ['MFA met', 'Compliant device', 'Before', 'After']) header.append(make('th', '', label));
    const body = table.createTBody();
    for (const row of item.matrix) {
      const tr = body.insertRow();
      if (row.before !== row.after) tr.className = 'changed';
      for (const cond of [row.mfa, row.compliantDevice]) tr.insertCell().textContent = cond ? 'Yes' : 'No';
      for (const passes of [row.before, row.after]) {
        const td = tr.insertCell();
        td.textContent = passes ? 'Pass' : 'Fail';
        td.className = passes ? 'good' : 'miss';
      }
    }
    box.append(heading, table, make('p', 'note', 'Assumes the policy applies. This evaluates one grant only. Other policies and session controls can still affect access.'));
    return box;
  }

  function detail(item) {
    const panel = $('detail');
    const checking = section === 'checks';
    const top = make('div', 'topline');
    top.append(tag(item), make('span', 'eyebrow', checking ? 'Baseline check' : title(item.kind) + ' policy'));
    const raw = make('details');
    raw.append(make('summary', '', 'View JSON evidence'), make('pre', 'raw', json(item)));
    panel.replaceChildren(top, make('h2', '', item.name));
    if (checking) {
      panel.append(make('p', 'lead', item.passed ? 'All expected fields match the current snapshot.' :
        'The current snapshot differs from the approved settings.'), make('p', 'path', 'Policy ID · ' + item.policyId));
      for (const f of item.failures) {
        if (f.path === 'policy') panel.append(make('p', 'lead', 'The required policy is missing.'));
        else panel.append(diffBlock(f.path, f.expected, f.actual, true));
      }
    } else {
      if (!item.matrix) panel.append(make('p', 'lead', item.guidance));
      for (const f of item.fields) panel.append(diffBlock(f.path, f.before, f.after, false));
      if (item.matrix) panel.append(matrix(item));
    }
    panel.append(raw);
  }

  async function read(file) {
    if (file.size > 5 * 1024 * 1024) throw new Error(file.name + ' exceeds 5 MiB.');
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
    } catch {
      throw new Error('Could not read ' + file.name + ' as UTF-8 JSON.');
    }
  }
  $('loadLabel').textContent = local ? 'Compare files' : 'Use offline';
  $('modalTitle').textContent = local ? 'Compare local files' : 'Use PolicyDelta offline';
  $('offline').hidden = local;
  $('files').hidden = !local;
  $('load').onclick = () => {
    $('error').textContent = '';
    $('modal').showModal();
  };
  $('dismiss').onclick = () => $('modal').close();
  $('modal').onclose = () => $('files').reset();
  $('files').onsubmit = async event => {
    event.preventDefault();
    if (!local) return;
    const files = ['beforeFile', 'afterFile', 'checksFile'].map(id => $(id).files[0]).filter(Boolean);
    const submit = $('files').querySelector('button');
    submit.disabled = true;
    try {
      const data = await Promise.all(files.map(read));
      if (!$('modal').open) return;
      show(data, files.map(file => file.name));
      $('modal').close();
    } catch (error) {
      $('error').textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  };
  $('reset').onclick = () => show(demo);
  $('export').onclick = () => {
    const url = URL.createObjectURL(new Blob([json(report)], { type: 'application/json' }));
    const a = make('a');
    a.href = url;
    a.download = 'policy-delta-report.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  $('query').oninput = render;
  $('changes').onclick = () => switchTo('changes');
  $('checks').onclick = () => switchTo('checks');
  show(demo);
})();
