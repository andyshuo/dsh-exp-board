/**
 * Contract checks for deleting a card or a track from the UI (#86).
 *
 * The real `client.js` is loaded through the stub `window.__ModuleLoader__`
 * contract and rendered with the committed stub React into a plain object tree;
 * `fetch` is the only Host boundary. Pages are reached through their own links,
 * so a test walks the same path a reader takes: board → track → node.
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

/**
 * A three-level chain under t1-2 (t1-3 inside it, t1-4 inside t1-3) plus one
 * unrelated root, so a node delete has both sub-cards and history to report.
 */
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
            node('t1-1', 'Prepare data', { status: 'done' }),
            node('t1-2', 'Tune schedule', { summary: 'LR 1e-4', next: 'Raise LR to 2e-4', kind: 'run' }),
            node('t1-3', 'Check learning rate', { parent: 't1-2' }),
            node('t1-4', 'Compare seeds', { parent: 't1-3', status: 'todo' }),
          ],
        },
      ],
      events: [
        { at: NOW, node: 't1-1', track: 'track1', from: 'todo', to: 'done', summary: 'prepared' },
        { at: NOW, node: 't1-2', track: 'track1', from: 'todo', to: 'active', summary: 'started' },
        { at: NOW, node: 't1-3', track: 'track1', from: 'todo', to: 'active', summary: 'sub-step' },
        { at: NOW, node: 't1-4', track: 'track1', from: 'todo', to: 'blocked', summary: 'waiting' },
      ],
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 1, active: 2, blocked: 0, todo: 1 },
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

  return { React, renderer, module, registrations, dicts };
}

/**
 * Render the board, navigate to a track or node page, and record every POST.
 * `respond` answers the delete route; GET always serves the fixture.
 */
async function renderPage(where = 'node', options = {}) {
  const client = loadClient();
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const posts = [];
  const gets = { count: 0 };
  const respond =
    options.respond ||
    (() => ({ body: { ok: true, deleted: { nodes: ['t1-2', 't1-3', 't1-4'], events: 3 } } }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, request = {}) => {
    if (request.method === 'POST') {
      const body = JSON.parse(request.body);
      posts.push({ url, body });
      const answer = respond(body);
      return {
        ok: answer.status !== undefined ? answer.status < 400 : true,
        status: answer.status || 200,
        json: async () => answer.body,
      };
    }
    gets.count += 1;
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(fixtureBoard())) };
  };

  let tree;
  try {
    tree = client.renderer.render(client.React.createElement(main.component, {}));
    tree = await client.renderer.settle();

    const openTrack = labelled(client.renderer.tree, 'Open track page — Baseline');
    assert.equal(openTrack.length, 1, 'the Baseline track link is on the board');
    click(client, openTrack[0]);
    if (where === 'node') {
      const openNode = labelled(client.renderer.tree, 'Open node page — Tune schedule');
      assert.ok(openNode.length > 0, 'the Tune schedule node link is on the track page');
      click(client, openNode[0]);
    }
  } catch (error) {
    client.renderer.unmount();
    globalThis.fetch = originalFetch;
    throw error;
  }

  return {
    ...client,
    posts,
    gets,
    async settle() {
      return client.renderer.settle();
    },
    dispose() {
      client.renderer.unmount();
      globalThis.fetch = originalFetch;
    },
  };
}

function click(client, element) {
  assert.ok(element && typeof element.props.onClick === 'function', 'element has an onClick');
  element.props.onClick();
  return client.renderer.flush();
}

function walk(tree, visit) {
  if (!tree) return;
  if (Array.isArray(tree)) {
    tree.forEach((child) => walk(child, visit));
    return;
  }
  visit(tree);
  const children = tree.props && Array.isArray(tree.props.children) ? tree.props.children : [];
  children.forEach((child) => walk(child, visit));
}

function findAll(tree, predicate) {
  const found = [];
  walk(tree, (entry) => {
    if (predicate(entry)) found.push(entry);
  });
  return found;
}

function textOf(tree) {
  let output = '';
  walk(tree, (entry) => {
    if (entry.type === '#text') output += entry.text;
  });
  return output;
}

function labelled(tree, label) {
  return findAll(tree, (entry) => entry.props && entry.props['aria-label'] === label);
}

function dialogOf(tree) {
  return findAll(tree, (entry) => entry.props && entry.props.role === 'dialog')[0];
}

function buttonIn(tree, label) {
  return findAll(
    tree,
    (entry) => entry.type === 'button' && entry.props && textOf(entry) === label && typeof entry.props.onClick === 'function',
  )[0];
}

/**
 * A minimal `document` that records keydown listeners, so the dialog's Escape
 * and focus-trap effects can be exercised without a DOM.
 */
function withDocument() {
  const listeners = [];
  const original = globalThis.document;
  const fake = {
    activeElement: null,
    addEventListener(type, fn) {
      listeners.push({ type, fn });
    },
    removeEventListener(type, fn) {
      const index = listeners.findIndex((entry) => entry.type === type && entry.fn === fn);
      if (index >= 0) listeners.splice(index, 1);
    },
    getElementById() {
      return null;
    },
    head: null,
  };
  globalThis.document = fake;
  return {
    listeners,
    keydown(key, extra = {}) {
      let prevented = false;
      const event = { key, preventDefault: () => { prevented = true; }, ...extra };
      listeners.filter((entry) => entry.type === 'keydown').forEach((entry) => entry.fn(event));
      return prevented;
    },
    restore() {
      if (original === undefined) delete globalThis.document;
      else globalThis.document = original;
    },
  };
}

/** Run `work` with a fake timer table and give it back. */
async function withTimers(work) {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = { stub: timers.length + 1 };
    timers.push({ id, fn, ms, args });
    return id;
  };
  globalThis.clearTimeout = () => {};
  try {
    await work(timers);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
  return timers;
}

describe('delete a card or a track from the UI', () => {
  test('the node page and the track page each offer their red delete action', async () => {
    const nodePage = await renderPage('node');
    try {
      const del = labelled(nodePage.renderer.tree, 'Delete card');
      assert.equal(del.length, 1, 'the node page offers Delete card');
      assert.equal(del[0].type, 'button');
      assert.equal(textOf(del[0]), 'Delete card', 'the accessible name contains the visible label');
      assert.match(String(del[0].props.style.background), /red-600|#dc2626/u);
      assert.match(String(del[0].props.style.color), /ffffff|#fff/u);
    } finally {
      nodePage.dispose();
    }

    const trackPage = await renderPage('track');
    try {
      const del = labelled(trackPage.renderer.tree, 'Delete this track');
      assert.equal(del.length, 1, 'the track page offers Delete this track');
      assert.match(String(del[0].props.style.background), /red-600|#dc2626/u);
      assert.equal(nodePage.posts.length + trackPage.posts.length, 0, 'opening a page writes nothing');
    } finally {
      trackPage.dispose();
    }
  });

  test('the card dialog names the card, counts its sub-cards and history, and Cancel writes nothing', async () => {
    const page = await renderPage('node');
    try {
      const tree = click(page, labelled(page.renderer.tree, 'Delete card')[0]);
      const dialog = dialogOf(tree);
      assert.ok(dialog, 'the confirmation dialog is open');
      assert.equal(dialog.props['aria-modal'], 'true');
      const titleId = dialog.props['aria-labelledby'];
      assert.equal(typeof titleId, 'string');
      const title = findAll(dialog, (entry) => entry.props && entry.props.id === titleId)[0];
      assert.equal(textOf(title), 'Delete card “Tune schedule”?');

      const body = textOf(dialog);
      assert.match(body, /This also deletes 2 sub-cards and 3 history entries\./u);
      assert.match(body, /There is no undo\./u);

      const cancel = buttonIn(dialog, 'Cancel');
      const confirm = buttonIn(dialog, 'Delete');
      assert.ok(cancel, 'the dialog has Cancel');
      assert.ok(confirm, 'the dialog has Delete');
      assert.equal(cancel.props.autoFocus, true, 'focus starts on Cancel');
      assert.match(String(confirm.props.style.background), /red-600|#dc2626/u);
      assert.equal(textOf(confirm), 'Delete');

      const closed = click(page, cancel);
      assert.equal(dialogOf(closed), undefined, 'Cancel closes the dialog');
      assert.equal(page.posts.length, 0, 'Cancel never sends a request');
    } finally {
      page.dispose();
    }
  });

  test('Escape cancels and Tab stays inside the dialog', async () => {
    const page = await renderPage('node');
    const doc = withDocument();
    try {
      let tree = click(page, labelled(page.renderer.tree, 'Delete card')[0]);
      assert.ok(dialogOf(tree), 'the dialog is open');
      assert.equal(doc.listeners.filter((entry) => entry.type === 'keydown').length, 1);

      const tabPrevented = doc.keydown('Tab');
      assert.equal(tabPrevented, true, 'Tab is intercepted instead of leaving the modal');

      doc.keydown('Escape');
      tree = page.renderer.flush();
      assert.equal(dialogOf(tree), undefined, 'Escape closes the dialog');
      assert.equal(page.posts.length, 0, 'Escape writes nothing');
    } finally {
      doc.restore();
      page.dispose();
    }
  });

  test('confirming a card posts { node }, returns to its track and shows Deleted <id> for five seconds', async () => {
    const page = await renderPage('node');
    try {
      let tree = click(page, labelled(page.renderer.tree, 'Delete card')[0]);
      const timers = await withTimers(async () => {
        click(page, buttonIn(dialogOf(tree), 'Delete'));
        await page.settle();
      });

      assert.equal(page.posts.length, 1);
      assert.equal(page.posts[0].url, '/exp-board/delete');
      assert.deepEqual(page.posts[0].body, { node: 't1-2' });

      tree = page.renderer.tree;
      assert.equal(dialogOf(tree), undefined, 'a successful delete closes the dialog');
      assert.equal(textOf(tree).includes('Delete this track'), true, 'the reader lands on the track page');
      const notice = findAll(tree, (entry) => entry.props && entry.props['data-deleted-notice'])[0];
      assert.ok(notice, 'the destination page confirms the deletion');
      assert.equal(textOf(notice), 'Deleted t1-2');

      const dismiss = timers.filter((timer) => timer.ms === 5000);
      assert.equal(dismiss.length, 1, 'the notice is scheduled to go away after five seconds');
      dismiss[0].fn();
      tree = page.renderer.flush();
      assert.equal(findAll(tree, (entry) => entry.props && entry.props['data-deleted-notice']).length, 0);
    } finally {
      page.dispose();
    }
  });

  test('confirming a track posts { track, cascade } and returns to the board with Deleted <id>', async () => {
    const page = await renderPage('track', {
      respond: () => ({ body: { ok: true, deleted: { nodes: ['t1-1', 't1-2', 't1-3', 't1-4'], events: 4 } } }),
    });
    try {
      let tree = click(page, labelled(page.renderer.tree, 'Delete this track')[0]);
      const dialog = dialogOf(tree);
      assert.ok(dialog);
      assert.match(textOf(dialog), /Delete track “Baseline”\?/u);
      assert.match(textOf(dialog), /This also deletes 4 cards and 4 history entries\./u);

      click(page, buttonIn(dialog, 'Delete'));
      await page.settle();

      assert.equal(page.posts.length, 1);
      assert.deepEqual(page.posts[0].body, { track: 'track1', cascade: true });
      tree = page.renderer.tree;
      assert.equal(dialogOf(tree), undefined);
      const notice = findAll(tree, (entry) => entry.props && entry.props['data-deleted-notice'])[0];
      assert.equal(textOf(notice), 'Deleted track1');
      assert.equal(textOf(tree).includes('Fixture board'), true, 'the reader lands on the board');
    } finally {
      page.dispose();
    }
  });

  test('a refused delete keeps the dialog open with the server message and never navigates', async () => {
    const page = await renderPage('track', {
      respond: () => ({
        status: 400,
        body: { ok: false, error: { code: 'invalid', message: 'Track track1 still has 4 nodes.' } },
      }),
    });
    try {
      const tree = click(page, labelled(page.renderer.tree, 'Delete this track')[0]);
      click(page, buttonIn(dialogOf(tree), 'Delete'));
      await page.settle();

      const after = page.renderer.tree;
      const dialog = dialogOf(after);
      assert.ok(dialog, 'the dialog stays open');
      assert.match(textOf(dialog), /Could not delete: Track track1 still has 4 nodes\./u);
      assert.equal(page.posts.length, 1);
      assert.equal(findAll(after, (entry) => entry.props && entry.props['data-deleted-notice']).length, 0);
    } finally {
      page.dispose();
    }
  });
});
