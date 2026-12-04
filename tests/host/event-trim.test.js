// Event-log trim notice (#45). The log keeps the newest `MAX_EVENTS = 200`
// status/image events; these tests pin what a write and a read say once events
// start falling out of that window, and that a board under the cap says
// nothing at all.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSandbox,
  makeRequest,
  readBoard,
  requestState,
  sampleBoard,
  seedBoard,
} from './support/harness.js';

/** One status event, newest-last in array order. */
function event(index) {
  return {
    at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    node: 't1-1',
    track: 'track1',
    from: 'todo',
    to: 'done',
    summary: `event ${index}`,
  };
}

/** The shared sample board with `count` seeded status events. */
function boardWith(count, extra = {}) {
  const board = sampleBoard();
  board.events = Array.from({ length: count }, (_, index) => event(index));
  return { ...board, ...extra };
}

/** Sandbox plus a board carrying `count` events. */
function setup(t, count, extra = {}) {
  const box = createSandbox(t);
  seedBoard(box.stateFile, boardWith(count, extra));
  return box;
}

/* -------------------------------------------------------------------------- */
/* the trim line                                                              */
/* -------------------------------------------------------------------------- */

test('adding the 201st event drops exactly the oldest one and says so', async t => {
  const box = setup(t, 200);
  const result = await box.call('board_update', { node: 't1-2', status: 'blocked' });

  assert.match(result.content, /^Trimmed: 1 oldest event \(history keeps the newest 200\)$/m);
  // The notice is one line, after the node line and the track tally.
  assert.deepEqual(result.content.split('\n').slice(-1), ['Trimmed: 1 oldest event (history keeps the newest 200)']);

  const board = readBoard(box.stateFile);
  assert.equal(board.events.length, 200);
  assert.equal(board.events[0].summary, 'event 1');
  assert.equal(board.events.at(-1).node, 't1-2');
  assert.equal(board.events.at(-1).to, 'blocked');
});

test('a board at exactly 200 events writes without a trim line and keeps its events', async t => {
  const box = setup(t, 200);

  // A same-value update appends no event, so nothing is trimmed.
  const result = await box.call('board_update', { node: 't1-2', summary: 'val 0.42' });
  assert.doesNotMatch(result.content, /Trimmed/);

  const board = readBoard(box.stateFile);
  assert.equal(board.events.length, 200);
  // The events block is byte-identical: same entries, same order, no trim.
  assert.equal(JSON.stringify(board.events), JSON.stringify(boardWith(200).events));
});

/** The state file with every timestamp the writer stamps replaced by a sentinel. */
function withoutTimestamps(board) {
  return {
    ...board,
    updated_at: '<stamped>',
    tracks: board.tracks.map(track => ({
      ...track,
      nodes: track.nodes.map(node => ('updated_at' in node ? { ...node, updated_at: '<stamped>' } : node)),
    })),
  };
}

test('an under-cap save serializes the whole state, with events_total as the only additive key', async t => {
  const box = setup(t, 200);
  await box.call('board_update', { node: 't1-2', summary: 'val 0.42' });
  const first = readBoard(box.stateFile);

  // Exactly the old file shape plus `events_total` — nothing else moved.
  assert.deepEqual(Object.keys(first).sort(), [
    'comment_seq',
    'events',
    'events_total',
    'title',
    'tracks',
    'updated_at',
    'version',
  ]);
  assert.equal(first.events_total, 200);

  // A second no-op save writes the same whole file (timestamps aside), so the
  // serialization is stable and the only thing it adds to an under-cap board is
  // that one key.
  await box.call('board_update', { node: 't1-2', summary: 'val 0.42' });
  const second = readBoard(box.stateFile);
  assert.deepEqual(withoutTimestamps(second), withoutTimestamps(first));
  assert.deepEqual(second.events, first.events);
});

test('a board under the cap never prints a trim line', async t => {
  const box = setup(t, 5);
  const lines = [
    // t1-2 starts `active` on the sample board, so this is a real transition.
    (await box.call('board_update', { node: 't1-2', status: 'blocked' })).content,
    (await box.call('board_add_node', { track: 'track1', title: 'Fresh' })).content,
    (await box.call('board_add_track', { name: 'Another' })).content,
    (await box.call('board_edit', { target: 'board', title: 'Renamed' })).content,
    (await box.call('board_edit', { target: 'node', node: 't1-1', title: 'Prep' })).content,
  ];
  for (const content of lines) assert.doesNotMatch(content, /Trimmed/);
  // 5 seeded + one status event + one edited event (the node rename).
  assert.equal(readBoard(box.stateFile).events_total, 7);
});

test('a hand-edited over-long log is trimmed loudly on the next write', async t => {
  const box = setup(t, 250);
  const result = await box.call('board_edit', { target: 'board', title: 'Squeezed' });
  assert.match(result.content, /^Trimmed: 50 oldest events \(history keeps the newest 200\)$/m);
  assert.match(result.content, /^Board title: Squeezed$/m);

  const board = readBoard(box.stateFile);
  assert.equal(board.events.length, 200);
  assert.equal(board.events[0].summary, 'event 50');
  assert.equal(board.events_total, 250);
});

/* -------------------------------------------------------------------------- */
/* events_total                                                               */
/* -------------------------------------------------------------------------- */

test('the state file carries events_total = every event ever accepted', async t => {
  const box = setup(t, 200);

  await box.call('board_update', { node: 't1-2', status: 'blocked' });
  assert.equal(readBoard(box.stateFile).events_total, 201);

  // A write that appends no event leaves the count alone.
  await box.call('board_update', { node: 't1-2', summary: 'val 0.42' });
  await box.call('board_edit', { target: 'board', title: 'Research Tracks' });
  assert.equal(readBoard(box.stateFile).events_total, 201);

  await box.call('board_update', { node: 't1-1', status: 'active' });
  const board = readBoard(box.stateFile);
  assert.equal(board.events_total, 202);
  assert.equal(board.events.length, 200);
});

test('events_total survives a reload and never falls behind the stored events', async t => {
  const box = setup(t, 200);
  await box.call('board_update', { node: 't1-2', status: 'blocked' });
  await box.call('board_update', { node: 't1-2', status: 'todo' });
  await box.call('board_update', { node: 't1-2', status: 'active' });

  const board = readBoard(box.stateFile);
  assert.equal(board.events_total, 203);
  assert.equal(board.events.length, 200);

  // A board whose stored total is nonsense still reports at least what it holds.
  const broken = boardWith(3, { events_total: 'lots' });
  seedBoard(box.stateFile, broken);
  await box.call('board_edit', { target: 'board', title: 'Still 3' });
  assert.equal(readBoard(box.stateFile).events_total, 3);
});

test('a trimmed board reports 200 kept of the total, in board_view only', async t => {
  const box = setup(t, 200, { events_total: 243 });

  const whole = (await box.call('board_view', {})).content;
  assert.match(whole, /^History: 200 of 243 events \(43 oldest trimmed\)$/m);
  // One line, directly under the header, and only when the log was trimmed.
  assert.equal(whole.split('\n')[1], 'History: 200 of 243 events (43 oldest trimmed)');

  // A single-track read is a track view, not the board's history.
  const one = (await box.call('board_view', { track: 'track1' })).content;
  assert.doesNotMatch(one, /History:/);

  // Under the cap the view is exactly the old text — no empty history line.
  const plain = setup(t, 3);
  assert.doesNotMatch((await plain.call('board_view', {})).content, /History:/);
  assert.doesNotMatch((await plain.call('board_view', {})).content, /0 oldest trimmed/);
});

test('board_view reports the trim after a real write, not just a seeded total', async t => {
  const box = setup(t, 200);
  await box.call('board_update', { node: 't1-2', status: 'blocked' });
  const view = (await box.call('board_view', {})).content;
  assert.match(view, /^History: 200 of 201 events \(1 oldest trimmed\)$/m);
});

test('an edited event counts against the 200-event cap like any other', async t => {
  // 199 kept + one edited event fills the window without trimming.
  const under = setup(t, 199);
  const filled = await under.call('board_update', { node: 't1-2', summary: 'cap check' });
  assert.doesNotMatch(filled.content, /Trimmed/);
  let board = readBoard(under.stateFile);
  assert.equal(board.events.length, 200);
  assert.equal(board.events.at(-1).kind, 'edited');
  assert.equal(board.events_total, 200);

  // One more edited event pushes the oldest out and says so.
  const full = setup(t, 200);
  const trimmed = await full.call('board_update', { node: 't1-2', summary: 'cap check' });
  assert.match(trimmed.content, /^Trimmed: 1 oldest event \(history keeps the newest 200\)$/m);
  board = readBoard(full.stateFile);
  assert.equal(board.events.length, 200);
  assert.equal(board.events[0].summary, 'event 1');
  assert.equal(board.events.at(-1).kind, 'edited');
  assert.equal(board.events_total, 201);
});

/* -------------------------------------------------------------------------- */
/* route + board_view description                                             */
/* -------------------------------------------------------------------------- */

test('the state payload exposes events_kept and events_total', t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, boardWith(200, { events_total: 243 }));

  const payload = JSON.parse(requestState(box, makeRequest()).body);
  assert.equal(payload.board.events.length, 20);
  assert.equal(payload.board.events_kept, 200);
  assert.equal(payload.board.events_total, 243);

  const empty = createSandbox(t);
  const emptyPayload = JSON.parse(requestState(empty, makeRequest()).body);
  assert.equal(emptyPayload.board.events_kept, 0);
  assert.equal(emptyPayload.board.events_total, 0);
});

test('board_view states the 200-event limit in its tool description', t => {
  const box = createSandbox(t);
  const description = box.tools.get('board_view').description;
  assert.match(description, /200/);
  assert.match(description, /oldest/);
});

/* -------------------------------------------------------------------------- */
/* deleting cards is not a trim                                               */
/* -------------------------------------------------------------------------- */

test('deleting a card lowers events_total by what it pruned, not by the cap', async t => {
  const box = setup(t, 200);
  const result = await box.call('board_delete', { node: 't1-1' });

  assert.doesNotMatch(result.content, /Trimmed/);
  const board = readBoard(box.stateFile);
  // 200 seeded events on t1-1 are pruned, and one deletion event replaces them.
  assert.equal(board.events.length, 1);
  assert.equal(board.events[0].to, 'deleted');
  assert.equal(board.events_total, 1);
  assert.doesNotMatch((await box.call('board_view', {})).content, /History:/);
});

test('a cascade that removes several cards keeps events_total honest', async t => {
  const box = setup(t, 3);
  const result = await box.call('board_delete', { track: 'track1', cascade: true });

  assert.doesNotMatch(result.content, /Trimmed/);
  const board = readBoard(box.stateFile);
  assert.equal(board.events.length, 2);
  assert.equal(board.events_total, 2);
  assert.deepEqual(board.events.map(event => event.to), ['deleted', 'deleted']);
});
