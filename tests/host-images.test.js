/**
 * Host image tests: content-addressed assets, attach/detach tools, read-only
 * asset route and normalization of a hand-edited `images` field.
 *
 * Everything this file writes lives under `<repo>/.scratch/host-images-*`, which
 * is gitignored. The tests never call the real board file in `~/.dsh`.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, ftruncateSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, test } from 'node:test';

import { apply } from '../index.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// A real 1x1 PNG (magic bytes + IHDR/IDAT/IEND chunks).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00])]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0x24, 0x00, 0x00, 0x00]), Buffer.from('WEBP', 'latin1')]);

let dir = '';
let stateFile = '';
let sessionDir = '';
let harness;

function idOf(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

function createHarness() {
  const tools = new Map();
  const routes = new Map();
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return () => tools.delete(definition.name);
      },
    },
    webServer: {
      register({ path, handler }) {
        routes.set(path, handler);
        return () => routes.delete(path);
      },
    },
    connection: { requestRejection: () => undefined },
    // The Session working directory is where a relative image path resolves;
    // each test sets it, and it deliberately differs from process.cwd().
    workingDirectory: { get: () => sessionDir },
    effect(fn) {
      return fn();
    },
  };
  apply(ctx);
  return { ctx, tools, routes };
}

function invoke(name, args, exec) {
  const tool = harness.tools.get(name);
  assert.ok(tool, `missing tool ${name}`);
  return tool.execute(args, exec);
}

// The execution context the real host hands a tool: the agent owns the Session
// whose recorded working directory is the base for a relative path.
function sessionExec() {
  return { agent: { session: {} }, signal: new AbortController().signal };
}

function writeStateFile(board) {
  writeFileSync(stateFile, `${JSON.stringify(board, null, 2)}\n`, 'utf8');
}

function readState() {
  return JSON.parse(readFileSync(stateFile, 'utf8'));
}

function nodeOf(board, id) {
  for (const track of board.tracks) {
    const node = track.nodes.find(candidate => candidate.id === id);
    if (node) return node;
  }
  return undefined;
}

function writeSource(name, bytes) {
  const file = join(dir, name);
  writeFileSync(file, bytes);
  return file;
}

function sparseSource(name, size) {
  const file = join(dir, name);
  const fd = openSync(file, 'w');
  try {
    ftruncateSync(fd, size);
  } finally {
    closeSync(fd);
  }
  return file;
}

function response() {
  return {
    statusCode: undefined,
    headers: {},
    body: undefined,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body) {
      this.body = body;
    },
  };
}

function request(url, method = 'GET') {
  return { method, url };
}

function assetRoute(id) {
  const res = response();
  harness.routes.get('/exp-board/asset')(request(`/exp-board/asset?id=${id}`), res);
  return res;
}

async function seed(trackName = 'Track 1', nodes = 2) {
  await invoke('board_add_track', { name: trackName });
  for (let index = 1; index <= nodes; index += 1) {
    await invoke('board_add_node', { track: 'track1', title: `Node ${index}` });
  }
  return { track: 'track1', ids: Array.from({ length: nodes }, (_, index) => `t1-${index + 1}`) };
}

beforeEach(() => {
  const scratch = join(REPO, '.scratch');
  mkdirSync(scratch, { recursive: true });
  dir = mkdtempSync(join(scratch, 'host-images-'));
  stateFile = join(dir, 'state.json');
  sessionDir = dir;
  process.env.EXP_BOARD_FILE = stateFile;
  harness = createHarness();
});

test('attach stores a content-addressed PNG at 0644 and reports the count', async () => {
  await seed();
  const source = writeSource('tiny.png', PNG);
  const id = idOf(PNG);

  const result = await invoke('board_attach_image', { node: 't1-1', path: source, label: 'train loss' });

  assert.match(result.content, new RegExp(`Attached ${id} to track1/t1-1`));
  assert.match(result.content, /"train loss" \(1 image\)/);
  const asset = join(dir, 'assets', `${id}.png`);
  assert.ok(statSync(asset).isFile());
  assert.equal(statSync(asset).mode & 0o777, 0o644);
  assert.deepEqual(readFileSync(asset), PNG);

  const node = nodeOf(readState(), 't1-1');
  assert.equal(node.images.length, 1);
  assert.equal(node.images[0].id, id);
  assert.equal(node.images[0].label, 'train loss');
  assert.equal(new Date(node.images[0].added_at).toISOString(), node.images[0].added_at);

  const events = readState().events;
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'image');
  assert.equal(events[0].node, 't1-1');
});

test('a relative path resolves from the Session working directory', async () => {
  await seed();
  mkdirSync(join(dir, 'runs', 'c5'), { recursive: true });
  const source = join(dir, 'runs', 'c5', 'loss.png');
  writeFileSync(source, PNG);
  const id = idOf(PNG);

  const result = await invoke(
    'board_attach_image',
    { node: 't1-1', path: 'runs/c5/loss.png', label: 'loss' },
    sessionExec(),
  );

  assert.match(result.content, new RegExp(`Attached ${id} to track1/t1-1`));
  assert.deepEqual(readFileSync(join(dir, 'assets', `${id}.png`)), PNG);
});

test('a missing relative path error names the typed path and its base', async () => {
  await seed();

  await assert.rejects(
    invoke(
      'board_attach_image',
      { node: 't1-1', path: 'demo-c5/out/loss_warmup.png', label: 'loss' },
      sessionExec(),
    ),
    error => {
      assert.match(error.message, /cannot read "demo-c5\/out\/loss_warmup\.png" \(resolved from /);
      assert.ok(error.message.includes(`(resolved from ${sessionDir})`), error.message);
      return true;
    },
  );
});

test('an explicit cwd names the base for a relative path', async () => {
  await seed();
  const plots = join(dir, 'plots');
  mkdirSync(plots);
  writeFileSync(join(plots, 'curve.png'), PNG);
  const id = idOf(PNG);

  const result = await invoke(
    'board_attach_image',
    { node: 't1-1', path: 'curve.png', cwd: plots, label: 'curve' },
    sessionExec(),
  );

  assert.match(result.content, new RegExp(`Attached ${id} to track1/t1-1`));
  assert.ok(statSync(join(dir, 'assets', `${id}.png`)).isFile());
});

test('a relative path outside the base resolves transparently', async () => {
  await seed();
  sessionDir = join(dir, 'workspace');
  mkdirSync(sessionDir);
  const source = join(dir, 'outside.png');
  writeFileSync(source, PNG);
  const id = idOf(PNG);

  const result = await invoke('board_attach_image', { node: 't1-1', path: '../outside.png', label: 'outside' }, sessionExec());

  assert.match(result.content, new RegExp(`Attached ${id} to track1/t1-1`));
});

test('identical bytes reuse one asset and only add a second reference', async () => {
  await seed();
  const source = writeSource('tiny.png', PNG);
  const id = idOf(PNG);
  await invoke('board_attach_image', { node: 't1-1', path: source, label: 'train loss' });
  const asset = join(dir, 'assets', `${id}.png`);
  const mtime = statSync(asset).mtimeMs;

  const result = await invoke('board_attach_image', { node: 't1-2', path: source, label: 'train loss copy' });

  assert.match(result.content, new RegExp(`Attached ${id} to track1/t1-2`));
  assert.equal(statSync(asset).mtimeMs, mtime);
  assert.equal(readdirSync(join(dir, 'assets')).length, 1);
  assert.equal(nodeOf(readState(), 't1-2').images.length, 1);
});

test('attaching the same image to the same node is an idempotent no-op', async () => {
  await seed();
  const source = writeSource('tiny.png', PNG);
  const id = idOf(PNG);
  await invoke('board_attach_image', { node: 't1-1', path: source, label: 'train loss' });
  const before = statSync(stateFile).mtimeMs;

  const result = await invoke('board_attach_image', { node: 't1-1', path: source, label: 'other label' });

  assert.match(result.content, new RegExp(`Already attached ${id}`));
  assert.match(result.content, /\(1 image\)/);
  assert.equal(nodeOf(readState(), 't1-1').images.length, 1);
  assert.equal(nodeOf(readState(), 't1-1').images[0].label, 'train loss');
  assert.equal(statSync(stateFile).mtimeMs, before);
});

test('unsupported, empty and oversized files are refused', async () => {
  await seed();
  const text = writeSource('notes.txt', Buffer.from('not an image', 'utf8'));
  const svg = writeSource('plot.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8'));
  const empty = writeSource('empty.png', Buffer.alloc(0));
  const huge = sparseSource('huge.png', 4 * 1024 * 1024 + 1);

  await assert.rejects(invoke('board_attach_image', { node: 't1-1', path: text, label: 'x' }), /not a PNG, JPEG, GIF or WebP/);
  await assert.rejects(invoke('board_attach_image', { node: 't1-1', path: svg, label: 'x' }), /not a PNG, JPEG, GIF or WebP/);
  await assert.rejects(invoke('board_attach_image', { node: 't1-1', path: empty, label: 'x' }), /empty file/);
  await assert.rejects(invoke('board_attach_image', { node: 't1-1', path: huge, label: 'x' }), /4 MiB/);
  assert.equal(nodeOf(readState(), 't1-1').images, undefined);
});

test('a ninth image is refused with the limit named', async () => {
  await seed();
  for (let index = 0; index < 8; index += 1) {
    const bytes = Buffer.concat([PNG, Buffer.from([index])]);
    const source = writeSource(`curve-${index}.png`, bytes);
    const result = await invoke('board_attach_image', { node: 't1-1', path: source, label: `curve ${index}` });
    assert.match(result.content, new RegExp(`\\(${index + 1} images?\\)`));
  }
  const ninth = writeSource('curve-8.png', Buffer.concat([PNG, Buffer.from([8])]));
  await assert.rejects(
    invoke('board_attach_image', { node: 't1-1', path: ninth, label: 'curve 8' }),
    /at most 8 images per node/,
  );
  assert.equal(nodeOf(readState(), 't1-1').images.length, 8);
});

test('board_update and board_edit keep the images', async () => {
  await seed();
  const source = writeSource('tiny.png', PNG);
  const id = idOf(PNG);
  await invoke('board_attach_image', { node: 't1-1', path: source, label: 'train loss' });

  await invoke('board_update', { node: 't1-1', status: 'active', summary: 'training' });
  await invoke('board_edit', { target: 'node', node: 't1-1', title: 'Train Baseline' });

  const node = nodeOf(readState(), 't1-1');
  assert.equal(node.images.length, 1);
  assert.equal(node.images[0].id, id);
});

test('detach removes only the reference and keeps the file', async () => {
  await seed();
  const source = writeSource('tiny.png', PNG);
  const id = idOf(PNG);
  await invoke('board_attach_image', { node: 't1-1', path: source, label: 'train loss' });

  const result = await invoke('board_detach_image', { node: 't1-1', id });

  assert.match(result.content, new RegExp(`Detached ${id} from track1/t1-1 \\(0 images\\)`));
  assert.ok(statSync(join(dir, 'assets', `${id}.png`)).isFile());
  assert.equal(nodeOf(readState(), 't1-1').images, undefined);
  await assert.rejects(invoke('board_detach_image', { node: 't1-1', id }), /has no image/);
  await assert.rejects(invoke('board_detach_image', { node: 't1-1', id: '../../etc/passwd' }), /16 lowercase hex/);
});

test('asset route serves bytes with magic content-type, nosniff and immutable cache', async () => {
  await seed();
  const source = writeSource('tiny.png', PNG);
  const id = idOf(PNG);
  await invoke('board_attach_image', { node: 't1-1', path: source, label: 'train loss' });

  const res = assetRoute(id);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'image/png');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.deepEqual(res.body, PNG);
});

test('magic bytes decide the extension and content type for all four formats', async () => {
  await seed('Track 1', 1);
  const cases = [
    { bytes: PNG, ext: 'png', mime: 'image/png' },
    { bytes: JPEG, ext: 'jpg', mime: 'image/jpeg' },
    { bytes: GIF, ext: 'gif', mime: 'image/gif' },
    { bytes: WEBP, ext: 'webp', mime: 'image/webp' },
  ];
  for (const item of cases) {
    const source = writeSource(`image.${item.ext}`, item.bytes);
    const id = idOf(item.bytes);
    await invoke('board_attach_image', { node: 't1-1', path: source, label: item.ext });
    assert.ok(statSync(join(dir, 'assets', `${id}.${item.ext}`)).isFile());
    const res = assetRoute(id);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], item.mime);
  }
});

test('asset route answers 400, 404 and 405 as specified, and honors requestRejection', async () => {
  await seed();

  assert.equal(assetRoute('../../etc/passwd').statusCode, 400);
  assert.equal(assetRoute('0123456789ABCDEF').statusCode, 400);
  const missing = assetRoute('0123456789abcdef');
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(JSON.parse(missing.body), { ok: false, error: 'unknown asset 0123456789abcdef' });

  const post = response();
  harness.routes.get('/exp-board/asset')(request('/exp-board/asset?id=0123456789abcdef', 'POST'), post);
  assert.equal(post.statusCode, 405);
  assert.equal(post.headers.allow, 'GET');

  harness.ctx.connection.requestRejection = () => 403;
  const rejected = assetRoute('0123456789abcdef');
  assert.equal(rejected.statusCode, 403);
});

test('board_view shows images in compact and full mode, and no-images output is unchanged', async () => {
  await seed();
  const source = writeSource('tiny.png', PNG);
  const id = idOf(PNG);
  await invoke('board_attach_image', { node: 't1-1', path: source, label: 'train loss' });

  const compact = (await invoke('board_view', {})).content;
  assert.match(compact, new RegExp(`- todo    t1-1 Node 1 \\| 1 image`));
  assert.match(compact, /- todo    t1-2 Node 2$/mu);

  const full = (await invoke('board_view', { full: true })).content;
  assert.match(full, new RegExp(`  images: ${id} "train loss"`));
  assert.equal(full.match(/^  images:/gmu).length, 1);
});

test('broken images values normalize without throwing', async () => {
  writeStateFile({
    version: 1,
    title: 'Broken',
    updated_at: null,
    tracks: [
      {
        id: 'track1',
        name: 'Track 1',
        goal: '',
        nodes: [
          { id: 't1-1', title: 'Node 1', status: 'todo', summary: '', next: '', images: 'not an array' },
        ],
      },
    ],
    events: [],
  });

  const view = await invoke('board_view', {});
  assert.match(view.content, /t1-1 Node 1/);
  assert.match(view.content, /- todo    t1-1 Node 1$/mu);

  await invoke('board_update', { node: 't1-1', summary: 'still works' });
  assert.equal(nodeOf(readState(), 't1-1').images, undefined);

  const bad = ['0123456789abcdef', 'fedcba9876543210'];
  writeStateFile({
    version: 1,
    title: 'Broken',
    updated_at: null,
    tracks: [
      {
        id: 'track1',
        name: 'Track 1',
        goal: '',
        nodes: [
          {
            id: 't1-1',
            title: 'Node 1',
            status: 'todo',
            summary: '',
            next: '',
            images: [
              { id: bad[0], label: 'kept', added_at: '2026-01-01T00:00:00.000Z' },
              { id: 'not-hex', label: 'dropped', added_at: '2026-01-01T00:00:00.000Z' },
              { id: bad[1], label: 'x'.repeat(61), added_at: '2026-01-01T00:00:00.000Z' },
              { id: 'aaaaaaaaaaaaaaaa', label: 'no timestamp' },
              { id: bad[0], label: 'duplicate', added_at: '2026-01-01T00:00:00.000Z' },
              { id: 'bbbbbbbbbbbbbbbb', label: 'kept too', added_at: '2026-01-02T00:00:00.000Z' },
            ],
          },
        ],
      },
    ],
    events: [],
  });

  const state = response();
  harness.routes.get('/exp-board/state')(request('/exp-board/state'), state);
  assert.equal(state.statusCode, 200);
  const payload = JSON.parse(state.body);
  assert.deepEqual(payload.board.tracks[0].nodes[0].images, [
    { id: bad[0], label: 'kept', added_at: '2026-01-01T00:00:00.000Z' },
    { id: 'bbbbbbbbbbbbbbbb', label: 'kept too', added_at: '2026-01-02T00:00:00.000Z' },
  ]);
});