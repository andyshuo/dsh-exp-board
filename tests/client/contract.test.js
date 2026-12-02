/**
 * Committed contract checks for the client half of `@local/dsh-exp-board`.
 *
 * Run with `node --test tests/` (the package `test` script). The module is
 * loaded exactly as the DSH page loads it — through `window.__ModuleLoader__`
 * — and rendered with a stub React into a plain object tree, so the two slot
 * registrations, locale parity, the board's focus/expand rule and the
 * track/node pages are all pinned without a browser or a dependency.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createReact } from './react-stub.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLIENT = join(ROOT, 'client.js');
const EN_LOCALE = join(ROOT, 'locale', 'en.json');
const ZH_LOCALE = join(ROOT, 'locale', 'zh.json');

const NOW = '2026-12-02T13:50:00.000Z';

/** A 3000-character detail with 80 lines (under the host's 4000-character cap). */
const LONG_DETAIL = Array.from({ length: 80 }, (_, index) => {
  const suffix = 'x'.repeat(index < 41 ? 29 : 28);
  return `line ${String(index + 1).padStart(2, '0')} ${suffix}`;
}).join('\n');

/** One board node, matching the shape index.js writes. */
function node(id, title, status, extra = {}) {
  return {
    id,
    title,
    status,
    summary: `${title} summary`,
    next: `Next step after ${title}`,
    updated_at: NOW,
    created_at: NOW,
    depends_on: [],
    ...extra,
  };
}

function fixtureBoard() {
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
          nodes: [
            node('t1-1', 'Prepare data', 'done'),
            node('t1-2', 'Train baseline', 'done'),
            node('t1-3', 'Evaluate', 'done'),
            node('t1-4', 'Tune schedule', 'active', {
              next: 'Raise LR to 2e-4',
              detail: 'tried LR 1e-4\nval loss 0.42\nnext: warm restart',
            }),
            node('t1-5', 'Write report', 'todo'),
          ],
        },
        {
          id: 'track2',
          name: 'Scaling',
          goal: 'Scale to 8 GPUs',
          nodes: [node('t2-1', 'Profile', 'done'), node('t2-2', 'Scale up', 'todo')],
        },
        { id: 'track3', name: 'Archive', goal: '', nodes: [] },
      ],
      events: [
        {
          at: NOW,
          node: 't1-3',
          track: 'track1',
          to: 'done',
          summary: 'Evaluate finished',
        },
        {
          at: NOW,
          node: 't1-4',
          track: 'track1',
          to: 'active',
          summary: 'Tune schedule started',
        },
      ],
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 4, active: 1, blocked: 0, todo: 2 },
  };
}

/** A fixture board whose active node carries `detail`. */
function boardWithDetail(detail) {
  const payload = fixtureBoard();
  const target = payload.board.tracks[0].nodes.find((entry) => entry.title === 'Tune schedule');
  target.detail = detail;
  return payload;
}

function emptyBoard() {
  return {
    ok: true,
    board: { version: 1, title: 'Fixture board', updated_at: NOW, tracks: [], events: [] },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 0, active: 0, blocked: 0, todo: 0 },
  };
}

function allTodoBoard() {
  return {
    ok: true,
    board: {
      version: 1,
      title: 'Fixture board',
      updated_at: NOW,
      tracks: [
        {
          id: 'track1',
          name: 'Pending',
          goal: '',
          nodes: [
            node('t1-1', 'First', 'todo'),
            node('t1-2', 'Second', 'todo'),
            node('t1-3', 'Third', 'todo'),
          ],
        },
      ],
      events: [],
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 0, active: 0, blocked: 0, todo: 3 },
  };
}

let loaded;

/** One linear track whose nodes form a single dependency chain. */
function chainTrack(id, name, count) {
  const nodes = [];
  for (let index = 0; index < count; index += 1) {
    const previous = index > 0 ? `${id}-${index}` : '';
    nodes.push(
      node(`${id}-${index + 1}`, `${name} step ${index + 1}`, 'done', {
        depends_on: previous ? [previous] : [],
      }),
    );
  }
  return { id, name, goal: `${name} goal`, nodes };
}

/** A deep chain (20 levels) and a shallow one (6 levels) on the same board. */
function deepChainBoard() {
  return {
    ok: true,
    board: {
      version: 1,
      title: 'Deep chain board',
      updated_at: NOW,
      tracks: [chainTrack('deep', 'Deep chain', 20), chainTrack('short', 'Short chain', 6)],
      events: [],
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 26, active: 0, blocked: 0, todo: 0 },
  };
}

before(async () => {
  // Keep the node:test process quiet on Node versions that expose a localStorage
  // getter without a backing file; the client treats it as unavailable anyway.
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

/**
 * Build the module the way the browser does: stub the loader's `require` table
 * with the React stand-in, then apply it to a stub Cordis context that records
 * slot injections and registrations.
 */
function loadClient(locale = 'en') {
  const { React, renderer } = createReact();
  const registrations = [];
  const injectedSlots = [];
  const effectLabels = [];
  const dicts = {};
  const layoutSelections = [];

  const ctx = {
    slots: {
      inject(name, register) {
        injectedSlots.push(name);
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
        const dict = (dicts[namespace] && dicts[namespace][locale]) || {};
        return (key) => (Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key);
      },
    },
    layout: {
      selectPanel(value) {
        layoutSelections.push(value);
      },
    },
    effect(fn, label) {
      effectLabels.push(label);
      return fn();
    },
  };

  const module = loaded.factory((id) => {
    if (id === 'react') return React;
    throw new Error(`unexpected client module: ${id}`);
  });
  module.apply(ctx);

  return { React, renderer, module, registrations, injectedSlots, effectLabels, dicts, layoutSelections };
}

/** A fetch response whose body is a fresh copy of the fixture. */
function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(JSON.stringify(body)),
  };
}

/** Render the registered main page against a fixture payload. */
async function renderBoard(payload, options = {}) {
  const client = loadClient(options.locale);
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const originalFetch = globalThis.fetch;
  const fetches = [];
  globalThis.fetch = async (url, fetchOptions) => {
    fetches.push({ url, options: fetchOptions });
    if (typeof options.fetch === 'function') return options.fetch(url, fetchOptions, fetches);
    return jsonResponse(payload);
  };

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
    fetches,
    click(element) {
      assert.ok(element && typeof element.props.onClick === 'function', 'element has an onClick');
      element.props.onClick();
      return client.renderer.flush();
    },
    flush() {
      return client.renderer.flush();
    },
    settle() {
      return client.renderer.settle();
    },
    dispose() {
      client.renderer.unmount();
      globalThis.fetch = originalFetch;
    },
  };
}

function walk(node, visit) {
  if (!node) return;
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
  return findAll(
    tree,
    (node) => node.props && node.props['aria-label'] === label,
  );
}

function labelledStarting(tree, prefix) {
  return findAll(
    tree,
    (node) =>
      node.props &&
      typeof node.props['aria-label'] === 'string' &&
      node.props['aria-label'].startsWith(prefix),
  );
}

/** Folded chunk rows of the track map. */
function foldRows(tree) {
  return findAll(
    tree,
    (node) =>
      node.props &&
      typeof node.props.className === 'string' &&
      node.props.className.endsWith('-mini-fold'),
  );
}

/** The node page's unframed detail text that carries exactly `detail`. */
function detailBox(tree, detail) {
  return findAll(
    tree,
    (node) =>
      node.type === 'div' &&
      node.props &&
      node.props.style &&
      node.props.style.whiteSpace === 'pre-wrap' &&
      node.props.style.width === '100%' &&
      textOf(node) === detail,
  )[0];
}

/** Every element that scrolls vertically, in document order. */
function verticalScrollers(tree) {
  return findAll(
    tree,
    (node) =>
      node.props &&
      node.props.style &&
      (node.props.style.overflowY === 'auto' || node.props.style.overflowY === 'scroll'),
  );
}

/** Open the node page for `title` through the board's own links. */
function openNodePage(board, title) {
  const openTrack = labelled(board.tree, 'Open track page — Baseline');
  assert.equal(openTrack.length, 1, 'the Baseline track link is on the board');
  const trackPage = board.click(openTrack[0]);
  const openNode = labelled(trackPage, `Open node page — ${title}`);
  assert.equal(openNode.length, 1, `the ${title} node link is on the track page`);
  return board.click(openNode[0]);
}
/** The TrackCard root section for a track name (group frames also use role=group). */
function trackCard(tree, name) {
  return findAll(
    tree,
    (node) =>
      node.type === 'section' &&
      node.props &&
      node.props.role === 'group' &&
      node.props['aria-label'] === name,
  )[0];
}

function flattenKeys(value, prefix = '', out = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    out.push(prefix);
    return out;
  }
  Object.keys(value).forEach((key) => {
    flattenKeys(value[key], prefix ? `${prefix}.${key}` : key, out);
  });
  return out;
}

describe('module registration contract', () => {
  test('loads through window.__ModuleLoader__.load and injects the three services', () => {
    assert.ok(loaded, 'client.js registered itself on the stub loader');
    assert.equal(loaded.id, '@local/dsh-exp-board');
    assert.equal(typeof loaded.factory, 'function');

    const client = loadClient();
    assert.deepEqual(client.module.inject, ['slots', 'locale', 'layout']);
    assert.deepEqual(client.injectedSlots, ['main', 'sidebar.panellist']);
    assert.deepEqual(
      client.registrations.map((entry) => entry.meta.name),
      ['main', 'sidebar.panellist'],
    );
  });

  test('main is keyed exp-board and supplies closePanel through layout', () => {
    const client = loadClient();
    const main = client.registrations[0];

    assert.equal(main.meta.name, 'main');
    assert.equal(main.meta.key, 'exp-board');
    assert.equal(main.meta.locale, 'exp-board');
    assert.equal(typeof main.meta.inject, 'function');
    assert.equal(typeof main.component, 'function');

    const injected = main.meta.inject();
    assert.equal(typeof injected.closePanel, 'function');
    injected.closePanel();
    assert.deepEqual(client.layoutSelections, [null]);

    client.renderer.unmount();
  });

  test('sidebar.panellist carries id exp-board and its locale label', () => {
    const client = loadClient();
    const sidebar = client.registrations[1];

    assert.equal(sidebar.meta.name, 'sidebar.panellist');
    assert.equal(sidebar.meta.id, 'exp-board');
    assert.equal(sidebar.meta.order, 10);
    assert.equal(sidebar.meta.locale, 'exp-board');
    assert.equal(typeof sidebar.meta.label, 'function');
    assert.equal(sidebar.meta.label(), 'Experiment Board');
    assert.equal(typeof sidebar.component, 'function');

    const tree = client.renderer.render(client.React.createElement(sidebar.component, { size: 20 }));
    assert.equal(tree.type, 'svg');
    assert.equal(tree.props.width, 20);

    client.renderer.unmount();
  });
});

describe('locale parity', () => {
  test('locale/en.json and locale/zh.json have identical key sets', () => {
    const en = JSON.parse(readFileSync(EN_LOCALE, 'utf8'));
    const zh = JSON.parse(readFileSync(ZH_LOCALE, 'utf8'));

    assert.deepEqual(flattenKeys(en).sort(), flattenKeys(zh).sort());
    assert.ok(flattenKeys(en).length > 0);
    assert.ok(typeof en.meta.title === 'string' && en.meta.title.length > 0);
    assert.ok(typeof zh.meta.title === 'string' && zh.meta.title.length > 0);
    assert.ok(typeof en.meta.description === 'string' && en.meta.description.length > 0);
    assert.ok(typeof zh.meta.description === 'string' && zh.meta.description.length > 0);
  });

  test('the two in-module dictionaries registered with locale have identical keys', () => {
    const client = loadClient();
    const dict = client.dicts['exp-board'];

    assert.ok(dict, 'the exp-board namespace was registered');
    assert.deepEqual(Object.keys(dict.en).sort(), Object.keys(dict.zh).sort());
    assert.ok(Object.keys(dict.en).includes('show_all_nodes'));
    assert.ok(Object.keys(dict.en).includes('detail_heading'));
    assert.ok(Object.keys(dict.en).includes('focus_hint'));

    client.renderer.unmount();
  });
});

describe('board render', () => {
  test('renders one track card per track and keeps a long track focused', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const trackCards = labelledStarting(board.tree, 'Open track page — ');
      assert.equal(trackCards.length, 3, 'one card per track');
      assert.deepEqual(
        trackCards.map((card) => card.props['aria-label']),
        ['Open track page — Baseline', 'Open track page — Scaling', 'Open track page — Archive'],
      );

      const text = textOf(board.tree);
      assert.match(text, /Fixture board/);

      // five nodes, but the default view shows only the latest done + current.
      const baseline = trackCard(board.tree, 'Baseline');
      assert.ok(baseline, 'the Baseline card exists');
      const tiles = labelledStarting(baseline, 'Expand card — ');
      assert.deepEqual(
        tiles.map((tile) => tile.props['aria-label']),
        ['Expand card — Evaluate', 'Expand card — Tune schedule'],
      );
      assert.equal(labelled(baseline, 'Expand card — Prepare data').length, 0);
      assert.equal(labelled(baseline, 'Expand card — Train baseline').length, 0);
      assert.equal(labelled(baseline, 'Expand card — Write report').length, 0);
      assert.match(textOf(baseline), /Latest done → current work/);

      const showAll = labelled(baseline, 'Show all 5 nodes');
      assert.equal(showAll.length, 1, 'the reveal control exists');

      const expanded = board.click(showAll[0]);
      const expandedBaseline = trackCard(expanded, 'Baseline');
      const expandedTiles = labelledStarting(expandedBaseline, 'Expand card — ');
      assert.deepEqual(
        expandedTiles.map((tile) => tile.props['aria-label']),
        [
          'Expand card — Prepare data',
          'Expand card — Train baseline',
          'Expand card — Evaluate',
          'Expand card — Tune schedule',
          'Expand card — Write report',
        ],
      );
      assert.equal(labelled(expandedBaseline, 'Only latest done → current').length, 1);
      assert.equal(labelled(expandedBaseline, 'Show all 5 nodes').length, 0);
    } finally {
      board.dispose();
    }
  });

  test('a two-node track stays unfocused and an empty track still renders', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const scaling = trackCard(board.tree, 'Scaling');
      assert.ok(scaling, 'the Scaling card exists');
      const scalingTiles = labelledStarting(scaling, 'Expand card — ');
      assert.deepEqual(
        scalingTiles.map((tile) => tile.props['aria-label']),
        ['Expand card — Profile', 'Expand card — Scale up'],
        'both nodes of a two-node track render',
      );

      const archive = trackCard(board.tree, 'Archive');
      assert.ok(archive, 'the empty Archive card exists');
      assert.match(textOf(archive), /No nodes in this track yet/);
    } finally {
      board.dispose();
    }
  });

  test('the board page polls /exp-board/state with no-store and an abort signal', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      assert.equal(board.fetches.length, 1);
      const [request] = board.fetches;
      assert.equal(request.url, '/exp-board/state');
      assert.equal(request.options.cache, 'no-store');
      assert.equal(request.options.headers.accept, 'application/json');
      assert.ok(request.options.signal instanceof AbortSignal);
    } finally {
      board.dispose();
    }
  });

  test('track page and node page render from the fixture', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const openTrack = labelled(board.tree, 'Open track page — Baseline');
      assert.equal(openTrack.length, 1);

      const trackPage = board.click(openTrack[0]);
      const trackText = textOf(trackPage);
      assert.match(trackText, /Dependency map/);
      assert.match(trackText, /Click a card for its full text/);
      assert.match(trackText, /Baseline/);

      const miniCards = labelledStarting(trackPage, 'Open node page — ');
      assert.equal(miniCards.length, 5, 'the map shows every node');

      const map = findAll(
        trackPage,
        (node) => node.props && typeof node.props.className === 'string' && node.props.className.endsWith('-mini-flow'),
      );
      assert.equal(map.length, 1, 'the map has exactly one flow box');
      assert.equal(map[0].props.style.rowGap, 68, 'levels leave room for the edge bus');
      const mapRow = findAll(
        trackPage,
        (node) => node.props && typeof node.props.className === 'string' && node.props.className.endsWith('-mini-row'),
      )[0];
      assert.equal(mapRow.props.style.gap, 30, 'cards inside a level keep the column gap');

      const openNode = labelled(trackPage, 'Open node page — Tune schedule');
      assert.equal(openNode.length, 1);

      const nodePage = board.click(openNode[0]);
      const nodeText = textOf(nodePage);
      assert.match(nodeText, /Tune schedule/);
      assert.match(nodeText, /Detail/);
      assert.match(nodeText, /tried LR 1e-4/);
      assert.match(nodeText, /val loss 0\.42/);
      assert.match(nodeText, /Next \/ blocker/);
      assert.match(nodeText, /Raise LR to 2e-4/);
      assert.match(nodeText, /Depends on/);
    } finally {
      board.dispose();
    }
  });

  test('an empty board renders the empty state without throwing', async () => {
    const board = await renderBoard(emptyBoard());
    try {
      assert.match(textOf(board.tree), /No tracks on the board yet/);
      assert.equal(labelledStarting(board.tree, 'Open track page — ').length, 0);
    } finally {
      board.dispose();
    }
  });

  test('an all-todo board renders without throwing and still offers the full graph', async () => {
    const board = await renderBoard(allTodoBoard());
    try {
      const tiles = labelledStarting(board.tree, 'Expand card — ');
      assert.equal(tiles.length, 1, 'only the first todo is in the focused view');
      assert.equal(tiles[0].props['aria-label'], 'Expand card — First');

      const showAll = labelled(board.tree, 'Show all 3 nodes');
      assert.equal(showAll.length, 1);

      const expanded = board.click(showAll[0]);
      assert.equal(labelledStarting(expanded, 'Expand card — ').length, 3);
    } finally {
      board.dispose();
    }
  });
});

describe('track map folding', () => {
  test('a 20-level chain folds its middle chunks and expands on demand', async () => {
    const board = await renderBoard(deepChainBoard());
    try {
      const openTrack = labelled(board.tree, 'Open track page — Deep chain');
      assert.equal(openTrack.length, 1);
      const trackPage = board.click(openTrack[0]);

      let rows = foldRows(trackPage);
      assert.equal(rows.length, 4, '20 levels split into four chunks');
      assert.deepEqual(
        rows.map((row) => row.props['aria-expanded']),
        ['true', 'false', 'false', 'true'],
        'only the first and last chunk start open',
      );
      assert.deepEqual(
        rows.map((row) => row.props['aria-label'].split(' · ')[0]),
        ['Levels 1–6', 'Levels 7–12', 'Levels 13–18', 'Levels 19–20'],
      );
      assert.match(
        rows[1].props['aria-label'],
        /6 nodes · Done 6 · 2 connections/,
        'a folded row counts its nodes, statuses and crossing edges',
      );

      assert.equal(
        labelledStarting(trackPage, 'Open node page — ').length,
        8,
        'only the two edge chunks render cards',
      );
      assert.equal(labelled(trackPage, 'Open node page — Deep chain step 1').length, 1);
      assert.equal(labelled(trackPage, 'Open node page — Deep chain step 6').length, 1);
      assert.equal(labelled(trackPage, 'Open node page — Deep chain step 7').length, 0, 'folded cards are absent');
      assert.equal(labelled(trackPage, 'Open node page — Deep chain step 13').length, 0, 'folded cards are absent');
      assert.equal(labelled(trackPage, 'Open node page — Deep chain step 20').length, 1);

      const oneOpen = board.click(rows[1]);
      rows = foldRows(oneOpen);
      assert.equal(rows[1].props['aria-expanded'], 'true', 'clicking a row expands its chunk');
      assert.equal(labelledStarting(oneOpen, 'Open node page — ').length, 14);
      assert.equal(labelled(oneOpen, 'Open node page — Deep chain step 7').length, 1);

      const expandAll = findAll(
        oneOpen,
        (element) => element.props && element.props['aria-label'] === 'Expand all levels',
      );
      assert.equal(expandAll.length, 1);
      assert.equal(expandAll[0].props['aria-pressed'], 'false');

      let allOpen = board.click(expandAll[0]);
      assert.equal(labelledStarting(allOpen, 'Open node page — ').length, 20, 'expand all renders every card');

      const collapseAll = findAll(
        allOpen,
        (element) => element.props && element.props['aria-label'] === 'Collapse all levels',
      );
      assert.equal(collapseAll.length, 1);
      assert.equal(collapseAll[0].props['aria-pressed'], 'true');

      const allFolded = board.click(collapseAll[0]);
      assert.equal(labelledStarting(allFolded, 'Open node page — ').length, 0, 'collapse all hides every card');
      assert.deepEqual(
        foldRows(allFolded).map((row) => row.props['aria-expanded']),
        ['false', 'false', 'false', 'false'],
      );
    } finally {
      board.dispose();
    }
  });

  test('a six-level chain keeps the flat map and shows no fold controls', async () => {
    const board = await renderBoard(deepChainBoard());
    try {
      const openTrack = labelled(board.tree, 'Open track page — Short chain');
      assert.equal(openTrack.length, 1);
      const trackPage = board.click(openTrack[0]);

      assert.equal(labelledStarting(trackPage, 'Open node page — ').length, 6);
      assert.equal(foldRows(trackPage).length, 0, 'a shallow track has no chunk rows');
      assert.equal(labelled(trackPage, 'Expand all levels').length, 0);
      assert.equal(labelled(trackPage, 'Collapse all levels').length, 0);

      const flow = findAll(
        trackPage,
        (element) =>
          element.props && typeof element.props.className === 'string' && element.props.className.endsWith('-mini-flow'),
      )[0];
      assert.equal(flow.props.style.rowGap, 68, 'the old level spacing is untouched');
      assert.equal(
        findAll(
          trackPage,
          (element) =>
            element.props && typeof element.props.className === 'string' && element.props.className.endsWith('-mini-row'),
        ).length,
        6,
      );
    } finally {
      board.dispose();
    }
  });
});

describe('node page detail as page text', () => {
  test('the detail has no block chrome and is not its own scroller', async () => {
    const board = await renderBoard(boardWithDetail(LONG_DETAIL));
    try {
      const page = openNodePage(board, 'Tune schedule');
      const box = detailBox(page, LONG_DETAIL);
      assert.ok(box, 'the long detail is rendered as unframed page text');

      const style = box.props.style;
      assert.equal(style.maxHeight, undefined, 'the detail has no height cap');
      assert.equal(style.overflowY, undefined, 'the detail is not a vertical scroller');
      assert.equal(style.overflowX, undefined, 'the detail is not a horizontal scroller');
      assert.equal(style.background, undefined, 'the detail has no sunken background');
      assert.equal(style.border, undefined, 'the detail has no border');
      assert.equal(style.borderRadius, undefined, 'the detail has no rounded frame');
      assert.equal(style.padding, undefined, 'the text has no inset');
      assert.equal(style.whiteSpace, 'pre-wrap', 'newlines in the detail are preserved');
      assert.equal(style.overflowWrap, 'anywhere', 'long tokens still wrap');
      assert.equal(style.width, '100%', 'the detail spans the page width');
      assert.equal(style.fontSize, 15, 'the detail keeps the title type size');
      assert.equal(style.lineHeight, 1.7, 'the detail keeps its reading line height');

      assert.equal(LONG_DETAIL.length, 3000, 'the fixture is 3000 characters');
      assert.equal(LONG_DETAIL.split('\n').length, 80, 'the fixture has 80 lines');
      assert.equal(textOf(box), LONG_DETAIL, 'all 3000 characters and 80 lines reach the page');
      assert.ok(textOf(page).includes('line 80 '), 'the last line is not truncated');
      assert.match(textOf(page), /3000 \/ 4000 characters/, 'the character counter label is kept');
    } finally {
      board.dispose();
    }
  });

  test('the edit textarea is full width, taller and auto-grows, with no max height', async () => {
    const board = await renderBoard(boardWithDetail(LONG_DETAIL));
    try {
      const page = openNodePage(board, 'Tune schedule');
      const edit = findAll(page, (element) => element.type === 'button' && textOf(element) === 'Edit')[0];
      assert.ok(edit, 'the detail edit button is on the node page');
      const editing = board.click(edit);

      const textarea = findAll(editing, (element) => element.type === 'textarea' && element.props.maxLength === 4000)[0];
      assert.ok(textarea, 'the detail editor textarea is rendered');
      assert.equal(textarea.props.value, LONG_DETAIL, 'the editor starts from the full detail');

      const style = textarea.props.style;
      assert.equal(style.width, '100%', 'the editor spans the page width');
      assert.equal(style.minHeight, 240, 'the editor starts tall enough to read');
      assert.equal(style.maxHeight, undefined, 'the editor has no height cap');
      assert.equal(style.overflow, undefined, 'the editor has no inner scroll container');
      assert.equal(style.overflowY, undefined);

      const target = { value: LONG_DETAIL, style: { height: '240px' }, scrollHeight: 512 };
      textarea.props.onChange({ target });
      assert.equal(target.style.height, '512px', 'typing grows the editor to its scroll height');
    } finally {
      board.dispose();
    }
  });

  test('an empty detail hint has no block chrome either', async () => {
    const board = await renderBoard(boardWithDetail(''));
    try {
      const page = openNodePage(board, 'Tune schedule');
      const hint = board.dicts['exp-board'].en.detail_empty;
      const box = detailBox(page, hint);
      assert.ok(box, 'the empty hint is rendered as page text');

      const style = box.props.style;
      assert.equal(style.background, undefined, 'the empty hint has no background');
      assert.equal(style.border, undefined, 'the empty hint has no border');
      assert.equal(style.borderRadius, undefined, 'the empty hint has no rounded frame');
      assert.equal(style.padding, undefined, 'the empty hint has no inset');
      assert.equal(style.maxHeight, undefined, 'the empty hint has no height cap');
      assert.equal(style.overflowY, undefined, 'the empty hint is not a scroller');
    } finally {
      board.dispose();
    }
  });

  test('the page root stays the only vertical scroller on a long-detail node page', async () => {
    const board = await renderBoard(boardWithDetail(LONG_DETAIL));
    try {
      const page = openNodePage(board, 'Tune schedule');

      const roots = findAll(
        page,
        (element) =>
          element.props && typeof element.props.className === 'string' && element.props.className.endsWith('-root'),
      );
      assert.equal(roots.length, 1, 'the node page renders one root');
      const root = roots[0];
      assert.equal(root.props.role, 'region');
      assert.equal(root.props.style.height, '100%');
      assert.equal(root.props.style.overflowY, 'auto');
      assert.equal(root.props.style.overflowX, 'hidden');
      assert.equal(root.props.style.padding, '16px 20px 24px', 'the root keeps its 24px bottom padding');

      const scrollers = verticalScrollers(page);
      assert.equal(scrollers.length, 1, 'only one element scrolls vertically');
      assert.equal(scrollers[0], root, 'that element is the page root');
      assert.equal(detailBox(page, LONG_DETAIL).props.style.overflowY, undefined);
    } finally {
      board.dispose();
    }
  });
});

describe('track-page card creation', () => {
  /** The fixture with one node appended by the create route. */
  function payloadWithNode(created) {
    const payload = fixtureBoard();
    payload.board.tracks[0].nodes.push(created);
    return payload;
  }

  /** Open the Baseline track page from the overview. */
  function openBaseline(board, prefix = 'Open track page — ') {
    const openTrack = labelled(board.tree, `${prefix}Baseline`);
    assert.equal(openTrack.length, 1);
    return board.click(openTrack[0]);
  }

  /** Open the add-card form on a track page and return the flushed tree. */
  function openAddForm(board, trackPage) {
    const add = labelledStarting(trackPage, 'Add card to ');
    assert.equal(add.length, 1, 'the track page has exactly one add-card button');
    return { tree: board.click(add[0]), add: add[0] };
  }

  test('the overview no longer offers any create-card entry', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      assert.equal(
        findAll(board.tree, (element) => element.props && element.props['data-add-card']).length,
        0,
        'no inline add-card form on the overview',
      );
      assert.equal(labelledStarting(board.tree, 'Add card to ').length, 0);
      assert.equal(labelled(board.tree, 'Add a card').length, 0);
    } finally {
      board.dispose();
    }
  });

  test('track detail has a labelled add button and the form names its track', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const trackPage = openBaseline(board);
      const opened = openAddForm(board, trackPage);

      assert.equal(opened.add.props['aria-expanded'], 'false');
      assert.equal(opened.add.props['aria-label'], 'Add card to “Baseline”');
      assert.match(textOf(opened.add), /Add a card/);

      const button = labelledStarting(opened.tree, 'Add card to ')[0];
      assert.equal(button.props['aria-expanded'], 'true');
      const form = findAll(opened.tree, (element) => element.props && element.props['data-add-card']);
      assert.equal(form.length, 1, 'the form is rendered above the dependency map');
      assert.match(textOf(form[0]), /Track: Baseline/);
    } finally {
      board.dispose();
    }
  });

  test('create posts the current track with no after, then marks the new card and says where it landed', async () => {
    const created = node('t1-6', 'New card', 'active', { summary: 'Appended at the end' });
    let reads = 0;
    const board = await renderBoard(fixtureBoard(), {
      fetch: async (url, options) => {
        if (options && options.method === 'POST') {
          return jsonResponse({ ok: true, track: 'track1', node: created });
        }
        reads += 1;
        return jsonResponse(reads === 1 ? fixtureBoard() : payloadWithNode(created));
      },
    });
    try {
      const trackPage = openBaseline(board);
      const opened = openAddForm(board, trackPage);
      const title = findAll(
        opened.tree,
        (element) => element.props && element.props.placeholder === 'Card title',
      )[0];
      title.props.onChange({ target: { value: 'New card' } });
      const filled = board.flush();
      const create = findAll(
        filled,
        (element) => element.type === 'button' && textOf(element).trim() === 'Create',
      )[0];
      assert.ok(create, 'the form has a Create button');

      board.click(create);
      const settled = await board.settle();

      const writes = board.fetches.filter((entry) => entry.options && entry.options.method === 'POST');
      assert.equal(writes.length, 1);
      assert.equal(writes[0].url, '/exp-board/node');
      const body = JSON.parse(writes[0].options.body);
      assert.equal(body.track, 'track1');
      assert.equal(body.title, 'New card');
      assert.equal(body.status, 'todo');
      assert.equal(Object.prototype.hasOwnProperty.call(body, 'after'), false, 'the host appends by default');
      assert.equal(Object.prototype.hasOwnProperty.call(body, 'summary'), false, 'a blank summary is omitted');

      assert.equal(
        findAll(settled, (element) => element.props && element.props['data-add-card']).length,
        0,
        'the form closes on success',
      );
      const confirmation = textOf(settled);
      assert.match(confirmation, /Created t1-6/);
      assert.match(confirmation, /last in this track/);
      const added = findAll(
        settled,
        (element) => element.props && element.props['data-node-id'] === 't1-6',
      );
      assert.equal(added.length, 1, 'the refreshed board contains the new card');
      assert.match(
        String(added[0].props.style.outline),
        /2px solid var\(--dsw-static-blue-600, #2563eb\)/,
        'the new card carries the temporary outline',
      );
    } finally {
      board.dispose();
    }
  });

  test('a rejected create keeps the form, the draft and the error', async () => {
    const board = await renderBoard(fixtureBoard(), {
      fetch: async (url, options) => {
        if (options && options.method === 'POST') {
          return jsonResponse({ ok: false, error: { message: 'title is too long' } }, 400);
        }
        return jsonResponse(fixtureBoard());
      },
    });
    try {
      const trackPage = openBaseline(board);
      const opened = openAddForm(board, trackPage);
      const title = findAll(
        opened.tree,
        (element) => element.props && element.props.placeholder === 'Card title',
      )[0];
      title.props.onChange({ target: { value: 'Keep the draft' } });
      const filled = board.flush();
      const create = findAll(
        filled,
        (element) => element.type === 'button' && textOf(element).trim() === 'Create',
      )[0];

      board.click(create);
      const settled = await board.settle();

      const form = findAll(settled, (element) => element.props && element.props['data-add-card']);
      assert.equal(form.length, 1, 'the form stays open on failure');
      const kept = findAll(
        settled,
        (element) => element.props && element.props.placeholder === 'Card title',
      )[0];
      assert.equal(kept.props.value, 'Keep the draft');
      assert.match(textOf(settled), /Could not create the card: title is too long/);
    } finally {
      board.dispose();
    }
  });

  test('the Chinese locale names the track and says the card landed last', async () => {
    const created = node('t1-3', '新卡片', 'active', { summary: '放在最後' });
    let reads = 0;
    const board = await renderBoard(fixtureBoard(), {
      locale: 'zh',
      fetch: async (url, options) => {
        if (options && options.method === 'POST') {
          return jsonResponse({ ok: true, track: 'track1', node: created });
        }
        reads += 1;
        return jsonResponse(reads === 1 ? fixtureBoard() : payloadWithNode(created));
      },
    });
    try {
      const trackPage = openBaseline(board, '開啟 track 頁面 — ');
      const add = labelledStarting(trackPage, '新增卡片到');
      assert.equal(add.length, 1);
      assert.equal(add[0].props['aria-label'], '新增卡片到「Baseline」');
      const opened = board.click(add[0]);
      assert.match(textOf(opened), /\+ 新增卡片/);
      const form = findAll(opened, (element) => element.props && element.props['data-add-card'])[0];
      assert.match(textOf(form), /Track: Baseline/);

      const title = findAll(
        opened,
        (element) => element.props && element.props.placeholder === '卡片標題',
      )[0];
      title.props.onChange({ target: { value: '新卡片' } });
      const filled = board.flush();
      const create = findAll(
        filled,
        (element) => element.type === 'button' && textOf(element).trim() === '建立',
      )[0];
      board.click(create);
      const settled = await board.settle();
      assert.match(textOf(settled), /已建立 t1-3「新卡片」· 位置：本 track 最後/);
    } finally {
      board.dispose();
    }
  });
});
