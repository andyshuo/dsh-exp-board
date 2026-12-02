// Behavioural tests for the optional node `kind` field (#36): the stored
// content kind, its tool parameters and the two `board_view` renderings.
//
// `kind` answers "what question does this card answer" and is orthogonal to
// `status`; it is optional, so a board without one must render byte-identically
// to the format that existed before the field.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  createSandbox,
  readBoard,
  readBytes,
  sampleBoard,
  seedBoard,
} from './support/harness.js';

const KINDS = ['setup', 'run', 'sweep', 'eval', 'comparison', 'incident', 'decision', 'deliverable'];

/** Sandbox plus the shared sample board. */
function setup(t, board = sampleBoard()) {
  const box = createSandbox(t);
  seedBoard(box.stateFile, board);
  return box;
}

/** Find a node in a parsed board. */
function nodeOf(board, id) {
  for (const track of board.tracks) {
    const node = track.nodes.find(candidate => candidate.id === id);
    if (node !== undefined) return node;
  }
  throw new Error(`node ${id} not found`);
}

/** A sample board whose `updated_at` renders as "just now" for exact-output checks. */
function freshBoard() {
  const board = sampleBoard();
  board.updated_at = new Date().toISOString();
  return board;
}

/* -------------------------------------------------------------------------- */
/* schema / normalization                                                     */
/* -------------------------------------------------------------------------- */

test('a board without kind renders exactly the pre-kind board_view output', async t => {
  const box = setup(t, freshBoard());
  const { content } = await box.call('board_view', {});
  assert.equal(
    content,
    [
      'Research Tracks — updated just now · 3 nodes (1 done, 1 active, 0 blocked, 1 todo)',
      '# Track 1: Dataset A — baseline',
      '- done    t1-1 Data Prep — done prep → train',
      '- active  t1-2 Train Baseline — val 0.42 → eval',
      '',
      '# Track 2: Dataset B — scaling',
      '- todo    t2-1 Data Prep',
    ].join('\n'),
  );

  const full = await box.call('board_view', { full: true });
  assert.equal(
    full.content,
    [
      'Research Tracks — updated just now · 3 nodes (1 done, 1 active, 0 blocked, 1 todo)',
      '# Track 1: Dataset A — baseline',
      '- done    t1-1 Data Prep — done prep → train',
      '- active  t1-2 Train Baseline — val 0.42 → eval',
      '  group: Phase 1',
      '  depends_on: t1-1',
      '  | alpha',
      '  | beta',
      '',
      '# Track 2: Dataset B — scaling',
      '- todo    t2-1 Data Prep',
    ].join('\n'),
  );
  assert.doesNotMatch(full.content, /kind:/);
});

test('a valid stored kind is kept through a write', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[0].kind = 'setup';
  board.tracks[0].nodes[1].kind = 'run';
  const box = setup(t, board);

  const compact = await box.call('board_view', {});
  assert.match(compact.content, /^- done\s+t1-1 \[setup\] Data Prep — done prep → train$/m);
  assert.match(compact.content, /^- active\s+t1-2 \[run\] Train Baseline — val 0\.42 → eval$/m);

  await box.call('board_update', { node: 't1-1', summary: 'still done' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').kind, 'setup');
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').kind, 'run');
});

test('a stored kind is lowercased during normalization', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[0].kind = 'RUN';
  const box = setup(t, board);

  assert.match((await box.call('board_view', {})).content, /^- done\s+t1-1 \[run\] Data Prep/m);
  // Any write re-serializes the normalized board.
  await box.call('board_update', { node: 't1-1', summary: 'still done' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').kind, 'run');
});

test('an unknown stored kind is dropped without throwing and without a key', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[0].kind = 'misc';
  board.tracks[0].nodes[1].kind = 42;
  const box = setup(t, board);

  const { content } = await box.call('board_view', {});
  assert.match(content, /^- done\s+t1-1 Data Prep — done prep → train$/m);
  assert.doesNotMatch(content, /misc|\[42\]/);

  await box.call('board_update', { node: 't1-1', summary: 'still done' });
  assert.equal('kind' in nodeOf(readBoard(box.stateFile), 't1-1'), false);
  assert.equal('kind' in nodeOf(readBoard(box.stateFile), 't1-2'), false);
});

test('nodes without a kind never gain a kind key', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Plain node' });

  const after = readBoard(box.stateFile);
  for (const track of after.tracks) {
    for (const node of track.nodes) assert.equal('kind' in node, false, `${node.id} gained a kind`);
  }
  assert.doesNotMatch(readFileSync(box.stateFile, 'utf8'), /"kind"/);
});

/* -------------------------------------------------------------------------- */
/* tools                                                                      */
/* -------------------------------------------------------------------------- */

test('board_add_node stores a kind and both views show it', async t => {
  const box = setup(t);
  const result = await box.call('board_add_node', {
    track: 'track1',
    title: 'LR sweep',
    status: 'active',
    kind: 'sweep',
  });
  assert.match(result.content, /^- active\s+t1-3 \[sweep\] LR sweep$/m);
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-3').kind, 'sweep');

  const compact = await box.call('board_view', {});
  assert.match(compact.content, /^- active\s+t1-3 \[sweep\] LR sweep$/m);

  const full = await box.call('board_view', { full: true });
  assert.match(full.content, /^- active\s+t1-3 \[sweep\] LR sweep\n  kind: sweep$/m);
});

test('board_edit changes a kind and board_view full prints it after depends_on', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[1].kind = 'setup';
  const box = setup(t, board);
  await box.call('board_edit', { target: 'node', node: 't1-2', kind: 'comparison' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').kind, 'comparison');

  const lines = (await box.call('board_view', { full: true })).content.split('\n');
  const groupLine = lines.findIndex(line => line === '  group: Phase 1');
  const dependsLine = lines.findIndex(line => line === '  depends_on: t1-1');
  const kindLine = lines.findIndex(line => line === '  kind: comparison');
  const detailLine = lines.findIndex(line => line === '  | alpha');
  assert.ok(groupLine >= 0 && dependsLine === groupLine + 1, 'group/depends_on order changed');
  assert.equal(kindLine, dependsLine + 1);
  assert.ok(kindLine < detailLine);
});

test('full view keeps group, depends_on, kind, comments and detail in that order', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[1].kind = 'eval';
  const box = setup(t, board);
  await box.call('board_comment', { node: 't1-2', body: 'looking at this', author: 'you' });

  const lines = (await box.call('board_view', { full: true })).content.split('\n');
  const at = prefix => lines.findIndex(line => line === `  ${prefix}`);
  const groupLine = at('group: Phase 1');
  const dependsLine = at('depends_on: t1-1');
  const kindLine = at('kind: eval');
  const commentsLine = lines.findIndex(line => line.startsWith('  comments: '));
  const detailLine = at('| alpha');
  assert.equal(dependsLine, groupLine + 1);
  assert.equal(kindLine, dependsLine + 1);
  assert.equal(commentsLine, kindLine + 1);
  assert.ok(detailLine > commentsLine);
});

test('board_edit clears a kind with an empty string', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[0].kind = 'decision';
  const box = setup(t, board);

  await box.call('board_edit', { target: 'node', node: 't1-1', kind: '' });
  assert.equal('kind' in nodeOf(readBoard(box.stateFile), 't1-1'), false);
  assert.doesNotMatch((await box.call('board_view', {})).content, /\[decision\]/);
});

test('an unknown tool kind is rejected and lists every legal kind', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);
  const expected = `board_add_node: kind must be one of ${KINDS.join(', ')}`;

  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', kind: 'nonsense' }), error => {
    assert.match(error.message, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')));
    for (const kind of KINDS) assert.ok(error.message.includes(kind), `${kind} missing from the error`);
    return true;
  });
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-1', kind: 'misc' }),
    /board_edit: kind must be one of setup, run, sweep, eval, comparison, incident, decision, deliverable/,
  );
  await assert.rejects(
    box.call('board_add_node', { track: 'track1', title: 'X', kind: 7 }),
    /board_add_node "kind" must be a string\./,
  );

  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('both node-writing tools declare kind as an enum of the eight kinds', t => {
  const box = createSandbox(t);
  assert.deepEqual(box.tools.get('board_add_node').parameters.properties.kind.enum, KINDS);
  const editKinds = box.tools.get('board_edit').parameters.properties.kind.enum;
  assert.deepEqual(editKinds.filter(kind => kind !== ''), KINDS);
  assert.equal(editKinds.includes(''), true);
});

test('board_add_node treats an empty kind as absent', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'No kind', kind: '' });
  assert.equal('kind' in nodeOf(readBoard(box.stateFile), 't1-3'), false);
});

test('board_edit ignores kind on targets other than node', async t => {
  const box = setup(t);
  await box.call('board_edit', { target: 'board', title: 'Renamed', kind: 'sweep' });
  await box.call('board_edit', { target: 'track', track: 'track1', goal: 'g', kind: 'sweep' });
  const after = readBoard(box.stateFile);
  assert.equal(after.title, 'Renamed');
  assert.equal(after.tracks[0].goal, 'g');
  // Only the board title and the track goal changed; no node gained a kind.
  assert.deepEqual(after.tracks.map(track => track.nodes.map(node => node.id)), [['t1-1', 't1-2'], ['t2-1']]);
  for (const track of after.tracks) {
    for (const node of track.nodes) {
      assert.equal('kind' in node, false, `${node.id} gained a kind from a non-node edit`);
    }
  }
});