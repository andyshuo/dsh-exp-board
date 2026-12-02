// Browser image routes: POST /exp-board/image stores a base64 data URL through
// the same validation as board_attach_image, and POST /exp-board/image/remove
// drops one reference. Every file this suite writes stays under the injected
// sandbox (state.json's directory), never ~/.dsh/experiment-board.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  createSandbox,
  makeWriteRequest,
  readBoard,
  requestRoute,
  sampleBoard,
  seedBoard,
} from './support/harness.js';

const IMAGE = '/exp-board/image';
const REMOVE = '/exp-board/image/remove';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const PNG_ID = createHash('sha256').update(PNG).digest('hex').slice(0, 16);

function dataUrl(bytes = PNG, mime = 'image/png') {
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

function idOf(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

/** POST one JSON body and resolve once the route has answered. */
async function post(box, path, body, options = {}) {
  const request = makeWriteRequest(path, body, options);
  const { response, done } = requestRoute(box, path, request);
  await done;
  return { response, request };
}

function payloadOf(response) {
  return JSON.parse(response.body);
}

function errorOf(response) {
  return payloadOf(response).error;
}

/** Asset file names in the injected directory, or `[]` before it exists. */
function assetFiles(dir) {
  const folder = join(dir, 'assets');
  return existsSync(folder) ? readdirSync(folder) : [];
}

function nodeOf(board, id) {
  for (const track of board.tracks) {
    const node = track.nodes.find(candidate => candidate.id === id);
    if (node !== undefined) return node;
  }
  return undefined;
}

/** Seed the standard sample board with a node ready for an upload. */
function seed(t) {
  const box = createSandbox(t);
  seedBoard(box.stateFile, sampleBoard());
  return box;
}

test('POST /exp-board/image stores a 1x1 PNG in the injected assets directory', async t => {
  const box = seed(t);

  const { response } = await post(box, IMAGE, { node: 't1-2', data: dataUrl(), label: 'train loss' });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  const payload = payloadOf(response);
  assert.equal(payload.ok, true);
  assert.equal(payload.node, 't1-2');
  assert.equal(payload.count, 1);
  assert.equal(payload.image.id, PNG_ID);
  assert.equal(payload.image.label, 'train loss');
  assert.ok(Number.isFinite(Date.parse(payload.image.added_at)));

  const asset = join(box.dir, 'assets', `${PNG_ID}.png`);
  assert.ok(statSync(asset).isFile(), 'the bytes are written next to the injected board file');
  assert.equal(statSync(asset).mode & 0o777, 0o644);
  assert.deepEqual(readFileSync(asset), PNG);

  const node = nodeOf(readBoard(box.stateFile), 't1-2');
  assert.deepEqual(node.images.map(image => image.id), [PNG_ID]);
  assert.equal(node.images[0].label, 'train loss');

  // Idempotent bytes reuse the id, the file and the single reference.
  const again = await post(box, IMAGE, { node: 't1-2', data: dataUrl(), label: 'other label' });
  assert.equal(again.response.statusCode, 200);
  const repeated = payloadOf(again.response);
  assert.equal(repeated.image.id, PNG_ID);
  assert.equal(repeated.image.label, 'train loss');
  assert.equal(repeated.count, 1);
  assert.deepEqual(readdirSync(join(box.dir, 'assets')), [`${PNG_ID}.png`]);
});

test('the same bytes on another node share one asset file and get a second reference', async t => {
  const box = seed(t);
  await post(box, IMAGE, { node: 't1-1', data: dataUrl(), label: 'first' });

  const { response } = await post(box, IMAGE, { node: 't1-2', data: dataUrl(), label: 'second' });

  assert.equal(response.statusCode, 200);
  assert.equal(payloadOf(response).image.id, PNG_ID);
  assert.deepEqual(readdirSync(join(box.dir, 'assets')), [`${PNG_ID}.png`]);
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').images.length, 1);
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-2').images.length, 1);
});

test('label, data URL and SVG failures answer 400 and write nothing', async t => {
  const box = seed(t);
  const before = readFileSync(box.stateFile);

  const blank = await post(box, IMAGE, { node: 't1-2', data: dataUrl(), label: '   ' });
  assert.equal(blank.response.statusCode, 400);
  assert.equal(errorOf(blank.response).code, 'invalid');
  assert.match(errorOf(blank.response).message, /non-empty "label"/u);

  const missing = await post(box, IMAGE, { node: 't1-2', data: 'not a data url', label: 'x' });
  assert.equal(missing.response.statusCode, 400);
  assert.match(errorOf(missing.response).message, /data:image\/<type>;base64/u);

  const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
  const svg = await post(box, IMAGE, {
    node: 't1-2',
    data: dataUrl(svgBytes, 'image/svg+xml'),
    label: 'plot',
  });
  assert.equal(svg.response.statusCode, 400);
  assert.match(errorOf(svg.response).message, /SVG/u);

  assert.deepEqual(readFileSync(box.stateFile), before);
  assert.equal(assetFiles(box.dir).length, 0);
});

test('an image over 4 MiB answers 413 and names the image limit', async t => {
  const box = seed(t);
  const before = readFileSync(box.stateFile);
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 1, 0x89);

  const { response } = await post(box, IMAGE, { node: 't1-2', data: dataUrl(bytes), label: 'huge' });

  assert.equal(response.statusCode, 413);
  assert.equal(errorOf(response).code, 'too_large');
  assert.match(errorOf(response).message, /4194304 bytes \(4 MiB\)/u);
  assert.deepEqual(readFileSync(box.stateFile), before);
  assert.equal(assetFiles(box.dir).length, 0);
});

test('a ninth image on one node answers 400 with the limit named', async t => {
  const box = createSandbox(t);
  const board = sampleBoard();
  const node = nodeOf(board, 't1-1');
  node.images = Array.from({ length: 8 }, (_, index) => ({
    id: `${String(index).repeat(2)}${'0'.repeat(14)}`.slice(0, 16),
    label: `image ${index}`,
    added_at: '2026-12-01T00:00:00.000Z',
  }));
  seedBoard(box.stateFile, board);

  const { response } = await post(box, IMAGE, { node: 't1-1', data: dataUrl(), label: 'ninth' });

  assert.equal(response.statusCode, 400);
  assert.match(errorOf(response).message, /at most 8 images per node/u);
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').images.length, 8);
});

test('track must match the node and an unknown node answers 404', async t => {
  const box = seed(t);

  const mismatch = await post(box, IMAGE, {
    node: 't1-2',
    track: 'track2',
    data: dataUrl(),
    label: 'wrong track',
  });
  assert.equal(mismatch.response.statusCode, 400);
  assert.match(errorOf(mismatch.response).message, /Node t1-2 is in track track1, not "track2"/u);

  const matching = await post(box, IMAGE, {
    node: 't1-2',
    track: 'track1',
    data: dataUrl(),
    label: 'right track',
  });
  assert.equal(matching.response.statusCode, 200);

  const unknown = await post(box, IMAGE, { node: 't9-9', data: dataUrl(), label: 'missing' });
  assert.equal(unknown.response.statusCode, 404);
  assert.equal(errorOf(unknown.response).code, 'not_found');
});

test('cross-site answers 403 and a non-JSON body answers 415', async t => {
  const box = seed(t);
  const before = readFileSync(box.stateFile);

  const crossSite = await post(
    box,
    IMAGE,
    { node: 't1-2', data: dataUrl(), label: 'x' },
    { headers: { 'sec-fetch-site': 'cross-site' } },
  );
  assert.equal(crossSite.response.statusCode, 403);
  assert.equal(errorOf(crossSite.response).code, 'forbidden');

  const text = await post(
    box,
    IMAGE,
    { node: 't1-2', data: dataUrl(), label: 'x' },
    { headers: { 'content-type': 'text/plain' } },
  );
  assert.equal(text.response.statusCode, 415);
  assert.equal(errorOf(text.response).code, 'unsupported_media');
  assert.deepEqual(readFileSync(box.stateFile), before);
});

test('a body over 8 MiB answers 413 and names the route limit', async t => {
  const box = seed(t);
  const before = readFileSync(box.stateFile);
  const request = makeWriteRequest(IMAGE, null, { chunks: [Buffer.alloc(8 * 1024 * 1024 + 1, 0x20)] });
  const { response, done } = requestRoute(box, IMAGE, request);
  await done;

  assert.equal(response.statusCode, 413);
  assert.equal(errorOf(response).code, 'too_large');
  assert.match(errorOf(response).message, /8388608 bytes \(8 \* 1024 \* 1024\)/u);
  assert.deepEqual(readFileSync(box.stateFile), before);
  assert.equal(request.destroyed, true);
});

test('POST /exp-board/image/remove drops one reference and leaves detail alone', async t => {
  const box = createSandbox(t);
  const board = sampleBoard();
  const node = nodeOf(board, 't1-2');
  node.detail = `before\n![train loss](asset:${PNG_ID})\nafter`;
  node.images = [{ id: PNG_ID, label: 'train loss', added_at: '2026-12-01T00:00:00.000Z' }];
  seedBoard(box.stateFile, board);

  const { response } = await post(box, REMOVE, { node: 't1-2', id: PNG_ID });

  assert.equal(response.statusCode, 200);
  const payload = payloadOf(response);
  assert.equal(payload.ok, true);
  assert.equal(payload.node, 't1-2');
  assert.equal(payload.count, 0);
  const stored = nodeOf(readBoard(box.stateFile), 't1-2');
  assert.equal('images' in stored, false);
  assert.equal(stored.detail, `before\n![train loss](asset:${PNG_ID})\nafter`, 'detail text is untouched');

  const second = await post(box, REMOVE, { node: 't1-2', id: PNG_ID });
  assert.equal(second.response.statusCode, 404);
  assert.equal(errorOf(second.response).code, 'not_found');

  const unknown = await post(box, REMOVE, { node: 't9-9', id: PNG_ID });
  assert.equal(unknown.response.statusCode, 404);
  assert.equal(errorOf(unknown.response).code, 'not_found');

  const malformed = await post(box, REMOVE, { node: 't1-2', id: '../../etc/passwd' });
  assert.equal(malformed.response.statusCode, 400);
});