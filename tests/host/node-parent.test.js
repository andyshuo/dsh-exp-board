// Behavioural tests for the recursive node tree (#74): the optional `parent`
// field nests to any depth, the tool guards loops, board_view recurses, a
// subtree moves and deletes as one block, and a hand-edited file is refused at
// load only when its chain is absurdly deep.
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

/** Node ids of one track, in stored order. */
function nodeIds(board, trackId) {
  return board.tracks.find(track => track.id === trackId).nodes.map(node => node.id);
}

/** Turn track1 into the four-level chain t1-1 → t1-2 → t1-3 → t1-4. */
async function chainOfFour(box) {
  await box.call('board_edit', { target: 'node', node: 't1-2', parent: 't1-1' });
  await box.call('board_add_node', { track: 'track1', title: 'Step 3', parent: 't1-2', detail: 'deep notes' });
  await box.call('board_add_node', { track: 'track1', title: 'Step 4', parent: 't1-3' });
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

test('board_view nests a four-level chain, two more spaces per level', async t => {
  const box = setup(t);
  await chainOfFour(box);

  const { content } = await box.call('board_view', { track: 'track1' });
  assert.match(content, /^- done\s+t1-1 Data Prep — done prep → train \(1 sub-steps\)$/m);
  assert.match(content, /^  - active\s+t1-2 Train Baseline — val 0\.42 → eval \(1 sub-steps\)$/m);
  assert.match(content, /^    - todo\s+t1-3 Step 3 \(1 sub-steps\)$/m);
  assert.match(content, /^      - todo\s+t1-4 Step 4$/m);
  // The four levels appear in one contiguous nested block.
  const lines = content.split('\n');
  const first = lines.findIndex(line => line.includes('t1-1 Data Prep'));
  assert.deepEqual(
    lines.slice(first, first + 4).map(line => line.match(/^\s*/u)[0].length),
    [0, 2, 4, 6],
  );

  const full = await box.call('board_view', { track: 'track1', full: true });
  // Every node's detail follows its own node line, one indent deeper.
  assert.match(full.content, /^    \| alpha$/m);
  assert.match(full.content, /^    \| beta$/m);
  assert.match(full.content, /^      \| deep notes$/m);
  assert.match(full.content, /^      - todo\s+t1-4 Step 4$/m);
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

test('a hand-edited parent loop renders every node exactly once', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[0].parent = 't1-2';
  board.tracks[0].nodes[1].parent = 't1-1';
  board.tracks[0].nodes.push({ id: 't1-3', title: 'Below the loop', status: 'todo', summary: '', next: '', parent: 't1-2' });
  const box = setup(t, board);

  const { content } = await box.call('board_view', { track: 'track1' });
  const lines = content.split('\n');
  for (const id of ['t1-1', 't1-2', 't1-3']) {
    assert.equal(lines.filter(line => line.includes(id)).length, 1, `${id} rendered once`);
  }
  // The two loop members become top-level rows; t1-3 stays under t1-2.
  assert.match(content, /^- done\s+t1-1 Data Prep — done prep → train$/m);
  assert.match(content, /^- active\s+t1-2 Train Baseline — val 0\.42 → eval \(1 sub-steps\)$/m);
  assert.match(content, /^  - todo\s+t1-3 Below the loop$/m);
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

test('a node may own sub-steps and be a sub-step itself, to any depth', async t => {
  const box = setup(t);
  await chainOfFour(box);
  // t1-3 already owns t1-4 and is itself a sub-step of t1-2.
  await box.call('board_add_node', { track: 'track1', title: 'Step 5', parent: 't1-3' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-5').parent, 't1-3');

  // A node with sub-steps can still become somebody else's sub-step.
  await box.call('board_add_node', { track: 'track1', title: 'Top', id: 't1-9' });
  await box.call('board_edit', { target: 'node', node: 't1-2', parent: 't1-9' });
  const board = readBoard(box.stateFile);
  assert.equal(nodeOf(board, 't1-2').parent, 't1-9');
  assert.equal(nodeOf(board, 't1-3').parent, 't1-2');
  const { content } = await box.call('board_view', { track: 'track1' });
  assert.match(content, /^- todo\s+t1-9 Top \(1 sub-steps\)$/m);
  assert.match(content, /^  - active\s+t1-2 Train Baseline — val 0\.42 → eval \(1 sub-steps\)$/m);
  assert.match(content, /^    - todo\s+t1-3 Step 3 \(2 sub-steps\)$/m);
  assert.match(content, /^      - todo\s+t1-4 Step 4$/m);
  assert.match(content, /^      - todo\s+t1-5 Step 5$/m);
});

test('a two-node parent loop is refused with the whole chain in the message', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Child', parent: 't1-2' });
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-2', parent: 't1-3' }),
    /^Error: board_edit "parent" would create a loop: t1-3 → t1-2 → t1-3\.$/,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('a three-node parent loop is refused by walking the ancestor chain', async t => {
  const box = setup(t);
  await chainOfFour(box);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-1', parent: 't1-4' }),
    /^Error: board_edit "parent" would create a loop: t1-4 → t1-3 → t1-2 → t1-1 → t1-4\.$/,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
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
/* load guard                                                                 */
/* -------------------------------------------------------------------------- */

/** A single-track board with `length` nodes chained `n1 → n2 → …`. */
function chainBoard(length) {
  const nodes = [];
  for (let index = 1; index <= length; index += 1) {
    const node = { id: `n${index}`, title: `N${index}`, status: 'todo', summary: '', next: '' };
    if (index > 1) node.parent = `n${index - 1}`;
    nodes.push(node);
  }
  return { version: 1, title: 'Deep', updated_at: null, tracks: [{ id: 'track1', name: 'Deep', goal: '', nodes }], events: [] };
}

test('a parent chain of 64 links loads and renders all 65 levels', async t => {
  const box = setup(t, chainBoard(65));
  const { content } = await box.call('board_view', { track: 'track1' });
  const lines = content.split('\n').filter(line => line.startsWith('- ') || line.startsWith(' '));
  // 64 nodes hang below the root: 65 node lines in total (plus the header).
  assert.equal(lines.filter(line => /^\s*- todo\s+n\d+ N\d+/u.test(line)).length, 65);
  const last = lines[lines.length - 1];
  assert.match(last, /^ {128}- todo\s+n65 N65$/);
});

test('a parent chain deeper than 64 is a BoardDataError at load, not a hang', async t => {
  const box = setup(t, chainBoard(66));
  await assert.rejects(
    box.call('board_view', {}),
    error =>
      error.name === 'BoardDataError' &&
      /node "n66" in track "track1" has a "parent" chain deeper than 64 levels/.test(error.message),
  );
  // The bad file is reported and left byte-identical.
  assert.equal(readBoard(box.stateFile).tracks[0].nodes.length, 66);
});

test('a write cannot persist a chain the next load would reject', async t => {
  // 64 parent links load and render; one more level would trip the load guard,
  // so the write itself is refused instead of bricking the board.
  const box = setup(t, chainBoard(65));
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_add_node', { track: 'track1', title: 'Too deep', parent: 'n65' }),
    error => error.name === 'BoardDataError' && /deeper than 64 levels/.test(error.message),
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
  // The board is still readable and writable at legal depth.
  await box.call('board_view', { track: 'track1' });
  await box.call('board_add_node', { track: 'track1', title: 'Legal root' });
});

/* -------------------------------------------------------------------------- */
/* delete                                                                     */
/* -------------------------------------------------------------------------- */

test('board_delete refuses a node with sub-steps unless cascade is set', async t => {
  const box = setup(t);
  await chainOfFour(box);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_delete', { node: 't1-1' }),
    /"t1-1" still has sub-steps: t1-2, t1-3, t1-4\./,
  );
  await assert.rejects(box.call('board_delete', { node: 't1-1' }), /pass "cascade": true to remove the whole subtree/);
  assert.deepEqual(readBytes(box.stateFile), bytes);

  // The leaves still delete one by one.
  await box.call('board_delete', { node: 't1-4' });
  await box.call('board_delete', { node: 't1-3' });
  await box.call('board_delete', { node: 't1-2' });
  const result = await box.call('board_delete', { node: 't1-1' });
  assert.match(result.content, /^Deleted t1-1 Data Prep from Track 1: Dataset A$/m);
});

test('board_delete cascade removes the whole subtree, one deleted event each', async t => {
  const box = setup(t);
  await chainOfFour(box);
  const result = await box.call('board_delete', { node: 't1-1', cascade: true });
  assert.match(result.content, /^Deleted t1-1 Data Prep from Track 1: Dataset A$/m);
  assert.match(result.content, /^Deleted 3 sub-steps with it: t1-2, t1-3, t1-4\.$/m);

  const board = readBoard(box.stateFile);
  assert.deepEqual(nodeIds(board, 'track1'), []);
  assert.equal(board.events.length, 4);
  assert.deepEqual(
    board.events.map(event => [event.node, event.to, event.kind]),
    [
      ['t1-1', 'deleted', 'removed'],
      ['t1-2', 'deleted', 'removed'],
      ['t1-3', 'deleted', 'removed'],
      ['t1-4', 'deleted', 'removed'],
    ],
  );
  assert.equal(board.events_total, 4);

  const { content } = await box.call('board_view', { track: 'track1' });
  assert.doesNotMatch(content, /t1-[1-4]/);
  assert.doesNotMatch(content, /sub-steps\)/);
  assert.match(content, /^# Track 1: Dataset A — baseline$/m);
  assert.match(content, /^- \(no nodes yet/m);
});

/* -------------------------------------------------------------------------- */
/* move                                                                       */
/* -------------------------------------------------------------------------- */

test('moving a root node carries its whole subtree to the destination track', async t => {
  const box = setup(t);
  await chainOfFour(box);

  const result = await box.call('board_edit', { target: 'node', node: 't1-1', track: 'track2' });
  assert.match(result.content, /^Moved t1-1 from Track 1: Dataset A\.$/m);
  assert.match(result.content, /^Moved 3 sub-steps with it\.$/m);

  const board = readBoard(box.stateFile);
  assert.deepEqual(nodeIds(board, 'track1'), []);
  assert.deepEqual(nodeIds(board, 'track2'), ['t2-1', 't1-1', 't1-2', 't1-3', 't1-4']);
  assert.equal(nodeOf(board, 't1-2').parent, 't1-1');
  assert.equal(nodeOf(board, 't1-3').parent, 't1-2');
  assert.equal(nodeOf(board, 't1-4').parent, 't1-3');

  const track2 = await box.call('board_view', { track: 'track2' });
  assert.match(track2.content, /^- todo\s+t2-1 Data Prep$/m);
  assert.match(track2.content, /^- done\s+t1-1 Data Prep — done prep → train \(1 sub-steps\)$/m);
  assert.match(track2.content, /^  - active\s+t1-2 Train Baseline — val 0\.42 → eval \(1 sub-steps\)$/m);
  assert.match(track2.content, /^    - todo\s+t1-3 Step 3 \(1 sub-steps\)$/m);
  assert.match(track2.content, /^      - todo\s+t1-4 Step 4$/m);
});

test('moving a sub-step detaches it from its parent and takes its subtree along', async t => {
  const box = setup(t);
  await chainOfFour(box);
  await box.call('board_edit', { target: 'node', node: 't1-2', depends_on: ['t1-1'] });

  const result = await box.call('board_edit', { target: 'node', node: 't1-2', track: 'track2', parent: '' });
  assert.match(result.content, /^Moved t1-2 from Track 1: Dataset A\.$/m);
  assert.match(result.content, /^Moved 2 sub-steps with it\.$/m);
  assert.match(result.content, /^Dropped depends_on entries pointing into track1: t1-1\.$/m);

  const board = readBoard(box.stateFile);
  assert.deepEqual(nodeIds(board, 'track1'), ['t1-1']);
  assert.deepEqual(nodeIds(board, 'track2'), ['t2-1', 't1-2', 't1-3', 't1-4']);
  assert.equal('parent' in nodeOf(board, 't1-2'), false);
  assert.equal('depends_on' in nodeOf(board, 't1-2'), false);
  assert.equal(nodeOf(board, 't1-3').parent, 't1-2');
  assert.equal(nodeOf(board, 't1-4').parent, 't1-3');

  const track1 = await box.call('board_view', { track: 'track1' });
  assert.match(track1.content, /^- done\s+t1-1 Data Prep — done prep → train$/m);
  assert.doesNotMatch(track1.content, /t1-[2-4]/);
  const track2 = await box.call('board_view', { track: 'track2' });
  assert.match(track2.content, /^- active\s+t1-2 Train Baseline — val 0\.42 → eval \(1 sub-steps\)$/m);
  assert.match(track2.content, /^  - todo\s+t1-3 Step 3 \(1 sub-steps\)$/m);
  assert.match(track2.content, /^    - todo\s+t1-4 Step 4$/m);
});

test('a sub-step still needs its parent cleared or replaced before a cross-track move', async t => {
  const box = setup(t);
  await chainOfFour(box);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-2', track: 'track2' }),
    /"t1-2" is a sub-step in track "track1"; clear its parent or set a "parent" in the destination track before moving it\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('a stored cross-track parent cycle cannot be materialised by moving its node', async t => {
  // Hand-edited data may hold a two-track cycle: t1-2 -> t2-1 -> t1-2. It loads
  // (each parent is an orphan warning), but moving t1-2 into track2 would make
  // the cycle real and same-track, so the move must be refused.
  const board = sampleBoard();
  board.tracks[0].nodes[1].parent = 't2-1';
  board.tracks[1].nodes[0].parent = 't1-2';
  const box = setup(t, board);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-2', track: 'track2' }),
    /^Error: board_edit "parent" would create a loop: t2-1 → t1-2 → t2-1\.$/,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('a node cannot be reordered relative to its own sub-steps', async t => {
  const box = setup(t);
  await chainOfFour(box);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_edit', { target: 'node', node: 't1-2', before: 't1-3' }),
    /board_edit cannot place a node relative to a node in its own sub-steps\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('reordering a parent keeps its subtree directly under it', async t => {
  const box = setup(t);
  await chainOfFour(box);
  await box.call('board_add_node', { track: 'track1', title: 'Second root', id: 't1-9' });
  await box.call('board_edit', { target: 'node', node: 't1-1', after: 't1-9' });
  const board = readBoard(box.stateFile);
  assert.deepEqual(nodeIds(board, 'track1'), ['t1-9', 't1-1', 't1-2', 't1-3', 't1-4']);
  const { content } = await box.call('board_view', { track: 'track1' });
  assert.match(content, /^- todo\s+t1-9 Second root\n- done\s+t1-1 Data Prep — done prep → train \(1 sub-steps\)\n  - active\s+t1-2 Train Baseline — val 0\.42 → eval \(1 sub-steps\)\n    - todo\s+t1-3 Step 3 \(1 sub-steps\)\n      - todo\s+t1-4 Step 4$/m);
});

/* -------------------------------------------------------------------------- */
/* board_check                                                                */
/* -------------------------------------------------------------------------- */

test('board_check reports orphan_parent for a missing or cross-track parent', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes.push({ id: 't1-3', title: 'Ghost child', status: 'todo', summary: '', next: '', parent: 'ghost-1' });
  board.tracks[1].nodes.push({ id: 't2-2', title: 'Foreign child', status: 'todo', summary: '', next: '', parent: 't1-1' });
  const box = setup(t, board);

  const { content } = await box.call('board_check', {});
  assert.match(content, /^- warn\s+t1-3 orphan_parent: parent 指向不存在的節點 "ghost-1"，這條 track 沒有這個 id$/m);
  assert.match(content, /^- warn\s+t2-2 orphan_parent: parent 指向別的 track（track1）的節點 "t1-1"，子步驟只能在同一條 track$/m);
  assert.match(content, /^Checked: 5 nodes in 2 tracks → 2 warnings$/m);

  // A valid multi-level parent chain has no orphan warning.
  const clean = setup(t);
  await chainOfFour(clean);
  assert.doesNotMatch((await clean.call('board_check', { track: 'track1' })).content, /orphan_parent/);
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
