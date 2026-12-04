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
            node('t1-4a', 'Sweep LR', 'active', {
              parent: 't1-4',
              next: 'Compare val loss at 2e-4 and 3e-4',
              summary: 'One sweep left before the scaling run',
            }),
            node('t1-4b', 'Warm restart', 'blocked', {
              parent: 't1-4',
              next: 'Restart at ep160',
              summary: 'Loss climbs from ep180',
            }),
            node('t1-5', 'Write report', 'todo', { depends_on: ['t1-4', 't1-4a'] }),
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

/**
 * A board with content kinds: Baseline mixes setup / run / sweep / decision and
 * keeps one kind-less node; Scaling carries a single kind; Delivery is a
 * one-node track so its row (not the mini map) gets the badge.
 */
function kindBoard() {
  const payload = fixtureBoard();
  const baselineKinds = { 't1-1': 'setup', 't1-2': '', 't1-3': 'sweep', 't1-4': 'run', 't1-5': 'decision' };
  payload.board.tracks[0].nodes.forEach((entry) => {
    const kind = baselineKinds[entry.id] || '';
    if (kind) entry.kind = kind;
  });
  payload.board.tracks[1].nodes.forEach((entry) => {
    entry.kind = 'eval';
  });
  payload.board.tracks.push({
    id: 'track4',
    name: 'Delivery',
    goal: 'Ship the report',
    nodes: [node('t4-1', 'Ship report', 'active', { kind: 'deliverable' })],
  });
  payload.counts = { done: 4, active: 2, blocked: 0, todo: 2 };
  return payload;
}

/** Eight independent kind nodes on one flat track, so its map never folds. */
function flatKindBoard() {
  const payload = fixtureBoard();
  const kinds = ['setup', 'run', 'sweep', 'eval', 'comparison', 'incident', 'decision', 'deliverable'];
  payload.board.tracks = [
    {
      id: 'flat',
      name: 'Flat kinds',
      goal: 'One card per kind',
      nodes: kinds.map((kind, index) => node(`f-${index}`, `Kind ${kind}`, 'todo', { kind })),
    },
  ];
  return payload;
}

/** One track whose nodes form a four-level chain, every level typed. */
function treeBoard() {
  const payload = fixtureBoard();
  payload.board.tracks = [
    {
      id: 'track1',
      name: 'Nested',
      goal: 'One object, any depth',
      nodes: [
        node('t1-1', 'Root', 'done', { kind: 'setup', summary: 'Root summary' }),
        node('t1-2', 'Child', 'active', { parent: 't1-1', kind: 'run', summary: 'Child summary' }),
        node('t1-3', 'Grandchild', 'blocked', { parent: 't1-2', kind: 'sweep', summary: 'Grandchild summary' }),
        node('t1-4', 'Great-grandchild', 'todo', { parent: 't1-3', kind: 'eval', summary: 'Great summary' }),
      ],
    },
  ];
  payload.counts = { done: 1, active: 1, blocked: 1, todo: 1 };
  return payload;
}

/**
 * One track with both kinds of relation: a parent chain (e-1 → e-3 → e-5, e-4),
 * a dependency between two roots (e-2 → e-1) and one from a root into a
 * sub-step (e-3 depends on e-2).
 */
function layerEdgesBoard() {
  const payload = fixtureBoard();
  payload.board.tracks = [
    {
      id: 'edges',
      name: 'Edges',
      goal: 'Arrows at every depth',
      nodes: [
        node('e-1', 'Alpha', 'done', { kind: 'setup' }),
        node('e-2', 'Beta', 'active', { kind: 'run', depends_on: ['e-1'] }),
        node('e-3', 'Gamma', 'todo', { parent: 'e-1', kind: 'eval', depends_on: ['e-2'] }),
        node('e-4', 'Delta', 'blocked', { parent: 'e-1', kind: 'sweep' }),
        node('e-5', 'Epsilon', 'todo', { parent: 'e-3', kind: 'run' }),
      ],
    },
  ];
  payload.counts = { done: 1, active: 1, blocked: 1, todo: 2 };
  return payload;
}

/** The two children of the fixture's `tune schedule`, typed for a filter test. */
function childKindBoard() {
  const payload = fixtureBoard();
  const nodes = payload.board.tracks[0].nodes;
  // A second kind on a *root*, so the track page's first level carries both
  // kinds the filter offers — the filter narrows that level, and only there.
  nodes.filter((each) => each.id === 't1-1')[0].kind = 'eval';
  nodes.filter((each) => each.id === 't1-4')[0].kind = 'run';
  nodes.filter((each) => each.id === 't1-4a')[0].kind = 'run';
  nodes.filter((each) => each.id === 't1-4b')[0].kind = 'eval';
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

/**
 * Render the registered main page against a fixture payload.
 *
 * #69: a board now opens folded, so every test that inspects cards has to
 * open it first. Unless `options.folded` is true, press the header's
 * `Expand all` control right after the first settle; assertions below stay as
 * they were and the folded default gets its own test.
 */
async function renderBoard(payload, options = {}) {
  const client = loadClient(options.locale);
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const originalFetch = globalThis.fetch;
  const fetches = [];
  let current = payload;
  globalThis.fetch = async (url, fetchOptions) => {
    fetches.push({ url, options: fetchOptions });
    if (typeof options.fetch === 'function') return options.fetch(url, fetchOptions, fetches);
    return jsonResponse(current);
  };

  let tree;
  try {
    tree = client.renderer.render(client.React.createElement(main.component, {}));
    tree = await client.renderer.settle();
    if (options.folded !== true) {
      const dictionary = (client.dicts['exp-board'] && client.dicts['exp-board'][options.locale || 'en']) || {};
      const expandAll = findAll(
        tree,
        (node) => node.type === 'button' && textOf(node) === dictionary.expand_all,
      )[0];
      assert.ok(expandAll, 'the board renders the Expand all control');
      assert.equal(expandAll.props['aria-pressed'], 'true', 'the board opens folded');
      expandAll.props.onClick();
      tree = await client.renderer.settle();
    }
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
      tree = client.renderer.flush();
      return tree;
    },
    setPayload(next) {
      current = next;
    },
    async refresh() {
      const button = findAll(tree, (node) => node.props && node.props['aria-label'] === 'Refresh')[0];
      assert.ok(button, 'the refresh control exists');
      button.props.onClick();
      tree = await client.renderer.settle();
      return tree;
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
/** The layer's card-tree container (one per page below the overview). */
function treeBox(tree) {
  return findAll(tree, (element) => element.props && element.props['data-layer'] === 'tree')[0];
}

/** The arrow layer mounted inside a card tree, if the layer drew one. */
function edgeBox(tree) {
  return findAll(
    tree,
    (element) => element.type === 'svg' && element.props && element.props['data-edge-expected'],
  )[0];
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

/** `#rrggbb` for an [r, g, b] triple. */
function rgbToHex(rgb) {
  return `#${rgb.map((value) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0')).join('')}`;
}

/** Relative luminance of an `#rrggbb` colour, for the contrast rule. */
function luminance(hex) {
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The kind badge spans inside a subtree (chips are buttons, not spans). */
function kindBadges(tree) {
  return findAll(
    tree,
    (node) => node.type === 'span' && node.props && typeof node.props['data-kind'] === 'string',
  );
}

/** The kind filter chips above a track's cards ('' is the "All" chip). */
function kindChips(tree) {
  return findAll(
    tree,
    (node) => node.type === 'button' && node.props && typeof node.props['data-kind'] === 'string',
  );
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
      assert.match(trackText, /Baseline/);
      assert.match(trackText, /Finish the baseline/, 'the track goal sits in the layer header');
      assert.doesNotMatch(trackText, /Dependency map/, 'the track map is gone: the cards are the view');

      // Five forest roots, plus the two sub-steps nested inside Tune schedule.
      const cards = labelledStarting(trackPage, 'Open node page — ');
      assert.equal(cards.length, 7, 'every visible node is one card');
      const layer = findAll(trackPage, (node) => node.props && node.props['data-layer'] === 'tree')[0];
      assert.ok(layer, 'the layer draws one card tree');
      assert.equal(layer.props['data-layer-nodes'], '7');
      assert.equal(
        layer.props['data-layer-edges'],
        '4',
        'two parent arrows plus Write report’s two dependencies',
      );
      const edges = findAll(trackPage, (node) => node.type === 'svg' && node.props['data-edge-expected'])[0];
      assert.ok(edges, 'the track layer mounts the arrow layer');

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
      const nodeLayer = findAll(nodePage, (node) => node.props && node.props['data-layer'] === 'tree')[0];
      assert.ok(nodeLayer, 'the node page draws the same card tree');
      assert.equal(nodeLayer.props['data-layer-nodes'], '3', 'the node, its two sub-steps');
      assert.equal(nodeLayer.props['data-layer-edges'], '2', 'one parent arrow per sub-step');
    } finally {
      board.dispose();
    }
  });

  test('sub-steps stay out of the graph and the parent caret opens their list', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const baseline = trackCard(board.tree, 'Baseline');
      const showAll = labelled(baseline, 'Show all 5 nodes');
      assert.equal(showAll.length, 1);

      const expanded = board.click(showAll[0]);
      const card = trackCard(expanded, 'Baseline');
      const tiles = labelledStarting(card, 'Expand card — ');
      assert.equal(tiles.length, 5, 'the graph draws the 7 nodes minus the 2 sub-steps');
      assert.equal(labelled(card, 'Expand card — Sweep LR').length, 0);
      assert.equal(labelled(card, 'Expand card — Warm restart').length, 0);

      const parentTile = labelled(card, 'Expand card — Tune schedule');
      assert.equal(parentTile.length, 1);
      assert.match(textOf(parentTile[0]), /\+2 sub-steps/, 'the parent card counts its sub-steps');

      const caret = findAll(
        card,
        (element) => element.props && element.props['data-substeps-toggle'] === 't1-4',
      )[0];
      assert.ok(caret, 'the parent card carries the sub-step control');
      assert.match(caret.props['aria-label'], /^\+2 sub-steps — Expand sub-steps — Tune schedule$/u);
      assert.equal(caret.props['aria-expanded'], 'false');
      assert.equal(
        caret.props['aria-controls'],
        undefined,
        'a collapsed toggle does not point at a container that is not rendered',
      );
      const collapsedToggleText = textOf(caret);
      assert.match(collapsedToggleText, /\u25b8/u, 'a collapsed toggle shows the closed glyph');
      assert.match(collapsedToggleText, /\+2 sub-steps/u, 'the visible count stays in the label');
      assert.equal(
        findAll(caret, (element) => element.props && element.props['aria-hidden'] === 'true').length,
        1,
        'the glyph is decorative and out of the accessible name',
      );
      assert.equal(
        findAll(card, (element) => element.props && element.props['data-substeps-toggle'] === 't1-3').length,
        0,
        'a leaf node has no sub-step control',
      );

      const edgeBox = findAll(card, (node) => node.props && typeof node.props['data-edges'] === 'string')[0];
      assert.equal(edgeBox.props['data-edges'], '1', 'a dependency on a sub-step draws no edge');

      const opened = board.click(caret);
      assert.equal(labelledStarting(opened, 'Open track page — ').length, 3, 'the toggle stays on the board page');
      assert.equal(labelled(opened, 'Open node page — Tune schedule').length, 0, 'the toggle does not open the peek');
      const rows = findAll(opened, (element) => element.props && element.props['data-substep-row']);
      assert.deepEqual(
        rows.map((row) => row.props['data-substep-row']),
        ['t1-4a', 't1-4b'],
        'both sub-step cards are nested in board order',
      );
      assert.match(textOf(rows[0]), /Sweep LR/);
      assert.match(textOf(rows[0]), /One sweep left before the scaling run/, 'the card carries its summary');
      assert.match(textOf(rows[0]), /Active/, 'the card carries its status word');
      assert.match(textOf(rows[1]), /Warm restart/);
      assert.match(textOf(rows[1]), /Loss climbs from ep180/);
      assert.match(textOf(rows[1]), /Blocked/);
      assert.equal(kindBadges(rows[0]).length, 0, 'a kind-less sub-step draws no badge');

      const openedCaret = findAll(
        trackCard(opened, 'Baseline'),
        (element) => element.props && element.props['data-substeps-toggle'] === 't1-4',
      )[0];
      assert.equal(openedCaret.props['aria-expanded'], 'true');
      assert.equal(openedCaret.props['aria-controls'], 'substeps-t1-4', 'expanded points at the rendered list');
      assert.match(openedCaret.props['aria-label'], /^\+2 sub-steps — Collapse sub-steps — Tune schedule$/u);
      const expandedToggleText = textOf(openedCaret);
      assert.match(expandedToggleText, /\u25be/u, 'the open toggle flips the glyph');
      assert.notEqual(expandedToggleText, collapsedToggleText, 'the visible text changes with the state');
      assert.notEqual(
        openedCaret.props.style.background,
        caret.props.style.background,
        'the expanded state changes the visible fill',
      );
      assert.notEqual(openedCaret.props.style.color, caret.props.style.color);

      const childPage = board.click(rows[0]);
      const childText = textOf(childPage);
      assert.match(childText, /Sweep LR/);
      assert.match(childText, /t1-4a/);
      assert.match(childText, /Parent: Tune schedule/);
      assert.match(childText, /Detail/);

      const parentLink = findAll(childPage, (element) => element.props && element.props['data-node-parent'] === 't1-4');
      assert.equal(parentLink.length, 1, 'the parent line links to the parent node page');
      const parentPage = board.click(parentLink[0]);
      assert.match(textOf(parentPage), /\+2 sub-steps/);
    } finally {
      board.dispose();
    }
  });

  test('the layer draws the top level as cards and nests the sub-steps inside their parent', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const openTrack = labelled(board.tree, 'Open track page — Baseline');
      const trackPage = board.click(openTrack[0]);
      const roots = findAll(
        trackPage,
        (element) => element.props && element.props['data-node-view'] && element.props['data-depth'] === '0',
      );
      assert.equal(roots.length, 5, 'one card per forest root');
      // The two sub-steps are cards too, one level in — not rows on a map.
      const nested = findAll(
        trackPage,
        (element) => element.props && element.props['data-node-view'] && element.props['data-depth'] === '1',
      );
      assert.deepEqual(
        nested.map((card) => card.props['data-node-view']),
        ['t1-4a', 't1-4b'],
        'the root card opened one level and its sub-steps are nested inside it',
      );
      assert.ok(textOf(trackPage).includes('Sweep LR'), 'a nested sub-step is readable on the track page');

      const parentCard = roots.filter((card) => card.props['data-node-view'] === 't1-4')[0];
      assert.match(textOf(parentCard), /\+2/, 'the parent card carries its sub-step count');
    } finally {
      board.dispose();
    }
  });

  test('the node page lists sub-steps above the detail block', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const trackPage = board.click(labelled(board.tree, 'Open track page — Baseline')[0]);
      const nodePage = board.click(labelled(trackPage, 'Open node page — Tune schedule')[0]);
      const pageText = textOf(nodePage);
      assert.match(pageText, /\+2 sub-steps/);
      assert.ok(
        pageText.indexOf('+2 sub-steps') < pageText.indexOf('Detail'),
        'the nested sub-step cards sit above the detail block',
      );

      const section = findAll(nodePage, (element) => element.props && element.props['data-node-substeps']);
      assert.equal(section.length, 1);
      const rows = findAll(section[0], (element) => element.props && element.props['data-substep-row']);
      assert.deepEqual(
        rows.map((row) => row.props['data-substep-row']),
        ['t1-4a', 't1-4b'],
      );
      assert.match(textOf(rows[0]), /Sweep LR/);
      assert.match(textOf(rows[0]), /One sweep left before the scaling run/, 'the row shows the summary');

      const childPage = board.click(rows[1]);
      assert.match(textOf(childPage), /Warm restart/);
      assert.match(textOf(childPage), /t1-4b/);

      const leafPage = board.click(labelled(trackPage, 'Open node page — Prepare data')[0]);
      assert.doesNotMatch(textOf(leafPage), /Sub-steps/, 'a leaf node gets no empty section');
      assert.equal(findAll(leafPage, (element) => element.props && element.props['data-node-substeps']).length, 0);
    } finally {
      board.dispose();
    }
  });

  test('a dangling parent keeps its card top-level and names the missing node', async () => {
    const payload = fixtureBoard();
    const track = payload.board.tracks[0];
    track.nodes = track.nodes.filter((each) => each.id !== 't1-4');
    const board = await renderBoard(payload);
    try {
      const showAll = labelled(trackCard(board.tree, 'Baseline'), 'Show all 6 nodes');
      assert.equal(showAll.length, 1, 'a dangling parent does not hide its children');
      const tree = board.click(showAll[0]);
      assert.equal(labelled(tree, 'Expand card — Sweep LR').length, 1);
      assert.equal(labelledStarting(tree, 'Expand sub-steps — ').length, 0);

      const trackPage = board.click(labelled(tree, 'Open track page — Baseline')[0]);
      assert.equal(labelled(trackPage, 'Open node page — Sweep LR').length, 1);
      const childPage = board.click(labelled(trackPage, 'Open node page — Sweep LR')[0]);
      assert.match(textOf(childPage), /Parent: t1-4 \(no longer on the board\)/);
      assert.equal(
        findAll(childPage, (element) => element.props && element.props['data-node-parent']).length,
        0,
        'a missing parent is never a link',
      );
    } finally {
      board.dispose();
    }
  });

  test('a removed or moved parent closes the child list and promotes its cards', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      let tree = board.click(labelled(trackCard(board.tree, 'Baseline'), 'Show all 5 nodes')[0]);
      tree = board.click(
        findAll(trackCard(tree, 'Baseline'), (element) => element.props && element.props['data-substeps-toggle'] === 't1-4')[0],
      );
      assert.equal(findAll(tree, (element) => element.props && element.props['data-substeps']).length, 1);

      // Deleted parent: the Host clears the children's `parent` when it removes
      // a node they pointed at, so they come back as ordinary top-level cards.
      const removed = fixtureBoard();
      const removedTrack = removed.board.tracks[0];
      removedTrack.nodes = removedTrack.nodes
        .filter((each) => each.id !== 't1-4')
        .map((each) => {
          if (each.id !== 't1-4a' && each.id !== 't1-4b') return each;
          const copy = { ...each };
          delete copy.parent;
          return copy;
        });
      board.setPayload(removed);
      tree = await board.refresh();
      assert.equal(findAll(tree, (element) => element.props && element.props['data-substeps']).length, 0, 'the open list closes');
      const removedCard = trackCard(tree, 'Baseline');
      assert.equal(labelled(removedCard, 'Expand card — Sweep LR').length, 1);
      assert.equal(labelled(removedCard, 'Expand card — Warm restart').length, 1);
      assert.equal(findAll(removedCard, (element) => element.props && element.props['data-substeps-toggle']).length, 0);

      // Moved parent: the client keeps the child in its own track; a parent id
      // that does not resolve in that track is ignored and the card stays
      // top-level (the Host refuses such a move unless the parent is cleared).
      const moved = fixtureBoard();
      const fromTrack = moved.board.tracks[0];
      const parentNode = fromTrack.nodes.filter((each) => each.id === 't1-4')[0];
      fromTrack.nodes = fromTrack.nodes.filter((each) => each.id !== 't1-4');
      moved.board.tracks[1].nodes.push(parentNode);
      board.setPayload(moved);
      tree = await board.refresh();
      assert.equal(findAll(tree, (element) => element.props && element.props['data-substeps']).length, 0);
      const movedCard = trackCard(tree, 'Baseline');
      assert.equal(labelled(movedCard, 'Expand card — Sweep LR').length, 1, 'the child stays in its own track');
      assert.equal(labelled(movedCard, 'Expand card — Tune schedule').length, 0, 'the moved parent left this track');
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

  test('the board opens folded, reveals its cards on Expand all, and never persists the fold', async () => {
    const key = 'exp-board-collapsed-all';
    const accesses = [];
    const store = {};
    const originalStorage = globalThis.localStorage;
    globalThis.localStorage = {
      getItem(name) {
        accesses.push(['get', name]);
        return Object.prototype.hasOwnProperty.call(store, name) ? store[name] : null;
      },
      setItem(name, value) {
        accesses.push(['set', name, String(value)]);
        store[name] = String(value);
      },
      removeItem(name) {
        accesses.push(['remove', name]);
        delete store[name];
      },
      clear() {
        accesses.push(['clear']);
      },
      key() {
        return null;
      },
    };
    const board = await renderBoard(fixtureBoard(), { folded: true });
    try {
      for (const name of ['Baseline', 'Scaling', 'Archive']) {
        const card = trackCard(board.tree, name);
        assert.ok(card, `${name} still renders its card`);
        assert.ok(textOf(card).includes(name), `${name}'s header is visible while folded`);
      }
      const baseline = textOf(trackCard(board.tree, 'Baseline'));
      assert.match(baseline, /7 nodes hidden/, 'the folded card counts every node, sub-steps included');
      assert.match(baseline, /3 Done/);
      assert.match(baseline, /2 Active/);
      assert.match(baseline, /1 Blocked/);
      assert.match(baseline, /1 Todo/);
      assert.match(textOf(trackCard(board.tree, 'Scaling')), /2 nodes hidden/);
      assert.match(textOf(trackCard(board.tree, 'Archive')), /0 nodes hidden/);
      assert.equal(
        labelledStarting(board.tree, 'Expand card — ').length,
        0,
        'the folded board paints no card tile',
      );
      assert.deepEqual(accesses.filter((entry) => entry[1] === key), [], 'the fold is not read or written on first paint');

      const expandAll = findAll(board.tree, (node) => node.type === 'button' && textOf(node) === 'Expand all')[0];
      assert.ok(expandAll, 'the header offers Expand all');
      const expanded = board.click(expandAll);
      assert.ok(labelledStarting(expanded, 'Expand card — ').length > 0, 'Expand all paints the card tiles');
      assert.equal(labelled(trackCard(expanded, 'Baseline'), 'Expand card — Tune schedule').length, 1);
      assert.equal(labelled(trackCard(expanded, 'Baseline'), 'Show all 5 nodes').length, 1);
      assert.equal(
        findAll(expanded, (node) => node.type === 'button' && textOf(node) === 'Collapse all').length,
        1,
        'the header toggle flips to Collapse all',
      );
      assert.deepEqual(accesses.filter((entry) => entry[1] === key), [], 'expanding does not persist the fold either');
    } finally {
      board.dispose();
      if (originalStorage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = originalStorage;
    }
  });
});

describe('kind badges and the track kind filter', () => {
  test('a kind renders as a localized badge on the tile, peek, track map and node page', async () => {
    const board = await renderBoard(kindBoard());
    try {
      const baseline = trackCard(board.tree, 'Baseline');
      const tile = labelled(baseline, 'Expand card — Tune schedule')[0];
      assert.ok(tile, 'the active node tile is on the board');
      const tileBadge = kindBadges(tile)[0];
      assert.ok(tileBadge, 'the tile carries a badge');
      assert.equal(tileBadge.props['data-kind'], 'run');
      assert.equal(textOf(tileBadge), 'Run');
      // Every node card is a bordered light card now, so the badge keeps its
      // own opaque tint; the status lives in the marker and its word instead.
      assert.equal(tileBadge.props.style.color, '#2d6bb7');
      assert.equal(tileBadge.props.style.background, '#e6eef7');
      assert.equal(tileBadge.props.style.border, '1px solid rgba(47, 111, 191, 0.45)');

      // Opening the tile adds the read panel, which carries the same badge
      // beside the status word.
      const peek = board.click(tile);
      assert.equal(
        kindBadges(trackCard(peek, 'Baseline')).filter((badge) => textOf(badge) === 'Run').length,
        2,
        'both the tile and the opened panel carry the run badge',
      );

      const trackPage = board.click(labelled(peek, 'Open track page — Baseline')[0]);
      const mini = labelled(trackPage, 'Open node page — Tune schedule')[0];
      assert.ok(mini, 'the track map shows the node');
      assert.equal(textOf(kindBadges(mini)[0]), 'Run', 'the track map card carries the badge');

      const nodePage = board.click(mini);
      const pageBadge = kindBadges(nodePage)[0];
      assert.ok(pageBadge, 'the node page header carries the badge');
      assert.equal(pageBadge.props['data-kind'], 'run');
      assert.equal(textOf(pageBadge), 'Run');
    } finally {
      board.dispose();
    }
  });

  test('the zh dictionary localizes every badge', async () => {
    const board = await renderBoard(kindBoard(), { locale: 'zh' });
    try {
      const baseline = trackCard(board.tree, 'Baseline');
      const zh = board.dicts['exp-board'].zh;
      const tile = labelled(baseline, zh.expand_node.replace('{title}', 'Tune schedule'))[0];
      assert.equal(textOf(kindBadges(tile)[0]), '單次 run');

      const trackPage = board.click(
        labelled(board.tree, zh.open_track.replace('{name}', 'Baseline'))[0],
      );
      const sweep = labelled(trackPage, zh.open_node.replace('{title}', 'Evaluate'))[0];
      assert.equal(textOf(kindBadges(sweep)[0]), '掃描');
      // The track map card is a white card, so the chip keeps its own tint.
      assert.equal(kindBadges(sweep)[0].props.style.color, '#7a4fb5');
      assert.equal(kindBadges(sweep)[0].props.style.background, '#efeaf6');
    } finally {
      board.dispose();
    }
  });

  test('every kind badge clears 4.5:1 on its card', async () => {
    // The same eight kinds on two mounts: the board overview cards and the
    // track map. Both are light NodeView cards now, so the badge always takes
    // its opaque tint branch; the ratio is measured against that tint.
    const payload = fixtureBoard();
    const kinds = ['setup', 'run', 'sweep', 'eval', 'comparison', 'incident', 'decision', 'deliverable'];
    const statuses = ['done', 'active', 'blocked', 'todo'];
    payload.board.tracks[0].nodes = kinds.map((kind, index) =>
      node(`k-${index}`, `Kind ${kind}`, statuses[index % statuses.length], { kind }),
    );
    payload.board.tracks = [payload.board.tracks[0]];

    const WHITE = '#ffffff';
    const board = await renderBoard(payload);
    try {
      const showAll = labelled(board.tree, 'Show all 8 nodes')[0];
      assert.ok(showAll, 'the kind track renders its reveal control');
      const tiles = labelledStarting(board.click(showAll), 'Expand card — ');
      assert.equal(tiles.length, 8, 'one tile per kind');

      tiles.forEach((tile, index) => {
        const kind = kinds[index];
        const status = statuses[index % statuses.length];
        const badge = kindBadges(tile)[0];
        assert.ok(badge, `${kind}: the tile carries a badge`);
        assert.match(badge.props.style.background, /^#[0-9a-f]{6}$/u, `${kind}: opaque tint on the card`);
        assert.ok(!badge.props.style.color.startsWith('var('), `${kind}: the tint keeps its foreground`);
        const ratio = contrastRatio(badge.props.style.color, badge.props.style.background);
        assert.ok(ratio >= 4.5, `${kind} on ${status}: ${ratio.toFixed(2)}:1`);
      });

      assert.deepEqual(
        tiles.map((tile) => textOf(kindBadges(tile)[0])),
        ['Setup', 'Run', 'Sweep', 'Eval', 'Compare', 'Incident', 'Decision', 'Deliverable'],
      );

      // The track page's map cards are the same NodeView, so they show the same
      // eight tints; these eight kinds sit on a flat track so the map does not
      // fold into chunks.
      const flat = await renderBoard(flatKindBoard());
      try {
        const trackPage = flat.click(labelled(flat.tree, 'Open track page — Flat kinds')[0]);
        const mapCards = labelledStarting(trackPage, 'Open node page — ');
        assert.equal(mapCards.length, 8, 'every kind is on the track map');
        mapCards.forEach((card) => {
          const badge = kindBadges(card)[0];
          assert.ok(badge, 'the map card carries a badge');
          const kind = badge.props['data-kind'];
          assert.match(badge.props.style.background, /^#[0-9a-f]{6}$/u, `${kind}: opaque tint on the card`);
          const ratio = contrastRatio(badge.props.style.color, badge.props.style.background);
          assert.ok(ratio >= 4.5, `${kind} on a map card: ${ratio.toFixed(2)}:1`);
        });
      } finally {
        flat.dispose();
      }
    } finally {
      board.dispose();
    }
  });

  test('a one-node track row and its node page show the badge', async () => {
    const board = await renderBoard(kindBoard());
    try {
      const delivery = board.click(labelled(board.tree, 'Open track page — Delivery')[0]);
      const row = labelled(delivery, 'Open node page — Ship report')[0];
      assert.ok(row, 'the one-node track uses a row');
      assert.equal(textOf(kindBadges(row)[0]), 'Deliverable');

      const nodePage = board.click(row);
      assert.equal(textOf(kindBadges(nodePage)[0]), 'Deliverable');
    } finally {
      board.dispose();
    }
  });

  test('a node without a kind renders no badge element at all', async () => {
    const board = await renderBoard(kindBoard());
    try {
      const trackPage = board.click(labelled(board.tree, 'Open track page — Baseline')[0]);
      const row = labelled(trackPage, 'Open node page — Train baseline')[0];
      assert.ok(row, 'the kind-less node is on the track map');
      assert.equal(kindBadges(row).length, 0, 'no empty badge span is rendered');

      const back = findAll(trackPage, (node) => node.type === 'button' && textOf(node) === 'Board')[0];
      assert.ok(back, 'the breadcrumb returns to the board');
      const boardPage = board.click(back);
      const showAll = labelled(trackCard(boardPage, 'Baseline'), 'Show all 5 nodes')[0];
      assert.ok(showAll, 'the reveal control exists');
      const expanded = board.click(showAll);
      const tile = labelled(trackCard(expanded, 'Baseline'), 'Expand card — Train baseline')[0];
      assert.ok(tile, 'the kind-less tile is visible after Show all');
      assert.equal(kindBadges(tile).length, 0, 'the kind-less tile has no badge');
    } finally {
      board.dispose();
    }
  });

  test('kind chips appear only for tracks with at least two kinds and filter the cards', async () => {
    const board = await renderBoard(kindBoard());
    try {
      const baselinePage = board.click(labelled(board.tree, 'Open track page — Baseline')[0]);
      const chips = kindChips(baselinePage);
      assert.deepEqual(
        chips.map((chip) => chip.props['data-kind']),
        ['', 'setup', 'run', 'sweep', 'decision'],
        'All plus only the kinds this track contains',
      );
      assert.deepEqual(chips.map(textOf), ['All', 'Setup', 'Run', 'Sweep', 'Decision']);
      assert.equal(chips[0].props['aria-pressed'], 'true', 'the All chip starts selected');
      assert.equal(labelledStarting(baselinePage, 'Open node page — ').length, 7);

      const sweep = kindChips(baselinePage).find((chip) => chip.props['data-kind'] === 'sweep');
      const filtered = board.click(sweep);
      assert.deepEqual(
        labelledStarting(filtered, 'Open node page — ').map((card) => card.props['aria-label']),
        ['Open node page — Evaluate'],
        'only sweep cards remain, so the graph has no hidden endpoints',
      );
      assert.equal(
        kindChips(filtered).find((chip) => chip.props['data-kind'] === 'sweep').props['aria-pressed'],
        'true',
      );
      assert.equal(
        kindChips(filtered).find((chip) => chip.props['data-kind'] === '').props['aria-pressed'],
        'false',
      );

      const all = kindChips(filtered).find((chip) => chip.props['data-kind'] === '');
      const restored = board.click(all);
      assert.equal(labelledStarting(restored, 'Open node page — ').length, 7, 'All restores every card');
    } finally {
      board.dispose();
    }
  });

  test('a single-kind track shows no chips and every mount starts from All', async () => {
    const board = await renderBoard(kindBoard());
    try {
      const scaling = board.click(labelled(board.tree, 'Open track page — Scaling')[0]);
      assert.equal(kindChips(scaling).length, 0, 'two eval nodes are still a single kind');
      assert.equal(labelledStarting(scaling, 'Open node page — ').length, 2);
    } finally {
      board.dispose();
    }

    // A fresh mount is what a page reload or a track switch produces: the
    // filter lives only in this component instance, never in the board data.
    const reloaded = await renderBoard(kindBoard());
    try {
      const baselinePage = reloaded.click(labelled(reloaded.tree, 'Open track page — Baseline')[0]);
      assert.equal(kindChips(baselinePage)[0].props['aria-pressed'], 'true', 'All is selected on mount');

      const sweep = kindChips(baselinePage).find((chip) => chip.props['data-kind'] === 'sweep');
      const filtered = reloaded.click(sweep);
      assert.equal(labelledStarting(filtered, 'Open node page — ').length, 1);
      assert.equal(
        kindChips(filtered)[0].props['aria-pressed'],
        'false',
        'the filter is not the default state',
      );
    } finally {
      reloaded.dispose();
    }
  });
});

describe('one recursive layer: every page below the overview', () => {
  /** Every NodeView root, in document order. */
  function nodeViews(tree) {
    return findAll(tree, (element) => element.props && typeof element.props['data-node-view'] === 'string');
  }

  /** The sub-step toggle of one node in the current tree. */
  function toggleOf(tree, nodeId) {
    const toggle = findAll(
      tree,
      (element) => element.props && element.props['data-substeps-toggle'] === nodeId,
    )[0];
    assert.ok(toggle, `the ${nodeId} sub-step control exists`);
    return toggle;
  }

  function openTrack(board, name) {
    const link = labelled(board.tree, `Open track page — ${name}`);
    assert.equal(link.length, 1);
    return board.click(link[0]);
  }

  /** The class names and text runs of a subtree, in document order. */
  function shapeOf(view) {
    const classes = [];
    const texts = [];
    walk(view, (node) => {
      if (node.type === '#text') texts.push(node.text);
      if (node.props && typeof node.props.className === 'string') classes.push(node.props.className);
    });
    return { classes, texts };
  }

  /** One node's own fields (not its descendants'), in document order. */
  function ownFields(view) {
    const out = [];
    const visit = (node) => {
      if (!node) return;
      if (node.props && typeof node.props['data-node-field'] === 'string') {
        out.push(node.props['data-node-field']);
      }
      if (node.props && typeof node.props['data-substeps'] === 'string') return;
      const children = node.props && Array.isArray(node.props.children) ? node.props.children : [];
      children.forEach(visit);
    };
    visit(view);
    return out;
  }

  test('a 20-level track is one card tree: no map, no fold rows, one dependency arrow per link', async () => {
    const board = await renderBoard(deepChainBoard());
    try {
      const trackPage = openTrack(board, 'Deep chain');
      assert.equal(foldRows(trackPage).length, 0, 'the chunked mini map is gone');
      assert.equal(labelled(trackPage, 'Expand all levels').length, 0);
      assert.equal(labelled(trackPage, 'Collapse all levels').length, 0);
      assert.equal(nodeViews(trackPage).length, 20, 'every forest root is a card');
      const box = treeBox(trackPage);
      assert.equal(box.props['data-layer-nodes'], '20');
      assert.equal(box.props['data-layer-edges'], '19', 'one arrow per chain dependency');
      assert.equal(edgeBox(trackPage).props['data-edge-expected'], '19');
      assert.equal(
        edgeBox(trackPage).props['data-edge-count'],
        '0',
        'a stub render has no geometry; the browser capture proves the measured count',
      );
      assert.equal(
        box.props['data-layer-edge-sources'].split(',').length,
        19,
        'every arrow names the status of the node it leaves',
      );
      assert.equal(box.props['data-layer-edge-sources'].split(',')[0], 'done');
    } finally {
      board.dispose();
    }
  });

  test('the same object shows the same card tree on the track page and on its own page', async () => {
    const board = await renderBoard(treeBoard());
    try {
      // The track root: the object is the track, whose only forest root is t1-1.
      const trackPage = openTrack(board, 'Nested');
      // The node page of that same root: the object is the node itself.
      const nodePage = board.click(labelled(trackPage, 'Open node page — Root')[0]);

      const onTrack = nodeViews(trackPage);
      const onNode = nodeViews(nodePage);
      assert.deepEqual(
        onNode.map((view) => view.props['data-node-view']),
        onTrack.map((view) => view.props['data-node-view']),
        'the same cards in the same order',
      );
      onTrack.forEach((view, index) => {
        assert.deepEqual(shapeOf(onNode[index]).classes, shapeOf(view).classes, 'the same className sequence');
        assert.deepEqual(shapeOf(onNode[index]).texts, shapeOf(view).texts, 'the same text runs');
        assert.deepEqual(ownFields(onNode[index]), ownFields(view), 'the same fields in the same order');
        assert.equal(onNode[index].props.style.padding, view.props.style.padding);
        assert.equal(onNode[index].props.style.borderRadius, view.props.style.borderRadius);
        assert.equal(onNode[index].props.style.background, view.props.style.background);
      });
      // Font tokens are shared by both pages (they read the same scale).
      const titleOf = (view) =>
        findAll(view, (element) => element.props && element.props['data-node-field'] === 'title')[0];
      assert.deepEqual(
        onNode.map((view) => titleOf(view).props.style.fontSize),
        onTrack.map((view) => titleOf(view).props.style.fontSize),
      );
      assert.deepEqual(treeBox(nodePage).props['data-layer-nodes'], treeBox(trackPage).props['data-layer-nodes']);
      assert.equal(
        treeBox(nodePage).props['data-layer-edges'],
        treeBox(trackPage).props['data-layer-edges'],
        'both pages draw the same arrows',
      );
      assert.ok(edgeBox(nodePage), 'the node page mounts the arrow layer too');
    } finally {
      board.dispose();
    }
  });

  test('the arrow layer carries one arrow per visible relation, at every depth', async () => {
    const board = await renderBoard(layerEdgesBoard());
    try {
      const trackPage = openTrack(board, 'Edges');
      // Roots Alpha and Beta, plus Alpha's two sub-steps.
      assert.deepEqual(
        nodeViews(trackPage).map((view) => view.props['data-node-view']),
        ['e-1', 'e-3', 'e-4', 'e-2'],
      );
      assert.equal(treeBox(trackPage).props['data-layer-edges'], '4');
      assert.equal(
        treeBox(trackPage).props['data-layer-edge-sources'],
        'done,done,active,done',
        'parent arrows take the parent status; the dependency arrow follows Beta',
      );

      // On Beta's own page only Beta is visible, so its dependency on Alpha has
      // no visible source and draws nothing at all.
      const betaPage = board.click(labelled(trackPage, 'Open node page — Beta')[0]);
      assert.equal(nodeViews(betaPage).length, 1);
      assert.equal(treeBox(betaPage).props['data-layer-edges'], '0');
      assert.equal(edgeBox(betaPage), undefined, 'no relation, no arrow layer');

      // Alpha's page: two parent arrows, then the third level's own arrow once
      // its parent is opened.
      const alphaPage = board.click(labelled(trackPage, 'Open node page — Alpha')[0]);
      assert.equal(treeBox(alphaPage).props['data-layer-edges'], '2');
      assert.deepEqual(
        nodeViews(alphaPage).map((view) => view.props['data-node-view']),
        ['e-1', 'e-3', 'e-4'],
      );
      const deeper = board.click(toggleOf(alphaPage, 'e-3'));
      assert.deepEqual(
        nodeViews(deeper).map((view) => view.props['data-node-view']),
        ['e-1', 'e-3', 'e-5', 'e-4'],
        'the third level renders inside its parent card',
      );
      assert.equal(nodeViews(deeper).filter((view) => view.props['data-node-view'] === 'e-5')[0].props['data-depth'], '2');
      assert.equal(treeBox(deeper).props['data-layer-edges'], '3', 'the third level has its own arrow');
      assert.equal(treeBox(deeper).props['data-layer-edge-sources'], 'done,todo,done');
      assert.equal(edgeBox(deeper).props['data-edge-expected'], '3');

      // Collapsing hides the third level and its arrow with it.
      const collapsed = board.click(toggleOf(deeper, 'e-3'));
      assert.equal(treeBox(collapsed).props['data-layer-edges'], '2');
      const reopened = board.click(toggleOf(collapsed, 'e-3'));
      assert.equal(treeBox(reopened).props['data-layer-edges'], '3');

      // A leaf with no dependency mounts no arrow layer at all.
      const leafPage = board.click(labelled(reopened, 'Open node page — Epsilon')[0]);
      assert.equal(treeBox(leafPage).props['data-layer-edges'], '0');
      assert.equal(edgeBox(leafPage), undefined, 'no empty svg is left behind');
    } finally {
      board.dispose();
    }
  });

  test('page-level text never clips: no nowrap + ellipsis inside the layer', async () => {
    const board = await renderBoard(treeBoard());
    try {
      const nodePage = board.click(labelled(openTrack(board, 'Nested'), 'Open node page — Root')[0]);
      const treeElement = treeBox(nodePage);
      const offenders = findAll(
        treeElement,
        (element) =>
          element.props &&
          element.props.style &&
          element.props['data-node-field'] !== 'id' &&
          element.props.style.whiteSpace === 'nowrap' &&
          element.props.style.textOverflow === 'ellipsis',
      );
      assert.deepEqual(
        offenders.map((element) => element.props['data-node-field'] || element.type),
        [],
        'a card on the page wraps its own text instead of clipping it',
      );
      // The id stays a single line on purpose, but it is a short token, not page copy.
      const title = findAll(
        nodePage,
        (element) => element.props && element.props['data-node-field'] === 'title',
      )[0];
      assert.equal(title.props.style.whiteSpace, 'pre-wrap');
      assert.equal(title.props.style.overflowWrap, 'anywhere');
      const summary = findAll(
        nodePage,
        (element) => element.props && element.props['data-node-field'] === 'summary',
      )[0];
      assert.equal(summary.props.style.whiteSpace, 'pre-wrap');
      // A track page's cards wrap the same way.
      const trackPage = openTrack(board, 'Nested');
      const trackTitle = findAll(
        trackPage,
        (element) => element.props && element.props['data-node-field'] === 'title',
      )[0];
      assert.equal(trackTitle.props.style.whiteSpace, 'pre-wrap');
    } finally {
      board.dispose();
    }
  });

  test('sections are cards of the layer, and the detail inside one has no frame', async () => {
    const board = await renderBoard(treeBoard());
    try {
      const nodePage = board.click(labelled(openTrack(board, 'Nested'), 'Open node page — Root')[0]);
      const sections = findAll(
        nodePage,
        (element) => element.props && typeof element.props['data-section'] === 'string',
      );
      assert.deepEqual(
        sections.map((section) => section.props['data-section']),
        ['detail', 'comments', 'next', 'relations', 'history'],
        'every node section is its own card',
      );
      sections.forEach((section) => {
        assert.equal(section.props.style.background, 'var(--dsw-alias-bg-layer-3, rgba(127, 127, 127, 0.14))');
        assert.match(section.props.style.border, /^1px solid /u);
        assert.equal(section.props.style.borderRadius, 8);
        assert.equal(section.props.style.padding, '12px 14px');
        assert.ok(Number(section.props.style.marginLeft) > 0, 'indented so it reads as content of the card above');
        assert.equal(section.props.style.minWidth, 0, 'a wide table can scroll inside its card');
      });
      // A track root shows the same kind of section card (its history).
      const trackPage = openTrack(board, 'Nested');
      assert.deepEqual(
        findAll(trackPage, (element) => element.props && typeof element.props['data-section'] === 'string').map(
          (section) => section.props['data-section'],
        ),
        ['history'],
      );
      // The detail text itself stays unframed (#23).
      const detailCard = sections.filter((section) => section.props['data-section'] === 'detail')[0];
      const detailText = findAll(
        detailCard,
        (element) =>
          element.type === 'div' && element.props.style && element.props.style.whiteSpace === 'pre-wrap' && element.props.style.width === '100%',
      )[0];
      assert.ok(detailText, 'the detail body is there');
      assert.equal(detailText.props.style.background, undefined);
      assert.equal(detailText.props.style.border, undefined);
      assert.equal(detailText.props.style.maxHeight, undefined);
    } finally {
      board.dispose();
    }
  });

  test('an empty track renders the layer header and no card tree', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const trackPage = openTrack(board, 'Archive');
      assert.equal(treeBox(trackPage), undefined, 'nothing to draw, no empty tree box');
      assert.equal(edgeBox(trackPage), undefined);
      assert.match(textOf(trackPage), /Archive/);
      assert.match(textOf(trackPage), /No nodes in this track yet/);
      assert.equal(labelled(trackPage, 'Add a card — Archive').length, 1, 'the track root can still take a card');
    } finally {
      board.dispose();
    }
  });

  test('client.js keeps no per-page layout branch', () => {
    const source = readFileSync(CLIENT, 'utf8');
    // The two page components are gone; a track page and a node page are one view.
    assert.doesNotMatch(source, /\b(TrackPage|NodePage|TrackGraph)\b/);
    // No branch may pick a layout by page depth or by a page-kind flag.
    assert.doesNotMatch(source, /\bdepth\s*===?\s*[23]\b/);
    assert.doesNotMatch(source, /\blevel\s*===?\s*[23]\b/);
    assert.doesNotMatch(source, /\bis(?:Track|Node)Page\b/);
    // Allowed exceptions, by design:
    //  - Level 0 keeps its own card layout (TrackCard / NodePill / NodePeek);
    //  - `object.kind` chooses the header words and which node/forest is the root;
    //  - `depth % 2` and the depth table pick a card's background tier, padding
    //    and radius — never which fields or which layout is drawn.
    assert.equal((source.match(/object\.kind/g) || []).length >= 1, true);
    assert.equal((source.match(/atNode \|\| atTrack/g) || []).length, 1, 'one router branch renders both pages');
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
    const add = labelledStarting(trackPage, 'Add a card — ');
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
      assert.equal(labelledStarting(board.tree, 'Add a card').length, 0);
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
      assert.equal(opened.add.props['aria-label'], 'Add a card — Baseline');
      assert.match(textOf(opened.add), /Add a card/);

      const button = labelledStarting(opened.tree, 'Add a card — ')[0];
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

  test('a refresh asked for during an in-flight poll runs once that poll settles', async () => {
    const created = node('t1-6', 'New card', 'active', { summary: 'Appended at the end' });
    let reads = 0;
    let releasePoll = null;
    let stateInFlight = 0;
    let peakStateInFlight = 0;
    /** Count a state request as in flight until its response is handed back. */
    const stateRequest = (work) => {
      stateInFlight += 1;
      peakStateInFlight = Math.max(peakStateInFlight, stateInFlight);
      const done = () => {
        stateInFlight -= 1;
      };
      return work().then(
        (value) => {
          done();
          return value;
        },
        (error) => {
          done();
          throw error;
        },
      );
    };

    const board = await renderBoard(fixtureBoard(), {
      fetch: (url, options) => {
        if (options && options.method === 'POST') {
          return Promise.resolve(jsonResponse({ ok: true, track: 'track1', node: created }));
        }
        reads += 1;
        if (reads === 1) return stateRequest(async () => jsonResponse(fixtureBoard()));
        // The stand-in for a 3 s poll that is already on the wire.
        if (reads === 2) {
          return stateRequest(
            () =>
              new Promise((resolve) => {
                releasePoll = () => resolve(jsonResponse(fixtureBoard()));
              }),
          );
        }
        return stateRequest(async () => jsonResponse(payloadWithNode(created)));
      },
    });
    try {
      // Leave one state request in flight before the create response arrives.
      const overview = await board.refresh();
      assert.equal(reads, 2, 'the second state request is the one in flight');

      // A second refresh on the same in-flight poll (this one from the header
      // control, the later one from the create callback) must coalesce with
      // the create's request: two refreshes, one follow-up request.
      const queued = await board.refresh();
      assert.equal(reads, 2, 'a queued refresh does not start a request');

      const openTrack = labelled(queued, 'Open track page — Baseline');
      assert.equal(openTrack.length, 1);
      const trackPage = board.click(openTrack[0]);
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
      board.click(create);
      const settled = await board.settle();

      // The create callback asked for a refresh; it must wait for the poll
      // instead of starting a second request or being dropped.
      assert.equal(reads, 2, 'no second state request while one is in flight');
      assert.match(textOf(settled), /Created t1-6/);
      assert.equal(
        findAll(settled, (element) => element.props && element.props['data-node-id'] === 't1-6').length,
        0,
        'the confirmation is up before the new card is in the payload',
      );

      releasePoll();
      const refreshed = await board.settle();

      assert.equal(reads, 3, 'the two held refreshes coalesce into one follow-up request');
      assert.equal(peakStateInFlight, 1, 'state requests never overlap');
      assert.equal(
        findAll(refreshed, (element) => element.props && element.props['data-node-id'] === 't1-6').length,
        1,
        'the new card lands with the held refresh',
      );
    } finally {
      board.dispose();
      if (releasePoll) releasePoll();
    }
  });

  test('dispose drops a refresh that was waiting on an in-flight poll', async () => {
    let reads = 0;
    let releasePoll = null;
    const board = await renderBoard(fixtureBoard(), {
      fetch: () => {
        reads += 1;
        if (reads === 1) return jsonResponse(fixtureBoard());
        return new Promise((resolve) => {
          releasePoll = () => resolve(jsonResponse(fixtureBoard()));
        });
      },
    });
    try {
      await board.refresh();
      await board.refresh();
      assert.equal(reads, 2, 'the second state request is still the only one in flight');

      board.dispose();
      releasePoll();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(reads, 2, 'a disposed page never sends the held refresh');
    } finally {
      board.dispose();
      if (releasePoll) releasePoll();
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
      const add = labelledStarting(trackPage, '新增卡片 — ');
      assert.equal(add.length, 1);
      assert.equal(add[0].props['aria-label'], '新增卡片 — 「Baseline」');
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

describe('label in name (WCAG 2.5.3)', () => {
  /**
   * The visible label of a control whose whole content is plain text. Leading
   * and trailing decoration glyphs (`+`, chevrons, em arrows) are not words.
   */
  function plainVisibleLabel(node) {
    const children = node.props && Array.isArray(node.props.children) ? node.props.children : [];
    if (children.length === 0) return '';
    if (!children.every((child) => child && child.type === '#text')) return '';
    return children
      .map((child) => child.text)
      .join(' ')
      .replace(/\s+/gu, ' ')
      .replace(/^[+\u2039\u203a\u25b8\u25be\u2715\u2192\s]+|[+\u2039\u203a\u25b8\u25be\u2715\u2192\s]+$/gu, '')
      .trim();
  }

  /** Buttons and links that carry both an aria-label and a plain visible label. */
  function labelledTextControls(tree) {
    const controls = [];
    walk(tree, (node) => {
      if (!node.props || typeof node.props['aria-label'] !== 'string') return;
      const isControl =
        node.type === 'button' ||
        node.type === 'a' ||
        node.props.role === 'button' ||
        node.props.role === 'link';
      if (!isControl) return;
      const visible = plainVisibleLabel(node);
      if (visible) controls.push({ visible, ariaLabel: node.props['aria-label'] });
    });
    return controls;
  }

  /** WCAG 2.5.3: the accessible name contains the visible label text. */
  function assertLabelInName(tree, page) {
    const offenders = labelledTextControls(tree).filter(
      ({ visible, ariaLabel }) => !ariaLabel.includes(visible),
    );
    assert.deepEqual(offenders, [], `${page}: every aria-label contains its visible text`);
  }

  function openTrack(board, prefix) {
    const link = labelled(board.tree, `${prefix}Baseline`);
    assert.equal(link.length, 1, 'the Baseline track link is on the board');
    return board.click(link[0]);
  }

  /** The add-card control, found by its visible words rather than its label. */
  function addCardControl(trackPage, visible) {
    const matches = findAll(
      trackPage,
      (node) => node.type === 'button' && textOf(node).includes(visible),
    );
    assert.equal(matches.length, 1, `one "${visible}" button on the track page`);
    return matches[0];
  }

  test('the track add button starts with the visible "Add a card", then names the track', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const trackPage = openTrack(board, 'Open track page — ');
      const add = addCardControl(trackPage, 'Add a card');
      assert.equal(add.props['aria-label'], 'Add a card — Baseline');
      assert.match(textOf(add), /Add a card/);
      assert.ok(add.props['aria-label'].startsWith('Add a card'), 'the visible words come first');
      assert.ok(add.props['aria-label'].includes('Baseline'));
    } finally {
      board.dispose();
    }
  });

  test('the Chinese track add button starts with 新增卡片 and quotes the track', async () => {
    const board = await renderBoard(fixtureBoard(), { locale: 'zh' });
    try {
      const trackPage = openTrack(board, '開啟 track 頁面 — ');
      const add = addCardControl(trackPage, '新增卡片');
      assert.equal(add.props['aria-label'], '新增卡片 — 「Baseline」');
      assert.match(textOf(add), /新增卡片/);
      assert.ok(add.props['aria-label'].startsWith('新增卡片'), 'the visible words come first');
    } finally {
      board.dispose();
    }
  });

  test('every plain-text control on the English pages keeps its visible label in the name', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const overview = board.tree;
      const trackPage = openTrack(board, 'Open track page — ');
      const addForm = board.click(addCardControl(trackPage, 'Add a card'));
      const nodePage = board.click(labelled(trackPage, 'Open node page — Tune schedule')[0]);

      assertLabelInName(overview, 'board page');
      assertLabelInName(trackPage, 'track page');
      assertLabelInName(addForm, 'add-card form');
      assertLabelInName(nodePage, 'node page');
    } finally {
      board.dispose();
    }
  });

  test('every plain-text control on the Chinese pages keeps its visible label in the name', async () => {
    const board = await renderBoard(fixtureBoard(), { locale: 'zh' });
    try {
      const overview = board.tree;
      const trackPage = openTrack(board, '開啟 track 頁面 — ');
      const addForm = board.click(addCardControl(trackPage, '新增卡片'));
      const nodePage = board.click(labelled(trackPage, '開啟節點頁面 — Tune schedule')[0]);

      assertLabelInName(overview, 'board page');
      assertLabelInName(trackPage, 'track page');
      assertLabelInName(addForm, 'add-card form');
      assertLabelInName(nodePage, 'node page');
    } finally {
      board.dispose();
    }
  });
});

describe('inline detail images', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  const IMAGE_ID = 'c414cd0e204de974';
  const UPLOAD_ID = 'feedfacecafebeef';

  /** The node `t1-4` payload with this ticket's detail/images fields. */
  function imageBoard(extra = {}) {
    const payload = fixtureBoard();
    const target = payload.board.tracks[0].nodes.find((each) => each.id === 't1-4');
    payload.board.tracks[0].nodes[0].images = [];
    target.detail = 'tried LR 1e-4';
    Object.assign(target, extra);
    return payload;
  }

  function openNodePage(board) {
    const openTrack = labelled(board.tree, 'Open track page — Baseline');
    assert.equal(openTrack.length, 1);
    const trackPage = board.click(openTrack[0]);
    const openNode = labelled(trackPage, 'Open node page — Tune schedule');
    assert.equal(openNode.length, 1);
    return board.click(openNode[0]);
  }

  function detailTextarea(tree) {
    return findAll(tree, (element) => element.type === 'textarea' && element.props.maxLength === 4000)[0];
  }

  function editButton(tree) {
    return findAll(tree, (element) => element.type === 'button' && element.props.title === 'Edit')[0];
  }

  function imageFile(overrides = {}) {
    return {
      name: 'shot.png',
      type: 'image/png',
      size: PNG.length,
      arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength),
      ...overrides,
    };
  }

  test('parses ![alt](asset:<id>) into an inline image with plain flow styles', async () => {
    const payload = imageBoard({
      detail: `tried LR 1e-4\n![val loss curve](asset:${IMAGE_ID})\nwarm restart`,
      images: [{ id: IMAGE_ID, label: 'stored label', added_at: NOW }],
    });
    const board = await renderBoard(payload);
    try {
      const page = openNodePage(board);
      assert.match(textOf(page), /tried LR 1e-4/);
      assert.match(textOf(page), /warm restart/);

      const images = findAll(page, (element) => element.type === 'img');
      assert.equal(images.length, 1);
      assert.equal(images[0].props.src, `/exp-board/asset?id=${IMAGE_ID}`);
      assert.equal(images[0].props.alt, 'val loss curve');
      const style = images[0].props.style;
      assert.equal(style.display, 'block');
      assert.equal(style.maxWidth, '100%');
      assert.equal(style.height, 'auto');
      assert.equal(style.margin, '10px 0');
      assert.equal('maxHeight' in style, false);
      assert.equal('background' in style, false);
      assert.equal('border' in style, false);
      assert.equal('borderRadius' in style, false);
      assert.match(textOf(findAll(page, (element) => element.type === 'figcaption')[0]), /val loss curve/);
    } finally {
      board.dispose();
    }
  });

  test('an unknown asset id becomes an error line and never throws', async () => {
    const payload = imageBoard({
      detail: 'before ![missing](asset:aaaaaaaaaaaaaaaa) after',
      images: [],
    });
    const board = await renderBoard(payload);
    try {
      const page = openNodePage(board);
      assert.equal(findAll(page, (element) => element.type === 'img').length, 0);
      assert.match(textOf(page), /Image aaaaaaaaaaaaaaaa does not exist on this node/);
    } finally {
      board.dispose();
    }
  });

  test('http, javascript and raw HTML in detail stay plain text', async () => {
    const payload = imageBoard({
      detail: '![a](http://example.com/a.png)\n![b](javascript:alert(1))\n<img src=x onerror=1>',
      images: [],
    });
    const board = await renderBoard(payload);
    try {
      const page = openNodePage(board);
      assert.equal(findAll(page, (element) => element.type === 'img').length, 0);
      const text = textOf(page);
      assert.match(text, /http:\/\/example\.com\/a\.png/);
      assert.match(text, /javascript:alert\(1\)/);
      assert.match(text, /<img src=x onerror=1>/);
    } finally {
      board.dispose();
    }
  });

  test('the bottom gallery is gone; an unembedded image is one collapsed row', async () => {
    const payload = imageBoard({
      detail: 'plain text',
      images: [{ id: IMAGE_ID, label: 'orphan', added_at: NOW }],
    });
    const board = await renderBoard(payload);
    try {
      let page = openNodePage(board);
      const text = textOf(page);
      assert.match(text, /1 image not embedded/);
      assert.doesNotMatch(text, /Images/);
      assert.equal(findAll(page, (element) => element.type === 'img').length, 0);

      page = board.click(labelled(page, '1 image not embedded')[0]);
      const images = findAll(page, (element) => element.type === 'img');
      assert.equal(images.length, 1);
      assert.equal(images[0].props.src, `/exp-board/asset?id=${IMAGE_ID}`);
    } finally {
      board.dispose();
    }
  });

  test('paste uploads an image and inserts its syntax at the cursor', async () => {
    const payload = imageBoard({ detail: 'before\nafter', images: [] });
    let posted = null;
    const board = await renderBoard(payload, {
      fetch: async (url, options) => {
        if (url !== '/exp-board/image') return jsonResponse(payload);
        posted = JSON.parse(options.body);
        return jsonResponse({
          ok: true,
          node: 't1-4',
          image: { id: UPLOAD_ID, label: 'shot', added_at: NOW },
          count: 1,
        });
      },
    });
    try {
      let page = openNodePage(board);
      page = board.click(editButton(page));

      const input = findAll(page, (element) => element.type === 'input' && element.props.type === 'file')[0];
      assert.ok(input, 'the editor has a file picker');
      assert.equal(input.props.accept, 'image/png,image/jpeg,image/gif,image/webp');
      assert.equal(input.props.multiple, true);

      const textarea = detailTextarea(page);
      assert.ok(textarea, 'the editor textarea is open');
      let prevented = false;
      textarea.props.onPaste({
        clipboardData: {
          items: [
            { kind: 'string', type: 'text/plain', getAsFile: () => null },
            { kind: 'file', type: 'image/png', getAsFile: () => imageFile() },
          ],
        },
        target: { selectionStart: 7, selectionEnd: 7 },
        preventDefault: () => {
          prevented = true;
        },
      });
      assert.equal(prevented, true, 'an image paste is handled, not typed as text');
      const settled = await board.renderer.settle();

      assert.ok(posted, 'the image route was called');
      assert.equal(posted.node, 't1-4');
      assert.equal(posted.label, 'shot');
      assert.match(posted.data, /^data:image\/png;base64,/u);
      assert.equal(detailTextarea(settled).props.value, `before\n![shot](asset:${UPLOAD_ID})after`);
      assert.match(textOf(settled), /Added 1 image \(1 \/ 8\)/);
    } finally {
      board.dispose();
    }
  });

  test('a file name containing brackets still inserts parseable syntax', async () => {
    const payload = imageBoard({ detail: 'before\nafter', images: [] });
    const board = await renderBoard(payload, {
      fetch: async (url) => {
        if (url !== '/exp-board/image') return jsonResponse(payload);
        return jsonResponse({
          ok: true,
          node: 't1-4',
          image: { id: UPLOAD_ID, label: 'a［b］c', added_at: NOW },
          count: 1,
        });
      },
    });
    let inserted = '';
    try {
      let page = openNodePage(board);
      page = board.click(editButton(page));
      detailTextarea(page).props.onPaste({
        clipboardData: {
          items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile({ name: 'a[b]c.png' }) }],
        },
        target: { selectionStart: 7, selectionEnd: 7 },
        preventDefault: () => {},
      });
      const settled = await board.renderer.settle();
      inserted = detailTextarea(settled).props.value;
      assert.equal(inserted, `before\n![a［b］c](asset:${UPLOAD_ID})after`, 'brackets cannot break the alt');
    } finally {
      board.dispose();
    }

    const rendered = await renderBoard(
      imageBoard({
        detail: inserted,
        images: [{ id: UPLOAD_ID, label: 'a]b', added_at: NOW }],
      }),
    );
    try {
      const page = openNodePage(rendered);
      const images = findAll(page, (element) => element.type === 'img');
      assert.equal(images.length, 1, 'the inserted syntax parses back into an image');
      assert.equal(images[0].props.src, `/exp-board/asset?id=${UPLOAD_ID}`);
    } finally {
      rendered.dispose();
    }
  });

  test('a bad type, an oversized image and a full node are blocked before any request', async () => {
    const cases = [
      { file: imageFile({ name: 'note.txt', type: 'text/plain', size: 8 }), message: /Only PNG, JPEG, GIF and WebP/ },
      {
        file: imageFile({ name: 'huge.png', size: 4 * 1024 * 1024 + 1, arrayBuffer: async () => PNG.buffer }),
        message: /larger than 4 MiB/,
      },
    ];
    for (const item of cases) {
      const payload = imageBoard({ detail: 'keep me', images: [] });
      const board = await renderBoard(payload);
      try {
        let page = openNodePage(board);
        page = board.click(editButton(page));
        detailTextarea(page).props.onPaste({
          clipboardData: { items: [{ kind: 'file', type: item.file.type === 'text/plain' ? 'image/bmp' : item.file.type, getAsFile: () => item.file }] },
          target: { selectionStart: 0, selectionEnd: 0 },
          preventDefault: () => {},
        });
        const settled = await board.renderer.settle();
        assert.equal(board.fetches.filter((request) => request.url === '/exp-board/image').length, 0);
        assert.match(textOf(settled), item.message);
        assert.equal(detailTextarea(settled).props.value, 'keep me');
      } finally {
        board.dispose();
      }
    }

    const full = imageBoard({
      detail: 'keep me',
      images: Array.from({ length: 8 }, (_, index) => ({
        id: `${String(index).repeat(16)}`.slice(0, 16),
        label: `image ${index}`,
        added_at: NOW,
      })),
    });
    const board = await renderBoard(full);
    try {
      let page = openNodePage(board);
      page = board.click(editButton(page));
      detailTextarea(page).props.onPaste({
        clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile() }] },
        target: { selectionStart: 0, selectionEnd: 0 },
        preventDefault: () => {},
      });
      const settled = await board.renderer.settle();
      assert.equal(board.fetches.filter((request) => request.url === '/exp-board/image').length, 0);
      assert.match(textOf(settled), /already has 8 images/);
      assert.equal(detailTextarea(settled).props.value, 'keep me');
    } finally {
      board.dispose();
    }
  });
});

describe('event log trim notice', () => {
  /** Open the Baseline track page from the overview. */
  function openTrackPage(board, prefix = 'Open track page — ') {
    const openTrack = labelled(board.tree, `${prefix}Baseline`);
    assert.equal(openTrack.length, 1, 'the Baseline track link is on the board');
    return board.click(openTrack[0]);
  }

  /** The fixture payload carrying a trimmed board-wide event log. */
  function trimmedPayload(kept, total) {
    const payload = fixtureBoard();
    payload.board.events_kept = kept;
    payload.board.events_total = total;
    return payload;
  }

  /** The history footer's trim line, or '' when the log was never trimmed. */
  function trimFooter(tree) {
    return findAll(tree, (node) => node.props && node.props['data-history-trim'] === 'true')
      .map((node) => textOf(node))[0] || '';
  }

  // The history block lives on the track page and the node page, so the
  // board-wide trim notice sits in its footer there.
  test('the track page footer says how many oldest events the 200 cap dropped', async () => {
    const board = await renderBoard(trimmedPayload(200, 243));
    try {
      const trackPage = openTrackPage(board);
      assert.equal(trimFooter(trackPage), 'Board log: 200 of 243 events kept · oldest 43 trimmed');
      // Directly under the history rows, inside the same block.
      assert.match(textOf(trackPage), /History[\s\S]*Board log: 200 of 243 events kept/);
    } finally {
      board.dispose();
    }
  });

  test('the node page footer carries the same board-wide count', async () => {
    const board = await renderBoard(trimmedPayload(200, 243));
    try {
      const nodePage = openNodePage(board, 'Tune schedule');
      assert.equal(trimFooter(nodePage), 'Board log: 200 of 243 events kept · oldest 43 trimmed');
    } finally {
      board.dispose();
    }
  });

  test('its Chinese wording names the kept and dropped counts', async () => {
    const board = await renderBoard(trimmedPayload(200, 243), { locale: 'zh' });
    try {
      const trackPage = openTrackPage(board, '開啟 track 頁面 — ');
      assert.equal(trimFooter(trackPage), '看板事件紀錄：保留 200 / 243 筆 · 最舊 43 筆已裁掉');
    } finally {
      board.dispose();
    }
  });

  test('a board under the cap renders no trim footer at all', async () => {
    const payload = fixtureBoard();
    payload.board.events_kept = 2;
    payload.board.events_total = 2;
    const board = await renderBoard(payload);
    try {
      const trackPage = openTrackPage(board);
      assert.equal(trimFooter(trackPage), '');
      assert.doesNotMatch(textOf(trackPage), /oldest 0 trimmed/);
    } finally {
      board.dispose();
    }
  });

  test('an older payload without event counts prints nothing new', async () => {
    // No events_kept / events_total: the client must fall back to the events it
    // got and never invent a trim.
    const board = await renderBoard(fixtureBoard());
    try {
      const trackPage = openTrackPage(board);
      assert.equal(trimFooter(trackPage), '');
    } finally {
      board.dispose();
    }
  });
});


describe('action buttons (#70)', () => {
  const PRIMARY = 'var(--dsw-static-blue-600, #2563eb)';
  const SECONDARY_BG = 'var(--dsw-alias-bg-layer-3, rgba(127, 127, 127, 0.14))';
  const BORDER = 'var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.12))';
  const TEXT = 'var(--dsw-alias-label-primary, #1f2328)';
  const TEXT3 = 'var(--dsw-alias-label-tertiary, #6e7781)';

  function buttonByText(tree, label) {
    return findAll(tree, (node) => node.type === 'button' && textOf(node).trim() === label)[0];
  }

  test('Edit / Save / Cancel carry a surface instead of body-copy text', async () => {
    const board = await renderBoard(boardWithDetail('some detail'));
    try {
      const page = openNodePage(board, 'Tune schedule');
      const edit = buttonByText(page, 'Edit');
      assert.ok(edit, 'the detail edit button is on the node page');
      assert.equal(edit.props.style.background, PRIMARY, 'Edit is the primary action');
      assert.equal(edit.props.style.color, '#fff', 'white on #2563eb is 5.17:1');
      assert.equal(edit.props.style.border, '1px solid transparent');
      assert.equal(edit.props.style.fontSize, 13, 'body type, not the old meta size');
      assert.equal(edit.props.style.lineHeight, 1.2);
      assert.equal(edit.props.style.minHeight, 28);
      assert.equal(edit.props.style.padding, '4px 12px');
      assert.equal(edit.props.style.borderRadius, 6);
      assert.equal(edit.props.style.cursor, 'pointer');

      const focused = { style: {} };
      assert.equal(typeof edit.props.onFocus, 'function', 'the focus ring is wired through props');
      edit.props.onFocus({ target: focused });
      assert.equal(focused.style.outline, `2px solid ${PRIMARY}`);
      assert.equal(focused.style.outlineOffset, '2px');
      edit.props.onBlur({ target: focused });
      assert.equal(focused.style.outline, '');

      const editing = board.click(edit);
      const save = buttonByText(editing, 'Save');
      const cancel = buttonByText(editing, 'Cancel');
      assert.ok(save, 'Save appears while editing');
      assert.ok(cancel, 'Cancel appears while editing');
      assert.equal(save.props.style.background, PRIMARY, 'Save is the primary action');
      assert.equal(save.props.style.color, '#fff');
      assert.equal(save.props.style.minHeight, 28);

      assert.equal(cancel.props.style.background, SECONDARY_BG, 'Cancel is a secondary surface, not transparent text');
      assert.equal(cancel.props.style.color, TEXT);
      assert.equal(cancel.props.style.border, `1px solid ${BORDER}`);
      assert.equal(cancel.props.style.minHeight, 28);

      const imagePicker = findAll(
        editing,
        (node) => node.type === 'label' && textOf(node).includes('Insert image'),
      )[0];
      assert.ok(imagePicker, 'the image picker still renders');
      assert.equal(imagePicker.props.style.background, SECONDARY_BG);
      assert.equal(imagePicker.props.style.position, 'relative');
    } finally {
      board.dispose();
    }
  });

  test('the comment composer uses primary/secondary buttons and a disabled fill', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const page = openNodePage(board, 'Tune schedule');
      const comment = buttonByText(page, 'Comment');
      const mention = buttonByText(page, '@agent');
      assert.ok(comment, 'the comment composer posts with a Comment button');
      assert.ok(mention, 'the composer inserts mentions');
      assert.equal(comment.props.disabled, true, 'an empty draft keeps the button disabled');
      assert.equal(comment.props.style.background, PRIMARY, 'Comment always carries the primary fill');
      assert.equal(comment.props.style.color, TEXT3, 'a disabled primary keeps its fill and loses its label colour');
      assert.equal(comment.props.style.cursor, 'default');
      assert.equal(comment.props.style.opacity, 1);
      assert.equal(mention.props.style.background, SECONDARY_BG);
      assert.equal(mention.props.style.border, `1px solid ${BORDER}`);
      assert.equal(mention.props.style.fontFamily.includes('monospace'), true);
    } finally {
      board.dispose();
    }
  });

  test('the create-card form uses a primary Create and a secondary Cancel', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const trackPage = board.click(labelled(board.tree, 'Open track page — Baseline')[0]);
      const add = findAll(trackPage, (node) => node.type === 'button' && textOf(node).includes('Add a card'))[0];
      assert.ok(add, 'the track page offers Add a card');
      const form = board.click(add);
      const create = buttonByText(form, 'Create');
      const cancel = buttonByText(form, 'Cancel');
      assert.ok(create, 'the form has a Create button');
      assert.ok(cancel, 'the form has a Cancel button');
      assert.equal(create.props.style.background, PRIMARY);
      assert.equal(create.props.style.color, TEXT3, 'Create starts disabled on an empty title');
      assert.equal(create.props.style.cursor, 'default');
      assert.equal(create.props.style.minHeight, 28);
      assert.equal(cancel.props.style.background, SECONDARY_BG);
      assert.equal(cancel.props.style.border, `1px solid ${BORDER}`);
      assert.equal(cancel.props.style.minHeight, 28);
    } finally {
      board.dispose();
    }
  });
});

describe('back history (#72)', () => {
  const DETAIL = 'tried LR 1e-4\nval loss 0.42\nnext: warm restart';
  const BACK = 'Back to the previous page';

  function chip(tree, title) {
    return findAll(tree, (node) => node.type === 'button' && node.props.title === `Open node page — ${title}`)[0];
  }

  function crumb(tree, label) {
    return findAll(tree, (node) => node.type === 'button' && node.props.title === label)[0];
  }

  test('board -> node -> chip jump -> Back lands on the first node', async () => {
    const board = await renderBoard(boardWithDetail(DETAIL));
    try {
      const first = openNodePage(board, 'Tune schedule');
      assert.ok(detailBox(first, DETAIL), 'the first node page carries its detail');

      const jump = chip(first, 'Write report');
      assert.ok(jump, 'the node page links a card that depends on it');
      const second = board.click(jump);
      assert.equal(detailBox(second, DETAIL), undefined, 'the chip jump replaced the page');
      assert.equal(labelled(second, BACK).length, 1, 'Back stays on the node page');

      const returned = board.click(labelled(second, BACK)[0]);
      assert.ok(detailBox(returned, DETAIL), 'Back returns to the previous node, not the old track jump');
    } finally {
      board.dispose();
    }
  });

  test('board -> track -> Back lands on the board', async () => {
    const board = await renderBoard(fixtureBoard());
    try {
      const trackPage = board.click(labelled(board.tree, 'Open track page — Baseline')[0]);
      assert.equal(labelled(trackPage, BACK).length, 1);
      const returned = board.click(labelled(trackPage, BACK)[0]);
      assert.equal(labelled(returned, BACK).length, 0, 'the board is the floor');
      assert.ok(trackCard(returned, 'Baseline'), 'the board page is rendered again');
      assert.match(textOf(returned), /Fixture board/);
    } finally {
      board.dispose();
    }
  });

  test('Back skips a target that left the board while the reader was deeper', async () => {
    const board = await renderBoard(boardWithDetail(DETAIL));
    try {
      const first = openNodePage(board, 'Tune schedule');
      const second = board.click(chip(first, 'Write report'));
      assert.equal(labelled(second, BACK).length, 1);

      const deleted = fixtureBoard();
      deleted.board.tracks[0].nodes = deleted.board.tracks[0].nodes.filter(
        (each) => each.id !== 't1-4' && each.id !== 't1-4a' && each.id !== 't1-4b',
      );
      board.setPayload(deleted);
      const refreshed = await board.refresh();
      assert.equal(labelled(refreshed, BACK).length, 1, 'the reader stays on the surviving node');

      const returned = board.click(labelled(refreshed, BACK)[0]);
      assert.equal(labelled(returned, BACK).length, 1, 'Back is still offered one level up');
      assert.ok(labelledStarting(returned, 'Open node page — ').length > 0, 'Back lands on the track page');
      assert.equal(detailBox(returned, DETAIL), undefined, 'the deleted node page is skipped, not restored');
    } finally {
      board.dispose();
    }
  });

  test('a breadcrumb jump truncates the branch Back can walk', async () => {
    const board = await renderBoard(boardWithDetail(DETAIL));
    try {
      const first = openNodePage(board, 'Tune schedule');
      const second = board.click(chip(first, 'Write report'));

      const trackCrumb = crumb(second, 'Baseline');
      assert.ok(trackCrumb, 'the node page breadcrumb links its track');
      const trackPage = board.click(trackCrumb);
      assert.equal(labelled(trackPage, BACK).length, 1);

      const returned = board.click(labelled(trackPage, BACK)[0]);
      assert.equal(labelled(returned, BACK).length, 0, 'Back from the crumb target stops at the board');
      assert.ok(trackCard(returned, 'Baseline'), 'the old node branch was truncated');
    } finally {
      board.dispose();
    }
  });
});

describe('one recursive NodeView, any depth', () => {
  const BG = 'var(--dsw-alias-bg-layer-2, #ffffff)';
  const SUNKEN = 'var(--dsw-alias-bg-layer-3, rgba(127, 127, 127, 0.14))';

  /** Every NodeView root, in document order. */
  function nodeViews(tree) {
    return findAll(
      tree,
      (element) => element.props && typeof element.props['data-node-view'] === 'string',
    );
  }

  /** One node's own fields (not its descendants'), in document order. */
  function ownFields(view) {
    const out = [];
    const visit = (node) => {
      if (!node) return;
      if (node.props && typeof node.props['data-node-field'] === 'string') {
        out.push(node.props['data-node-field']);
      }
      // A sub-step card belongs to the child, not to this node's field list.
      if (node.props && typeof node.props['data-substeps'] === 'string') return;
      const children = node.props && Array.isArray(node.props.children) ? node.props.children : [];
      children.forEach(visit);
    };
    visit(view);
    return out;
  }

  /** The class names and text runs of a subtree, in document order. */
  function shapeOf(view) {
    const classes = [];
    const texts = [];
    walk(view, (node) => {
      if (node.type === '#text') texts.push(node.text);
      if (node.props && typeof node.props.className === 'string') classes.push(node.props.className);
    });
    return { classes, texts };
  }

  /** The meta row of one NodeView root (status word + kind badge live there). */
  function metaOf(view) {
    return findAll(
      view,
      (element) =>
        element.props &&
        typeof element.props.className === 'string' &&
        element.props.className.endsWith('-view-meta'),
    )[0];
  }

  /** Open a track page from the board. */
  function openTrack(board, name) {
    const link = labelled(board.tree, `Open track page — ${name}`);
    assert.equal(link.length, 1);
    return board.click(link[0]);
  }

  /** The sub-step toggle of one node in the current tree. */
  function toggleOf(tree, nodeId) {
    const toggle = findAll(
      tree,
      (element) => element.props && element.props['data-substeps-toggle'] === nodeId,
    )[0];
    assert.ok(toggle, `the ${nodeId} sub-step control exists`);
    return toggle;
  }

  test('a four-level tree renders four nested cards with the same fields at every level', async () => {
    const board = await renderBoard(treeBoard());
    try {
      // Track page: the root card opens one level; expand the chain below it.
      let tree = openTrack(board, 'Nested');
      tree = board.click(toggleOf(tree, 't1-2'));
      tree = board.click(toggleOf(tree, 't1-3'));

      const views = nodeViews(tree);
      assert.deepEqual(
        views.map((view) => view.props['data-node-view']),
        ['t1-1', 't1-2', 't1-3', 't1-4'],
        'the data supplies the depth; nothing caps it',
      );

      // Card-in-card: the background alternates so each border is visible, and
      // every level keeps a border, a radius and padding.
      assert.deepEqual(
        views.map((view) => view.props.style.background),
        [BG, SUNKEN, BG, SUNKEN],
      );
      // A card's real left offset from the root's border box accumulates its
      // own 12px indent plus every ancestor's border and left padding. Summing
      // marginLeft alone would pass even if the nesting geometry were broken.
      const paddingLeft = (style) => {
        const parts = String(style.padding).trim().split(/\s+/);
        const horizontal = parts.length === 1 ? parts[0] : parts.length === 3 ? parts[1] : parts[1];
        return Number.parseFloat(horizontal) || 0;
      };
      const borderLeft = (style) => Number.parseFloat(String(style.border).trim().split(/\s+/)[0]) || 0;
      const offsets = new Map();
      const measure = (element, parent) => {
        const style = (element.props && element.props.style) || {};
        const isView = Boolean(element.props && element.props['data-node-view']);
        const offset = parent
          ? offsets.get(parent) +
            paddingLeft(parent.props.style) +
            borderLeft(parent.props.style) +
            (Number(style.marginLeft) || 0)
          : 0;
        if (isView) offsets.set(element, offset);
        const children = element.props && Array.isArray(element.props.children) ? element.props.children : [];
        children.forEach((child) => measure(child, isView ? element : parent));
      };
      measure(tree, null);
      // root border box at 0; each level adds its 12px indent plus the parent's
      // 1px border and 14/12/10px left padding.
      assert.deepEqual(
        views.map((view) => offsets.get(view)),
        [0, 27, 52, 75],
        'the four cards step inward by the measured indent + parent border + parent padding',
      );
      const radii = views.map((view) => view.props.style.borderRadius);
      radii.forEach((radius, index) => {
        assert.ok(Number(radius) > 0, `level ${index + 1} keeps a radius`);
        assert.match(String(views[index].props.style.border), /^1px solid /u);
        assert.ok(String(views[index].props.style.padding).length > 0, `level ${index + 1} keeps padding`);
      });

      // The field set and its order do not depend on the level.
      assert.deepEqual(ownFields(views[0]), ['status', 'kind', 'id', 'title', 'summary', 'substeps', 'time']);
      assert.deepEqual(ownFields(views[1]), ['status', 'kind', 'id', 'title', 'summary', 'substeps', 'time']);
      assert.deepEqual(ownFields(views[2]), ['status', 'kind', 'id', 'title', 'summary', 'substeps', 'time']);
      assert.deepEqual(ownFields(views[3]), ['status', 'kind', 'id', 'title', 'summary', 'time']);

      // Every level carries a status word and its kind badge (not only the top).
      const statusWords = ['Done', 'Active', 'Blocked', 'Todo'];
      const kindLabels = ['Setup', 'Run', 'Sweep', 'Eval'];
      views.forEach((view, index) => {
        const meta = metaOf(view);
        assert.ok(meta, `level ${index + 1} has a meta row`);
        assert.match(textOf(meta), new RegExp(statusWords[index]), `level ${index + 1} names its status`);
        assert.equal(kindBadges(meta).length, 1, `level ${index + 1} carries its kind badge`);
        assert.equal(textOf(kindBadges(meta)[0]), kindLabels[index]);
        assert.match(textOf(view), new RegExp(`${['Root', 'Child', 'Grandchild', 'Great'][index]} summary`));
      });

      // No leaf ever grows a "+0" counter.
      assert.equal(
        findAll(
          views[3],
          (element) => element.props && element.props['data-node-field'] === 'substeps',
        ).length,
        0,
      );
      assert.doesNotMatch(textOf(views[3]), /\+0 /u);
    } finally {
      board.dispose();
    }
  });

  test('expanding or collapsing one level only affects its own subtree', async () => {
    const board = await renderBoard(treeBoard());
    try {
      const trackPage = openTrack(board, 'Nested');
      let tree = board.click(labelledStarting(trackPage, 'Open node page — ')[0]);
      // The node page roots the same component expanded, so the chain shows.
      assert.deepEqual(nodeViews(tree).map((view) => view.props['data-node-view']), ['t1-1', 't1-2']);
      tree = board.click(toggleOf(tree, 't1-2'));
      tree = board.click(toggleOf(tree, 't1-3'));
      assert.deepEqual(nodeViews(tree).map((view) => view.props['data-node-view']), [
        't1-1',
        't1-2',
        't1-3',
        't1-4',
      ]);

      // Collapsing the grandchild hides only its own child.
      tree = board.click(toggleOf(tree, 't1-3'));
      assert.deepEqual(nodeViews(tree).map((view) => view.props['data-node-view']), ['t1-1', 't1-2', 't1-3']);
      // Collapsing the child hides its subtree; the root stays.
      tree = board.click(toggleOf(tree, 't1-2'));
      assert.deepEqual(nodeViews(tree).map((view) => view.props['data-node-view']), ['t1-1', 't1-2']);
    } finally {
      board.dispose();
    }
  });

  test('the same node has the same class and text sequence on the track page and on its own page', async () => {
    const board = await renderBoard(treeBoard());
    try {
      // Track page: the root is open, so its child card is rendered, collapsed.
      const tree = openTrack(board, 'Nested');
      const onTrack = nodeViews(tree).filter((view) => view.props['data-node-view'] === 't1-2')[0];
      assert.ok(onTrack, 'the child card is nested under the root');

      // Its own page roots at the same node; collapse it so the compared card
      // is in the same expansion state as the nested one.
      const childPage = board.click(onTrack);
      const childTree = board.click(toggleOf(childPage, 't1-2'));
      const onPage = nodeViews(childTree).filter((view) => view.props['data-node-view'] === 't1-2')[0];
      assert.ok(onPage, 'the same node is the page root');

      assert.deepEqual(shapeOf(onPage).classes, shapeOf(onTrack).classes, 'the same className sequence');
      assert.deepEqual(shapeOf(onPage).texts, shapeOf(onTrack).texts, 'the same text-node sequence');
      assert.deepEqual(ownFields(onPage), ownFields(onTrack));
      // Only the size/indent differ: the page root starts one step further out.
      assert.equal(onTrack.props.style.marginLeft, 12);
      assert.equal(onPage.props.style.marginLeft, 0);
      const titleOf = (view) =>
        findAll(
          view,
          (element) => element.props && element.props['data-node-field'] === 'title',
        )[0];
      assert.equal(titleOf(onPage).props.style.fontSize, titleOf(onTrack).props.style.fontSize);
      assert.equal(titleOf(onPage).props.style.fontSize, 15, 'no page-level enlargement');
    } finally {
      board.dispose();
    }
  });

  test('the kind filter works on the track page and on a node page, and survives the trip', async () => {
    const board = await renderBoard(childKindBoard());
    try {
      let tree = openTrack(board, 'Baseline');
      assert.deepEqual(
        kindChips(tree).map((chip) => chip.props['data-kind']),
        ['', 'run', 'eval'],
      );
      const run = kindChips(tree).find((chip) => chip.props['data-kind'] === 'run');
      tree = board.click(run);
      assert.deepEqual(
        labelledStarting(tree, 'Open node page — ').map((card) => card.props['aria-label']),
        [
          'Open node page — Tune schedule',
          'Open node page — Sweep LR',
          'Open node page — Warm restart',
        ],
        'a matching root keeps its whole subtree; the other roots are filtered out',
      );

      // The node page filters its direct sub-steps with the same choice.
      const nodePage = board.click(labelled(tree, 'Open node page — Tune schedule')[0]);
      const chips = kindChips(nodePage);
      assert.deepEqual(chips.map((chip) => chip.props['data-kind']), ['', 'run', 'eval']);
      assert.equal(
        chips.find((chip) => chip.props['data-kind'] === 'run').props['aria-pressed'],
        'true',
      );
      const rows = findAll(nodePage, (element) => element.props && element.props['data-substep-row']);
      assert.deepEqual(rows.map((row) => row.props['data-substep-row']), ['t1-4a']);

      // Back on the track page the choice is still there.
      const back = findAll(
        nodePage,
        (element) => element.type === 'button' && textOf(element) === 'Baseline',
      )[0];
      const trackAgain = board.click(back);
      assert.equal(
        kindChips(trackAgain).find((chip) => chip.props['data-kind'] === 'run').props['aria-pressed'],
        'true',
      );
      assert.deepEqual(
        labelledStarting(trackAgain, 'Open node page — ').map((card) => card.props['aria-label']),
        [
          'Open node page — Tune schedule',
          'Open node page — Sweep LR',
          'Open node page — Warm restart',
        ],
        'the track page stayed filtered',
      );

      // Reopening the node page and choosing All restores both sub-steps.
      const reopened = board.click(labelled(trackAgain, 'Open node page — Tune schedule')[0]);
      const all = kindChips(reopened).find((chip) => chip.props['data-kind'] === '');
      const restored = board.click(all);
      assert.deepEqual(
        findAll(restored, (element) => element.props && element.props['data-substep-row']).map(
          (row) => row.props['data-substep-row'],
        ),
        ['t1-4a', 't1-4b'],
      );
    } finally {
      board.dispose();
    }
  });

  test('a six-level chain renders every level as a card with its own arrow', async () => {
    const payload = treeBoard();
    const nodes = payload.board.tracks[0].nodes;
    nodes.push(node('t1-5', 'Level five', 'active', { parent: 't1-4', kind: 'run', summary: 'Five summary' }));
    nodes.push(node('t1-6', 'Level six', 'todo', { parent: 't1-5', kind: 'decision', summary: 'Six summary' }));

    const board = await renderBoard(payload);
    try {
      // The track page's only root opens on arrival; each level below is a click.
      let tree = openTrack(board, 'Nested');
      for (const id of ['t1-2', 't1-3', 't1-4', 't1-5']) {
        tree = board.click(toggleOf(tree, id));
      }
      assert.deepEqual(
        nodeViews(tree).map((view) => view.props['data-node-view']),
        ['t1-1', 't1-2', 't1-3', 't1-4', 't1-5', 't1-6'],
        'the chain nests to any depth inside one card tree',
      );
      // Every level keeps the same fields and the same type scale; depth only
      // changes the indent and the background tier.
      const deepest = nodeViews(tree).filter((view) => view.props['data-node-view'] === 't1-6')[0];
      assert.equal(deepest.props['data-depth'], '5');
      assert.equal(deepest.props.style.marginLeft, 12, 'each level indents one step inside its parent');
      const titleOf = (view) =>
        findAll(view, (element) => element.props && element.props['data-node-field'] === 'title')[0];
      assert.deepEqual(
        new Set(nodeViews(tree).map((view) => titleOf(view).props.style.fontSize)),
        new Set([15]),
        'no level enlarges or shrinks its title',
      );
      // One arrow per parent edge, all the way down.
      assert.equal(treeBox(tree).props['data-layer-edges'], '5');
      assert.equal(treeBox(tree).props['data-layer-edge-sources'], 'done,active,blocked,todo,active');
      assert.equal(edgeBox(tree).props['data-edge-expected'], '5');
      // The node page of the chain's root draws the same five arrows.
      const rootPage = board.click(labelled(tree, 'Open node page — Root')[0]);
      assert.equal(treeBox(rootPage).props['data-layer-edges'], '1', 'only the first level is open on arrival');
    } finally {
      board.dispose();
    }
  });

  test('every card group is named, including the plain node-page root', async () => {
    const board = await renderBoard(treeBoard());
    try {
      const nodePage = board.click(labelled(openTrack(board, 'Nested'), 'Open node page — Root')[0]);
      const root = nodeViews(nodePage).filter((view) => view.props['data-node-view'] === 't1-1')[0];
      assert.equal(root.props.role, 'group');
      assert.equal(root.props['aria-label'], 'Root', 'the page root names itself with the node title');

      const nested = board.click(toggleOf(nodePage, 't1-2'));
      const grandchild = nodeViews(nested).filter((view) => view.props['data-node-view'] === 't1-3')[0];
      assert.equal(grandchild.props.role, 'group');
      assert.equal(grandchild.props['aria-label'], 'Open node page — Grandchild');
    } finally {
      board.dispose();
    }
  });

  test('Back from a depth-two node page walks parent, track and board', async () => {
    const board = await renderBoard(treeBoard());
    try {
      const trackPage = openTrack(board, 'Nested');
      const rootPage = board.click(labelled(trackPage, 'Open node page — Root')[0]);
      const childPage = board.click(labelled(rootPage, 'Open node page — Child')[0]);
      assert.match(textOf(childPage), /Child summary/);
      assert.equal(labelled(childPage, 'Back to the previous page').length, 1);

      // The child page already shows its nested Grandchild card; walk back
      // through the parent page, the track page and finally the board.
      const grandchildPage = board.click(labelled(childPage, 'Open node page — Grandchild')[0]);
      assert.match(textOf(grandchildPage), /Grandchild summary/);

      const backToChild = board.click(labelled(grandchildPage, 'Back to the previous page')[0]);
      assert.match(textOf(backToChild), /Child summary/, 'Back lands on the parent node page');
      const backToRoot = board.click(labelled(backToChild, 'Back to the previous page')[0]);
      assert.match(textOf(backToRoot), /Root summary/, 'Back lands on the grandparent node page');
      const backToTrack = board.click(labelled(backToRoot, 'Back to the previous page')[0]);
      assert.match(textOf(backToTrack), /Add a card/, 'Back lands on the track page, not another node');
      assert.match(textOf(backToTrack), /Nested/);
      const backToBoard = board.click(labelled(backToTrack, 'Back to the previous page')[0]);
      assert.ok(trackCard(backToBoard, 'Nested'), 'Back lands on the board');
    } finally {
      board.dispose();
    }
  });

  test('a depth-two node page still renders links, a fence, a table and an asset image', async () => {
    const payload = treeBoard();
    const target = payload.board.tracks[0].nodes.filter((each) => each.id === 't1-3')[0];
    target.detail = [
      'Deep note',
      '',
      'See [the handoff](https://example.com/handoff).',
      '',
      '| metric | value |',
      '| --- | --- |',
      '| loss | 0.42 |',
      '',
      '```text',
      'level 3',
      '```',
      '',
      '![chart](asset:0123456789abcdef)',
    ].join('\n');
    target.images = [{ id: '0123456789abcdef', label: 'chart', added_at: NOW }];

    const board = await renderBoard(payload);
    try {
      let tree = openTrack(board, 'Nested');
      tree = board.click(toggleOf(tree, 't1-2'));
      const page = board.click(labelled(tree, 'Open node page — Grandchild')[0]);

      const anchors = findAll(
        page,
        (element) => element.type === 'a' && element.props.href === 'https://example.com/handoff',
      );
      assert.equal(anchors.length, 1, 'the markdown link renders as an anchor');
      assert.equal(anchors[0].props.target, '_blank');
      assert.equal(findAll(page, (element) => element.type === 'pre').length, 1, 'the fence renders as pre');
      assert.equal(findAll(page, (element) => element.type === 'table').length, 1, 'the pipe table renders');
      const image = findAll(
        page,
        (element) => element.type === 'img' && element.props.src === '/exp-board/asset?id=0123456789abcdef',
      );
      assert.equal(image.length, 1, 'the inline asset image renders at depth two');
      assert.equal(image[0].props.alt, 'chart');
    } finally {
      board.dispose();
    }
  });
});

describe('comment badge on node cards (#83)', () => {
  const LATEST = '2026-12-02T11:45:02.594Z';
  const EARLIER = '2026-12-02T11:43:39.063Z';

  /** The fixture's `Tune schedule` card with exactly `comments`. */
  function commentedBoard(comments) {
    const payload = fixtureBoard();
    const target = payload.board.tracks[0].nodes.filter((entry) => entry.id === 't1-4')[0];
    target.comments = comments;
    return payload;
  }

  function twoComments() {
    return [
      { id: 'c1', at: EARLIER, author: 'agent', body: 'first note' },
      { id: 'c2', at: LATEST, author: 'agent', body: 'second note' },
    ];
  }

  /** A localStorage stand-in that records accesses and can seed entries. */
  function memoryStorage(seed = {}) {
    const store = { ...seed };
    const accesses = [];
    return {
      store,
      accesses,
      getItem(name) {
        accesses.push(['get', name]);
        return Object.prototype.hasOwnProperty.call(store, name) ? store[name] : null;
      },
      setItem(name, value) {
        accesses.push(['set', name, String(value)]);
        store[name] = String(value);
      },
      removeItem(name) {
        accesses.push(['remove', name]);
        delete store[name];
      },
      clear() {
        accesses.push(['clear']);
      },
      key() {
        return null;
      },
    };
  }

  function openBaseline(board, locale = 'en') {
    const label = `${locale === 'zh' ? '開啟 track 頁面' : 'Open track page'} — Baseline`;
    const link = labelled(board.tree, label);
    assert.equal(link.length, 1, 'the Baseline track link is on the board');
    return board.click(link[0]);
  }

  function badges(tree, nodeId) {
    return findAll(
      tree,
      (element) =>
        element.type === 'span' &&
        element.props &&
        element.props['data-comment-badge'] === nodeId,
    );
  }

  function withStorage(storage, run) {
    const original = globalThis.localStorage;
    globalThis.localStorage = storage;
    return Promise.resolve()
      .then(run)
      .finally(() => {
        if (original === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = original;
      });
  }

  test('a node without comments draws no badge at all', async () => {
    await withStorage(memoryStorage(), async () => {
      const board = await renderBoard(fixtureBoard());
      try {
        const page = openBaseline(board);
        assert.equal(badges(page, 't1-4').length, 0, 'no comments, no marker — not even a zero');
      } finally {
        board.dispose();
      }
    });
  });

  test('two comments draw the total, inside the existing meta row', async () => {
    await withStorage(memoryStorage(), async () => {
      const board = await renderBoard(commentedBoard(twoComments()));
      try {
        const page = openBaseline(board);
        const badge = badges(page, 't1-4');
        assert.equal(badge.length, 1, 'one badge for the node');
        assert.equal(badge[0].props['data-comment-count'], '2');
        assert.equal(textOf(badge[0]), '2', 'the visible number is the total comment count');

        const card = findAll(page, (element) => element.props && element.props['data-node-view'] === 't1-4')[0];
        assert.ok(card, 'the node card is rendered');
        const meta = findAll(
          card,
          (element) => typeof element.props.className === 'string' && element.props.className.endsWith('-view-meta'),
        )[0];
        assert.ok(meta, 'the card has its meta row');
        assert.ok(findAll(meta, (element) => element === badge[0]).length === 1, 'the badge sits in the meta row, not a new row');
      } finally {
        board.dispose();
      }
    });
  });

  test('a seen timestamp at the newest comment leaves the dot hollow and unlabelled', async () => {
    await withStorage(memoryStorage({ 'exp-board-seen:t1-4': LATEST }), async () => {
      const board = await renderBoard(commentedBoard(twoComments()));
      try {
        const page = openBaseline(board);
        const badge = badges(page, 't1-4')[0];
        assert.ok(badge, 'the count still renders');
        assert.equal(badge.props['data-comment-new'], undefined, 'nothing is newer than the stored timestamp');
        assert.equal(badge.props['aria-label'], undefined, 'a read node carries no new-comment announcement');
        const dot = findAll(badge, (element) => element.props && element.props['aria-hidden'] === 'true')[0];
        assert.equal(dot.props.style.background, 'transparent', 'the read dot is hollow');
        assert.equal(dot.props.style.border, '1px solid var(--dsw-alias-label-tertiary, #6e7781)');
      } finally {
        board.dispose();
      }
    });
  });

  test('an older seen timestamp fills the dot blue and names the new comments in both locales', async () => {
    await withStorage(memoryStorage({ 'exp-board-seen:t1-4': '2026-12-02T11:00:00.000Z' }), async () => {
      const en = await renderBoard(commentedBoard(twoComments()));
      try {
        const page = openBaseline(en);
        const badge = badges(page, 't1-4')[0];
        assert.equal(badge.props['data-comment-new'], '2');
        assert.equal(badge.props['aria-label'], '2 new comments');
        const dot = findAll(badge, (element) => element.props && element.props['aria-hidden'] === 'true')[0];
        assert.equal(dot.props.style.background, 'var(--dsw-static-blue-500, #3b82f6)', 'the new dot is filled');
      } finally {
        en.dispose();
      }

      const zh = await renderBoard(commentedBoard(twoComments()), { locale: 'zh' });
      try {
        const page = openBaseline(zh, 'zh');
        const badge = badges(page, 't1-4')[0];
        assert.equal(badge.props['aria-label'], '2 則新留言');
      } finally {
        zh.dispose();
      }
    });
  });

  test('opening the node page stores the newest comment time and turns the dot hollow', async () => {
    const storage = memoryStorage();
    await withStorage(storage, async () => {
      const board = await renderBoard(commentedBoard(twoComments()));
      try {
        const boardBadge = badges(board.tree, 't1-4')[0];
        assert.ok(boardBadge, 'the board overview already marks the node');
        assert.equal(boardBadge.props['data-comment-new'], '2', 'nothing was read yet');

        const page = openNodePage(board, 'Tune schedule');
        assert.equal(storage.store['exp-board-seen:t1-4'], LATEST, 'the newest comment time is written on mount');
        const nodeBadge = badges(page, 't1-4')[0];
        assert.ok(nodeBadge, 'the node page keeps the total');
        assert.equal(nodeBadge.props['data-comment-new'], undefined, 'the dot is read in the same commit');
      } finally {
        board.dispose();
      }
    });
  });

  test('unavailable localStorage treats every comment as read and never throws', async () => {
    const hostile = {
      getItem() {
        throw new Error('storage disabled');
      },
      setItem() {
        throw new Error('storage disabled');
      },
      removeItem() {
        throw new Error('storage disabled');
      },
    };
    await withStorage(hostile, async () => {
      const board = await renderBoard(commentedBoard(twoComments()));
      try {
        const page = openBaseline(board);
        const badge = badges(page, 't1-4')[0];
        assert.ok(badge, 'the count still renders');
        assert.equal(badge.props['data-comment-new'], undefined, 'without storage nothing is known to be new');
        assert.equal(badge.props['aria-label'], undefined);
        const nodePage = openNodePage(board, 'Tune schedule');
        assert.ok(badges(nodePage, 't1-4')[0], 'the node page still renders with no storage');
      } finally {
        board.dispose();
      }
    });
  });
});
