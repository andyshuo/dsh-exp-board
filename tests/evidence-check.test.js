/**
 * Contract for `scripts/evidence-check.mjs`: the per-file and directory budgets
 * are evaluated from an in-memory `{ name, size }` list, so this suite never
 * creates, writes or deletes a file (the rule from issue #84).
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_MAX_FILE_KB,
  DEFAULT_MAX_TOTAL_KB,
  checkEvidence,
  formatSize,
  parseArgs,
  renderReport,
  run,
} from '../scripts/evidence-check.mjs';

const KB = 1024;

/** One fake evidence entry, in KiB plus an optional byte overshoot. */
function png(name, kb, extra = 0) {
  return { name, size: kb * KB + extra };
}

test('the defaults are the documented 200 KiB / 4096 KiB budget', () => {
  assert.equal(DEFAULT_MAX_FILE_KB, 200);
  assert.equal(DEFAULT_MAX_TOTAL_KB, 4096);
  assert.deepEqual(parseArgs([]), { maxFileKb: 200, maxTotalKb: 4096, help: false });
});

test('names a file over the per-file budget, with its size', () => {
  const result = checkEvidence([
    png('small-after.png', 40),
    png('node-detail-codeblock-after.png', 592),
  ]);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.oversized.map((entry) => entry.name),
    ['node-detail-codeblock-after.png'],
  );
  assert.equal(result.totalBytes, 632 * KB);

  const report = renderReport(result);
  assert.match(report, /FAIL docs\/evidence\/node-detail-codeblock-after\.png/);
  assert.match(report, /592 KiB \(limit 200 KiB per file\)/);
  assert.match(report, /FAIL: 1 file\(s\) over 200 KiB/);
});

test('the per-file limit is strict: exactly 200 KiB passes, one byte over fails', () => {
  const atLimit = checkEvidence([png('edge-after.png', 200)]);
  assert.equal(atLimit.ok, true);
  assert.equal(atLimit.oversized.length, 0);

  const over = checkEvidence([png('edge-after.png', 200, 1)]);
  assert.equal(over.ok, false);
  assert.equal(over.oversized.length, 1);
});

test('fails on the PNG total when every file is small enough', () => {
  const entries = Array.from({ length: 21 }, (_, index) => png(`pair-${index}-after.png`, 199));
  const result = checkEvidence(entries);
  assert.equal(result.oversized.length, 0);
  assert.equal(result.totalBytes, 4179 * KB);
  assert.equal(result.overTotal, true);
  assert.equal(result.ok, false);

  const report = renderReport(result);
  assert.match(report, /FAIL total 4\.1 MiB > 4 MiB \(per-directory limit\)/);
  assert.match(report, /total over 4 MiB/);
});

test('only PNGs count, case-insensitively; report files never trip the budget', () => {
  const entries = [
    { name: 'delete-header-900.json', size: 10 * 1024 * KB },
    { name: 'layer-edge-report.txt', size: 10 * 1024 * KB },
    png('tiny-after.png', 10),
    png('SHOUT-AFTER.PNG', 20),
  ];
  const result = checkEvidence(entries);
  assert.equal(result.files.length, 2);
  assert.equal(result.totalBytes, 30 * KB);
  assert.equal(result.ok, true);
});

test('--max-file and --max-total override the defaults, both spellings', () => {
  assert.deepEqual(parseArgs(['--max-file', '300', '--max-total', '8192']), {
    maxFileKb: 300,
    maxTotalKb: 8192,
    help: false,
  });
  assert.deepEqual(parseArgs(['--max-file=200', '--max-total=4096']), {
    maxFileKb: 200,
    maxTotalKb: 4096,
    help: false,
  });

  const relaxed = checkEvidence([png('large-after.png', 592)], parseArgs(['--max-file', '1000']));
  assert.equal(relaxed.ok, true);
});

test('rejects missing, zero, negative, non-numeric and unknown arguments', () => {
  for (const argv of [
    ['--max-file'],
    ['--max-file', '0'],
    ['--max-file', '-1'],
    ['--max-file', 'abc'],
    ['--max-total'],
    ['--max-total', '4.5'],
    ['--wat'],
  ]) {
    assert.throws(() => parseArgs(argv), /--max-file|--max-total|unknown argument/);
  }
});

test('renders PASS when the directory is within budget', () => {
  const report = renderReport(checkEvidence([png('a-after.png', 10)]));
  assert.match(report, /1 PNG, 10 KiB total \(limit 4 MiB\)/);
  assert.match(report, /^  PASS$/m);
});

test('formatSize keeps small files in bytes and large ones in MiB', () => {
  assert.equal(formatSize(999), '999 B');
  assert.equal(formatSize(10 * KB), '10 KiB');
  assert.equal(formatSize(592 * KB), '592 KiB');
  assert.equal(formatSize(4 * KB * KB), '4 MiB');
});

test('run() uses the injected list, never the disk, and maps verdicts to exit codes', () => {
  const failing = run([], () => [png('node-detail-codeblock-after.png', 592)]);
  assert.equal(failing.code, 1);
  assert.match(failing.text, /node-detail-codeblock-after\.png/);

  const passing = run(['--max-file', '1000'], () => [png('large-after.png', 592)]);
  assert.equal(passing.code, 0);
  assert.match(passing.text, /PASS/);

  const usage = run(['--wat'], () => []);
  assert.equal(usage.code, 2);
  assert.match(usage.text, /unknown argument/);

  assert.equal(run(['--help'], () => []).code, 0);
});

test('run() reports an unreadable evidence directory instead of printing a stack', () => {
  const missing = run([], () => {
    throw new Error('ENOENT: no such file or directory');
  });
  assert.equal(missing.code, 2);
  assert.match(missing.text, /cannot read docs\/evidence: ENOENT/);
});
