// Behavioural tests for one level of node sub-steps (#21): the optional
// `parent` field, its validation, board_view rendering and delete protection.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSandbox,
  makeWriteRequest,
  readBoard,
  readBytes,
  requestRoute,
  sampleBoard,
  seedBoard,
} from './support/harness.js';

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

/* -------------------------------------------------------------------------- */
/* storing and rendering                                                      */
/* -------------------------------------------------------------------------- */

test('board_add_node stores parent and board_view nests the child under it', async t => {
  const box = setup(t);
  const result = await box.call('board_add_node', {
    track: 'track1',
    title: 'Write eval script',
    parent: 't1-1',
  });
  assert.match(result.content, /^- todo\s+t1-3 Write eval script$/m);
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-3').parent, 't1-1');

  const { content } = await box.call('board_view', {});
  // The track header still counts every node, sub-steps included.
  assert.match(content, /· 4 nodes \(1 done, 1 active, 0 blocked, 2 todo\)$/m);
  assert.match(content, /^- done\s+t1-1 Data Prep — done prep → train \(1 sub-steps\)$/m);
  assert.match(content, /^  - todo\s+t1-3 Write eval script$/m);
  // The child is listed right under its parent, before t1-2.
  assert.match(content, /→ train \(1 sub-steps\)\n  - todo\s+t1-3 Write eval script\n- active\s+t1-2/m);
});

test('board_view counts two sub-steps and indents their full-view lines', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Child A', parent: 't1-2' });
  await box.call('board_add_node', {
    track: 'track1',
    title: 'Child B',
    parent: 't1-2',
    group: 'Sub',
    depends_on: ['t1-1'],
    detail: 'one\ntwo',
  });

  const compact = await box.call('board_view', {});
  assert.match(compact.content, /^- active\s+t1-2 Train Baseline — val 0\.42 → eval \(2 sub-steps\)$/m);
  assert.match(compact.content, /^  - todo\s+t1-3 Child A$/m);
  assert.match(compact.content, /^  - todo\s+t1-4 Child B$/m);

  const { content } = await box.call('board_view', { full: true });
  assert.match(content, /^- active\s+t1-2 Train Baseline — val 0\.42 → eval \(2 sub-steps\)$/m);
  assert.match(content, /^  group: Phase 1$/m);
  assert.match(content, /^  depends_on: t1-1$/m);
  assert.match(content, /^  \| alpha$/m);
  assert.match(content, /^  \| beta$/m);
  assert.match(content, /^  - todo\s+t1-3 Child A$/m);
  assert.match(content, /^  - todo\s+t1-4 Child B$/m);
  assert.match(content, /^    group: Sub$/m);
  assert.match(content, /^    depends_on: t1-1$/m);
  assert.match(content, /^    \| one$/m);
  assert.match(content, /^    \| two$/m);
});

test('board_view lists a stored sub-step under its parent exactly once', async t => {
  const board = sampleBoard();
  // The child sits between its parent and the next top-level node in the file.
  board.tracks[0].nodes.splice(1, 0, {
    id: 't1-3',
    title: 'Middle child',
    status: 'todo',
    summary: '',
    next: '',
    parent: 't1-1',
  });
  const box = setup(t, board);
  const lines = (await box.call('board_view', { track: 'track1' })).content.split('\n');
  assert.equal(lines.filter(line => line.includes('t1-3')).length, 1);
  const parentIndex = lines.findIndex(line => line.includes('t1-1 Data Prep'));
  assert.match(lines[parentIndex], /\(1 sub-steps\)$/);
  assert.match(lines[parentIndex + 1], /^  - todo\s+t1-3 Middle child$/);
});

test('board_edit sets and clears parent for an existing node', async t => {
  const box = setup(t);
  await box.call('board_edit', { target: 'node', node: 't1-2', parent: 't1-1' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').parent, 't1-1');
  assert.match((await box.call('board_view', {})).content, /\(1 sub-steps\)/);

  await box.call('board_edit', { target: 'node', node: 't1-2', parent: '' });
  assert.equal('parent' in nodeOf(readBoard(box.stateFile), 't1-2'), false);
  assert.doesNotMatch((await box.call('board_view', {})).content, /sub-steps\)/);
});

test('board_add_node ignores a blank parent and normalizeNode trims a stored one', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'No parent', parent: '   ' });
  assert.equal('parent' in nodeOf(readBoard(box.stateFile), 't1-3'), false);

  const board = sampleBoard();
  board.tracks[0].nodes.push({ id: 't1-3', title: 'Stored child', status: 'todo', summary: '', next: '', parent: '  t1-1  ' });
  seedBoard(box.stateFile, board);
  const { content } = await box.call('board_view', { track: 'track1' });
  assert.match(content, /^  - todo\s+t1-3 Stored child$/m);
  // The next write persists the normalized (trimmed) field.
  await box.call('board_edit', { target: 'node', node: 't1-2', title: 'Train Baseline' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-3').parent, 't1-1');
});

test('a hand-edited over-long parent is truncated to 40 characters on the next write', async t => {
  const box = setup(t);
  const board = sampleBoard();
  const longParent = 'p'.repeat(41);
  board.tracks[0].nodes.push({ id: 't1-3', title: 'Long parent', status: 'todo', summary: '', next: '', parent: longParent });
  seedBoard(box.stateFile, board);
  // Any write rewrites the normalized board, including the truncated parent.
  await box.call('board_add_node', { track: 'track1', title: 'Triggers a write' });
  const stored = nodeOf(readBoard(box.stateFile), 't1-3');
  assert.equal(stored.parent, longParent.slice(0, 40));
});

/* -------------------------------------------------------------------------- */
/* validation                                                                 */
/* -------------------------------------------------------------------------- */

test('parent must name a node in the same track', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_add_node', { track: 'track1', title: 'Child', parent: 't2-1' }),
    /Unknown "parent" node "t2-1" in track "track1"\. Known node ids: t1-1, t1-2\./,
  );
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-2', parent: 't2-1' }),
    /Unknown "parent" node "t2-1" in track "track1"\. Known node ids: t1-1, t1-2\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('a node cannot be its own parent', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_add_node', { track: 'track1', title: 'Self', id: 't1-9', parent: 't1-9' }),
    /board_add_node "parent" cannot name the node itself\./,
  );
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-1', parent: 't1-1' }),
    /board_edit "parent" cannot name the node itself\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('only one level of sub-steps is allowed', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Child', parent: 't1-1' });
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_add_node', { track: 'track1', title: 'Grandchild', parent: 't1-3' }),
    /"t1-3" is already a sub-step; only one level of sub-steps is allowed\./,
  );
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-2', parent: 't1-3' }),
    /"t1-3" is already a sub-step; only one level of sub-steps is allowed\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('a node with sub-steps cannot become a sub-step itself', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Child', parent: 't1-1' });
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-1', parent: 't1-2' }),
    /"t1-1" has sub-steps and cannot become a sub-step itself\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
  assert.equal('parent' in nodeOf(readBoard(box.stateFile), 't1-1'), false);
});

test('parent values over 40 characters are rejected before any lookup', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_add_node', { track: 'track1', title: 'X', parent: 'x'.repeat(41) }),
    /board_add_node "parent" is 41 characters; a parent node id is at most 40 characters\./,
  );
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-2', parent: 'x'.repeat(41) }),
    /board_edit "parent" is 41 characters; a parent node id is at most 40 characters\./,
  );
  await assert.rejects(
    box.call('board_add_node', { track: 'track1', title: 'X', parent: 7 }),
    /board_add_node "parent" must be a string\./,
  );
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-2', parent: 7 }),
    /board_edit "parent" must be a string\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

/* -------------------------------------------------------------------------- */
/* delete and move protection                                                 */
/* -------------------------------------------------------------------------- */

test('board_delete refuses a node that still has sub-steps and lists their ids', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Child A', parent: 't1-1' });
  await box.call('board_add_node', { track: 'track1', title: 'Child B', parent: 't1-1' });
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_delete', { node: 't1-1' }),
    /"t1-1" still has sub-steps: t1-3, t1-4\. Delete them first with board_delete \{ node, \.\.\. \} or clear their parent with board_edit \{ target: "node", node: <child>, parent: "" \}\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);

  // Deleting the children first, then the parent, is allowed.
  await box.call('board_delete', { node: 't1-3' });
  await box.call('board_delete', { node: 't1-4' });
  const result = await box.call('board_delete', { node: 't1-1' });
  assert.match(result.content, /^Deleted t1-1 Data Prep from Track 1: Dataset A$/m);
});

test('a sub-step can leave its parent before moving to another track', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Child', parent: 't1-1' });
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-3', track: 'track2' }),
    /"t1-3" is a sub-step in track "track1"; clear its parent or set a "parent" in the destination track before moving it\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);

  await box.call('board_edit', { target: 'node', node: 't1-3', track: 'track2', parent: 't2-1' });
  const moved = nodeOf(readBoard(box.stateFile), 't1-3');
  assert.equal(moved.parent, 't2-1');
  assert.deepEqual(readBoard(box.stateFile).tracks[1].nodes.map(node => node.id), ['t2-1', 't1-3']);
});

test('a parent with sub-steps cannot leave its track', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Child', parent: 't1-1' });
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-1', track: 'track2' }),
    /"t1-1" has sub-steps; delete them or clear their parent before moving it to another track\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

/* -------------------------------------------------------------------------- */
/* write route                                                                */
/* -------------------------------------------------------------------------- */

test('POST /exp-board/node accepts parent with board_add_node rules', async t => {
  const box = setup(t);
  const request = makeWriteRequest('/exp-board/node', { track: 'track1', title: 'Child', parent: 't1-2' });
  const { response, done } = requestRoute(box, '/exp-board/node', request);
  await done;
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).node.parent, 't1-2');
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-3').parent, 't1-2');
});