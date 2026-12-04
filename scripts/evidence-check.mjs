#!/usr/bin/env node
/**
 * Evidence size guard for `docs/evidence/`.
 *
 * The before/after screenshots in `docs/evidence/` are review evidence, but
 * they are versioned forever. This check keeps the directory from growing
 * without limit:
 *
 *   - every `docs/evidence/*.png` must be at most `--max-file` KiB (200)
 *   - all PNGs together must be at most `--max-total` KiB (4096 = 4 MiB)
 *
 * Node builtins only. The check only reads the directory: it never creates,
 * rewrites or deletes a file. `checkEvidence()` takes the file list as an
 * argument so the tests can exercise every rule in memory.
 */

import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const KB = 1024;
const PNG = /\.png$/i;

/** Absolute directory the CLI reads. */
export const EVIDENCE_DIR = join(ROOT, 'docs', 'evidence');
/** Path shown in the report, so the output carries no local absolute path. */
export const EVIDENCE_DISPLAY = 'docs/evidence';

export const DEFAULT_MAX_FILE_KB = 200;
export const DEFAULT_MAX_TOTAL_KB = 4096;

const HELP = `Usage: node scripts/evidence-check.mjs [--max-file <KiB>] [--max-total <KiB>]

Checks the PNG evidence under docs/evidence/:
  --max-file   per-file limit in KiB (default ${DEFAULT_MAX_FILE_KB})
  --max-total  total PNG limit in KiB (default ${DEFAULT_MAX_TOTAL_KB} = 4 MiB)
  -h, --help   show this text

Exit status: 0 within budget, 1 over budget, 2 on a bad argument.
The check only reads the directory; it never creates, rewrites or deletes a file.
`;

/** Turn bytes into a short KiB/MiB label. */
export function formatSize(bytes) {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < KB * KB) return `${Number((bytes / KB).toFixed(1))} KiB`;
  return `${Number((bytes / (KB * KB)).toFixed(1))} MiB`;
}

/**
 * Parse `--max-file` / `--max-total`, each taking a positive integer number of
 * KiB. Throws on an unknown flag, a missing value or a non-positive value.
 */
export function parseArgs(argv) {
  const options = {
    maxFileKb: DEFAULT_MAX_FILE_KB,
    maxTotalKb: DEFAULT_MAX_TOTAL_KB,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (name !== '--max-file' && name !== '--max-total') {
      throw new Error(`unknown argument: ${arg}`);
    }
    let raw;
    if (eq === -1) {
      index += 1;
      if (index >= argv.length) throw new Error(`${name} needs a value in KiB`);
      raw = argv[index];
    } else {
      raw = arg.slice(eq + 1);
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error(`${name} must be a positive integer in KiB, got "${raw}"`);
    }
    if (name === '--max-file') options.maxFileKb = value;
    else options.maxTotalKb = value;
  }
  return options;
}

/** Read `{ name, size }` for every PNG in `dir` (absolute path). */
export function listEvidence(dir = EVIDENCE_DIR) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && PNG.test(entry.name))
    .map((entry) => ({ name: entry.name, size: statSync(join(dir, entry.name)).size }));
}

/**
 * Apply the budget to an in-memory list of `{ name, size }` entries. The limit
 * comparison is strict: a file or total exactly at the limit passes.
 */
export function checkEvidence(entries, options = {}) {
  const maxFileKb = options.maxFileKb ?? DEFAULT_MAX_FILE_KB;
  const maxTotalKb = options.maxTotalKb ?? DEFAULT_MAX_TOTAL_KB;
  const maxFileBytes = maxFileKb * KB;
  const maxTotalBytes = maxTotalKb * KB;
  const files = entries.filter((entry) => PNG.test(entry.name));
  const totalBytes = files.reduce((sum, entry) => sum + entry.size, 0);
  const oversized = files
    .filter((entry) => entry.size > maxFileBytes)
    .sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
  const overTotal = totalBytes > maxTotalBytes;
  return {
    files,
    oversized,
    totalBytes,
    maxFileBytes,
    maxTotalBytes,
    overTotal,
    ok: oversized.length === 0 && !overTotal,
  };
}

/** Human-readable report; one line names each offending file and its size. */
export function renderReport(result, dir = EVIDENCE_DISPLAY) {
  const lines = [
    `evidence-check: ${dir}`,
    `  ${result.files.length} PNG, ${formatSize(result.totalBytes)} total ` +
      `(limit ${formatSize(result.maxTotalBytes)})`,
  ];
  for (const entry of result.oversized) {
    lines.push(
      `  FAIL ${join(dir, entry.name)} — ${formatSize(entry.size)} ` +
        `(limit ${formatSize(result.maxFileBytes)} per file)`,
    );
  }
  if (result.overTotal) {
    lines.push(
      `  FAIL total ${formatSize(result.totalBytes)} > ` +
        `${formatSize(result.maxTotalBytes)} (per-directory limit)`,
    );
  }
  if (result.ok) {
    lines.push('  PASS');
  } else {
    const parts = [];
    if (result.oversized.length > 0) parts.push(`${result.oversized.length} file(s) over ${formatSize(result.maxFileBytes)}`);
    if (result.overTotal) parts.push(`total over ${formatSize(result.maxTotalBytes)}`);
    lines.push(`  FAIL: ${parts.join('; ')}`);
  }
  return lines.join('\n');
}

/** Run the CLI and return `{ code, text }` without touching `process`. */
export function run(argv, list = () => listEvidence(EVIDENCE_DIR)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    return { code: 2, text: `evidence-check: ${error.message}\nTry --help.\n` };
  }
  if (options.help) return { code: 0, text: HELP };
  let entries;
  try {
    entries = list();
  } catch (error) {
    return { code: 2, text: `evidence-check: cannot read ${EVIDENCE_DISPLAY}: ${error.message}\n` };
  }
  const result = checkEvidence(entries, options);
  return { code: result.ok ? 0 : 1, text: `${renderReport(result)}\n` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, text } = run(process.argv.slice(2));
  (code === 2 ? process.stderr : process.stdout).write(text);
  process.exitCode = code;
}
