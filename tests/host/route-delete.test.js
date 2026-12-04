// Delete-route tests: `POST /exp-board/delete` shares `deleteBoardTarget` with
// `board_delete`, so the target lookup, the dependency stripping, the pruned
// history math and every error string are the tool's. The route always cascades
// a node's subtree (the UI only confirms a full cascade) but keeps the tool's
// rule that a non-empty track needs `cascade: true`.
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

const DELETE = '/exp-board/delete';

/** POST one JSON body and resolve once the handler has answered. */
async function post(box, body, options = {}) {
  const request = makeWriteRequest(DELETE, body, options);
  const { response, done } = requestRoute(box, DELETE, request);
  await done;
  return response;
}

/** Parsed response JSON. */
function payloadOf(response) {
  return JSON.parse(response.body);
}

/** Error body of a failed write. */
function errorOf(response) {
  return payloadOf(response).error;
}

/** One node with the fields the board normalizes, plus optional extras. */
function node(id, title, status, extra = {}) {
  return { id, title, status, summary: '', next: '', ...extra };
}

/**
 * track1 holds a three-level-deep chain (t1-1 → t1-2 → t1-3 → t1-4) plus an
 * unrelated root (t1-5); track2's two nodes depend on the chain. Old history
 * exists for three of the doomed nodes and for the surviving t1-5.
 */
function treeBoard() {
  const board = sampleBoard();
  board.tracks[0].nodes = [
    node('t1-1', 'Data Prep', 'done', { summary: 'done prep', next: 'train' }),
    node('t1-2', 'Train Baseline', 'active', { parent: 't1-1' }),
    node('t1-3', 'Eval', 'blocked', { parent: 't1-2' }),
    node('t1-4', 'Retry', 'todo', { parent: 't1-3' }),
    node('t1-5', 'Unrelated', 'todo', { depends_on: ['t1-2'] }),
  ];
  board.tracks[1].nodes = [
    node('t2-1', 'Data Prep', 'todo', { depends_on: ['t1-1', 't1-4'] }),
    node('t2-2', 'Scaling', 'todo', { depends_on: ['t1-1', 't2-1'] }),
  ];
  board.events = [
    { at: '2026-11-30T00:00:00.000Z', node: 't1-1', track: 'track1', from: 'todo', to: 'done', summary: 'prep done' },
    { at: '2026-11-30T01:00:00.000Z', node: 't1-2', track: 'track1', from: 'todo', to: 'active', summary: 'training' },
    { at: '2026-11-30T02:00:00.000Z', node: 't1-2', track: 'track1', from: 'active', to: 'blocked', summary: 'stalled' },
    { at: '2026-11-30T03:00:00.000Z', node: 't1-5', track: 'track1', from: 'todo', to: 'active', summary: 'survivor' },
  ];
  return board;
}

/** Sandbox plus a seeded board. */
function setup(t, board) {
  const box = createSandbox(t);
  seedBoard(box.stateFile, board);
  return box;
}

/** All node ids on the board, in stored order. */
function allIds(board) {
  return board.tracks.flatMap(track => track.nodes.map(entry => entry.id));
}

/** Find a node by id in a parsed board. */
function nodeOf(board, id) {
  for (const track of board.tracks) {
    const found = track.nodes.find(candidate => candidate.id === id);
    if (found !== undefined) return found;
  }
  throw new Error(`node ${id} not found`);
}

/* -------------------------------------------------------------------------- */
/* happy paths                                                                */
/* -------------------------------------------------------------------------- */

test('POST /exp-board/delete removes a three-level subtree without cascade', async t => {
  const box = setup(t, treeBoard());

  const response = await post(box, { node: 't1-1' });

  assert.equal(response.statusCode, 200);
  const payload = payloadOf(response);
  assert.equal(payload.ok, true);
  // Subtree order: the parent first, then its descendants in board order.
  assert.deepEqual(payload.deleted, { nodes: ['t1-1', 't1-2', 't1-3', 't1-4'], events: 4 });

  const board = readBoard(box.stateFile);
  const ids = allIds(board);
  for (const id of ['t1-1', 't1-2', 't1-3', 't1-4']) assert.equal(ids.includes(id), false, `${id} survived`);
  assert.deepEqual(board.tracks[0].nodes.map(entry => entry.id), ['t1-5']);

  // Every depends_on reference to a deleted node is gone; unrelated edges stay.
  const deletedIds = new Set(['t1-1', 't1-2', 't1-3', 't1-4']);
  for (const track of board.tracks) {
    for (const entry of track.nodes) {
      for (const dep of entry.depends_on ?? []) {
        assert.equal(deletedIds.has(dep), false, `${entry.id} still depends on ${dep}`);
      }
    }
  }
  assert.equal('depends_on' in nodeOf(board, 't1-5'), false);
  assert.equal('depends_on' in nodeOf(board, 't2-1'), false);
  assert.deepEqual(nodeOf(board, 't2-2').depends_on, ['t2-1']);

  // No surviving node keeps a parent that no longer exists.
  for (const track of board.tracks) {
    const present = new Set(track.nodes.map(entry => entry.id));
    for (const entry of track.nodes) {
      if (entry.parent === undefined) continue;
      assert.equal(present.has(entry.parent), true, `${entry.id} is orphaned under ${entry.parent}`);
      assert.equal(deletedIds.has(entry.parent), false, `${entry.id} still points at ${entry.parent}`);
    }
  }

  // One deletion event per removed node, and their older history is pruned.
  const deletedEvents = board.events.filter(event => event.to === 'deleted');
  assert.equal(deletedEvents.length, 4);
  assert.deepEqual(deletedEvents.map(event => event.node), ['t1-1', 't1-2', 't1-3', 't1-4']);
  for (const id of deletedIds) {
    const forNode = board.events.filter(event => event.node === id);
    assert.equal(forNode.length, 1, `${id} kept stale history`);
    assert.equal(forNode[0].to, 'deleted');
    assert.equal(forNode[0].kind, 'removed');
  }
  assert.equal(board.events.some(event => event.node === 't1-5' && event.to === 'deleted'), false);

  // events_total stays exactly the log's own size while under the cap.
  assert.equal(board.events_total, board.events.length);
  assert.equal(board.events_total, 5);
});

test('the delete route cascades a node even when cascade is false', async t => {
  const box = setup(t, treeBoard());

  const response = await post(box, { node: 't1-1', cascade: false });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(payloadOf(response).deleted, { nodes: ['t1-1', 't1-2', 't1-3', 't1-4'], events: 4 });
  assert.deepEqual(allIds(readBoard(box.stateFile)).includes('t1-1'), false);
});

test('POST /exp-board/delete refuses a non-empty track without cascade, then removes it with cascade', async t => {
  const box = setup(t, treeBoard());
  const before = readBytes(box.stateFile);

  const refused = await post(box, { track: 'track1' });
  assert.equal(refused.statusCode, 400);
  assert.deepEqual(errorOf(refused), {
    code: 'invalid',
    message:
      'Track track1 still has 5 nodes. Delete them with board_delete { node, ... } or pass "cascade": true to remove the whole track.',
  });
  assert.deepEqual(readBytes(box.stateFile), before, 'a refused track delete wrote the file');

  const response = await post(box, { track: 'track1', cascade: true });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(payloadOf(response).deleted, {
    nodes: ['t1-1', 't1-2', 't1-3', 't1-4', 't1-5'],
    events: 5,
  });

  const board = readBoard(box.stateFile);
  assert.deepEqual(board.tracks.map(track => track.id), ['track2']);
  assert.deepEqual(nodeOf(board, 't2-1').depends_on, undefined);
  assert.deepEqual(nodeOf(board, 't2-2').depends_on, ['t2-1']);
  const deletedEvents = board.events.filter(event => event.to === 'deleted');
  assert.equal(deletedEvents.length, 5);
  assert.deepEqual(deletedEvents.map(event => event.node), ['t1-1', 't1-2', 't1-3', 't1-4', 't1-5']);
  assert.equal(board.events_total, board.events.length);
});

test('POST /exp-board/delete removes an empty track without cascade', async t => {
  const board = sampleBoard();
  board.tracks.push({ id: 'track3', name: 'Empty', goal: '', nodes: [] });
  const box = setup(t, board);

  const response = await post(box, { track: 'track3' });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(payloadOf(response).deleted, { nodes: [], events: 0 });
  const after = readBoard(box.stateFile);
  assert.deepEqual(after.tracks.map(track => track.id), ['track1', 'track2']);
  assert.equal(after.events.filter(event => event.to === 'deleted').length, 0);
  assert.equal(after.events_total, after.events.length);
});

/* -------------------------------------------------------------------------- */
/* refusals                                                                   */
/* -------------------------------------------------------------------------- */

test('unknown and missing targets answer 404/400 and write nothing', async t => {
  const box = setup(t, treeBoard());
  const before = readBytes(box.stateFile);

  let response = await post(box, { node: 'nope' });
  assert.equal(response.statusCode, 404);
  assert.equal(errorOf(response).code, 'not_found');
  assert.match(errorOf(response).message, /Unknown node "nope"\./);
  assert.deepEqual(readBytes(box.stateFile), before);

  response = await post(box, { track: 'nope' });
  assert.equal(response.statusCode, 404);
  assert.equal(errorOf(response).code, 'not_found');
  assert.match(errorOf(response).message, /Unknown track "nope"/);
  assert.deepEqual(readBytes(box.stateFile), before);

  response = await post(box, {});
  assert.equal(response.statusCode, 400);
  assert.deepEqual(errorOf(response), {
    code: 'invalid',
    message: 'board_delete needs exactly one of "node" or "track".',
  });
  assert.deepEqual(readBytes(box.stateFile), before);

  response = await post(box, { node: 't1-1', track: 'track1' });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(errorOf(response), {
    code: 'invalid',
    message: 'board_delete needs exactly one of "node" or "track".',
  });
  assert.deepEqual(readBytes(box.stateFile), before);
});

/* -------------------------------------------------------------------------- */
/* race: body wait must end before the synchronous read/write block           */
/* -------------------------------------------------------------------------- */

test('a delete route body that arrives after a tool write keeps both writes', async t => {
  const box = setup(t, sampleBoard());

  const request = makeWriteRequest(DELETE, null, { manual: true });
  const write = requestRoute(box, DELETE, request);

  // The tool runs while the route is still waiting for its body.
  await box.call('board_add_track', { name: 'Tool Track', goal: 'between' });

  request.sendBody(JSON.stringify({ node: 't1-1' }));
  request.finishBody();
  await write.done;

  assert.equal(write.response.statusCode, 200);
  assert.deepEqual(payloadOf(write.response).deleted, { nodes: ['t1-1'], events: 1 });

  const board = readBoard(box.stateFile);
  assert.ok(board.tracks.some(track => track.name === 'Tool Track'), 'the tool write was lost');
  assert.equal(allIds(board).includes('t1-1'), false, 'the delete route write was lost');
  assert.deepEqual(board.tracks[0].nodes.map(entry => entry.id), ['t1-2']);
  assert.equal(board.events.filter(event => event.to === 'deleted').length, 1);
});

/* -------------------------------------------------------------------------- */
/* response contract                                                          */
/* -------------------------------------------------------------------------- */

test('the delete response is JSON with the documented shape', async t => {
  const box = setup(t, sampleBoard());

  const response = await post(box, { node: 't1-2' });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(payloadOf(response), { ok: true, deleted: { nodes: ['t1-2'], events: 1 } });
});
