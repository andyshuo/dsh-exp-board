// The browser's node-field write route: `POST /exp-board/node/update`.
//
// It shares `applyNodeFields` with board_update (status/summary/next/group) and
// board_edit (title/kind/parent), so the same payload written through the route
// and through the tools must leave the same board behind. These tests pin that
// parity, the field allow-list and the shared write-route guards.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSandbox,
  makeWriteRequest,
  readBoard,
  requestRoute,
  sampleBoard,
  seedBoard,
} from './support/harness.js';

const NODE = '/exp-board/node';
const UPDATE = '/exp-board/node/update';

/** POST one JSON body and resolve once the handler has answered. */
async function post(box, path, body, options = {}) {
  const request = makeWriteRequest(path, body, options);
  const { response, done } = requestRoute(box, path, request);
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

/** Resolve a rejected tool call to its message. */
async function messageOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error.message;
  }
  throw new Error('the call was expected to fail');
}

/** The one node with `id` in a stored board. */
function storedNode(board, id) {
  return board.tracks.flatMap(track => track.nodes).find(node => node.id === id);
}

/** Two stored boards minus the wall-clock fields that cannot be equal. */
function withoutTimestamps(board) {
  return {
    ...board,
    updated_at: '<written>',
    events: board.events.map(event => ({ ...event, at: '<at>' })),
    tracks: board.tracks.map(track => ({
      ...track,
      nodes: track.nodes.map(node => ({ ...node, updated_at: '<written>' })),
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* happy path                                                                 */
/* -------------------------------------------------------------------------- */

test('POST /exp-board/node/update changes every editable field and records a status event', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = storedNode(readBoard(box.stateFile), 't1-2');
  const eventsBefore = readBoard(box.stateFile).events.length;

  const response = await post(box, UPDATE, {
    track: 'track1',
    node: 't1-2',
    title: 'Train Bigger Baseline',
    status: 'done',
    summary: 'val 0.39 after 40k steps',
    next: '',
    kind: 'run',
    group: 'Phase 2',
    parent: 't1-1',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  const payload = payloadOf(response);
  assert.equal(payload.ok, true);
  assert.equal(payload.track, 'track1');
  assert.deepEqual(payload.changed, ['title', 'status', 'summary', 'next', 'kind', 'group', 'parent']);
  assert.deepEqual(payload.warnings, []);

  const board = readBoard(box.stateFile);
  const node = storedNode(board, 't1-2');
  assert.equal(node.title, 'Train Bigger Baseline');
  assert.equal(node.status, 'done');
  assert.equal(node.summary, 'val 0.39 after 40k steps');
  assert.equal(node.next, '', 'next: "" clears the field');
  assert.equal(node.kind, 'run');
  assert.equal(node.group, 'Phase 2');
  assert.equal(node.parent, 't1-1');
  assert.ok(Date.parse(node.updated_at) > Date.parse(before.updated_at));
  assert.deepEqual(payload.node, node, 'the response carries the stored node for the optimistic update');

  const events = board.events;
  assert.equal(events.length, eventsBefore + 1, 'a status change appends exactly one event');
  const event = events.at(-1);
  assert.equal(event.node, 't1-2');
  assert.equal(event.track, 'track1');
  assert.equal(event.from, 'active');
  assert.equal(event.to, 'done');
  assert.equal(event.summary, 'val 0.39 after 40k steps');
  assert.equal(event.kind, undefined);
});

test('the same payload through the route and board_update leaves the same board', async t => {
  const box = createSandbox(t);
  const body = { node: 't1-2', status: 'done', summary: 'closed out', next: '', group: '' };

  seedBoard(box.stateFile, sampleBoard());
  await box.call('board_update', body);
  const toolBoard = readBoard(box.stateFile);

  // Re-seed the same file and run the identical payload through the route; the
  // two writers must leave the same board (wall-clock fields aside).
  seedBoard(box.stateFile, sampleBoard());
  const response = await post(box, UPDATE, body);
  assert.equal(response.statusCode, 200);
  const routeBoard = readBoard(box.stateFile);

  assert.deepEqual(withoutTimestamps(routeBoard), withoutTimestamps(toolBoard));
  assert.equal(routeBoard.events.length, 2);
  assert.equal(toolBoard.events.length, 2);
});

test('the route does not append an event when the status does not change', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBoard(box.stateFile);

  const response = await post(box, UPDATE, { node: 't1-2', title: 'Train Baseline v2' });
  assert.equal(response.statusCode, 200);
  const board = readBoard(box.stateFile);
  assert.equal(board.events.length, before.events.length);
  assert.equal(storedNode(board, 't1-2').title, 'Train Baseline v2');
  assert.equal(storedNode(board, 't1-2').status, 'active');
});

/* -------------------------------------------------------------------------- */
/* allow-list and validation                                                  */
/* -------------------------------------------------------------------------- */

test('id, depends_on, comments, images, detail and events are ignored', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  const response = await post(box, UPDATE, {
    node: 't1-2',
    title: 'Renamed',
    id: 'hijacked',
    depends_on: ['t9-9'],
    comments: [{ id: 'c1', body: 'not a comment' }],
    images: [{ id: '0123456789abcdef', label: 'nope', added_at: '2026-12-01T00:00:00.000Z' }],
    detail: 'overwritten detail',
    events: [{ at: '2026-12-01T00:00:00.000Z', node: 't1-2', from: 'todo', to: 'done' }],
  });

  assert.equal(response.statusCode, 200);
  const board = readBoard(box.stateFile);
  const node = storedNode(board, 't1-2');
  assert.equal(node.id, 't1-2');
  assert.equal(node.title, 'Renamed');
  assert.deepEqual(node.depends_on, ['t1-1']);
  assert.equal(node.detail, 'alpha\nbeta');
  assert.equal(node.comments, undefined);
  assert.equal(node.images, undefined);
  assert.equal(board.events.length, 1);
});

test('status and kind accept exactly the tool values', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  let response = await post(box, UPDATE, { node: 't1-1', status: 'active', kind: 'sweep' });
  assert.equal(response.statusCode, 200);
  let node = storedNode(readBoard(box.stateFile), 't1-1');
  assert.equal(node.status, 'active');
  assert.equal(node.kind, 'sweep');

  response = await post(box, UPDATE, { node: 't1-1', kind: '' });
  assert.equal(response.statusCode, 200);
  node = storedNode(readBoard(box.stateFile), 't1-1');
  assert.equal('kind' in node, false);

  const toolStatus = await messageOf(box.call('board_update', { node: 't1-1', status: 'nope' }));
  response = await post(box, UPDATE, { node: 't1-1', status: 'nope' });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(errorOf(response), { code: 'invalid', message: toolStatus });

  const toolKind = await messageOf(box.call('board_edit', { target: 'node', node: 't1-1', kind: 'nope' }));
  response = await post(box, UPDATE, { node: 't1-1', kind: 'nope' });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(errorOf(response), { code: 'invalid', message: toolKind });
});

test('summary accepts 280 characters and refuses 281 with the tool message', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const exactly = 'x'.repeat(280);

  let response = await post(box, UPDATE, { node: 't1-1', summary: exactly });
  assert.equal(response.statusCode, 200);
  assert.equal(storedNode(readBoard(box.stateFile), 't1-1').summary, exactly);

  const toolMessage = await messageOf(box.call('board_update', { node: 't1-1', summary: 'x'.repeat(281) }));
  response = await post(box, UPDATE, { node: 't1-1', summary: 'x'.repeat(281) });
  assert.equal(response.statusCode, 400);
  assert.equal(errorOf(response).message, toolMessage);
  assert.equal(storedNode(readBoard(box.stateFile), 't1-1').summary, exactly);
});

test('title is required when supplied, and parent stays same-track and acyclic', async t => {
  const box = createSandbox(t);
  const board = sampleBoard();
  board.tracks[0].nodes[0].parent = 't1-2';
  seedBoard(box.stateFile, board);

  let response = await post(box, UPDATE, { node: 't1-1', title: '   ' });
  assert.equal(response.statusCode, 400);
  assert.match(errorOf(response).message, /board_edit requires a non-empty "title"\./u);

  response = await post(box, UPDATE, { node: 't1-2', parent: 't1-1' });
  assert.equal(response.statusCode, 400);
  assert.match(errorOf(response).message, /board_edit "parent" would create a loop: t1-1 → t1-2 → t1-1\./u);

  response = await post(box, UPDATE, { node: 't1-1', parent: 't2-1' });
  assert.equal(response.statusCode, 400);
  assert.match(errorOf(response).message, /Unknown "parent" node "t2-1" in track "track1"\./u);

  response = await post(box, UPDATE, { node: 't1-2', parent: '' });
  assert.equal(response.statusCode, 200);
  assert.equal('parent' in storedNode(readBoard(box.stateFile), 't1-2'), false);
});

test('an empty update and an unknown node are refused without writing', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBoard(box.stateFile);

  let response = await post(box, UPDATE, { node: 't1-1' });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(errorOf(response), {
    code: 'invalid',
    message: 'board_update needs at least one of "title", "status", "summary", "next", "kind", "group" or "parent".',
  });

  response = await post(box, UPDATE, { node: 't9-9', title: 'ghost' });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(errorOf(response), {
    code: 'not_found',
    message: 'Unknown node "t9-9". Known node ids: t1-1, t1-2, t2-1.',
  });

  response = await post(box, UPDATE, { track: 'track2', node: 't1-1', title: 'wrong track' });
  assert.equal(response.statusCode, 400);
  assert.match(errorOf(response).message, /Node t1-1 is in track track1, not "track2"\./u);

  assert.deepEqual(readBoard(box.stateFile), before);
});

/* -------------------------------------------------------------------------- */
/* shared write-route guards                                                  */
/* -------------------------------------------------------------------------- */

test('the update route keeps the shared 405 / 415 / 413 / 403 answers', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  let response = await post(box, UPDATE, { node: 't1-1', title: 'x' }, { method: 'PUT' });
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.allow, 'POST');
  assert.equal(response.body, undefined);

  response = await post(box, UPDATE, { node: 't1-1', title: 'x' }, { headers: { 'content-type': 'text/plain' } });
  assert.equal(response.statusCode, 415);
  assert.equal(errorOf(response).code, 'unsupported_media');

  response = await post(box, UPDATE, { node: 't1-1', title: 'x' }, { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(response.statusCode, 403);
  assert.equal(errorOf(response).code, 'forbidden');

  const oversized = { node: 't1-1', title: 'y'.repeat(65536) };
  const request = makeWriteRequest(UPDATE, oversized, { manual: true });
  const write = requestRoute(box, UPDATE, request);
  request.sendBody(JSON.stringify(oversized));
  request.finishBody();
  await write.done;
  assert.equal(write.response.statusCode, 413);
  assert.equal(request.destroyed, true);
  assert.equal(storedNode(readBoard(box.stateFile), 't1-1').title, 'Data Prep');
});

test('a route update that lands after a tool write does not overwrite it', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  const request = makeWriteRequest(UPDATE, null, { manual: true });
  const write = requestRoute(box, UPDATE, request);

  // The tool writes while the route is still buffering its body.
  await box.call('board_update', { node: 't1-2', summary: 'tool summary' });

  request.sendBody(JSON.stringify({ node: 't1-2', title: 'Route title' }));
  request.finishBody();
  await write.done;

  assert.equal(write.response.statusCode, 200);
  const node = storedNode(readBoard(box.stateFile), 't1-2');
  assert.equal(node.title, 'Route title');
  assert.equal(node.summary, 'tool summary');
});
