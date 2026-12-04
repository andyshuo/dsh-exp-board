/**
 * Board search (#77) client contract.
 *
 * A search box lives in the board header and narrows the whole board — every
 * track, every node — to a case-insensitive substring hit over id, title,
 * summary, next, detail, kind, group and comment bodies. The tests below pin
 * the behaviour the issue asks for: the hits stay visible (outline and counts),
 * the tree keeps the ancestor path to a nested hit, Enter opens the first hit
 * in board order, Escape clears and returns, the empty state is named, and the
 * query composes with the kind filter. The client is loaded exactly as the page
 * loads it and rendered with the stub React, so no browser is involved.
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createReact } from './react-stub.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLIENT = join(ROOT, 'client.js');

const NOW = '2026-12-04T05:50:00.000Z';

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

/**
 * A board with hits spread over two tracks and one ancestor-only track card:
 *
 * - Vision: t1-2 and t1-2a and t1-3 carry "ep300"; t1-4 has no hit itself but
 *   its sub-step t1-4a does, so the card must keep the ancestor path.
 * - Language: t2-1 matches through a comment body, t2-2 through `detail`.
 * - Archive: no hit at all, so its card must not render.
 */
function searchFixture() {
  return {
    ok: true,
    board: {
      version: 1,
      title: 'Search fixture board',
      updated_at: NOW,
      tracks: [
        {
          id: 'track1',
          name: 'Vision',
          goal: 'Find the ep300 run',
          nodes: [
            node('t1-1', 'Prepare data', 'done', { kind: 'setup', summary: '1.2M frames sharded' }),
            node('t1-2', 'Train EP300 baseline', 'active', {
              kind: 'run',
              summary: 'step 18k, val 2.10',
              detail: 'lr 2e-4 · ep300 checkpoint at 18k\n![val loss](asset:c414cd0e204de974)',
              images: [{ id: 'c414cd0e204de974', label: 'val loss', added_at: NOW }],
            }),
            node('t1-2a', 'Sweep ep300 lr', 'done', {
              kind: 'sweep',
              parent: 't1-2',
              summary: '3 arms; 2e-4 wins',
            }),
            node('t1-2b', 'Warm restart', 'todo', { kind: 'run', parent: 't1-2' }),
            node('t1-3', 'Evaluate', 'todo', {
              kind: 'eval',
              detail: 'checkpoint ep300 eval pending',
            }),
            node('t1-4', 'Scaling plan', 'todo', { kind: 'decision' }),
            node('t1-4a', 'ep300 scaling run', 'todo', {
              kind: 'run',
              parent: 't1-4',
              summary: '8 GPUs, 3 days',
            }),
          ],
        },
        {
          id: 'track2',
          name: 'Language',
          goal: 'Pair the language run',
          nodes: [
            node('t2-1', 'Tokenize', 'done', {
              kind: 'eval',
              comments: [
                {
                  id: 'c1',
                  at: NOW,
                  author: 'you',
                  kind: 'human',
                  body: 'paired with the EP300 run',
                  mentions: [],
                },
              ],
            }),
            node('t2-2', 'Pretrain', 'todo', { kind: 'run', detail: 'ep300 data mix' }),
          ],
        },
        {
          id: 'track3',
          name: 'Archive',
          goal: '',
          nodes: [node('t3-1', 'Old notes', 'todo', { summary: 'nothing here' })],
        },
      ],
      events: [],
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 3, active: 1, blocked: 0, todo: 5 },
  };
}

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

function loadClient(locale = 'en') {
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
        const dict = (dicts[namespace] && dicts[namespace][locale]) || {};
        return (key) => (Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key);
      },
    },
    layout: { selectPanel() {} },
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

async function renderBoard(payload, options = {}) {
  const client = loadClient(options.locale);
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const originalFetch = globalThis.fetch;
  const fetches = [];
  globalThis.fetch = async (url, fetchOptions) => {
    fetches.push({ url, options: fetchOptions });
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(JSON.stringify(payload)),
    };
  };

  let tree;
  try {
    tree = client.renderer.render(client.React.createElement(main.component, {}));
    tree = await client.renderer.settle();
    if (options.folded !== true) {
      const dictionary = (client.dicts['exp-board'] && client.dicts['exp-board'][options.locale || 'en']) || {};
      const expandAll = findAll(tree, (entry) => entry.type === 'button' && textOf(entry) === dictionary.expand_all)[0];
      assert.ok(expandAll, 'the board renders the Expand all control');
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

/** Every node card currently drawn, in document order. */
function nodeViews(tree) {
  return findAll(tree, (element) => element.props && typeof element.props['data-node-view'] === 'string');
}

/** Every card the query outlined, in document order. */
function outlined(tree) {
  return nodeViews(tree).filter((element) => element.props['data-search-match'] === 'true');
}

function searchBox(tree) {
  return findAll(
    tree,
    (element) => element.type === 'input' && element.props && element.props['data-board-search'] === 'true',
  )[0];
}

function trackCards(tree) {
  return findAll(
    tree,
    (element) =>
      element.props &&
      typeof element.props['aria-label'] === 'string' &&
      element.props['aria-label'].startsWith('Open track page — '),
  );
}

/** Type into the header box and re-render, as a keystroke would. */
function typeSearch(client, tree, value) {
  const box = searchBox(tree);
  assert.ok(box, 'the header renders the search box');
  box.props.onChange({ target: { value } });
  return client.renderer.flush();
}

function pressKey(client, tree, key) {
  const box = searchBox(tree);
  assert.ok(box, 'the header still renders the search box');
  box.props.onKeyDown({ key, preventDefault() {} });
  return client.renderer.flush();
}

function openTrack(client, tree, name) {
  const link = findAll(
    tree,
    (element) => element.props && element.props['aria-label'] === `Open track page — ${name}`,
  )[0];
  assert.ok(link, `the ${name} track link is on the board`);
  link.props.onClick();
  return client.renderer.flush();
}

/** Open a node page from the track page through the card's own title. */
function openNode(client, tree, title) {
  const link = findAll(
    tree,
    (element) => element.props && element.props['aria-label'] === `Open node page — ${title}`,
  )[0];
  assert.ok(link, `the ${title} node link is on the page`);
  link.props.onClick();
  return client.renderer.flush();
}

/** The open field editor (there is at most one). */
function formOf(tree) {
  return findAll(tree, (element) => element.props && element.props['data-node-edit-form'] === 'true')[0];
}

function inputIn(form, label) {
  const input = findAll(
    form,
    (element) => element.type === 'input' && element.props && element.props['aria-label'] === label,
  )[0];
  assert.ok(input, `the form has a "${label}" input`);
  return input;
}

function buttonIn(tree, label) {
  return findAll(
    tree,
    (element) => element.type === 'button' && element.props && textOf(element) === label,
  )[0];
}

/** The open inline-image overlay (there is at most one). */
function dialogOf(tree) {
  return findAll(
    tree,
    (element) => element.props && element.props.role === 'dialog' && element.props['aria-modal'] === 'true',
  )[0];
}

/** The same fixture with project + node groups, for the fold cases. */
function foldedFixture() {
  const payload = searchFixture();
  payload.board.tracks[0].group = 'C1';
  payload.board.tracks[1].group = 'C1';
  payload.board.tracks[0].nodes[1].group = 'Phase 1';
  payload.board.tracks[0].nodes[4].group = 'Phase 1';
  return payload;
}

describe('board search', () => {
  test('the header carries a role=search box', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const landmarks = findAll(board.tree, (element) => element.props && element.props.role === 'search');
      assert.equal(landmarks.length, 1, 'one search landmark in the header');
      assert.ok(searchBox(board.tree), 'the landmark contains the input');
      assert.equal(searchBox(board.tree).props.type, 'search');
      assert.equal(searchBox(board.tree).props.value, '', 'a fresh board starts with an empty query');
    } finally {
      board.dispose();
    }
  });

  test('EP300 matches lowercase ep300 across every field', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const lower = typeSearch(board, board.tree, 'ep300');
      assert.equal(findAll(lower, (element) => element.props && element.props['data-search-hits'])[0].props['data-search-hits'], '6');
      const upper = typeSearch(board, lower, 'EP300');
      assert.equal(
        findAll(upper, (element) => element.props && element.props['data-search-hits'])[0].props['data-search-hits'],
        '6',
        'the match is case-insensitive',
      );
      assert.match(textOf(upper), /“EP300” → 6 nodes/, 'the header line names the query and the count');
    } finally {
      board.dispose();
    }
  });

  test('the hit set includes detail text and comment bodies', async () => {
    const board = await renderBoard(searchFixture());
    try {
      // "checkpoint" only exists inside two nodes' detail, one of them a root.
      const detailTree = typeSearch(board, board.tree, 'checkpoint');
      assert.deepEqual(
        outlined(detailTree).map((element) => element.props['data-node-view']),
        ['t1-2', 't1-3'],
        'detail is searched, not only title/summary',
      );
      assert.equal(trackCards(detailTree).length, 1, 'only the track with hits keeps a card');

      // "paired with" only exists inside t2-1's comment body.
      const commentTree = typeSearch(board, detailTree, 'paired with');
      assert.deepEqual(
        outlined(commentTree).map((element) => element.props['data-node-view']),
        ['t2-1'],
        'a comment body is searched too',
      );
      assert.match(textOf(commentTree), /“paired with” → 1 node/, 'the singular wording is used for one hit');
      assert.deepEqual(
        trackCards(commentTree).map((card) => card.props['aria-label']),
        ['Open track page — Language'],
        'only the Language card renders',
      );
    } finally {
      board.dispose();
    }
  });

  test('every rendered hit has the 2px blue outline and non-hits have none', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const hitTree = typeSearch(board, board.tree, 'ep300');
      const matches = outlined(hitTree);
      assert.deepEqual(
        matches.map((element) => element.props['data-node-view']),
        ['t1-2', 't1-2a', 't1-3', 't1-4a', 't2-1', 't2-2'],
        'every matching card, in board order',
      );
      matches.forEach((element) => {
        assert.equal(element.props.style.outline, '2px solid var(--dsw-static-blue-600, #2563eb)');
      });
      // t1-4 is drawn only as the ancestor of t1-4a: the path to a nested hit.
      const ancestor = nodeViews(hitTree).find((element) => element.props['data-node-view'] === 't1-4');
      assert.ok(ancestor, 'the ancestor card stays so the nested hit is reachable');
      assert.notEqual(ancestor.props['data-search-match'], 'true');
      assert.equal(ancestor.props.style.outline, 'none');
      assert.equal(matches.length, 6, 'the outline count equals the hit count');
    } finally {
      board.dispose();
    }
  });

  test('only tracks with a hit render, each with its own match count', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const tree = typeSearch(board, board.tree, 'ep300');
      assert.deepEqual(
        trackCards(tree).map((card) => card.props['aria-label']),
        ['Open track page — Vision', 'Open track page — Language'],
        'the Archive track is not rendered',
      );
      const counts = findAll(tree, (element) => element.props && typeof element.props['data-search-matches'] === 'string');
      assert.deepEqual(
        counts.map((element) => element.props['data-search-matches']),
        ['4', '2'],
      );
      assert.match(textOf(counts[0]), /4 matches/);
      assert.match(textOf(counts[1]), /2 matches/);
      // The hit in the folded default's hidden pair is visible: a query opens
      // the cards it matches rather than leaving them behind a fold.
      assert.ok(nodeViews(tree).some((element) => element.props['data-node-view'] === 't1-2a'));
    } finally {
      board.dispose();
    }
  });

  test('the track page keeps only the paths to its hits', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const trackPage = openTrack(board, board.tree, 'Vision');
      assert.ok(nodeViews(trackPage).some((element) => element.props['data-node-view'] === 't1-1'));
      const tree = typeSearch(board, trackPage, 'ep300');
      assert.deepEqual(
        nodeViews(tree).map((element) => element.props['data-node-view']),
        ['t1-2', 't1-2a', 't1-3', 't1-4', 't1-4a'],
        'only roots on a path to a hit, with their matching subtrees',
      );
      assert.equal(
        findAll(tree, (element) => element.props && typeof element.props['data-layer-nodes'] === 'string')[0].props[
          'data-layer-nodes'
        ],
        '5',
      );
      const ancestor = nodeViews(tree).find((element) => element.props['data-node-view'] === 't1-4');
      assert.equal(ancestor.props.style.outline, 'none', 'the ancestor is a path, not a hit');
      assert.equal(findAll(tree, (element) => element.props && element.props['data-search-hits'])[0].props['data-search-hits'], '4');
    } finally {
      board.dispose();
    }
  });

  test('the node page keeps only matching sub-steps', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const trackPage = openTrack(board, board.tree, 'Vision');
      const nodePage = findAll(
        trackPage,
        (element) => element.props && element.props['aria-label'] === 'Open node page — Train EP300 baseline',
      )[0];
      nodePage.props.onClick();
      const page = board.renderer.flush();
      assert.ok(nodeViews(page).some((element) => element.props['data-node-view'] === 't1-2b'));

      const tree = typeSearch(board, page, 'ep300');
      assert.deepEqual(
        nodeViews(tree).map((element) => element.props['data-node-view']),
        ['t1-2', 't1-2a'],
        'the matching sub-step; t1-2b has no hit',
      );
      assert.equal(findAll(tree, (element) => element.props && element.props['data-search-hits'])[0].props['data-search-hits'], '2');
    } finally {
      board.dispose();
    }
  });

  test('Enter opens the first hit in board order', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const typed = typeSearch(board, board.tree, 'ep300');
      assert.equal(trackCards(typed).length, 2);
      const page = pressKey(board, typed, 'Enter');
      const roots = nodeViews(page).filter((element) => element.props['data-depth'] === '0');
      assert.deepEqual(roots.map((element) => element.props['data-node-view']), ['t1-2'], 'the first hit in track + DFS order');
      assert.equal(searchBox(page).props.value, 'ep300', 'the query is still shown on the opened page');
      // Escape clears the query and returns to the page the search left.
      const back = pressKey(board, page, 'Escape');
      assert.equal(searchBox(back).props.value, '');
      assert.equal(trackCards(back).length, 3, 'the board is back with every track');
      assert.equal(findAll(back, (element) => element.props && element.props['data-layer'] === 'tree').length, 0);
    } finally {
      board.dispose();
    }
  });

  test('a query with no hits gets a named empty state, not a blank board', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const tree = typeSearch(board, board.tree, 'zzz-no-such-node');
      assert.equal(trackCards(tree).length, 0);
      const empty = findAll(tree, (element) => element.props && element.props['data-search-empty'] === 'true');
      assert.equal(empty.length, 1);
      assert.match(textOf(empty[0]), /No matches for “zzz-no-such-node”/);
      assert.equal(findAll(tree, (element) => element.props && element.props['data-search-hits']).length, 0);
    } finally {
      board.dispose();
    }
  });

  test('the query intersects the kind filter and clearing it restores that filter', async () => {
    const board = await renderBoard(searchFixture());
    try {
      let tree = openTrack(board, board.tree, 'Vision');
      tree = typeSearch(board, tree, 'ep300');
      assert.deepEqual(
        nodeViews(tree).map((element) => element.props['data-node-view']),
        ['t1-2', 't1-2a', 't1-3', 't1-4', 't1-4a'],
      );
      const evalChip = findAll(
        tree,
        (element) => element.props && element.props['data-kind'] === 'eval' && element.type === 'button',
      )[0];
      assert.ok(evalChip, 'the eval chip is offered for this track');
      evalChip.props.onClick();
      tree = board.renderer.flush();
      assert.deepEqual(
        nodeViews(tree).map((element) => element.props['data-node-view']),
        ['t1-3'],
        'only the node that satisfies both the kind and the query remains',
      );

      // Clearing the query keeps the kind choice, so the eval root's whole
      // subtree comes back and the run root stays filtered out.
      tree = typeSearch(board, tree, '');
      assert.deepEqual(
        nodeViews(tree).map((element) => element.props['data-node-view']),
        ['t1-3'],
        'the kind filter still narrows the track after the query is gone',
      );
      const chipAgain = findAll(
        tree,
        (element) => element.props && element.props['data-kind'] === 'eval' && element.type === 'button',
      )[0];
      assert.equal(chipAgain.props['aria-pressed'], 'true');
      assert.equal(findAll(tree, (element) => element.props && element.props['data-search-hits']).length, 0);
    } finally {
      board.dispose();
    }
  });

  test('a live query leaves the node page field editor working', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const trackPage = openTrack(board, board.tree, 'Vision');
      let tree = openNode(board, trackPage, 'Train EP300 baseline');
      tree = typeSearch(board, tree, 'ep300');

      const edit = findAll(tree, (element) => element.props['aria-label'] === 'Edit fields — Train EP300 baseline')[0];
      assert.ok(edit, 'the field-editor entry is still offered while a query is live');
      edit.props.onClick();
      tree = board.renderer.flush();
      const form = formOf(tree);
      assert.ok(form, 'the form opens under a live query');
      assert.equal(inputIn(form, 'Title').props.value, 'Train EP300 baseline');
      assert.equal(searchBox(tree).props.value, 'ep300', 'the query is still in the box');

      // A draft survives another query keystroke: the form is not remounted.
      inputIn(form, 'Title').props.onChange({ target: { value: 'Train EP300 baseline v2' } });
      tree = board.renderer.flush();
      tree = typeSearch(board, tree, 'ep300 1');
      assert.ok(formOf(tree), 'the form stays open while the query changes');
      assert.equal(inputIn(formOf(tree), 'Title').props.value, 'Train EP300 baseline v2');
      assert.equal(
        findAll(tree, (element) => element.props && element.props['data-search-empty'] === 'true').length,
        1,
        'the no-hit state is rendered inside the node page, not in place of it',
      );
      assert.equal(searchBox(tree).props.value, 'ep300 1');

      // Cancel closes the form; the query itself is untouched.
      buttonIn(formOf(tree), 'Cancel').props.onClick();
      tree = board.renderer.flush();
      assert.equal(formOf(tree), undefined);
      assert.equal(searchBox(tree).props.value, 'ep300 1');
    } finally {
      board.dispose();
    }
  });

  test('a live query leaves the inline image overlay working', async () => {
    const board = await renderBoard(searchFixture());
    try {
      const trackPage = openTrack(board, board.tree, 'Vision');
      let tree = typeSearch(board, openNode(board, trackPage, 'Train EP300 baseline'), 'ep300');
      const image = findAll(
        tree,
        (element) => element.type === 'img' && element.props['aria-label'] === 'Enlarge image',
      )[0];
      assert.ok(image, 'the inline image is a button on the filtered node page');

      image.props.onClick({ currentTarget: image });
      tree = board.renderer.flush();
      const dialog = dialogOf(tree);
      assert.ok(dialog, 'the overlay opens under a live query');
      assert.equal(dialog.props['aria-label'], 'val loss');
      assert.equal(searchBox(tree).props.value, 'ep300', 'the query stays live behind the overlay');

      const close = findAll(dialog, (element) => element.type === 'button' && element.props['aria-label'] === 'Close')[0];
      assert.ok(close, 'the overlay has its close button');
      close.props.onClick();
      tree = board.renderer.flush();
      assert.equal(dialogOf(tree), undefined, 'the overlay closes');
      assert.equal(searchBox(tree).props.value, 'ep300');
    } finally {
      board.dispose();
    }
  });

  test('a fold set before searching reopens around its hits', async () => {
    const board = await renderBoard(foldedFixture());
    try {
      // The node-group frame (Phase 1 holds t1-2 and t1-3) folded first.
      let tree = board.tree;
      const collapseGroup = findAll(
        tree,
        (element) => element.type === 'button' && element.props && element.props['aria-label'] === 'Collapse group',
      )[0];
      assert.ok(collapseGroup, 'the track card has a collapsible group frame');
      collapseGroup.props.onClick();
      tree = board.renderer.flush();
      assert.ok(!nodeViews(tree).some((view) => view.props['data-node-view'] === 't1-2'));

      // A query reopens it: its hit cannot stay behind the fold.
      const searched = typeSearch(board, tree, 'ep300');
      assert.ok(nodeViews(searched).some((view) => view.props['data-node-view'] === 't1-2'));
      assert.equal(
        outlined(searched).some((view) => view.props['data-node-view'] === 't1-2'),
        true,
      );

      // Clearing the query keeps the reader's fold, so the card hides again.
      const cleared = typeSearch(board, searched, '');
      assert.ok(!nodeViews(cleared).some((view) => view.props['data-node-view'] === 't1-2'));

      // The project heading folds every card away; a query reopens it too.
      const collapseProject = findAll(
        cleared,
        (element) => element.type === 'button' && element.props && element.props['aria-label'] === 'Collapse C1',
      )[0];
      assert.ok(collapseProject, 'the C1 project heading has its collapse control');
      collapseProject.props.onClick();
      tree = board.renderer.flush();
      assert.deepEqual(
        trackCards(tree).map((card) => card.props['aria-label']),
        ['Open track page — Archive'],
        'the folded C1 project hides its two track cards; Archive stays ungrouped',
      );

      const projectSearch = typeSearch(board, tree, 'ep300');
      assert.deepEqual(
        trackCards(projectSearch).map((card) => card.props['aria-label']),
        ['Open track page — Vision', 'Open track page — Language'],
        'the hit tracks are visible again',
      );
      assert.equal(
        findAll(projectSearch, (element) => element.props && element.props['data-search-hits'])[0].props['data-search-hits'],
        '6',
      );
    } finally {
      board.dispose();
    }
  });

  test('searching never writes to the host or the payload', async () => {
    const payload = searchFixture();
    const board = await renderBoard(payload);
    try {
      const before = board.fetches.length;
      const detailBefore = payload.board.tracks[0].nodes[1].detail;
      const tree = typeSearch(board, board.tree, 'ep300');
      assert.ok(nodeViews(tree).length > 0);
      assert.equal(board.fetches.length, before, 'no request is made for a query');
      assert.equal(payload.board.tracks[0].nodes[1].detail, detailBefore, 'the payload is not rewritten');
      assert.equal(findAll(tree, (element) => element.props && element.props['data-board-search'] === 'true').length, 1);
    } finally {
      board.dispose();
    }
  });
});
