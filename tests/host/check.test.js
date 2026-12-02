// Content lint: the pure `checkBoard(board)` function and the `board_check`
// tool. The pure tests use plain board objects; the tool tests drive a seeded
// board file through the same `apply(ctx)` registration the host uses.
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import test from 'node:test';

import { checkBoard } from '../../index.js';
import {
  createSandbox,
  readBytes,
  seedBoard,
} from './support/harness.js';

/** A board with exactly one node. */
function boardWith(node, trackId = 'track1') {
  return { title: 'Lint', tracks: [{ id: trackId, name: 'Track', goal: '', nodes: [node] }] };
}

/** A node with the fields the lint rules read. */
function node(overrides = {}) {
  return { id: 't1-1', title: 'Node', status: 'todo', summary: '', next: '', ...overrides };
}

/** Every code produced by one board, in output order. */
function codesOf(board) {
  return checkBoard(board).map(problem => problem.code);
}

/** A board that triggers one or more of each rule; 7 warnings across 8 nodes. */
function fixtureBoard() {
  return {
    version: 1,
    title: 'Lint Board',
    updated_at: '2026-12-01T00:00:00.000Z',
    tracks: [
      {
        id: 'track1',
        name: 'Track 1: Clean',
        goal: 'clean cards',
        nodes: [
          {
            id: 't1-1',
            title: 'Setup',
            status: 'done',
            kind: 'setup',
            summary: '設定凍結',
            next: '',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 't1-2',
            title: 'Train',
            status: 'active',
            kind: 'run',
            summary: 'val loss 0.42',
            next: '跑 eval',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 't1-3',
            title: 'Sweep',
            status: 'done',
            kind: 'sweep',
            summary: '掃過 3 個 lr',
            detail: '| lr | loss |\n| 1e-4 | 0.5 |',
            next: '',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 't1-4',
            title: 'No kind',
            status: 'todo',
            summary: '',
            next: '',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
      {
        id: 'track2',
        name: 'Track 2: No kind at all',
        goal: 'old board',
        nodes: [
          {
            id: 't2-1',
            title: 'Older card',
            status: 'todo',
            summary: '',
            next: '',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
      {
        id: 'track3',
        name: 'Track 3: Gaps',
        goal: 'lint targets',
        nodes: [
          {
            id: 't3-1',
            title: 'Compare',
            status: 'done',
            kind: 'comparison',
            summary: '比較兩個配方',
            depends_on: ['t1-2'],
            next: '',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 't3-2',
            title: 'Blocked run',
            status: 'blocked',
            kind: 'run',
            summary: 'OOM',
            next: '',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 't3-3',
            title: 'Sweep without a table',
            status: 'todo',
            kind: 'sweep',
            summary: '尚未掃描',
            detail: 'lr 1e-3\nlr 3e-3',
            next: '',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    ],
    events: [],
  };
}

/* -------------------------------------------------------------------------- */
/* pure function                                                              */
/* -------------------------------------------------------------------------- */

test('checkBoard returns one warning object with the documented shape', () => {
  const board = boardWith(node({ kind: 'comparison', summary: '比較', depends_on: ['t1-2'] }));
  assert.deepEqual(checkBoard(board), [
    {
      level: 'warn',
      code: 'summary_no_number',
      track: 'track1',
      node: 't1-1',
      message: 'comparison 卡的 summary 沒有任何數字，要寫出可驗證的結果',
    },
    {
      level: 'warn',
      code: 'comparison_thin',
      track: 'track1',
      node: 't1-1',
      message: '只有 1 個 depends_on，比較卡至少要有 2 個依據',
    },
  ]);
});

test('checkBoard returns [] for an empty board', () => {
  assert.deepEqual(checkBoard({ title: 'Empty', tracks: [] }), []);
});

test('kind_missing fires only once the track already carries a kind', () => {
  const mixed = boardWith(node({ id: 't1-1', kind: 'run', summary: '0.4' }));
  mixed.tracks[0].nodes.push(node({ id: 't1-2' }));
  assert.deepEqual(codesOf(mixed), ['kind_missing']);

  const bare = boardWith(node({ id: 't1-1' }));
  bare.tracks[0].nodes.push(node({ id: 't1-2' }));
  assert.deepEqual(checkBoard(bare), []);

  // A second track without any kind must not inherit the first track's kind.
  const perTrack = boardWith(node({ id: 't1-1', kind: 'run', summary: '0.4' }));
  perTrack.tracks.push({ id: 'track2', name: 'Old', goal: '', nodes: [node({ id: 't2-1' })] });
  assert.deepEqual(checkBoard(perTrack), []);
});

test('summary_no_number warns for the six result kinds and no other kind', () => {
  for (const kind of ['run', 'eval', 'sweep', 'comparison', 'incident', 'decision']) {
    const extra = kind === 'sweep' ? { detail: '| lr | loss |' } : {};
    const deps = kind === 'comparison' ? { depends_on: ['a', 'b'] } : {};
    const board = boardWith(node({ kind, summary: 'finished', status: 'done', ...extra, ...deps }));
    assert.deepEqual(codesOf(board), ['summary_no_number'], `kind=${kind}`);

    const withNumber = boardWith(node({ kind, summary: 'loss 0.42', status: 'done', ...extra, ...deps }));
    assert.deepEqual(checkBoard(withNumber), [], `kind=${kind} with a number`);
  }

  // `setup` and `deliverable` do not owe a number.
  for (const kind of ['setup', 'deliverable']) {
    const board = boardWith(node({ kind, summary: 'finished', status: 'done' }));
    assert.deepEqual(checkBoard(board), [], `kind=${kind}`);
  }
});

test('comparison_thin counts depends_on and names the count in the message', () => {
  const thin = boardWith(
    node({ kind: 'comparison', summary: '比較 2 個', depends_on: ['t1-2'], status: 'done' }),
  );
  assert.deepEqual(codesOf(thin), ['comparison_thin']);
  assert.match(checkBoard(thin)[0].message, /^只有 1 個 depends_on，比較卡至少要有 2 個依據$/);

  const missing = boardWith(node({ kind: 'comparison', summary: '比較 2 個', status: 'done' }));
  assert.deepEqual(codesOf(missing), ['comparison_thin']);
  assert.match(checkBoard(missing)[0].message, /^只有 0 個 depends_on/);

  const enough = boardWith(
    node({ kind: 'comparison', summary: '比較 2 個', depends_on: ['t1-2', 't1-3'], status: 'done' }),
  );
  assert.deepEqual(checkBoard(enough), []);
});

test('next_empty fires for active and blocked cards with an empty next', () => {
  for (const status of ['active', 'blocked']) {
    const empty = boardWith(node({ status, summary: 's', next: '' }));
    assert.deepEqual(codesOf(empty), ['next_empty']);
    assert.match(checkBoard(empty)[0].message, new RegExp(`status 是 ${status}，但 next 是空的`));

    const filled = boardWith(node({ status, summary: 's', next: 'do the thing' }));
    assert.deepEqual(checkBoard(filled), [], `status=${status}`);
  }

  for (const status of ['done', 'todo']) {
    assert.deepEqual(checkBoard(boardWith(node({ status, next: '' }))), [], `status=${status}`);
  }
});

test('sweep_no_table fires when detail has no table row', () => {
  const noTable = boardWith(
    node({ kind: 'sweep', summary: '掃過 2 個', detail: 'lr 1e-3\nlr 3e-3', status: 'done' }),
  );
  assert.deepEqual(codesOf(noTable), ['sweep_no_table']);
  assert.equal(
    checkBoard(noTable)[0].message,
    'detail 沒有表格，掃描卡應該帶取值×指標的行',
  );

  const withTable = boardWith(
    node({ kind: 'sweep', summary: '掃過 2 個', detail: '| lr | loss |\n| 1e-3 | 0.5 |', status: 'done' }),
  );
  assert.deepEqual(checkBoard(withTable), []);

  // The table heuristic is scoped to sweep cards.
  const run = boardWith(node({ kind: 'run', summary: '0.5', detail: 'lr 1e-3', status: 'done' }));
  assert.deepEqual(checkBoard(run), []);
});

test('checkBoard orders by board, track, node and is stable across calls', () => {
  const board = {
    title: 'Order',
    tracks: [
      {
        id: 'track1',
        name: 'One',
        nodes: [
          node({
            id: 't1-1',
            kind: 'comparison',
            summary: '比較',
            depends_on: [],
            status: 'active',
            next: '',
          }),
          node({ id: 't1-2' }),
        ],
      },
      { id: 'track2', name: 'Two', nodes: [node({ id: 't2-1', status: 'blocked', next: '' })] },
    ],
  };
  const first = checkBoard(board);
  assert.deepEqual(
    first.map(problem => `${problem.track}/${problem.node}/${problem.code}`),
    [
      'track1/t1-1/summary_no_number',
      'track1/t1-1/comparison_thin',
      'track1/t1-1/next_empty',
      'track1/t1-2/kind_missing',
      'track2/t2-1/next_empty',
    ],
  );
  assert.deepEqual(checkBoard(board), first);
});

test('checkBoard tolerates malformed nodes instead of throwing', () => {
  const board = { tracks: [{ id: 'track1', name: 'Odd', nodes: [{ id: 't1-1' }] }] };
  assert.deepEqual(checkBoard(board), []);
});

/* -------------------------------------------------------------------------- */
/* board_check tool                                                           */
/* -------------------------------------------------------------------------- */

/** Sandbox plus the lint fixture. */
function setup(t, board = fixtureBoard()) {
  const box = createSandbox(t);
  seedBoard(box.stateFile, board);
  return box;
}

test('board_check reports every expected code and ends with the checked count', async t => {
  const box = setup(t);
  const { content } = await box.call('board_check', {});
  const lines = content.split('\n');
  assert.match(
    lines.at(-1),
    /^Checked: 8 nodes in 3 tracks → 7 warnings$/,
  );
  assert.deepEqual(lines.slice(0, -1), [
    '- warn  t1-4 kind_missing: 同一 track 內已有卡片帶 kind，這張沒有',
    '- warn  t3-1 [comparison] summary_no_number: comparison 卡的 summary 沒有任何數字，要寫出可驗證的結果',
    '- warn  t3-1 [comparison] comparison_thin: 只有 1 個 depends_on，比較卡至少要有 2 個依據',
    '- warn  t3-2 [run] summary_no_number: run 卡的 summary 沒有任何數字，要寫出可驗證的結果',
    '- warn  t3-2 [run] next_empty: status 是 blocked，但 next 是空的',
    '- warn  t3-3 [sweep] summary_no_number: sweep 卡的 summary 沒有任何數字，要寫出可驗證的結果',
    '- warn  t3-3 [sweep] sweep_no_table: detail 沒有表格，掃描卡應該帶取值×指標的行',
  ]);
});

test('board_check track filter checks only that track', async t => {
  const box = setup(t);
  const { content } = await box.call('board_check', { track: 'track3' });
  assert.match(content, /t3-1 \[comparison\] summary_no_number/);
  assert.doesNotMatch(content, /t1-4/);
  assert.match(content, /^Checked: 3 nodes in 1 track → 6 warnings$/m);

  const byName = await box.call('board_check', { track: 'track 2: no kind at all' });
  assert.equal(byName.content, 'Checked: 1 node in 1 track → no problems');

  await assert.rejects(box.call('board_check', { track: 'nope' }), /Unknown track "nope"\. Known tracks: track1/);
});

test('board_check node filter checks only that node and keeps track-level kind context', async t => {
  const box = setup(t);
  const clean = await box.call('board_check', { node: 't1-2' });
  assert.equal(clean.content, 'Checked: 1 node in 1 track → no problems');

  const gaps = await box.call('board_check', { node: 't3-2' });
  const lines = gaps.content.split('\n');
  assert.match(lines.at(-1), /^Checked: 1 node in 1 track → 2 warnings$/);
  assert.deepEqual(lines.slice(0, -1), [
    '- warn  t3-2 [run] summary_no_number: run 卡的 summary 沒有任何數字，要寫出可驗證的結果',
    '- warn  t3-2 [run] next_empty: status 是 blocked，但 next 是空的',
  ]);
  assert.doesNotMatch(gaps.content, /t3-1/);

  await assert.rejects(box.call('board_check', { node: 't9-9' }), /Unknown node "t9-9"\./);
});

test('board_check rejects a node that is not in the filtered track', async t => {
  const box = setup(t);
  await assert.rejects(
    box.call('board_check', { track: 'track2', node: 't3-1' }),
    /Node "t3-1" is not in track "track2"\./,
  );
});

test('board_check is read-only: the state file bytes and mtime do not change', async t => {
  const box = setup(t);
  const beforeBytes = readBytes(box.stateFile);
  const beforeMtime = statSync(box.stateFile).mtimeMs;
  await box.call('board_check', {});
  await box.call('board_check', { track: 'track3' });
  await box.call('board_check', { node: 't3-1' });
  assert.deepEqual(readBytes(box.stateFile), beforeBytes);
  assert.equal(statSync(box.stateFile).mtimeMs, beforeMtime);
});

test('board_check says no problems on a clean board and on an empty board', async t => {
  const clean = fixtureBoard();
  clean.tracks[0].nodes.pop(); // drop the kindless t1-4
  clean.tracks[2].nodes = [];
  const box = setup(t, clean);
  assert.equal((await box.call('board_check', {})).content, 'Checked: 4 nodes in 3 tracks → no problems');

  const empty = createSandbox(t);
  assert.equal((await empty.call('board_check', {})).content, 'Checked: 0 nodes in 0 tracks → no problems');
});

test('board_check does not change what board_view sees', async t => {
  const box = setup(t);
  const before = await box.call('board_view', {});
  await box.call('board_check', {});
  const after = await box.call('board_view', {});
  assert.equal(after.content, before.content);
});