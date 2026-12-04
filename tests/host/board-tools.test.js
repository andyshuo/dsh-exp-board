// Behavioural tests for the host tools: the six text tools from #2 and the two
// image tools from #5. Each test runs against a real board file inside its own
// `.scratch/node-test-*` sandbox and drives the tools through the same
// `apply(ctx)` registration the host uses.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  createSandbox,
  readBoard,
  readBytes,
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

/** Ids of every node in a track, in board order. */
function nodeIds(board, trackId) {
  return board.tracks.find(track => track.id === trackId).nodes.map(node => node.id);
}

/* -------------------------------------------------------------------------- */
/* board_view                                                                 */
/* -------------------------------------------------------------------------- */

test('board_view renders an empty board with the create-track hint', async t => {
  const box = createSandbox(t);
  const result = await box.call('board_view', {});
  assert.match(result.content, /^Research Tracks — empty board/);
  assert.match(result.content, /No tracks yet\. Create one with board_add_track/);
});

test('board_view renders the compact board without deep fields', async t => {
  const box = setup(t);
  const { content } = await box.call('board_view', {});
  assert.match(content, /^Research Tracks — updated .+ · 3 nodes \(1 done, 1 active, 0 blocked, 1 todo\)$/m);
  assert.match(content, /^# Track 1: Dataset A — baseline$/m);
  assert.match(content, /^- done\s+t1-1 Data Prep — done prep → train$/m);
  assert.match(content, /^- active\s+t1-2 Train Baseline — val 0\.42 → eval$/m);
  assert.match(content, /^# Track 2: Dataset B — scaling$/m);
  assert.match(content, /^- todo\s+t2-1 Data Prep$/m);
  // Compact output must not leak the deep layer.
  assert.doesNotMatch(content, /group:/);
  assert.doesNotMatch(content, /depends_on:/);
  assert.doesNotMatch(content, /\| alpha/);
  // One blank line between tracks.
  assert.match(content, /→ eval\n\n# Track 2/);
});

test('board_view filters by track id and by exact name', async t => {
  const box = setup(t);
  const byId = await box.call('board_view', { track: 'track2' });
  assert.match(byId.content, /^# Track 2: Dataset B — scaling$/m);
  assert.match(byId.content, /1 node \(0 done, 0 active, 0 blocked, 1 todo\)/);
  assert.doesNotMatch(byId.content, /Track 1: Dataset A/);

  const byName = await box.call('board_view', { track: 'track 2: dataset b' });
  assert.match(byName.content, /^# Track 2: Dataset B — scaling$/m);
  assert.doesNotMatch(byName.content, /Track 1: Dataset A/);

  await assert.rejects(box.call('board_view', { track: 'nope' }), /Unknown track "nope"\. Known tracks: track1/);
});

test('board_view full adds group, depends_on and detail lines', async t => {
  const box = setup(t);
  const { content } = await box.call('board_view', { full: true });
  assert.match(content, /^  group: Phase 1$/m);
  assert.match(content, /^  depends_on: t1-1$/m);
  assert.match(content, /^  \| alpha$/m);
  assert.match(content, /^  \| beta$/m);
});

test('board_view shows the per-track empty-node hint', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes = [];
  const box = setup(t, board);
  const { content } = await box.call('board_view', { track: 'track1' });
  assert.match(content, /- \(no nodes yet — add one with board_add_node \{ track, title \}\)/);
});

/* -------------------------------------------------------------------------- */
/* board_update                                                               */
/* -------------------------------------------------------------------------- */

test('board_update changes status, summary and next, and records status + edited events', async t => {
  const box = setup(t);
  const seeded = readBoard(box.stateFile);
  const result = await box.call('board_update', {
    node: 't1-1',
    status: 'active',
    summary: '  new   summary  ',
    next: '  go  ',
  });

  assert.match(result.content, /^- active\s+t1-1 Data Prep — new summary → go$/m);
  assert.match(result.content, /^Track: Track 1: Dataset A — 2 nodes \(0 done, 2 active, 0 blocked, 0 todo\)$/m);
  assert.match(result.content, /^Warning: t1-2 is also active in this track\.$/m);

  const board = readBoard(box.stateFile);
  const node = nodeOf(board, 't1-1');
  assert.equal(node.status, 'active');
  assert.equal(node.summary, 'new summary');
  assert.equal(node.next, 'go');
  assert.ok(Date.parse(node.updated_at) > Date.parse('2026-11-30T00:00:00.000Z'));
  assert.equal(board.events.length, 3);
  // The status event keeps its old shape and position; the edited event follows
  // it in the same write.
  const statusEvent = board.events.at(-2);
  assert.equal(statusEvent.node, 't1-1');
  assert.equal(statusEvent.track, 'track1');
  assert.equal(statusEvent.from, 'done');
  assert.equal(statusEvent.to, 'active');
  assert.equal(statusEvent.summary, 'new summary');
  assert.equal(statusEvent.kind, undefined);
  assert.ok(Date.parse(statusEvent.at) > Date.parse(seeded.events.at(-1).at));

  const edited = board.events.at(-1);
  assert.equal(edited.node, 't1-1');
  assert.equal(edited.track, 'track1');
  assert.equal(edited.from, '');
  assert.equal(edited.to, '');
  assert.equal(edited.kind, 'edited');
  assert.deepEqual(edited.fields, ['next', 'summary']);
  assert.equal(edited.summary, 'Edited: next, summary');
  assert.ok(Date.parse(edited.at) >= Date.parse(statusEvent.at));
  assert.ok(Date.parse(board.updated_at) > Date.parse(seeded.updated_at));
});

test('board_update summary-only appends one edited event and keeps the status', async t => {
  const box = setup(t);
  const before = readBoard(box.stateFile);
  await box.call('board_update', { node: 't1-1', summary: '  only   the   summary  ' });
  const after = readBoard(box.stateFile);
  assert.equal(nodeOf(after, 't1-1').status, 'done');
  assert.equal(nodeOf(after, 't1-1').summary, 'only the summary');
  assert.equal(after.events.length, before.events.length + 1);
  const event = after.events.at(-1);
  assert.equal(event.node, 't1-1');
  assert.equal(event.track, 'track1');
  assert.equal(event.from, '');
  assert.equal(event.to, '');
  assert.equal(event.kind, 'edited');
  assert.deepEqual(event.fields, ['summary']);
  assert.equal(event.summary, 'Edited: summary');
});

test('board_update names every stored field it really changed', async t => {
  const box = setup(t);
  const lastEvent = () => readBoard(box.stateFile).events.at(-1);

  await box.call('board_update', { node: 't1-2', next: 'new next' });
  assert.deepEqual(lastEvent().fields, ['next']);

  await box.call('board_update', { node: 't1-2', detail: 'deep notes' });
  assert.deepEqual(lastEvent().fields, ['detail']);

  await box.call('board_update', { node: 't1-2', append_detail: 'more notes' });
  assert.deepEqual(lastEvent().fields, ['detail']);

  await box.call('board_update', { node: 't1-2', group: 'Phase 2' });
  assert.deepEqual(lastEvent().fields, ['group']);
});

test('a no-op content write appends no event and keeps the log byte-identical', async t => {
  const box = setup(t);
  const before = readBoard(box.stateFile);
  const eventsBytes = JSON.stringify(before.events);

  await box.call('board_update', { node: 't1-2', summary: 'val 0.42' });
  await box.call('board_edit', {
    target: 'node',
    node: 't1-2',
    title: 'Train Baseline',
    group: 'Phase 1',
    depends_on: ['t1-1'],
  });

  const after = readBoard(box.stateFile);
  assert.equal(JSON.stringify(after.events), eventsBytes);
  assert.equal(after.events_total, before.events.length);

  // A no-op after a real edit re-serializes the very same edited bytes too.
  await box.call('board_edit', { target: 'node', node: 't1-2', kind: 'run' });
  const editedBytes = JSON.stringify(readBoard(box.stateFile).events);
  await box.call('board_update', { node: 't1-2', summary: 'val 0.42' });
  assert.equal(JSON.stringify(readBoard(box.stateFile).events), editedBytes);
});

test('board_update clears next with an empty string', async t => {
  const box = setup(t);
  await box.call('board_update', { node: 't1-1', next: '' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').next, '');
});

test('board_update detail replaces, append_detail appends, empty clears', async t => {
  const box = setup(t);
  await box.call('board_update', { node: 't1-2', detail: 'first\nsecond' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').detail, 'first\nsecond');

  await box.call('board_update', { node: 't1-2', append_detail: 'third\nfourth' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').detail, 'first\nsecond\nthird\nfourth');

  await box.call('board_update', { node: 't1-2', append_detail: 'only' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').detail, 'first\nsecond\nthird\nfourth\nonly');

  await box.call('board_update', { node: 't1-2', detail: '' });
  assert.equal('detail' in nodeOf(readBoard(box.stateFile), 't1-2'), false);

  await box.call('board_update', { node: 't1-2', append_detail: 'fresh' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').detail, 'fresh');
});

test('board_update manages the group label', async t => {
  const box = setup(t);
  await box.call('board_update', { node: 't1-1', group: '  Phase   2  ' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').group, 'Phase 2');
  await box.call('board_update', { node: 't1-1', group: '' });
  assert.equal('group' in nodeOf(readBoard(box.stateFile), 't1-1'), false);
});

test('board_update rejects invalid arguments without touching the file', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);

  await assert.rejects(box.call('board_update', { node: 't1-1' }), /board_update needs at least one of "status", "summary", "next", "detail", "append_detail" or "group"\./);
  await assert.rejects(box.call('board_update', { node: 't1-1', status: '' }), /board_update needs at least one of/);
  await assert.rejects(box.call('board_update', { node: 't1-1', status: 'nope' }), /Unknown status "nope"\. Valid statuses: done, active, blocked, todo\./);
  await assert.rejects(box.call('board_update', { node: 't1-1', status: 7 }), /board_update "status" must be a string\./);
  await assert.rejects(box.call('board_update', { node: 't1-1', summary: 42 }), /board_update "summary" must be a string\./);
  await assert.rejects(box.call('board_update', { node: 't1-1', summary: 'x'.repeat(281) }), /summaries are one sentence of at most 280 characters/);
  await assert.rejects(box.call('board_update', { node: 't1-1', next: 'x'.repeat(281) }), /keep the next step to at most 280 characters/);
  await assert.rejects(box.call('board_update', { node: 't1-1', detail: 'x'.repeat(4001) }), /deep notes field is capped at 4000 characters/);
  await assert.rejects(box.call('board_update', { node: 't1-1', detail: 42 }), /board_update "detail" must be a string\./);
  await assert.rejects(box.call('board_update', { node: 't1-1', append_detail: '   ' }), /"append_detail" needs at least one line of text/);
  await assert.rejects(box.call('board_update', { node: 't9-9', status: 'done' }), /Unknown node "t9-9"\./);
  await assert.rejects(box.call('board_update', {}), /board_update requires a "node" string\./);

  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('board_update keeps exactly 280 characters and rejects an over-long append', async t => {
  const box = setup(t);
  const exactly = 'x'.repeat(280);
  await box.call('board_update', { node: 't1-1', summary: exactly });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').summary, exactly);

  const board = readBoard(box.stateFile);
  nodeOf(board, 't1-2').detail = 'x'.repeat(3995);
  seedBoard(box.stateFile, board);
  await assert.rejects(
    box.call('board_update', { node: 't1-2', append_detail: 'y'.repeat(10) }),
    /"append_detail" would make "detail" 4006 characters/,
  );
});

/* -------------------------------------------------------------------------- */
/* board_add_node                                                             */
/* -------------------------------------------------------------------------- */

test('board_add_node auto-assigns ids, stamps times and defaults to todo', async t => {
  const box = setup(t);
  const result = await box.call('board_add_node', {
    track: 'track1',
    title: 'Evaluate',
    summary: 'eval queued',
    next: 'run eval',
  });
  assert.match(result.content, /^- todo\s+t1-3 Evaluate — eval queued → run eval$/m);
  assert.match(result.content, /^Board: 4 nodes \(1 done, 1 active, 0 blocked, 2 todo\)$/m);

  const board = readBoard(box.stateFile);
  const node = nodeOf(board, 't1-3');
  assert.equal(node.status, 'todo');
  assert.equal(node.created_at, node.updated_at);
  assert.ok(Number.isFinite(Date.parse(node.created_at)));
  assert.deepEqual(nodeIds(board, 'track1'), ['t1-1', 't1-2', 't1-3']);
});

test('board_add_node honours after, explicit ids and custom track ids', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Inserted', after: 't1-1' });
  assert.deepEqual(nodeIds(readBoard(box.stateFile), 'track1'), ['t1-1', 't1-3', 't1-2']);

  await box.call('board_add_node', { track: 'track1', title: 'Custom', id: 'custom-1' });
  assert.equal(nodeOf(readBoard(box.stateFile), 'custom-1').title, 'Custom');

  await box.call('board_add_track', { id: 'track5', name: 'Track 5' });
  await box.call('board_add_node', { track: 'track5', title: 'First' });
  assert.deepEqual(nodeIds(readBoard(box.stateFile), 'track5'), ['t5-1']);
});

test('board_add_node stores group, detail and cross-track depends_on', async t => {
  const box = setup(t);
  await box.call('board_add_node', {
    track: 'track2',
    title: 'Scale Up',
    status: 'blocked',
    group: 'Phase 2',
    detail: 'line one\nline two',
    depends_on: ['t1-1', 't2-1', 't1-1'],
  });
  const node = nodeOf(readBoard(box.stateFile), 't2-2');
  assert.equal(node.status, 'blocked');
  assert.equal(node.group, 'Phase 2');
  assert.equal(node.detail, 'line one\nline two');
  assert.deepEqual(node.depends_on, ['t1-1', 't2-1']);
});

test('board_add_node treats an empty depends_on as absent', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'No deps', depends_on: [] });
  assert.equal('depends_on' in nodeOf(readBoard(box.stateFile), 't1-3'), false);
});

test('board_add_node rejects invalid input without touching the file', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);

  await assert.rejects(box.call('board_add_node', { track: 'track1', title: '' }), /board_add_node requires a non-empty "title"\./);
  await assert.rejects(box.call('board_add_node', { track: 'nope', title: 'X' }), /Unknown track "nope"/);
  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', id: 'bad id' }), /Invalid board_add_node "id"/);
  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', id: 't1-1' }), /Node id "t1-1" already exists on the board\./);
  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', after: 'nope' }), /Unknown "after" node "nope" in track "track1"\./);
  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', depends_on: 't1-1' }), /"depends_on" must be an array of node ids\./);
  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', depends_on: ['ghost-1'] }), /Unknown "depends_on" node "ghost-1"/);
  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', depends_on: [''] }), /must contain non-empty node id strings\./);
  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', group: 'g'.repeat(41) }), /group name is one short label of at most 40 characters/);
  await assert.rejects(box.call('board_add_node', { track: 'track1', title: 'X', summary: 'x'.repeat(281) }), /summaries are one sentence of at most 280 characters/);

  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('board_add_node rejects an explicit node that closes a dependency cycle', async t => {
  const board = sampleBoard();
  // A hand-edited file may already point at an id that does not exist yet.
  board.tracks[0].nodes[0].depends_on = ['ghost-1'];
  const box = setup(t, board);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(
    box.call('board_add_node', { track: 'track1', title: 'Ghost', id: 'ghost-1', depends_on: ['t1-1'] }),
    /"depends_on" would create a cycle/,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

/* -------------------------------------------------------------------------- */
/* board_add_track                                                            */
/* -------------------------------------------------------------------------- */

test('board_add_track creates the first track, creates the state file and reports counts', async t => {
  const box = createSandbox(t);
  const result = await box.call('board_add_track', { name: 'Track 1: X', goal: '  the goal  ', group: '  C1  ' });
  assert.match(result.content, /^Created track1 — Track 1: X \(group C1\)$/m);
  assert.match(result.content, /^Board: 0 nodes \(0 done, 0 active, 0 blocked, 0 todo\)$/m);

  const board = readBoard(box.stateFile);
  assert.equal(board.tracks.length, 1);
  assert.deepEqual(
    { id: board.tracks[0].id, name: board.tracks[0].name, goal: board.tracks[0].goal, group: board.tracks[0].group },
    { id: 'track1', name: 'Track 1: X', goal: 'the goal', group: 'C1' },
  );
});

test('board_add_track auto-ids after trackN and accepts explicit ids', async t => {
  const box = setup(t);
  await box.call('board_add_track', { name: 'Third' });
  assert.equal(readBoard(box.stateFile).tracks.at(-1).id, 'track3');

  await box.call('board_add_track', { name: 'Fifth', id: 'track5' });
  assert.equal(readBoard(box.stateFile).tracks.at(-1).id, 'track5');

  await box.call('board_add_track', { name: 'Sixth' });
  assert.equal(readBoard(box.stateFile).tracks.at(-1).id, 'track6');
});

test('board_add_track rejects invalid input without touching the file', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(box.call('board_add_track', {}), /board_add_track requires a "name" string\./);
  await assert.rejects(box.call('board_add_track', { name: '   ' }), /board_add_track requires a non-empty "name"\./);
  await assert.rejects(box.call('board_add_track', { name: 'x'.repeat(161) }), /keep it to at most 160/);
  await assert.rejects(box.call('board_add_track', { name: 'X', goal: 'g'.repeat(401) }), /keep it to at most 400/);
  await assert.rejects(box.call('board_add_track', { name: 'X', group: 'g'.repeat(41) }), /at most 40 characters/);
  await assert.rejects(box.call('board_add_track', { name: 'X', id: 'bad id' }), /Invalid board_add_track "id"/);
  await assert.rejects(box.call('board_add_track', { name: 'X', id: 'track1' }), /Track id "track1" already exists on the board\./);
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('board_add_track rejects a name that already exists, naming the existing track', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);

  await assert.rejects(
    box.call('board_add_track', { name: 'Track 1: Dataset A' }),
    /Track name "Track 1: Dataset A" already exists as track1; pick another name or edit that track\./,
  );
  // Case and whitespace are part of the same identity.
  await assert.rejects(
    box.call('board_add_track', { name: '  track 1: dataset a  ' }),
    /Track name "track 1: dataset a" already exists as track1;/,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);

  await box.call('board_add_track', { name: 'Track 3: Dataset C' });
  assert.equal(readBoard(box.stateFile).tracks.at(-1).id, 'track3');
});

test('a padded stored name is the same identity as its unpadded form', async t => {
  // A hand-edited file may carry the whitespace requireText would have collapsed.
  const board = sampleBoard();
  board.tracks[0].name = '  Track 1:  Dataset A  ';
  const box = setup(t, board);
  const bytes = readBytes(box.stateFile);

  await assert.rejects(
    box.call('board_add_track', { name: 'Track 1: Dataset A' }),
    /Track name "Track 1: Dataset A" already exists as track1; pick another name or edit that track\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);

  // The padded name still resolves to its own track, also from padded input.
  for (const reference of ['Track 1: Dataset A', ' track 1: dataset a ']) {
    const { content } = await box.call('board_view', { track: reference });
    assert.match(content, /t1-1 Data Prep/m);
    assert.doesNotMatch(content, /Dataset B/);
  }
});

test('hand-edited names that differ only by padding are ambiguous, not shadowing', async t => {
  const board = sampleBoard();
  board.tracks[1].name = ' Track 1: Dataset A ';
  const box = setup(t, board);

  // The message quotes the reference as typed, so a padded or re-cased caller
  // can still recognise its own input against the stored spelling.
  const ambiguous = name => new RegExp(`Track name "${name}" matches 2 tracks \\(track1, track2\\); use the track id instead\\.`);
  await assert.rejects(box.call('board_view', { track: 'Track 1: Dataset A' }), ambiguous('Track 1: Dataset A'));
  await assert.rejects(box.call('board_view', { track: 'track 1: dataset a ' }), ambiguous('track 1: dataset a'));
  // Writing by that name would land on the wrong track, so it is refused too.
  await assert.rejects(box.call('board_add_node', { track: ' Track 1: Dataset A ', title: 'X' }), ambiguous('Track 1: Dataset A'));
});

test('board_add_track rejects a name that is another track id', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);

  await assert.rejects(
    box.call('board_add_track', { name: 'track2' }),
    /Track name "track2" is another track's id; ids are looked up before names, so it would be unreachable — pick another name\./,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);

  // A track may carry a name equal to its own id: both resolve to the same track.
  await box.call('board_add_track', { name: 'track3', id: 'track3' });
  assert.match((await box.call('board_view', { track: 'track3' })).content, /^# track3/m);
});

test('board_edit target=track rejects renaming a track onto another track id', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);

  await assert.rejects(
    box.call('board_edit', { target: 'track', track: 'track1', name: 'track2' }),
    /Track name "track2" is another track's id;/,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);

  // Its own id is fine on rename too: name and id then resolve to the same track.
  await box.call('board_edit', { target: 'track', track: 'track1', name: 'track1' });
  assert.match((await box.call('board_view', { track: 'track1' })).content, /^# track1 — baseline$/m);
});

test('a hand-edited duplicate name is ambiguous by name and still reachable by id', async t => {
  const board = sampleBoard();
  board.tracks[1].name = 'track 1: dataset a';
  const box = setup(t, board);

  const ambiguous = /Track name "Track 1: Dataset A" matches 2 tracks \(track1, track2\); use the track id instead\./;
  await assert.rejects(box.call('board_view', { track: 'Track 1: Dataset A' }), ambiguous);
  await assert.rejects(box.call('board_add_node', { track: 'Track 1: Dataset A', title: 'X' }), ambiguous);
  await assert.rejects(box.call('board_edit', { target: 'track', track: 'Track 1: Dataset A', goal: 'g' }), ambiguous);

  // Ids stay unambiguous, and the duplicate names can be repaired through them.
  assert.match((await box.call('board_view', { track: 'track2' })).content, /^# track 1: dataset a — scaling$/m);
  await box.call('board_edit', { target: 'track', track: 'track2', name: 'Track 2: Dataset B' });
  assert.equal(readBoard(box.stateFile).tracks[1].name, 'Track 2: Dataset B');
  await box.call('board_add_node', { track: 'Track 1: Dataset A', title: 'Repaired' });
});

/* -------------------------------------------------------------------------- */
/* board_edit                                                                 */
/* -------------------------------------------------------------------------- */

test('board_edit target=board renames the board', async t => {
  const box = setup(t);
  const result = await box.call('board_edit', { target: 'board', title: '  Lab Board  ' });
  assert.equal(result.content, 'Board title: Lab Board');
  assert.equal(readBoard(box.stateFile).title, 'Lab Board');
  await assert.rejects(box.call('board_edit', { target: 'board' }), /board_edit requires a "title" string\./);
  await assert.rejects(box.call('board_edit', { target: 'nope' }), /board_edit "target" must be one of board, track, node\./);
});

test('board_edit target=track renames, sets goal/group and clears them', async t => {
  const box = setup(t);
  const result = await box.call('board_edit', {
    target: 'track',
    track: 'track1',
    name: 'Track One',
    goal: 'new goal',
    group: 'C1',
  });
  assert.match(result.content, /^# \[C1\] Track One — new goal$/m);
  assert.match(result.content, /^Track: track1 — 2 nodes/m);

  await box.call('board_edit', { target: 'track', track: 'track1', goal: '' });
  let track = readBoard(box.stateFile).tracks[0];
  assert.equal(track.goal, '');
  assert.match((await box.call('board_view', { track: 'track1' })).content, /^# \[C1\] Track One$/m);

  await box.call('board_edit', { target: 'track', track: 'track1', group: '' });
  track = readBoard(box.stateFile).tracks[0];
  assert.equal('group' in track, false);

  await assert.rejects(box.call('board_edit', { target: 'track' }), /board_edit target=track needs "track"\./);
  await assert.rejects(box.call('board_edit', { target: 'track', track: 'track1' }), /board_edit target=track needs "name", "goal" and\/or "group"\./);
  await assert.rejects(box.call('board_edit', { target: 'track', track: 'nope', name: 'X' }), /Unknown track "nope"/);
});

test('board_edit target=track rejects renaming onto an existing name but allows its own', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);

  await assert.rejects(
    box.call('board_edit', { target: 'track', track: 'track1', name: 'Track 2: Dataset B' }),
    /Track name "Track 2: Dataset B" already exists as track2; pick another name or edit that track\./,
  );
  await assert.rejects(
    box.call('board_edit', { target: 'track', track: 'track1', name: 'track 2: dataset b' }),
    /Track name "track 2: dataset b" already exists as track2;/,
  );
  assert.deepEqual(readBytes(box.stateFile), bytes);

  // A case-only rename of the track itself is not a clash with itself.
  await box.call('board_edit', { target: 'track', track: 'track1', name: 'Track 1: Dataset A (baseline)' });
  await box.call('board_edit', { target: 'track', track: 'track1', name: 'Track 1: Dataset A' });
  assert.equal(readBoard(box.stateFile).tracks[0].name, 'Track 1: Dataset A');

  // A goal-only edit keeps the untouched name and is unaffected by the check.
  await box.call('board_edit', { target: 'track', track: 'track2', goal: 'scaling v2' });
  assert.equal(readBoard(box.stateFile).tracks[1].goal, 'scaling v2');
});

test('board_edit target=node renames, rewrites detail/group and bumps updated_at', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[1].updated_at = '2020-01-01T00:00:00.000Z';
  const box = setup(t, board);
  const before = nodeOf(readBoard(box.stateFile), 't1-2').updated_at;
  assert.equal(before, '2020-01-01T00:00:00.000Z');
  const result = await box.call('board_edit', {
    target: 'node',
    node: 't1-2',
    title: 'Train v2',
    detail: 'new\nnotes',
    group: 'Phase 2',
  });
  assert.match(result.content, /^- active\s+t1-2 Train v2 — val 0\.42 → eval$/m);
  const node = nodeOf(readBoard(box.stateFile), 't1-2');
  assert.equal(node.title, 'Train v2');
  assert.equal(node.detail, 'new\nnotes');
  assert.equal(node.group, 'Phase 2');
  assert.ok(Date.parse(node.updated_at) > Date.parse(before));

  await box.call('board_edit', { target: 'node', node: 't1-2', detail: '', group: '' });
  assert.equal('detail' in nodeOf(readBoard(box.stateFile), 't1-2'), false);
  assert.equal('group' in nodeOf(readBoard(box.stateFile), 't1-2'), false);
});

test('board_edit target=node moves a node into another track', async t => {
  const box = setup(t);
  const result = await box.call('board_edit', { target: 'node', node: 't1-2', track: 'Track 2: Dataset B' });
  assert.match(result.content, /^Moved t1-2 from Track 1: Dataset A\.$/m);
  assert.match(result.content, /^Track: Track 2: Dataset B — 2 nodes \(0 done, 1 active, 0 blocked, 1 todo\)$/m);

  const board = readBoard(box.stateFile);
  assert.deepEqual(nodeIds(board, 'track1'), ['t1-1']);
  assert.deepEqual(nodeIds(board, 'track2'), ['t2-1', 't1-2']);
});

test('board_edit target=node reorders with before and after', async t => {
  const box = setup(t);
  await box.call('board_add_node', { track: 'track1', title: 'Third' });
  assert.deepEqual(nodeIds(readBoard(box.stateFile), 'track1'), ['t1-1', 't1-2', 't1-3']);

  await box.call('board_edit', { target: 'node', node: 't1-3', before: 't1-1' });
  assert.deepEqual(nodeIds(readBoard(box.stateFile), 'track1'), ['t1-3', 't1-1', 't1-2']);

  await box.call('board_edit', { target: 'node', node: 't1-3', after: 't1-2' });
  assert.deepEqual(nodeIds(readBoard(box.stateFile), 'track1'), ['t1-1', 't1-2', 't1-3']);
});

test('board_edit rejects invalid node edits without touching the file', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(box.call('board_edit', { target: 'node' }), /board_edit target=node needs "node"\./);
  await assert.rejects(box.call('board_edit', { target: 'node', node: 't1-1' }), /board_edit target=node needs at least one/);
  await assert.rejects(box.call('board_edit', { target: 'node', node: 't1-1', before: 't1-2', after: 't1-2' }), /accepts "before" or "after", not both\./);
  await assert.rejects(box.call('board_edit', { target: 'node', node: 't1-1', before: 't1-1' }), /cannot place a node relative to itself\./);
  await assert.rejects(box.call('board_edit', { target: 'node', node: 't1-1', before: 'nope' }), /Unknown "before" node "nope" in track "track1"\./);
  await assert.rejects(box.call('board_edit', { target: 'node', node: 'nope', title: 'X' }), /Unknown node "nope"\./);
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('board_edit target=node replaces depends_on, allows cross-track edges and clears it', async t => {
  const box = setup(t);
  await box.call('board_edit', { target: 'node', node: 't1-1', depends_on: ['t2-1'] });
  assert.deepEqual(nodeOf(readBoard(box.stateFile), 't1-1').depends_on, ['t2-1']);

  await box.call('board_edit', { target: 'node', node: 't1-1', depends_on: [] });
  assert.equal('depends_on' in nodeOf(readBoard(box.stateFile), 't1-1'), false);

  await assert.rejects(box.call('board_edit', { target: 'node', node: 't1-1', depends_on: ['t1-1'] }), /"depends_on" cannot name the node itself\./);
  await assert.rejects(box.call('board_edit', { target: 'node', node: 't1-1', depends_on: ['ghost-1'] }), /Unknown "depends_on" node "ghost-1"/);
});

test('board_edit rejects a same-track dependency cycle and leaves the file intact', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[0].depends_on = ['t1-2'];
  board.tracks[0].nodes.push({ id: 't1-3', title: 'Third', status: 'todo', summary: '', next: '' });
  board.tracks[0].nodes[1].depends_on = ['t1-3'];
  const box = setup(t, board);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(box.call('board_edit', { target: 'node', node: 't1-3', depends_on: ['t1-1'] }), /"depends_on" would create a cycle: t1-1 → t1-2 → t1-3 → t1-1\./);
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('board_edit rejects a cross-track dependency cycle', async t => {
  const board = sampleBoard();
  board.tracks[1].nodes[0].depends_on = ['t1-1'];
  const box = setup(t, board);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(box.call('board_edit', { target: 'node', node: 't1-1', depends_on: ['t2-1'] }), /"depends_on" would create a cycle/);
  assert.deepEqual(readBytes(box.stateFile), bytes);
  assert.deepEqual(nodeOf(readBoard(box.stateFile), 't1-1').depends_on ?? [], []);
});

test('board_edit drops stale depends_on entries with a note', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes[1].depends_on = ['t1-1', 'ghost-1'];
  const box = setup(t, board);
  const result = await box.call('board_edit', { target: 'node', node: 't1-2', title: 'Renamed' });
  assert.match(result.content, /^Dropped depends_on entries that are no longer on the board: ghost-1\.$/m);
  assert.deepEqual(nodeOf(readBoard(box.stateFile), 't1-2').depends_on, ['t1-1']);
  // The write really changed depends_on too, so the event names both fields.
  assert.deepEqual(readBoard(box.stateFile).events.at(-1).fields, ['depends_on', 'title']);
});

test('board_edit names kind, depends_on, track and order when they change', async t => {
  const box = setup(t);
  const lastFields = () => readBoard(box.stateFile).events.at(-1).fields;

  await box.call('board_edit', { target: 'node', node: 't1-1', kind: 'setup' });
  assert.deepEqual(lastFields(), ['kind']);

  await box.call('board_edit', { target: 'node', node: 't1-1', depends_on: ['t2-1'] });
  assert.deepEqual(lastFields(), ['depends_on']);

  // Same track, moved behind its sibling.
  await box.call('board_edit', { target: 'node', node: 't1-1', after: 't1-2' });
  assert.deepEqual(lastFields(), ['order']);

  // Cross-track move: the destination track is the stored change.
  await box.call('board_edit', { target: 'node', node: 't1-1', track: 'track2' });
  assert.deepEqual(lastFields(), ['track']);
});

test('board_edit appends an edited event, never a status event', async t => {
  const box = setup(t);
  const before = readBoard(box.stateFile);
  await box.call('board_edit', { target: 'node', node: 't1-1', title: 'Renamed' });
  const after = readBoard(box.stateFile);
  assert.equal(after.events.length, before.events.length + 1);
  const event = after.events.at(-1);
  assert.equal(event.node, 't1-1');
  assert.equal(event.track, 'track1');
  assert.equal(event.from, '');
  assert.equal(event.to, '');
  assert.equal(event.kind, 'edited');
  assert.deepEqual(event.fields, ['title']);
  assert.equal(event.summary, 'Edited: title');
  assert.equal(
    after.events.slice(before.events.length).filter(candidate => candidate.from !== '' || candidate.to !== '').length,
    0,
    'a content edit appends no status transition',
  );
});

test('normalizeEvent keeps fields and loads old events without one', async t => {
  const board = sampleBoard();
  board.events.push({
    at: '2026-12-01T00:00:00.000Z',
    node: 't1-1',
    track: 'track1',
    from: '',
    to: '',
    kind: 'edited',
    fields: ['summary'],
    summary: 'Edited: summary',
  });
  const box = setup(t, board);

  // Any write reads the file and writes it back through normalizeEvent.
  await box.call('board_edit', { target: 'board', title: 'Renamed' });
  const events = readBoard(box.stateFile).events;
  assert.deepEqual(events.at(-1).fields, ['summary']);
  assert.equal('fields' in events[0], false, 'a stored event without fields keeps its old shape');
});

/* -------------------------------------------------------------------------- */
/* board_delete                                                               */
/* -------------------------------------------------------------------------- */

test('board_delete node prunes dependencies and history board-wide', async t => {
  const board = sampleBoard();
  board.tracks[1].nodes[0].depends_on = ['t1-1'];
  board.events.push({ at: '2026-12-01T00:00:00.000Z', node: 't1-2', track: 'track1', from: 'todo', to: 'active', summary: 'unrelated' });
  const box = setup(t, board);
  const result = await box.call('board_delete', { node: 't1-1' });

  assert.match(result.content, /^Deleted t1-1 Data Prep from Track 1: Dataset A$/m);
  assert.match(result.content, /^Dropped 2 depends_on references to t1-1\.$/m);
  assert.match(result.content, /^Removed 1 history entry for t1-1\.$/m);
  assert.match(result.content, /^Track: Track 1: Dataset A — 1 node \(0 done, 1 active, 0 blocked, 0 todo\)$/m);

  const after = readBoard(box.stateFile);
  assert.deepEqual(nodeIds(after, 'track1'), ['t1-2']);
  assert.equal('depends_on' in after.tracks[1].nodes[0], false);
  // The old event for t1-1 goes away; one deletion event replaces it.
  assert.deepEqual(after.events.map(event => event.node), ['t1-2', 't1-1']);
  assert.equal(after.events.at(-1).to, 'deleted');
});

test('board_delete node reports plural pruned references and entries', async t => {
  const board = sampleBoard();
  board.tracks[1].nodes.push({ id: 't2-2', title: 'Other', status: 'todo', summary: '', next: '', depends_on: ['t1-1', 't1-2'] });
  board.tracks[1].nodes[0].depends_on = ['t1-1'];
  board.events.push({ at: '2026-12-01T00:00:00.000Z', node: 't1-1', track: 'track1', from: 'todo', to: 'done', summary: 'again' });
  board.events.push({ at: '2026-12-01T00:00:00.000Z', node: 't2-1', track: 'track2', from: 'todo', to: 'active', summary: 'unrelated' });
  const box = setup(t, board);
  const result = await box.call('board_delete', { node: 't1-1' });
  assert.match(result.content, /^Dropped 3 depends_on references to t1-1\.$/m);
  assert.match(result.content, /^Removed 2 history entries for t1-1\.$/m);
  const after = readBoard(box.stateFile);
  assert.deepEqual(nodeOf(after, 't2-2').depends_on, ['t1-2']);
  assert.deepEqual(after.events.map(event => event.node), ['t2-1', 't1-1']);
});

test('board_delete requires exactly one target and known ids', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(box.call('board_delete', {}), /board_delete needs exactly one of "node" or "track"\./);
  await assert.rejects(box.call('board_delete', { node: 't1-1', track: 'track1' }), /board_delete needs exactly one of "node" or "track"\./);
  await assert.rejects(box.call('board_delete', { node: 'nope' }), /Unknown node "nope"\./);
  await assert.rejects(box.call('board_delete', { track: 'nope' }), /Unknown track "nope"/);
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('board_delete non-empty track needs cascade', async t => {
  const box = setup(t);
  const bytes = readBytes(box.stateFile);
  await assert.rejects(box.call('board_delete', { track: 'track1' }), /Track track1 still has 2 nodes\./);
  assert.deepEqual(readBytes(box.stateFile), bytes);
});

test('board_delete cascade removes the track, its nodes, cross-track edges and old history', async t => {
  const board = sampleBoard();
  board.tracks[1].nodes[0].depends_on = ['t1-1', 't1-2'];
  board.tracks[1].nodes.push({ id: 't2-2', title: 'Unrelated', status: 'todo', summary: '', next: '', depends_on: ['t2-1'] });
  board.events.push({ at: '2026-12-01T00:00:00.000Z', node: 't2-2', track: 'track2', from: 'todo', to: 'active', summary: 'unrelated' });
  const box = setup(t, board);
  const result = await box.call('board_delete', { track: 'track1', cascade: true });

  assert.match(result.content, /^Deleted track1 — Track 1: Dataset A \(2 nodes\)$/m);
  assert.match(result.content, /^Dropped 2 depends_on references to its nodes\.$/m);
  assert.match(result.content, /^Removed 1 history entry for its nodes\.$/m);
  assert.match(result.content, /^Board: 2 nodes \(0 done, 0 active, 0 blocked, 2 todo\)$/m);

  const after = readBoard(box.stateFile);
  assert.deepEqual(after.tracks.map(track => track.id), ['track2']);
  assert.equal('depends_on' in after.tracks[0].nodes[0], false);
  // A dependency and an event that belong to the surviving track stay put.
  assert.deepEqual(nodeOf(after, 't2-2').depends_on, ['t2-1']);
  // The deleted track's two nodes each leave one deletion event.
  assert.deepEqual(after.events.map(event => event.node), ['t2-2', 't1-1', 't1-2']);
});

test('board_delete node appends one deleted event and prunes its older history', async t => {
  const board = sampleBoard();
  board.events.push(
    { at: '2026-12-01T00:00:00.000Z', node: 't1-1', track: 'track1', from: 'todo', to: 'active', summary: 'started' },
    { at: '2026-12-01T01:00:00.000Z', node: 't1-1', track: 'track1', from: 'active', to: 'done', summary: 'finished' },
    { at: '2026-12-01T02:00:00.000Z', node: 't1-2', track: 'track1', from: 'todo', to: 'active', summary: 'unrelated' },
  );
  const box = setup(t, board);
  await box.call('board_delete', { node: 't1-1' });

  const after = readBoard(box.stateFile);
  const deleted = after.events.filter(event => event.to === 'deleted');
  assert.equal(deleted.length, 1);
  // The deletion replaces the deleted node's older status events.
  assert.equal(after.events.filter(event => event.node === 't1-1' && event.to !== 'deleted').length, 0);
  assert.deepEqual(after.events.map(event => event.node), ['t1-2', 't1-1']);

  assert.match(deleted[0].at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const { at, ...shape } = deleted[0];
  assert.deepEqual(shape, {
    node: 't1-1',
    track: 'track1',
    from: 'done',
    to: 'deleted',
    summary: 'Deleted: Data Prep',
    kind: 'removed',
  });
});

test('board_delete cascade appends one deleted event per removed node', async t => {
  const board = sampleBoard();
  board.tracks[0].nodes.push({
    id: 't1-3',
    title: 'Eval',
    status: 'blocked',
    summary: 'CUDA OOM',
    next: 'retry with smaller batch',
    created_at: '2026-12-01T03:00:00.000Z',
    updated_at: '2026-12-01T03:00:00.000Z',
  });
  board.events.push(
    { at: '2026-12-01T01:00:00.000Z', node: 't1-2', track: 'track1', from: 'todo', to: 'active', summary: 'train' },
    { at: '2026-12-01T02:00:00.000Z', node: 't1-3', track: 'track1', from: 'todo', to: 'blocked', summary: 'oom' },
  );
  const box = setup(t, board);
  const result = await box.call('board_delete', { track: 'track1', cascade: true });

  assert.match(result.content, /^Removed 3 history entries for its nodes\.$/m);
  const after = readBoard(box.stateFile);
  assert.deepEqual(after.tracks.map(track => track.id), ['track2']);
  const deleted = after.events.filter(event => event.to === 'deleted');
  assert.equal(deleted.length, 3);
  assert.deepEqual(
    deleted.map(({ at: ignored, ...shape }) => shape),
    [
      { node: 't1-1', track: 'track1', from: 'done', to: 'deleted', summary: 'Deleted: Data Prep', kind: 'removed' },
      { node: 't1-2', track: 'track1', from: 'active', to: 'deleted', summary: 'Deleted: Train Baseline', kind: 'removed' },
      { node: 't1-3', track: 'track1', from: 'blocked', to: 'deleted', summary: 'Deleted: Eval', kind: 'removed' },
    ],
  );
  // One cascade stamps every event it appends with the same timestamp.
  assert.equal(new Set(deleted.map(event => event.at)).size, 1);
  // The removed nodes' older status events are gone; only deletions remain.
  assert.equal(after.events.some(event => event.to !== 'deleted'), false);
});

test('board_delete cascade false on a non-empty track adds no event', async t => {
  const board = sampleBoard();
  board.events.push({ at: '2026-12-01T00:00:00.000Z', node: 't1-2', track: 'track1', from: 'todo', to: 'active', summary: 'started' });
  const box = setup(t, board);
  const before = readBoard(box.stateFile);

  await assert.rejects(box.call('board_delete', { track: 'track1' }), /Track track1 still has 2 nodes\./);
  const after = readBoard(box.stateFile);
  assert.deepEqual(after.events, before.events);
  assert.equal(after.events.filter(event => event.to === 'deleted').length, 0);
});

test('board_delete removes an empty track without cascade', async t => {
  const board = sampleBoard();
  board.tracks.push({ id: 'track3', name: 'Empty', goal: '', nodes: [] });
  const box = setup(t, board);
  const result = await box.call('board_delete', { track: 'track3' });
  assert.match(result.content, /^Deleted track3 — Empty \(0 nodes\)$/m);
  const after = readBoard(box.stateFile);
  assert.deepEqual(after.tracks.map(track => track.id), ['track1', 'track2']);
  assert.equal(after.events.filter(event => event.to === 'deleted').length, 0);
});

/* -------------------------------------------------------------------------- */
/* image tools (from #5)                                                      */
/* -------------------------------------------------------------------------- */

// A real 1x1 PNG; the host checks magic bytes, size and the content hash.
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('board_attach_image stores a content-addressed asset and board_detach_image drops the reference', async t => {
  const box = setup(t);
  const source = join(box.dir, 'pixel.png');
  writeFileSync(source, PIXEL_PNG);

  const attached = await box.call('board_attach_image', {
    node: 't1-2',
    path: source,
    label: '  loss   curve  ',
    alt: 'loss curve',
  });
  const match = attached.content.match(/^Attached ([0-9a-f]{16}) to track1\/t1-2 — "loss curve" \(1 image\)\.$/);
  assert.ok(match, attached.content);
  const id = match[1];

  const node = nodeOf(readBoard(box.stateFile), 't1-2');
  assert.equal(node.images.length, 1);
  assert.deepEqual(Object.keys(node.images[0]).sort(), ['added_at', 'id', 'label']);
  assert.equal(node.images[0].id, id);
  assert.equal(node.images[0].label, 'loss curve');
  assert.ok(Number.isFinite(Date.parse(node.images[0].added_at)));
  assert.deepEqual(readFileSync(join(box.dir, 'assets', `${id}.png`)), PIXEL_PNG);

  // Same bytes on the same node are a no-op, not a second reference.
  const again = await box.call('board_attach_image', { node: 't1-2', path: source, label: 'other label' });
  assert.match(again.content, new RegExp(`^Already attached ${id} to track1/t1-2 — "loss curve" \\(1 image\\)\\.$`));
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').images.length, 1);

  const detached = await box.call('board_detach_image', { node: 't1-2', id });
  assert.equal(detached.content, `Detached ${id} from track1/t1-2 (0 images).`);
  assert.equal('images' in nodeOf(readBoard(box.stateFile), 't1-2'), false);
  // Only the reference goes away; the asset file stays for other nodes.
  assert.deepEqual(readFileSync(join(box.dir, 'assets', `${id}.png`)), PIXEL_PNG);

  await assert.rejects(box.call('board_detach_image', { node: 't1-2', id: 'nope' }), /"id" must be 16 lowercase hex characters/);
});
