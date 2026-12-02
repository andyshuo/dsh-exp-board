/**
 * The history row must render a deletion as `→ Deleted` / `→ 已刪除`, not as a
 * move back into Todo.
 *
 * Same harness as the other client contract tests: the real `client.js` loads
 * through the stub `window.__ModuleLoader__`, a stub React renders the tree and
 * the track page is reached through the board's own links. No browser, no DOM.
 */

import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { before, describe, test } from 'node:test';

import { createReact } from './react-stub.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLIENT = `${ROOT}client.js`;
const NOW = '2026-12-02T13:50:00.000Z';

let loaded;

before(async () => {
  globalThis.localStorage = undefined;
  globalThis.window = {
    __ModuleLoader__: {
      load(module) {
        loaded = module;
      },
    },
  };
  await import(pathToFileURL(CLIENT).href);
});

/** One board node, matching the shape index.js writes. */
function node(id, title, extra = {}) {
  return {
    id,
    title,
    status: 'active',
    summary: `${title} summary`,
    next: `Next step after ${title}`,
    updated_at: NOW,
    created_at: NOW,
    depends_on: [],
    ...extra,
  };
}

/** A track with a deletion event: the deleted node itself is already gone. */
function fixtureBoard(events = [], nodes = [node('t1-1', 'Prepare data', { status: 'done' })]) {
  return {
    ok: true,
    board: {
      version: 1,
      title: 'Fixture board',
      updated_at: NOW,
      tracks: [
        {
          id: 'track1',
          name: 'Baseline',
          goal: 'Finish the baseline',
          nodes,
        },
      ],
      events,
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 0, active: 0, blocked: 0, todo: 0 },
  };
}

/** Build the module the way the browser does and apply it to a stub context. */
function loadClient(language = 'en') {
  const { React, renderer } = createReact();
  const registrations = [];
  const dicts = {};

  const ctx = {
    slots: {
      inject(name, register) {
        register();
      },
      register(meta, component) {
        registrations.push({ meta, component });
        return { dispose() {} };
      },
    },
    locale: {
      register(namespace, dict) {
        dicts[namespace] = dict;
        return () => {};
      },
      bind(namespace) {
        const dict = (dicts[namespace] && dicts[namespace][language]) || {};
        return (key) => (Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key);
      },
    },
    layout: {
      selectPanel() {},
    },
    effect(fn) {
      return fn();
    },
  };

  const module = loaded.factory((id) => {
    if (id === 'react') return React;
    throw new Error(`unexpected client module: ${id}`);
  });
  module.apply(ctx);

  return { React, renderer, registrations, dicts };
}

/** Render the registered main page against a fixture payload. */
async function renderBoard(payload, language = 'en') {
  const client = loadClient(language);
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => JSON.parse(JSON.stringify(payload)),
  });

  let tree;
  try {
    tree = client.renderer.render(client.React.createElement(main.component, {}));
    tree = await client.renderer.settle();
  } catch (error) {
    client.renderer.unmount();
    globalThis.fetch = originalFetch;
    throw error;
  }

  return {
    ...client,
    tree,
    click(element) {
      assert.ok(element && typeof element.props.onClick === 'function', 'element has an onClick');
      element.props.onClick();
      return client.renderer.flush();
    },
    dispose() {
      client.renderer.unmount();
      globalThis.fetch = originalFetch;
    },
  };
}

function walk(node, visit) {
  if (!node) return;
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit));
    return;
  }
  visit(node);
  const children = node.props && Array.isArray(node.props.children) ? node.props.children : [];
  children.forEach((child) => walk(child, visit));
}

function findAll(tree, predicate) {
  const found = [];
  walk(tree, (node) => {
    if (predicate(node)) found.push(node);
  });
  return found;
}

function textOf(tree) {
  let output = '';
  walk(tree, (node) => {
    if (node.type === '#text') output += node.text;
  });
  return output;
}

function labelled(tree, label) {
  return findAll(tree, (node) => node.props && node.props['aria-label'] === label);
}

/** Open the track page through the board's own link. */
function openTrackPage(board, language = 'en') {
  const label = language === 'zh' ? '開啟 track 頁面 — Baseline' : 'Open track page — Baseline';
  const openTrack = labelled(board.tree, label);
  assert.equal(openTrack.length, 1, 'the Baseline track link is on the board');
  return board.click(openTrack[0]);
}

/** The history rows are the only `<li>` elements the track page renders. */
function historyRows(page) {
  return findAll(page, (element) => element.type === 'li');
}

describe('deletion events in the status history', () => {
  const deletion = {
    at: NOW,
    node: 't1-2',
    track: 'track1',
    from: 'done',
    to: 'deleted',
    kind: 'removed',
    summary: 'Deleted: Sweep results',
  };

  test('the English row reads Done → Deleted and never Todo', async () => {
    const board = await renderBoard(fixtureBoard([deletion]));
    try {
      const page = openTrackPage(board);
      const rows = historyRows(page);
      assert.equal(rows.length, 1, 'the track page shows the deletion event');
      const text = textOf(rows[0]);
      assert.match(text, /Done → Deleted/, `rendered row: ${text}`);
      assert.equal(text.includes('Todo'), false, `a deletion must not render as Todo: ${text}`);
      assert.match(text, /Deleted: Sweep results/);
    } finally {
      board.dispose();
    }
  });

  test('the Chinese row reads 完成 → 已刪除 and never 待辦', async () => {
    const board = await renderBoard(fixtureBoard([deletion]), 'zh');
    try {
      const page = openTrackPage(board, 'zh');
      const rows = historyRows(page);
      assert.equal(rows.length, 1, 'the track page shows the deletion event');
      const text = textOf(rows[0]);
      assert.match(text, /完成 → 已刪除/, `rendered row: ${text}`);
      assert.equal(text.includes('待辦'), false, `a deletion must not render as 待辦: ${text}`);
    } finally {
      board.dispose();
    }
  });

  test('both in-module dictionaries carry the label', async () => {
    const { dicts } = loadClient();
    assert.equal(dicts['exp-board'].en.status_deleted, 'Deleted');
    assert.equal(dicts['exp-board'].zh.status_deleted, '已刪除');
  });

  test('ordinary status transitions still render their own labels', async () => {
    const events = [
      {
        at: '2026-12-02T13:49:00.000Z',
        node: 't1-2',
        track: 'track1',
        from: 'todo',
        to: 'active',
        kind: 'status',
        summary: 'Moved to active',
      },
      {
        at: '2026-12-02T13:48:00.000Z',
        node: 't1-2',
        track: 'track1',
        from: 'active',
        to: 'todo',
        kind: 'status',
        summary: 'Moved back to todo',
      },
    ];
    const board = await renderBoard(
      fixtureBoard(events, [
        node('t1-1', 'Prepare data', { status: 'done' }),
        node('t1-2', 'Sweep results', { status: 'todo' }),
      ]),
    );
    try {
      const page = openTrackPage(board);
      const text = historyRows(page)
        .map((row) => textOf(row))
        .join('\n');
      assert.match(text, /Todo → Active/);
      assert.match(text, /Active → Todo/, 'a real move back into Todo still reads that way');
      assert.equal(text.includes('status_'), false, 'no raw locale key leaks into the row');
    } finally {
      board.dispose();
    }
  });
});