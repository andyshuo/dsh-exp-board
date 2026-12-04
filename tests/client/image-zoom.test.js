/**
 * Contract checks for #92: an inline image on the node page opens a larger,
 * full-screen view.
 *
 * The real `client.js` is loaded through the stub `window.__ModuleLoader__` and
 * rendered with the stub React (no browser, no dependency). A minimal
 * `document` makes the dialog's Escape listener observable, and the image
 * element itself is given a `focus()` so "focus returns to the image that
 * opened the view" can be checked without a DOM.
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

function jsonResponse(body) {
  return { ok: true, status: 200, json: async () => body };
}

/** A minimal `document` so the dialog's Escape listener is observable. */
function fakeDocument() {
  const listeners = {};
  return {
    visibilityState: 'visible',
    activeElement: null,
    addEventListener(type, handler) {
      listeners[type] = listeners[type] || [];
      if (!listeners[type].includes(handler)) listeners[type].push(handler);
    },
    removeEventListener(type, handler) {
      listeners[type] = (listeners[type] || []).filter((entry) => entry !== handler);
    },
    dispatch(type, event) {
      (listeners[type] || []).forEach((handler) => handler(event));
    },
  };
}

/** Build the module the way the browser does and apply it to a stub context. */
function loadClient() {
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

  return { React, renderer, dicts, registrations };
}

/** Render the registered main page against a one-node board fixture. */
async function renderBoard(target) {
  const client = loadClient();
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const document = fakeDocument();
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  globalThis.document = document;
  globalThis.fetch = async (url) => jsonResponse(JSON.parse(JSON.stringify(fixtureBoard(target))));

  let tree;
  try {
    tree = client.renderer.render(client.React.createElement(main.component, {}));
    tree = await client.renderer.settle();
  } catch (error) {
    client.renderer.unmount();
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
    throw error;
  }

  return {
    ...client,
    tree,
    document,
    click(element, event) {
      assert.ok(element && typeof element.props.onClick === 'function', 'element has an onClick');
      element.props.onClick(event);
      this.tree = client.renderer.flush();
      return this.tree;
    },
    flush() {
      this.tree = client.renderer.flush();
      return this.tree;
    },
    dispose() {
      client.renderer.unmount();
      globalThis.fetch = originalFetch;
      globalThis.document = originalDocument;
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

function dialogOf(tree) {
  return findAll(tree, (node) => node.props && node.props.role === 'dialog')[0];
}

function inlineImages(tree) {
  return findAll(tree, (node) => node.type === 'img');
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

/**
 * Click an inline image the way a browser would: the handler receives the
 * image element as `currentTarget`. The tree element doubles as the element
 * that can take focus, so the focus-restore check is exact.
 */
function clickImage(board, image) {
  image.focus = function focus() {
    board.document.activeElement = this;
  };
  const page = board.click(image, { currentTarget: image });
  return { page, image };
}

function imageTarget(detail, images, extra = {}) {
  return node('t1-2', 'Tune schedule', {
    status: 'done',
    detail,
    images,
    ...extra,
  });
}

describe('inline image zoom', () => {
  test('a click opens a modal dialog with the image, its label and a close button', async () => {
    const target = imageTarget(`tried LR 1e-4\n![val loss curve](asset:${WEBP_ID})\nwarm restart`, [
      { id: WEBP_ID, label: 'val loss', added_at: NOW },
    ]);
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const images = inlineImages(page);
      assert.equal(images.length, 1);

      const image = images[0];
      assert.equal(image.props.tabIndex, 0, 'the inline image is focusable');
      assert.equal(image.props.role, 'button', 'the inline image is a button');
      assert.equal(image.props['aria-label'], 'Enlarge image', 'the image says what it does');

      const { page: opened } = clickImage(board, image);
      const dialog = dialogOf(opened);
      assert.ok(dialog, 'the click opened a dialog');
      assert.equal(dialog.props['aria-modal'], 'true');
      assert.equal(dialog.props['aria-label'], 'val loss', 'the dialog is named by the image label');

      const enlarged = findAll(dialog, (element) => element.type === 'img');
      assert.equal(enlarged.length, 1);
      assert.equal(enlarged[0].props.src, `/exp-board/asset?id=${WEBP_ID}`);
      assert.equal(enlarged[0].props.style.maxWidth, '92vw');
      assert.equal(enlarged[0].props.style.maxHeight, '88vh');
      assert.equal(enlarged[0].props.style.objectFit, 'contain');
      assert.equal(enlarged[0].props.style.background, 'transparent');

      const close = findAll(dialog, (element) => element.type === 'button' && element.props['aria-label'] === 'Close');
      assert.equal(close.length, 1, 'the dialog has one close button');

      const meta = textOf(dialog);
      assert.match(meta, /val loss/, 'the caption line carries the label');
      assert.match(meta, new RegExp(WEBP_ID), 'the caption line carries the node id');
      assert.match(meta, /added just now/, 'the caption line carries the relative time');
    } finally {
      board.dispose();
    }
  });

  test('Escape, the backdrop and the close button each close the dialog and return focus', async () => {
    const target = imageTarget(`![val loss curve](asset:${WEBP_ID})`, [
      { id: WEBP_ID, label: 'val loss', added_at: NOW },
    ]);
    const board = await renderBoard(target);
    try {
      openNodePage(board, target);

      const reopen = () => {
        const image = inlineImages(board.tree)[0];
        const { page, image: origin } = clickImage(board, image);
        assert.ok(dialogOf(page), 'the dialog is open');
        return origin;
      };

      // Escape
      let origin = reopen();
      board.document.dispatch('keydown', { key: 'Escape' });
      let closed = board.flush();
      assert.equal(dialogOf(closed), undefined, 'Escape closes the dialog');
      assert.equal(board.document.activeElement, origin, 'Escape returns focus to the image');

      // Backdrop
      origin = reopen();
      const backdrop = findAll(dialogOf(board.tree), (element) =>
        Boolean(element.props && element.props['data-image-zoom-backdrop']),
      )[0];
      assert.ok(backdrop, 'the dialog has a clickable backdrop');
      closed = board.click(backdrop);
      assert.equal(dialogOf(closed), undefined, 'clicking the backdrop closes the dialog');
      assert.equal(board.document.activeElement, origin, 'the backdrop returns focus to the image');

      // Close button
      origin = reopen();
      const close = findAll(
        dialogOf(board.tree),
        (element) => element.type === 'button' && element.props['aria-label'] === 'Close',
      )[0];
      assert.ok(close, 'the dialog has a close button');
      closed = board.click(close);
      assert.equal(dialogOf(closed), undefined, 'the close button closes the dialog');
      assert.equal(board.document.activeElement, origin, 'the close button returns focus to the image');
    } finally {
      board.dispose();
    }
  });

  test('Enter and Space open the dialog from the focused image', async () => {
    const target = imageTarget(`![val loss curve](asset:${WEBP_ID})`, [
      { id: WEBP_ID, label: 'val loss', added_at: NOW },
    ]);
    const board = await renderBoard(target);
    try {
      openNodePage(board, target);
      for (const key of ['Enter', ' ']) {
        const image = inlineImages(board.tree)[0];
        image.focus = function focus() {
          board.document.activeElement = this;
        };
        assert.equal(typeof image.props.onKeyDown, 'function', 'the image handles keys');
        image.props.onKeyDown({ key, currentTarget: image, preventDefault() {} });
        const opened = board.flush();
        assert.ok(dialogOf(opened), `${key === ' ' ? 'Space' : key} opens the dialog`);

        const close = findAll(dialogOf(opened), (element) => element.type === 'button' && element.props['aria-label'] === 'Close')[0];
        board.click(close);
      }
    } finally {
      board.dispose();
    }
  });

  test('an image without a label names the dialog with the generic image label', async () => {
    const target = imageTarget(`![curve](asset:${WEBP_ID})`, [{ id: WEBP_ID, label: '', added_at: '' }]);
    const board = await renderBoard(target);
    try {
      openNodePage(board, target);
      const image = inlineImages(board.tree)[0];
      const { page } = clickImage(board, image);
      const dialog = dialogOf(page);
      assert.ok(dialog);
      assert.equal(dialog.props['aria-label'], 'Image');
    } finally {
      board.dispose();
    }
  });

  test('a node without an inline image has no dialog at all', async () => {
    const target = node('t1-2', 'Tune schedule', { detail: 'tried LR 1e-4' });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.equal(dialogOf(page), undefined, 'no dialog without an inline image');
    } finally {
      board.dispose();
    }
  });
});
