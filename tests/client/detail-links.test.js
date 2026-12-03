/**
 * Contract checks for inline links on the node page detail (#68).
 *
 * Like `images.test.js` and `detail-codeblock.test.js`, this loads the real
 * `client.js` through the stub `window.__ModuleLoader__`, renders the board
 * with a stub React and reaches the node page through the board's own links.
 * No browser, no DOM, no dependency beyond Node's test runner.
 */

import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { before, describe, test } from 'node:test';

import { createReact } from './react-stub.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLIENT = `${ROOT}client.js`;
const NOW = '2026-12-02T13:50:00.000Z';
const LINK = 'var(--dsw-static-blue-600, #2563eb)';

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

function fixtureBoard(target) {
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
          nodes: [node('t1-1', 'Prepare data', { status: 'done' }), target, node('t1-3', 'Write report')],
        },
      ],
      events: [],
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 0, active: 0, blocked: 0, todo: 0 },
  };
}

/** Build the module the way the browser does and apply it to a stub context. */
function loadClient() {
  const { React, renderer } = createReact();
  const registrations = [];
  const injectedSlots = [];
  const dicts = {};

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
        const dict = (dicts[namespace] && dicts[namespace].en) || {};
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

  return { React, renderer, module, registrations, injectedSlots, dicts };
}

/** Render the registered main page against a fixture payload. */
async function renderBoard(target) {
  const client = loadClient();
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => JSON.parse(JSON.stringify(fixtureBoard(target))),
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

/** Open the node page for `target` through the board's own links. */
function openNodePage(board, target) {
  const openTrack = labelled(board.tree, 'Open track page — Baseline');
  assert.equal(openTrack.length, 1, 'the Baseline track link is on the board');
  const trackPage = board.click(openTrack[0]);

  const openNode = labelled(trackPage, `Open node page — ${target.title}`);
  assert.ok(openNode.length > 0, `the ${target.title} node link is on the track page`);
  return board.click(openNode[0]);
}

/** The node page's unframed detail container (the read-only branch). */
function detailContainer(page) {
  const container = findAll(
    page,
    (element) =>
      element.type === 'div' &&
      element.props &&
      element.props.style &&
      element.props.style.whiteSpace === 'pre-wrap' &&
      element.props.style.width === '100%',
  )[0];
  assert.ok(container, 'the node page renders the read-only detail container');
  return container;
}

/** Anchors inside the detail container, in document order. */
function detailLinks(page) {
  return findAll(detailContainer(page), (element) => element.type === 'a');
}

function assertLinkStyle(anchor) {
  const style = anchor.props.style;
  assert.equal(style.color, LINK, 'links use the blue text token');
  assert.equal(style.textDecoration, 'underline');
  assert.equal(style.wordBreak, 'break-all');
  assert.equal(style.cursor, 'pointer');
}

describe('node page detail links', () => {
  test('a markdown link becomes an anchor that survives a new window', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail: 'See [the runbook](https://example.com/runbook) before tuning.',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const links = detailLinks(page);
      assert.equal(links.length, 1, 'exactly one anchor renders');
      const anchor = links[0];
      assert.equal(anchor.props.href, 'https://example.com/runbook');
      assert.equal(textOf(anchor), 'the runbook');
      assert.equal(anchor.props.target, '_blank', 'DSH desktop only opens targets that ask for a new window');
      assert.equal(anchor.props.rel, 'noreferrer noopener');
      assertLinkStyle(anchor);
      assert.equal(textOf(detailContainer(page)).includes('](https://'), false, 'the markdown syntax is gone');
    } finally {
      board.dispose();
    }
  });

  test('a bare https URL autolinks and keeps trailing punctuation outside the anchor', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail: 'Logs at https://example.com/log?run=7, notes at http://example.org/a).',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const links = detailLinks(page);
      assert.deepEqual(
        links.map((anchor) => anchor.props.href),
        ['https://example.com/log?run=7', 'http://example.org/a'],
      );
      links.forEach((anchor) => {
        assert.equal(anchor.props.target, '_blank');
        assert.equal(anchor.props.rel, 'noreferrer noopener');
        assertLinkStyle(anchor);
      });
      assert.match(textOf(detailContainer(page)), /run=7, notes/);
      assert.match(textOf(detailContainer(page)), /a\)\.$/);
    } finally {
      board.dispose();
    }
  });

  test('only http(s) becomes an anchor; other schemes and relative paths stay text', async () => {
    const detail = [
      'bad [js](javascript:alert(1)) and [data](data:text/html,hi) and [file](file:///etc/passwd)',
      'proto [p](//example.com/x) rel [r](./notes.md) ftp [f](ftp://example.com/x)',
    ].join('\n');
    const target = node('t1-2', 'Tune schedule', { detail });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.equal(detailLinks(page).length, 0, 'no dangerous or relative target renders as an anchor');
      const text = textOf(detailContainer(page));
      assert.ok(text.includes('javascript:alert(1)'), 'the javascript target stays visible as text');
      assert.ok(text.includes('data:text/html,hi'));
      assert.ok(text.includes('file:///etc/passwd'));
      assert.ok(text.includes('//example.com/x'));
      assert.ok(text.includes('./notes.md'));
      assert.ok(text.includes('ftp://example.com/x'));
    } finally {
      board.dispose();
    }
  });

  test('fenced and inline code never autolink', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail: '```\ncurl https://example.com/fenced\n```\ninline `https://example.com/inline` stays code.',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.equal(detailLinks(page).length, 0, 'code spans and fences are not linkified');
      const inline = findAll(
        detailContainer(page),
        (element) => element.type === 'code' && element.props['data-lang'] === undefined,
      );
      assert.ok(inline.some((element) => textOf(element) === 'https://example.com/inline'));
      assert.match(textOf(detailContainer(page)), /https:\/\/example\.com\/fenced/);
    } finally {
      board.dispose();
    }
  });

  test('links render inside table cells and keep the table', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail: '| run | link |\n| --- | --- |\n| 7 | [logs](https://example.com/logs) |\n| 8 | https://example.org/raw |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = findAll(detailContainer(page), (element) => element.type === 'table')[0];
      assert.ok(table, 'the pipe table still renders');
      const cellLinks = findAll(table, (element) => element.type === 'a');
      assert.deepEqual(
        cellLinks.map((anchor) => anchor.props.href),
        ['https://example.com/logs', 'https://example.org/raw'],
      );
      cellLinks.forEach((anchor) => assert.equal(anchor.props.target, '_blank'));
      assert.equal(findAll(table, (element) => element.type === 'td').length, 4);
    } finally {
      board.dispose();
    }
  });

  test('an asset image still renders, and a bracketed alt stays literal text', async () => {
    const id = '0123456789abcdef';
    const plain = node('t1-2', 'Tune schedule', {
      detail: `before ![chart](asset:${id}) after`,
      images: [{ id, label: 'chart', added_at: NOW }],
    });
    const bracketed = node('t1-2', 'Tune schedule', { detail: `before ![a [beta] 圖](asset:${id}) after` });

    const first = await renderBoard(plain);
    try {
      const page = openNodePage(first, plain);
      const images = findAll(detailContainer(page), (element) => element.type === 'img');
      assert.equal(images.length, 1, 'the asset image still renders');
      assert.equal(images[0].props.src, `/exp-board/asset?id=${id}`);
      assert.match(textOf(detailContainer(page)), /before .* after/);
    } finally {
      first.dispose();
    }

    const second = await renderBoard(bracketed);
    try {
      const page = openNodePage(second, bracketed);
      assert.equal(detailLinks(page).length, 0, 'a bracketed alt never becomes an anchor');
      assert.equal(findAll(detailContainer(page), (element) => element.type === 'a').length, 0);
      const text = textOf(detailContainer(page));
      assert.ok(text.includes(`asset:${id}`), 'the unparsed image syntax stays visible as text');
      assert.ok(text.includes('beta'));
      assert.match(text, /before .* after/);
    } finally {
      second.dispose();
    }
  });

  test('a link-free, pipe-free detail renders byte-identically to its source', async () => {
    const detail = 'plain 100% done\nsecond line: no links, no pipes';
    const target = node('t1-2', 'Tune schedule', { detail });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.equal(textOf(detailContainer(page)), detail, 'the detail text is unchanged');
      assert.equal(detailLinks(page).length, 0);
      assert.equal(findAll(detailContainer(page), (element) => element.type === 'table').length, 0);
    } finally {
      board.dispose();
    }
  });
});
