// Storage-safety and HTTP-route tests. They use a real board file under
// `.scratch/` and assert the invariants the plugin promises: atomic replace,
// 0644 files, corrupt files never overwritten, and the route's cache contract.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  makeRequest,
  readBoard,
  readBytes,
  requestState,
  repoRoot,
  sampleBoard,
  seedBoard,
  createSandbox,
} from './support/harness.js';

/** Every directory entry of the board's directory. */
function entriesOf(file) {
  return readdirSync(dirname(file)).sort();
}

/* -------------------------------------------------------------------------- */
/* board file                                                                 */
/* -------------------------------------------------------------------------- */

test('first write creates the directory tree, the file and 0644 permissions', async t => {
  const box = createSandbox(t, { nested: true });
  assert.throws(() => statSync(box.stateFile), /ENOENT/);

  // A restrictive umask proves the implementation chmods instead of inheriting
  // whatever mode writeFileSync would have produced.
  const previousUmask = process.umask(0o077);
  try {
    await box.call('board_add_track', { name: 'First', goal: 'goal' });
  } finally {
    process.umask(previousUmask);
  }

  assert.ok(statSync(box.stateFile).isFile());
  assert.equal(statSync(box.stateFile).mode & 0o777, 0o644);
  assert.equal(statSync(dirname(box.stateFile)).isDirectory(), true);
  assert.equal(statSync(join(box.dir, 'nested')).isDirectory(), true);
  assert.deepEqual(entriesOf(box.stateFile), ['state.json']);

  const board = readBoard(box.stateFile);
  assert.equal(board.version, 1);
  assert.equal(board.tracks.length, 1);
  assert.ok(Number.isFinite(Date.parse(board.updated_at)));
});

test('the written file is canonical 2-space JSON with a trailing newline', async t => {
  const box = createSandbox(t);
  await box.call('board_add_track', { name: 'First' });
  const raw = readFileSync(box.stateFile, 'utf8');
  assert.equal(raw, `${JSON.stringify(JSON.parse(raw), null, 2)}\n`);
  assert.match(raw, /^\{\n  "version": 1,/);
  assert.ok(raw.endsWith('}\n'));
});

test('a successful write replaces the file atomically and leaves no temp file', async t => {
  const box = createSandbox(t);
  const board = sampleBoard();
  board.updated_at = '2020-01-01T00:00:00.000Z';
  seedBoard(box.stateFile, board);
  const beforeInode = statSync(box.stateFile).ino;

  await box.call('board_edit', { target: 'board', title: 'Second' });

  const after = readBoard(box.stateFile);
  assert.equal(after.title, 'Second');
  assert.notEqual(statSync(box.stateFile).ino, beforeInode);
  assert.ok(Date.parse(after.updated_at) > Date.parse(board.updated_at));
  assert.deepEqual(entriesOf(box.stateFile), ['state.json']);
});

test('a crash between writing the temp file and renaming it does not corrupt the board', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const beforeBytes = readBytes(box.stateFile);

  const preload = join(repoRoot, 'tests', 'host', 'fixtures', 'exit-before-rename.cjs');
  const child = join(repoRoot, 'tests', 'host', 'fixtures', 'crash-before-rename.mjs');
  const result = spawnSync(
    process.execPath,
    ['--require', preload, child, box.stateFile],
    { cwd: repoRoot, env: { ...process.env, EXP_BOARD_FILE: box.stateFile }, encoding: 'utf8' },
  );

  assert.equal(result.status, 9, `child did not crash in rename: ${result.stderr}`);

  // The live file still holds the previous board, byte for byte.
  assert.deepEqual(readBytes(box.stateFile), beforeBytes);
  assert.equal(readBoard(box.stateFile).tracks.length, 2);

  // The complete new board was written to the sibling temp file before the crash.
  const temps = entriesOf(box.stateFile).filter(name => name.startsWith('state.json.tmp-'));
  assert.equal(temps.length, 1);
  const tempBoard = readBoard(join(dirname(box.stateFile), temps[0]));
  assert.ok(tempBoard.tracks.some(track => track.name === 'Crash Track'));

  // Readers only look at state.json, so the orphaned temp file is invisible.
  const view = await box.call('board_view', {});
  assert.doesNotMatch(view.content, /Crash Track/);
  assert.match(view.content, /# Track 1: Dataset A/);
});

test('a leftover temp file from an earlier crash is ignored by tools and the route', async t => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  writeFileSync(join(dirname(box.stateFile), 'state.json.tmp-1-deadbeef'), '{"tracks": [');

  assert.match((await box.call('board_view', {})).content, /# Track 1: Dataset A/);
  const response = requestState(box, makeRequest());
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).error, undefined);
  assert.equal(JSON.parse(response.body).board.tracks.length, 2);
});

test('an invalid JSON file is never overwritten by a write', async t => {
  const box = createSandbox(t);
  writeFileSync(box.stateFile, '{"tracks": [', 'utf8');
  const before = readBytes(box.stateFile);

  await assert.rejects(box.call('board_add_track', { name: 'X' }), /board file is not valid JSON \(.+state\.json\):/);
  assert.deepEqual(readBytes(box.stateFile), before);

  await assert.rejects(box.call('board_update', { node: 't1-1', status: 'done' }), /board file is not valid JSON/);
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('a non-object JSON file is reported and never overwritten', async t => {
  const box = createSandbox(t);
  writeFileSync(box.stateFile, '[]', 'utf8');
  const before = readBytes(box.stateFile);
  await assert.rejects(box.call('board_add_track', { name: 'X' }), /board file is not a JSON object/);
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('history is capped at the newest 200 events on write', async t => {
  const box = createSandbox(t);
  const board = sampleBoard();
  board.events = Array.from({ length: 250 }, (_, index) => ({
    at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    node: `evt-${index}`,
    track: 'track1',
    from: 'todo',
    to: 'done',
    summary: `event ${index}`,
  }));
  seedBoard(box.stateFile, board);

  await box.call('board_add_track', { name: 'Push' });

  const events = readBoard(box.stateFile).events;
  assert.equal(events.length, 200);
  assert.equal(events[0].node, 'evt-50');
  assert.equal(events.at(-1).node, 'evt-249');
});

/* -------------------------------------------------------------------------- */
/* HTTP route                                                                 */
/* -------------------------------------------------------------------------- */

test('the state route is registered as an exact GET endpoint', (t) => {
  const box = createSandbox(t);
  const route = box.routes.find(candidate => candidate.path === '/exp-board/state');
  assert.ok(route, 'the state route was not registered');
  assert.equal(route.kind, 'exact');
  assert.equal(typeof route.handler, 'function');
});

test('GET returns the board payload with the no-store cache contract', (t) => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const response = requestState(box, makeRequest('GET'));

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');

  const payload = JSON.parse(response.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.file, box.stateFile);
  assert.equal(payload.board.title, 'Research Tracks');
  assert.equal(payload.board.tracks.length, 2);
  assert.equal(payload.board.events.length, 1);
  assert.deepEqual(payload.counts, { done: 1, active: 1, blocked: 0, todo: 1 });
  assert.equal(typeof payload.ageMs, 'number');
  assert.ok(payload.ageMs >= 0);
  assert.equal(payload.error, undefined);
});

test('the route serves at most the newest 20 events', (t) => {
  const box = createSandbox(t);
  const board = sampleBoard();
  board.events = Array.from({ length: 25 }, (_, index) => ({
    at: '2026-12-01T00:00:00.000Z',
    node: `evt-${index}`,
    track: 'track1',
    from: 'todo',
    to: 'done',
    summary: '',
  }));
  seedBoard(box.stateFile, board);
  const payload = JSON.parse(requestState(box, makeRequest()).body);
  assert.equal(payload.board.events.length, 20);
  assert.equal(payload.board.events[0].node, 'evt-5');
  assert.equal(payload.board.events.at(-1).node, 'evt-24');
});

test('non-GET methods answer 405 with allow: GET and no JSON body', (t) => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  const response = requestState(box, makeRequest('POST'));
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.allow, 'GET');
  assert.equal(response.body, undefined);
  assert.equal(response.ended, true);
});

test('a policy rejection short-circuits before any JSON is sent', (t) => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  box.setRejection(401);
  let response = requestState(box, makeRequest());
  assert.equal(response.statusCode, 401);
  assert.equal(response.body, undefined);
  assert.equal(response.ended, true);

  box.setRejection(true);
  response = requestState(box, makeRequest());
  assert.equal(response.statusCode, 403);
  assert.equal(response.body, undefined);
  assert.equal(response.ended, true);

  box.setRejection(null);
  response = requestState(box, makeRequest());
  assert.equal(response.statusCode, 200);
});

test('a throwing or missing connection policy does not block the route', (t) => {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());

  box.ctx.connection.requestRejection = () => {
    throw new Error('policy exploded');
  };
  assert.equal(requestState(box, makeRequest()).statusCode, 200);

  box.ctx.connection = undefined;
  assert.equal(requestState(box, makeRequest()).statusCode, 200);
});

test('a corrupt board file answers 200 with ok, an empty board and an error', (t) => {
  const box = createSandbox(t);
  writeFileSync(box.stateFile, '{oops', 'utf8');
  const response = requestState(box, makeRequest());

  assert.equal(response.statusCode, 200);
  const payload = JSON.parse(response.body);
  assert.equal(payload.ok, true);
  assert.match(payload.error, /board file is not valid JSON/);
  assert.deepEqual(payload.board.tracks, []);
  assert.deepEqual(payload.counts, { done: 0, active: 0, blocked: 0, todo: 0 });
  assert.equal(payload.file, box.stateFile);
});

test('a missing board file answers 200 with the empty-board default', (t) => {
  const box = createSandbox(t);
  const payload = JSON.parse(requestState(box, makeRequest()).body);
  assert.equal(payload.ok, true);
  assert.equal(payload.error, undefined);
  assert.equal(payload.board.title, 'Research Tracks');
  assert.deepEqual(payload.board.tracks, []);
  assert.equal(payload.ageMs, null);
});