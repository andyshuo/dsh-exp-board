// Comment-remove route tests: `POST /exp-board/comment/remove` deletes one
// stored comment and nothing else. Only a human comment may go — an agent's
// message is the conversation record and answers 403 — and a deleted comment
// leaves no tombstone, so `board_view`'s count and `board_inbox` both stop
// reporting it. Every failed write leaves the state file byte-for-byte alone.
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

const REMOVE = '/exp-board/comment/remove';

/** POST one JSON body and resolve once the handler has answered. */
async function post(box, body, options = {}) {
  const request = makeWriteRequest(REMOVE, body, options);
  const { response, done } = requestRoute(box, REMOVE, request);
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

/** One stored comment in the canonical shape. */
function comment(id, body, overrides = {}) {
  return {
    id,
    at: '2026-12-02T11:00:00.000Z',
    author: 'you',
    kind: 'human',
    body,
    mentions: [],
    agent_read_at: null,
    ...overrides,
  };
}

/** Find a node in a parsed board. */
function nodeOf(board, id) {
  for (const track of board.tracks) {
    const found = track.nodes.find(candidate => candidate.id === id);
    if (found !== undefined) return found;
  }
  throw new Error(`node ${id} not found`);
}

/** A board whose t1-2 carries one unread human comment, a plain one, an agent reply and one read comment. */
function commentBoard() {
  const board = sampleBoard();
  nodeOf(board, 't1-2').comments = [
    comment('c1', '@agent check the loss curve'),
    comment('c2', 'plain note'),
    comment('c3', 'agent reply', { author: 'agent', kind: 'agent' }),
    comment('c4', '@agent already seen', { agent_read_at: '2026-12-02T12:00:00.000Z' }),
    comment('c5', '@agent another request'),
  ];
  board.comment_seq = 5;
  return board;
}

/** Sandbox plus a seeded board. */
function setup(t, board) {
  const box = createSandbox(t);
  seedBoard(box.stateFile, board);
  return box;
}

/* -------------------------------------------------------------------------- */
/* happy path                                                                 */
/* -------------------------------------------------------------------------- */

test('a human comment is deleted, updated_at and one updated event are written', async t => {
  const box = setup(t, commentBoard());
  const before = readBoard(box.stateFile);

  const response = await post(box, { node: 't1-2', id: 'c1' });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.deepEqual(payloadOf(response), { ok: true, node: 't1-2', removed: 'c1', count: 4 });

  const board = readBoard(box.stateFile);
  const node = nodeOf(board, 't1-2');
  assert.deepEqual(node.comments.map(entry => entry.id), ['c2', 'c3', 'c4', 'c5']);
  assert.notEqual(node.updated_at, before.tracks[0].nodes[1].updated_at);
  assert.ok(Number.isFinite(Date.parse(node.updated_at)));

  // No tombstone anywhere: the id is not referenced by the stored file.
  assert.doesNotMatch(JSON.stringify(board), /"c1"/u);

  // One history event, the fixed summary, and it carries the new timestamp.
  const event = board.events.at(-1);
  assert.deepEqual(event, {
    at: node.updated_at,
    node: 't1-2',
    track: 'track1',
    from: '',
    to: '',
    summary: 'Removed comment c1',
    kind: 'updated',
  });
  assert.equal(board.events_total, before.events.length + 1);

  // The number is not reused and the sequence is untouched.
  assert.equal(board.comment_seq, 5);
});

test('board_view reports one fewer comment and board_inbox stops listing it', async t => {
  const box = setup(t, commentBoard());

  assert.match((await box.call('board_view', { full: true })).content, /^  comments: 5 \(2 unread\)$/m);
  assert.match((await box.call('board_inbox', {})).content, /^Inbox — 2 unread comments mention an agent$/m);
  assert.match((await box.call('board_inbox', {})).content, /check the loss curve/u);

  const response = await post(box, { node: 't1-2', id: 'c1' });
  assert.equal(response.statusCode, 200);

  assert.match((await box.call('board_view', { full: true })).content, /^  comments: 4 \(1 unread\)$/m);
  const inbox = await box.call('board_inbox', {});
  assert.match(inbox.content, /^Inbox — 1 unread comment mentions an agent$/m);
  assert.doesNotMatch(inbox.content, /check the loss curve/u);
  assert.match(inbox.content, /another request/u);
});

test('removing a node\'s last comment drops the comments field entirely', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-2').comments = [comment('c1', 'the only note')];
  board.comment_seq = 1;
  const box = setup(t, board);

  const response = await post(box, { node: 't1-2', id: 'c1' });
  assert.equal(response.statusCode, 200);
  assert.equal(payloadOf(response).count, 0);
  assert.equal(Object.hasOwn(nodeOf(readBoard(box.stateFile), 't1-2'), 'comments'), false);
});

test('the redundant track locator must name the node\'s own track', async t => {
  const box = setup(t, commentBoard());

  const refused = await post(box, { node: 't1-2', id: 'c2', track: 'track2' });
  assert.equal(refused.statusCode, 400);
  assert.equal(errorOf(refused).code, 'invalid');
  assert.equal(errorOf(refused).message, 'Node t1-2 is in track track1, not "track2".');
  assert.deepEqual(nodeOf(readBoard(box.stateFile), 't1-2').comments.map(entry => entry.id), ['c1', 'c2', 'c3', 'c4', 'c5']);

  const accepted = await post(box, { node: 't1-2', id: 'c2', track: 'track1' });
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(nodeOf(readBoard(box.stateFile), 't1-2').comments.map(entry => entry.id), ['c1', 'c3', 'c4', 'c5']);

  const unknownTrack = await post(box, { node: 't1-2', id: 'c3', track: 'nope' });
  assert.equal(unknownTrack.statusCode, 404);
  assert.equal(errorOf(unknownTrack).code, 'not_found');
});

/* -------------------------------------------------------------------------- */
/* refusals                                                                   */
/* -------------------------------------------------------------------------- */

test('an agent comment is refused with 403 and nothing is written', async t => {
  const box = setup(t, commentBoard());
  const before = readBytes(box.stateFile);

  const response = await post(box, { node: 't1-2', id: 'c3' });

  assert.equal(response.statusCode, 403);
  const error = errorOf(response);
  assert.equal(error.code, 'forbidden');
  assert.equal(
    error.message,
    'Comment c3 was written by an agent; agent comments cannot be deleted from the interface.',
  );
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('an unknown comment id answers 404 and nothing is written', async t => {
  const box = setup(t, commentBoard());
  const before = readBytes(box.stateFile);

  const response = await post(box, { node: 't1-2', id: 'c99' });
  assert.equal(response.statusCode, 404);
  assert.equal(errorOf(response).code, 'not_found');
  assert.equal(errorOf(response).message, 'Node t1-2 has no comment "c99".');
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('an unknown node answers 404 and nothing is written', async t => {
  const box = setup(t, commentBoard());
  const before = readBytes(box.stateFile);

  const response = await post(box, { node: 't9-9', id: 'c1' });
  assert.equal(response.statusCode, 404);
  assert.equal(errorOf(response).code, 'not_found');
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('an id outside the comment pattern answers 400 and nothing is written', async t => {
  const box = setup(t, commentBoard());
  const before = readBytes(box.stateFile);

  for (const id of ['c0', 'c01', '1c', 'c', 'C1', 'c1x']) {
    const response = await post(box, { node: 't1-2', id });
    assert.equal(response.statusCode, 400, `id ${id} is refused`);
    assert.equal(errorOf(response).code, 'invalid');
    assert.equal(errorOf(response).message, 'comment_remove "id" must be a comment id like "c12".');
  }

  const missing = await post(box, { node: 't1-2' });
  assert.equal(missing.statusCode, 400);
  assert.equal(errorOf(missing).code, 'invalid');

  assert.deepEqual(readBytes(box.stateFile), before);
});

test('the shared write-route contract holds: POST only, JSON only', async t => {
  const box = setup(t, commentBoard());
  const before = readBytes(box.stateFile);

  const wrongMethod = await post(box, { node: 't1-2', id: 'c1' }, { method: 'PUT' });
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'POST');
  assert.equal(wrongMethod.body, undefined);

  const wrongType = await post(box, { node: 't1-2', id: 'c1' }, { headers: { 'content-type': 'text/plain' } });
  assert.equal(wrongType.statusCode, 415);
  assert.equal(errorOf(wrongType).code, 'unsupported_media');

  assert.deepEqual(readBytes(box.stateFile), before);
});
