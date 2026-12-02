/**
 * Contract checks for the images block on the client's node page.
 *
 * These run against the same stub React as `contract.test.js`, without a
 * browser or a dependency: the board payload is fetched through the stubbed
 * loader, the node page is reached by clicking the track and node links, and
 * the returned element tree is inspected directly.
 */

import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createReact } from './react-stub.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLIENT = `${ROOT}client.js`;

// In the future relative to the run, so every age renders as "just now"
// (a fixed timestamp made this suite fail one minute after it was written).
const NOW = new Date(Date.now() + 60_000).toISOString();
const PNG_ID = 'a1b2c3d4e5f60718';
const WEBP_ID = '0123456789abcdef';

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
    counts: { done: 1, active: 1, blocked: 0, todo: 1 },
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
  const fetches = [];
  globalThis.fetch = async (url, options) => {
    fetches.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(JSON.stringify(fixtureBoard(target))),
    };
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

describe('node page images', () => {
  test('renders inline images inside the detail text between its paragraphs', async () => {
    const target = node('t1-2', 'Tune schedule', {
      status: 'done',
      detail: `tried LR 1e-4\n![val loss curve](asset:${WEBP_ID})\n![train loss](asset:${PNG_ID})\nwarm restart`,
      images: [
        { id: PNG_ID, label: 'train loss', added_at: NOW },
        { id: WEBP_ID, label: 'val loss', added_at: NOW },
      ],
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);

      const figures = findAll(page, (element) => element.type === 'figure');
      assert.equal(figures.length, 2, 'one figure per inline image');

      const images = findAll(page, (element) => element.type === 'img');
      assert.equal(images.length, 2);
      assert.deepEqual(
        images.map((element) => element.props.src),
        [`/exp-board/asset?id=${WEBP_ID}`, `/exp-board/asset?id=${PNG_ID}`],
        'images follow the order of the detail text',
      );
      assert.deepEqual(
        images.map((element) => element.props.alt),
        ['val loss curve', 'train loss'],
        'the Markdown alt is the image alt and caption',
      );
      assert.ok(
        images.every((element) => element.props.loading === 'lazy'),
        'inline images load lazily',
      );
      assert.ok(
        images.every((element) => {
          const style = element.props.style;
          return (
            style.display === 'block' &&
            style.maxWidth === '100%' &&
            style.height === 'auto' &&
            style.margin === '10px 0' &&
            !('maxHeight' in style) &&
            !('background' in style) &&
            !('border' in style) &&
            !('borderRadius' in style)
          );
        }),
        'the image is plain flow content with no frame or fixed height',
      );

      const captions = findAll(page, (element) => element.type === 'figcaption');
      assert.equal(captions.length, 2);
      assert.match(textOf(captions[0]), /val loss curve/);
      assert.match(textOf(captions[1]), /train loss/);

      const text = textOf(page);
      assert.match(text, /tried LR 1e-4/);
      assert.match(text, /warm restart/);
      assert.match(text, /Detail/);
      assert.match(text, /Next \/ blocker/);
      assert.doesNotMatch(text, /Images/, 'the old bottom image gallery is gone');
    } finally {
      board.dispose();
    }
  });

  test('a node without images renders no bottom gallery, image or figure', async () => {
    const target = node('t1-2', 'Tune schedule', { detail: 'tried LR 1e-4' });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);

      assert.equal(findAll(page, (element) => element.type === 'img').length, 0);
      assert.equal(findAll(page, (element) => element.type === 'figure').length, 0);
      const text = textOf(page);
      assert.doesNotMatch(text, /Images/);
      assert.doesNotMatch(text, /images/);

      // The surrounding page is still the node page it was before images.
      assert.match(text, /Tune schedule/);
      assert.match(text, /Detail/);
      assert.match(text, /tried LR 1e-4/);
      assert.match(text, /Next \/ blocker/);
      assert.match(text, /Depends on/);
    } finally {
      board.dispose();
    }
  });

  test('a malformed images value does not throw and renders nothing', async () => {
    for (const images of ['not-an-array', null, 42, {}]) {
      const target = node('t1-2', 'Tune schedule', { images });
      const board = await renderBoard(target);
      try {
        const page = openNodePage(board, target);
        assert.equal(findAll(page, (element) => element.type === 'img').length, 0);
        assert.equal(findAll(page, (element) => element.type === 'figure').length, 0);
        assert.match(textOf(page), /Tune schedule/);
      } finally {
        board.dispose();
      }
    }
  });

  test('junk image entries are skipped and an unembedded image is offered, not lost', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail: 'tried LR 1e-4',
      images: [
        null,
        { id: '../etc/passwd', label: 'bad' },
        { id: PNG_ID, label: 'train loss', added_at: NOW },
      ],
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.equal(findAll(page, (element) => element.type === 'img').length, 0);
      assert.match(textOf(page), /1 image not embedded/);

      const orphan = labelled(page, '1 image not embedded');
      assert.equal(orphan.length, 1, 'the unembedded image row is a button');
      const opened = board.click(orphan[0]);
      const images = findAll(opened, (element) => element.type === 'img');
      assert.equal(images.length, 1);
      assert.equal(images[0].props.src, `/exp-board/asset?id=${PNG_ID}`);
    } finally {
      board.dispose();
    }
  });
});

describe('images locale keys', () => {
  test('en and zh define the images keys with identical key sets', () => {
    const client = loadClient();
    const dict = client.dicts['exp-board'];
    assert.ok(dict, 'the exp-board namespace was registered');

    assert.deepEqual(Object.keys(dict.en).sort(), Object.keys(dict.zh).sort());
    assert.equal(dict.en.images, 'Images');
    assert.equal(dict.zh.images, '圖片');
    assert.equal(dict.en.image_one, '{n} image');
    assert.equal(dict.zh.image_one, '{n} 張圖');
    assert.equal(dict.en.image_count, '{n} images');
    assert.equal(dict.zh.image_count, '{n} 張圖');
    assert.equal(dict.en.insert_image, 'Insert image');
    assert.equal(dict.zh.insert_image, '插入圖片');
    assert.equal(dict.zh.image_missing, '圖片 {id} 不存在於這個節點');
    assert.equal(dict.zh.orphan_one, '未嵌入的圖：{n} 張');

    client.renderer.unmount();
  });
});