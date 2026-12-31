#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { compare } = require('./compare.js');

const LIMIT = 5 * 1024 * 1024;
const HELP = `PolicyDelta  |  Compare two Conditional Access policy snapshots

Usage
  node src/cli.cjs BEFORE.json AFTER.json [--json] [--checks FILE] [--fail-on high|review|any]

Options
  --checks FILE      Verify the current snapshot against a rules file. Exit 2 on failure.
  --json             Print the full report as JSON.
  --fail-on high     Exit 2 for high-priority changes.
  --fail-on review   Exit 2 for high or review priorities.
  --fail-on any      Exit 2 for any change, including informational changes.
  -h, --help         Show this help.

Inputs must be UTF-8 JSON files of up to 5 MiB each.
Exit 0 for success, 1 for invalid input or arguments, 2 for a matched threshold.
Without --checks or --fail-on, changes do not affect the exit code.`;

// Escape terminal controls and bidirectional overrides in untrusted labels.
// JSON readers recover the original values from the Unicode escapes.
function escapeControls(text) {
  return String(text).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

function readSnapshot(path) {
  const stat = fs.statSync(path);
  if (!stat.isFile()) throw new Error(`Expected a regular JSON file at "${path}".`);
  const tooLarge = () => new Error(`"${path}" exceeds the 5 MiB limit.`);
  if (stat.size > LIMIT) throw tooLarge();
  const bytes = fs.readFileSync(path);
  if (bytes.length > LIMIT) throw tooLarge();

  try {
    // TextDecoder strips a leading UTF-8 BOM, common in PowerShell exports.
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    // Native JSON errors can include excerpts of tenant data.
    throw new Error(`Invalid JSON in "${path}". Check the syntax and UTF-8 encoding.`);
  }
}

function compact(value) {
  const text = escapeControls(value === undefined ? '(absent)' : JSON.stringify(value));
  return text.length > 160 ? text.slice(0, 140) + '… (full value in --json)' : text;
}

function render({ summary: s, changes, checks }) {
  const policyCount = count => `${count} ${count === 1 ? 'policy' : 'policies'}`;
  const lines = [
    `PolicyDelta  |  ${policyCount(s.before)} before, ${policyCount(s.after)} after`,
    `${s.modified} modified   ${s.added} added   ${s.removed} removed   ${s.unchanged} unchanged`,
    `${s.high} high   ${s.review} review   ${s.info} info`,
  ];
  if (!changes.length) lines.push('', 'No policy changes detected.');

  for (const change of changes) {
    const { name, id, kind, priority, headline, guidance, fields } = change;
    lines.push('', escapeControls(`[${priority.toUpperCase()}] ${name} (${kind})`),
      `  ID   ${escapeControls(id)}`, `  ${escapeControls(headline)}`);
    if (kind === 'modified') {
      for (const field of fields) {
        lines.push(`  ${escapeControls(field.path)}   ${compact(field.before)} -> ${compact(field.after)}`);
      }
    } else {
      const policy = fields[0].after ?? fields[0].before;
      lines.push(`  state   ${compact(policy.state)} (full policy in --json)`);
    }
    lines.push(`  ${escapeControls(guidance)}`);
    if (change.matrix) {
      lines.push('  Isolated grant evaluation');
      for (const row of change.matrix) {
        const pass = value => value ? 'pass' : 'fail';
        lines.push(`    MFA=${row.mfa}, compliantDevice=${row.compliantDevice}   ${pass(row.before)} -> ${pass(row.after)}`);
      }
    }
  }
  if (checks) {
    lines.push('', 'Current snapshot checks');
    for (const result of checks) {
      lines.push(`[${result.passed ? 'PASS' : 'FAIL'}] ${escapeControls(result.name)}`);
      for (const item of result.failures) {
        lines.push(`  ${item.path}   ${item.missing ? 'missing' : compact(item.actual) + ' expected ' + compact(item.expected)}`);
      }
    }
  }
  return lines.join('\n');
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      checks: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
      'fail-on': { type: 'string', multiple: true },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  const thresholds = values['fail-on'] || [];
  const [threshold] = thresholds;
  if (thresholds.length > 1 || (thresholds.length && !['high', 'review', 'any'].includes(threshold))) {
    throw new Error('Use --fail-on once with high, review or any.');
  }
  if (positionals.length !== 2) throw new Error('Provide the before and after JSON file paths in order.');

  if (values.checks?.length > 1) throw new Error('Use --checks once.');
  const rules = values.checks ? readSnapshot(values.checks[0]) : undefined;
  const report = compare(readSnapshot(positionals[0]), readSnapshot(positionals[1]), rules);
  console.log(values.json ? escapeControls(JSON.stringify(report)) : render(report));

  const { high, review, info } = report.summary;
  const counts = { high, review: high + review, any: high + review + info };
  if (report.checks?.some(check => !check.passed)) return 2;
  return threshold && counts[threshold] > 0 ? 2 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`PolicyDelta error — ${escapeControls(error.message)}`);
  console.error('Run node src/cli.cjs --help for usage.');
  process.exitCode = 1;
}
