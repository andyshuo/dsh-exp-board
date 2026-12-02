// Test harness: fakes the Cordis context the host half needs and provides a
// per-test board file under the repository's git-ignored `.scratch/` directory.
//
// The plugin is plain ESM with no Cordis imports, so loading it here does not
// pull in the real DSH app. `apply(ctx)` is the only entry point the tests use.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../../../index.js';

/** Repository root, derived from this file's location. */
export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Create an isolated sandbox for one test.
 *
 * - `EXP_BOARD_FILE` points at `<sandbox>/state.json` (or a nested path).
 * - A fake context records the registered route and tools.
 * - `t.after` restores the environment and removes the sandbox directory.
 *
 * @param {import('node:test').TestContext} t - the test that owns the sandbox.
 * @param {{ nested?: boolean }} [options] - `nested` puts the board at
 *   `nested/deep/state.json` so directory creation is exercised.
 */
export function createSandbox(t, options = {}) {
  const scratch = join(repoRoot, '.scratch');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'node-test-'));
  const stateFile = options.nested === true ? join(dir, 'nested', 'deep', 'state.json') : join(dir, 'state.json');

  const previous = process.env.EXP_BOARD_FILE;
  process.env.EXP_BOARD_FILE = stateFile;

  const tools = new Map();
  const routes = [];
  const disposers = [];
  let rejection;

  const ctx = {
    connection: {
      requestRejection() {
        return rejection;
      },
    },
    webServer: {
      register(route) {
        routes.push(route);
        return () => {};
      },
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return () => {};
      },
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') disposers.push(dispose);
      return dispose;
    },
  };

  // Register cleanup before `apply`, so a throwing registration cannot leak the
  // sandbox directory or the environment override.
  t.after(() => {
    if (previous === undefined) delete process.env.EXP_BOARD_FILE;
    else process.env.EXP_BOARD_FILE = previous;
    for (const dispose of disposers.reverse()) {
      try {
        dispose();
      } catch {
        // The harness only needs the registrations it recorded; disposal is synthetic.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });

  apply(ctx);

  return {
    dir,
    stateFile,
    tools,
    routes,
    ctx,
    /** Set the value the fake connection policy returns for the next request. */
    setRejection(value) {
      rejection = value;
    },
    /** Call one registered tool and return its `{ content }` value. */
    async call(name, args) {
      const definition = tools.get(name);
      if (definition === undefined) throw new Error(`tool "${name}" was not registered`);
      return definition.execute(args);
    },
  };
}

/** Write a board object to `file`, creating its parent directory. */
export function seedBoard(file, board) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(board, null, 2)}\n`, 'utf8');
}

/** Read the board file as bytes. */
export function readBytes(file) {
  return readFileSync(file);
}

/** Read and parse a board file. */
export function readBoard(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** A small valid board used by most tool tests. */
export function sampleBoard() {
  return {
    version: 1,
    title: 'Research Tracks',
    updated_at: '2026-12-01T00:00:00.000Z',
    tracks: [
      {
        id: 'track1',
        name: 'Track 1: Dataset A',
        goal: 'baseline',
        nodes: [
          {
            id: 't1-1',
            title: 'Data Prep',
            status: 'done',
            summary: 'done prep',
            next: 'train',
            created_at: '2026-11-30T00:00:00.000Z',
            updated_at: '2026-11-30T00:00:00.000Z',
          },
          {
            id: 't1-2',
            title: 'Train Baseline',
            status: 'active',
            summary: 'val 0.42',
            next: 'eval',
            detail: 'alpha\nbeta',
            group: 'Phase 1',
            depends_on: ['t1-1'],
            created_at: '2026-12-01T00:00:00.000Z',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
      {
        id: 'track2',
        name: 'Track 2: Dataset B',
        goal: 'scaling',
        nodes: [
          {
            id: 't2-1',
            title: 'Data Prep',
            status: 'todo',
            summary: '',
            next: '',
          },
        ],
      },
    ],
    events: [
      {
        at: '2026-11-30T00:00:00.000Z',
        node: 't1-1',
        track: 'track1',
        from: 'active',
        to: 'done',
        summary: 'done prep',
      },
    ],
  };
}

/** A request object for the route handler. */
export function makeRequest(method = 'GET') {
  return { method, url: '/exp-board/state', headers: {} };
}

/** A minimal response object capturing status, headers and body. */
export function makeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(chunk) {
      this.ended = true;
      if (chunk !== undefined) this.body = chunk;
    },
  };
}

/** Invoke the registered state route and return the fake response. */
export function requestState(box, request) {
  const route = box.routes.find(candidate => candidate.path === '/exp-board/state');
  if (route === undefined) throw new Error('the state route was not registered');
  const response = makeResponse();
  route.handler(request, response);
  return response;
}