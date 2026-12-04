// Write-route tests: the three POST endpoints share the tool validators, answer
// the documented JSON error table, and never overwrite a concurrent write.
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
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

const NODE = '/exp-board/node';
const DETAIL = '/exp-board/detail';
const COMMENT = '/exp-board/comment';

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

/* -------------------------------------------------------------------------- */
/* happy paths                                                                */
/* -------------------------------------------------------------------------- */

test('POST /exp-board/node creates a node with board_add_node rules', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  const response = await post(box, NODE, {
    track: 'track1',
    title: 'Evaluate  Baseline',
    status: 'active',
    summary: 'val 0.44',
    next: 'read the curve',
    detail: 'alpha\r\nbeta',
    group: 'Phase 2',
    after: 't1-1',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');

  const payload = payloadOf(response);
  assert.equal(payload.ok, true);
  assert.equal(payload.track, 'track1');
  assert.equal(payload.node.id, 't1-3');
  assert.equal(payload.node.title, 'Evaluate Baseline');
  assert.equal(payload.node.status, 'active');
  assert.equal(payload.node.summary, 'val 0.44');
  assert.equal(payload.node.next, 'read the curve');
  assert.equal(payload.node.detail, 'alpha\nbeta');
  assert.equal(payload.node.group, 'Phase 2');
  assert.ok(Number.isFinite(Date.parse(payload.node.created_at)));

  const board = readBoard(box.stateFile);
  assert.deepEqual(board.tracks[0].nodes.map(node => node.id), ['t1-1', 't1-3', 't1-2']);
  assert.equal(board.tracks[0].nodes[1].title, 'Evaluate Baseline');
  assert.equal(board.tracks[0].nodes[1].status, 'active');
});

test('POST /exp-board/node accepts application/json; charset=utf-8', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  const response = await post(
    box,
    NODE,
    { track: 'track2', title: 'Charset' },
    { headers: { 'content-type': 'application/json; charset=UTF-8' } },
  );

  assert.equal(response.statusCode, 200);
  assert.equal(readBoard(box.stateFile).tracks[1].nodes.at(-1).title, 'Charset');
});

test('POST /exp-board/detail replaces and clears one node detail and appends an edited event', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBoard(box.stateFile).tracks[0].nodes[1].updated_at;

  let response = await post(box, DETAIL, { node: 't1-2', detail: 'gamma\r\ndelta  ' });
  assert.equal(response.statusCode, 200);
  let payload = payloadOf(response);
  assert.equal(payload.ok, true);
  assert.equal(payload.node.id, 't1-2');
  assert.equal(payload.node.detail, 'gamma\ndelta');
  assert.notEqual(payload.node.updated_at, before);
  assert.equal(readBoard(box.stateFile).tracks[0].nodes[1].detail, 'gamma\ndelta');
  let events = readBoard(box.stateFile).events;
  assert.equal(events.length, 2);
  assert.equal(events.at(-1).kind, 'edited');
  assert.deepEqual(events.at(-1).fields, ['detail']);
  assert.equal(events.at(-1).summary, 'Edited: detail');

  // Saving the same value again is a no-op: it moves `updated_at`, not the log.
  response = await post(box, DETAIL, { node: 't1-2', detail: 'gamma\ndelta' });
  assert.equal(response.statusCode, 200);
  assert.equal(readBoard(box.stateFile).events.length, 2);

  response = await post(box, DETAIL, { node: 't1-2', detail: '' });
  assert.equal(response.statusCode, 200);
  payload = payloadOf(response);
  assert.equal('detail' in payload.node, false);
  assert.equal('detail' in readBoard(box.stateFile).tracks[0].nodes[1], false);
  events = readBoard(box.stateFile).events;
  assert.equal(events.length, 3);
  assert.deepEqual(events.at(-1).fields, ['detail']);
});

test('POST /exp-board/comment writes a human comment through the shared validator', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  let response = await post(box, COMMENT, { node: 't1-2', body: '@Agent check this\r\nplease', author: '  Ada  ' });
  assert.equal(response.statusCode, 200);
  let payload = payloadOf(response);
  assert.equal(payload.ok, true);
  assert.equal(payload.comment.id, 'c1');
  assert.equal(payload.comment.author, 'Ada');
  assert.equal(payload.comment.kind, 'human');
  assert.equal(payload.comment.body, '@Agent check this\nplease');
  assert.deepEqual(payload.comment.mentions, ['agent']);
  assert.equal(payload.comment.agent_read_at, null);
  assert.ok(Number.isFinite(Date.parse(payload.comment.at)));

  let board = readBoard(box.stateFile);
  assert.equal(board.comment_seq, 1);
  assert.equal(board.tracks[0].nodes[1].comments[0].id, 'c1');
  assert.equal(board.tracks[0].nodes[1].comments[0].kind, 'human');

  response = await post(box, COMMENT, { node: 't1-1', body: 'plain note' });
  assert.equal(response.statusCode, 200);
  payload = payloadOf(response);
  assert.equal(payload.comment.id, 'c2');
  assert.equal(payload.comment.author, 'you');
  assert.deepEqual(payload.comment.mentions, []);

  board = readBoard(box.stateFile);
  assert.equal(board.comment_seq, 2);
  assert.equal(board.tracks[0].nodes[0].comments[0].id, 'c2');

  // The tools read the browser-written comments, including the unread mention.
  const listed = await box.call('board_comments', { node: 't1-2' });
  assert.match(listed.content, /Comments on t1-2 — 1 total/u);
  assert.match(listed.content, /c1 · .* · Ada · @agent/u);
  const inbox = await box.call('board_inbox', {});
  assert.match(inbox.content, /Inbox — 1 unread comment mentions an agent/u);
  assert.match(inbox.content, /c1 · .* · Ada · track1\/t1-2 Train Baseline/u);
});

/* -------------------------------------------------------------------------- */
/* error table                                                                */
/* -------------------------------------------------------------------------- */

test('validation failures answer 400 invalid with the validator message', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBytes(box.stateFile);

  const cases = [
    [NODE, { track: 'track1' }, /board_add_node requires a "title" string\./u],
    [NODE, { track: 'track1', title: 'X', status: 'running' }, /Unknown status "running"\./u],
    [DETAIL, { node: 't1-2', detail: 'x'.repeat(4001) }, /board_update "detail" is 4001 characters/u],
    [DETAIL, { node: 't1-2' }, /board_update "detail" must be a string\./u],
    [COMMENT, { node: 't1-2', body: '' }, /board_comment "body" must not be empty\./u],
    [COMMENT, { node: 't1-2', body: '   ' }, /board_comment "body" must not be empty\./u],
    [COMMENT, { node: 't1-2', body: 'x'.repeat(2001) }, /board_comment "body" is 2001 characters; a comment is at most 2000 characters\./u],
    [COMMENT, { node: 't1-2', body: 'x', author: 'a'.repeat(41) }, /board_comment "author" is 41 characters; an author name is at most 40 characters\./u],
    [COMMENT, { body: 'x' }, /board_comment requires a "node" string\./u],
  ];
  for (const [path, body, expected] of cases) {
    const response = await post(box, path, body);
    assert.equal(response.statusCode, 400, `${path} ${JSON.stringify(body)}`);
    assert.equal(errorOf(response).code, 'invalid');
    assert.match(errorOf(response).message, expected);
  }
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('unparseable JSON answers 400 invalid and writes nothing', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBytes(box.stateFile);

  const response = await post(box, NODE, '{not json', { headers: { 'content-type': 'application/json' } });

  assert.equal(response.statusCode, 400);
  assert.deepEqual(errorOf(response), { code: 'invalid', message: 'body must be valid JSON' });
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('an unknown track or node answers 404 not_found and writes nothing', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBytes(box.stateFile);

  let response = await post(box, NODE, { track: 'track99', title: 'Nobody' });
  assert.equal(response.statusCode, 404);
  assert.equal(errorOf(response).code, 'not_found');
  assert.match(errorOf(response).message, /^Unknown track "track99"\./u);

  response = await post(box, NODE, { track: 'track1', title: 'Nobody', after: 't1-99' });
  assert.equal(response.statusCode, 404);
  assert.equal(errorOf(response).code, 'not_found');
  assert.match(errorOf(response).message, /^Unknown "after" node "t1-99"/u);

  response = await post(box, DETAIL, { node: 't9-9', detail: 'x' });
  assert.equal(response.statusCode, 404);
  assert.equal(errorOf(response).code, 'not_found');
  assert.match(errorOf(response).message, /^Unknown node "t9-9"\./u);

  response = await post(box, COMMENT, { node: 't9-9', body: 'hi' });
  assert.equal(response.statusCode, 404);
  assert.equal(errorOf(response).code, 'not_found');
  assert.match(errorOf(response).message, /^Unknown node "t9-9"\./u);

  assert.deepEqual(readBytes(box.stateFile), before);
});

test('an ambiguous track name answers 404 not_found and writes nothing', async t => {
  // board_add_track cannot create this; a hand-edited file can.
  const board = sampleBoard();
  board.tracks[1].name = 'track 1: dataset a';
  const box = createSandbox(t);
  seedBoard(box.stateFile, board);
  const before = readBytes(box.stateFile);

  const response = await post(box, NODE, { track: 'Track 1: Dataset A', title: 'Ambiguous' });

  assert.equal(response.statusCode, 404);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(errorOf(response).code, 'not_found');
  assert.equal(
    errorOf(response).message,
    'Track name "Track 1: Dataset A" matches 2 tracks (track1, track2); use the track id instead.',
  );
  assert.deepEqual(readBytes(box.stateFile), before);

  // The id still works on the same route, so the caller has an answer.
  const byId = await post(box, NODE, { track: 'track1', title: 'By id' });
  assert.equal(byId.statusCode, 200);
});

test('non-POST methods answer 405 with allow: POST and no body', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  for (const path of [NODE, DETAIL, COMMENT]) {
    const request = makeWriteRequest(path, {}, { method: 'GET' });
    const { response, done } = requestRoute(box, path, request);
    await done;
    assert.equal(response.statusCode, 405, path);
    assert.equal(response.headers.allow, 'POST');
    assert.equal(response.body, undefined);
    assert.equal(response.ended, true);
  }
  assert.equal(statSync(box.stateFile).isFile(), true);
});

test('a body over 65536 bytes answers 413 too_large and destroys the request', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBytes(box.stateFile);
  const request = makeWriteRequest(NODE, null, { chunks: [Buffer.alloc(65537, 0x20)] });
  const { response, done } = requestRoute(box, NODE, request);
  await done;

  assert.equal(response.statusCode, 413);
  assert.equal(errorOf(response).code, 'too_large');
  assert.equal(request.destroyed, true);
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('a non-JSON content-type answers 415 unsupported_media', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  const text = await post(box, NODE, { track: 'track1', title: 'X' }, { headers: { 'content-type': 'text/plain' } });
  assert.equal(text.statusCode, 415);
  assert.equal(errorOf(text).code, 'unsupported_media');

  const missing = await post(box, NODE, { track: 'track1', title: 'X' }, { headers: { 'content-type': '' } });
  assert.equal(missing.statusCode, 415);
  assert.equal(errorOf(missing).code, 'unsupported_media');
});

test('sec-fetch-site: cross-site answers 403 forbidden without reading the body', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBytes(box.stateFile);

  const response = await post(
    box,
    NODE,
    { track: 'track1', title: 'Cross Site' },
    { headers: { 'sec-fetch-site': 'cross-site' } },
  );

  assert.equal(response.statusCode, 403);
  assert.deepEqual(errorOf(response), { code: 'forbidden', message: 'cross-site requests are not allowed' });
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('a connection-policy rejection answers its status and writes nothing', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const before = readBytes(box.stateFile);

  box.setRejection(401);
  let response = await post(box, NODE, { track: 'track1', title: 'Rejected' });
  assert.equal(response.statusCode, 401);
  assert.equal(response.body, undefined);
  assert.equal(response.ended, true);
  assert.deepEqual(readBytes(box.stateFile), before);

  box.setRejection(true);
  response = await post(box, DETAIL, { node: 't1-2', detail: 'rejected' });
  assert.equal(response.statusCode, 403);
  assert.equal(response.body, undefined);
  assert.deepEqual(readBytes(box.stateFile), before);
});

/* -------------------------------------------------------------------------- */
/* race: body wait must end before the synchronous read/write block           */
/* -------------------------------------------------------------------------- */

test('two pending route writes and a tool call in between all persist', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  const requestA = makeWriteRequest(NODE, null, { manual: true });
  const requestB = makeWriteRequest(COMMENT, null, { manual: true });
  const writeA = requestRoute(box, NODE, requestA);
  const writeB = requestRoute(box, COMMENT, requestB);

  // The tool runs while both routes are still waiting for their bodies.
  await box.call('board_add_track', { name: 'Tool Track', goal: 'between' });

  requestA.sendBody(JSON.stringify({ track: 'track1', title: 'Route A' }));
  requestA.finishBody();
  requestB.sendBody(JSON.stringify({ node: 't1-2', body: 'route B note' }));
  requestB.finishBody();

  await Promise.all([writeA.done, writeB.done]);
  assert.equal(writeA.response.statusCode, 200);
  assert.equal(writeB.response.statusCode, 200);

  const board = readBoard(box.stateFile);
  const names = board.tracks.map(track => track.name);
  assert.ok(names.includes('Tool Track'), 'the tool write was lost');
  const titles = board.tracks.flatMap(track => track.nodes.map(node => node.title));
  assert.equal(titles.filter(title => title === 'Route A').length, 1, 'the node route write was lost or duplicated');
  const comments = board.tracks[0].nodes[1].comments ?? [];
  assert.equal(
    comments.filter(comment => comment.body === 'route B note').length,
    1,
    'the comment route write was lost or duplicated',
  );
});
