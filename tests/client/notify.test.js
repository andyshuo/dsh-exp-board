/**
 * Contract checks for the notify-target chip (#40).
 *
 * The chip lives in the shared board header and only exists because the host
 * stores the target (#39). These tests load the real `client.js` through the
 * stub `window.__ModuleLoader__`, render it with the stub React (no browser),
 * hand it a stub `useSessions` standard prop, and collect the write requests a
 * real `fetch` would carry.
 */

import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { before, describe, test } from 'node:test';

import { createReact } from './react-stub.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLIENT = `${ROOT}client.js`;
const NOW = '2026-12-02T13:50:00.000Z';
const NOTIFY_ROUTE = '/exp-board/notify-target';

/** The shell's standard `useSessions` snapshot, stubbed with three sessions. */
const SESSION_STATE = {
  ids: ['s1', 's2', 's3'],
  byId: {
    s1: { id: 's1', title: 'Tune run' },
    s2: { id: 's2', title: 'Eval sweep' },
    s3: { id: 's3', title: 'Write-up' },
  },
};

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

/** A one-track board with the notify fields the host (#39) serves. */
function fixture(notifyTarget = null, notifyLast = null) {
  return {
    ok: true,
    board: {
      version: 1,
      title: 'Fixture board',
      updated_at: NOW,
      notify_target: notifyTarget,
      notify_last: notifyLast,
      tracks: [
        {
          id: 'track1',
          name: 'Baseline',
          goal: 'Finish the baseline',
          nodes: [
            node('t1-1', 'Prepare data', { status: 'done' }),
            node('t1-2', 'Tune schedule', { detail: 'tried LR 1e-4' }),
          ],
        },
      ],
      events: [],
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 1, active: 1, blocked: 0, todo: 0 },
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/** A minimal `document` so the picker's Escape listener is observable. */
function fakeDocument() {
  const listeners = {};
  return {
    visibilityState: 'visible',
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
        // The profile is Chinese, so the contract strings are the zh ones.
        const dict = (dicts[namespace] && dicts[namespace].zh) || {};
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

/**
 * Render the registered main page against `payload`. `options.post` decides
 * how the notify route answers; every notify POST body is recorded.
 */
async function renderBoard(payload, options = {}) {
  const client = loadClient();
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const requests = [];
  const document = options.document === null ? undefined : options.document || fakeDocument();
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  globalThis.document = document;

  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      requests.push({ url, body });
      const handler = options.post;
      if (typeof handler === 'function') return handler(url, body);
      return jsonResponse({ ok: true });
    }
    return jsonResponse(JSON.parse(JSON.stringify(payload)));
  };

  let tree;
  try {
    tree = client.renderer.render(
      client.React.createElement(main.component, {
        useSessions: options.useSessions === null ? undefined : options.useSessions || ((selector) => selector(SESSION_STATE)),
      }),
    );
    tree = await client.renderer.settle();
  } catch (error) {
    client.renderer.unmount();
    globalThis.fetch = originalFetch;
    throw error;
  }

  const view = { ...client, tree, requests, document };
  view.click = async (element) => {
    assert.ok(element && typeof element.props.onClick === 'function', 'element has an onClick');
    element.props.onClick();
    view.tree = await client.renderer.settle();
    return view.tree;
  };
  view.settle = async () => {
    view.tree = await client.renderer.settle();
    return view.tree;
  };
  view.dispose = () => {
    client.renderer.unmount();
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
  };
  return view;
}

function walk(root, visit) {
  if (!root) return;
  if (Array.isArray(root)) {
    root.forEach((child) => walk(child, visit));
    return;
  }
  visit(root);
  const children = root.props && Array.isArray(root.props.children) ? root.props.children : [];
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

/** The chip is the only header button whose accessible name starts 通知對象:. */
function chipOf(tree) {
  return findAll(
    tree,
    (entry) => entry.type === 'button' && typeof entry.props['aria-label'] === 'string' && entry.props['aria-label'].startsWith('通知對象：'),
  )[0];
}

/** Buttons whose accessible name contains `substring` (labels are localized). */
function labelledContaining(tree, substring) {
  return findAll(
    tree,
    (entry) => entry.type === 'button' && typeof entry.props['aria-label'] === 'string' && entry.props['aria-label'].includes(substring),
  );
}

/** The open-track / open-node button for one board name. */
function navigateButton(tree, name) {
  return findAll(tree, (entry) => {
    const label = entry.props ? entry.props['aria-label'] : '';
    return (
      typeof entry.props.onClick === 'function' &&
      typeof label === 'string' &&
      label.includes(name) &&
      (label.includes('頁面') || label.includes('page'))
    );
  })[0];
}

function panelOf(tree) {
  return findAll(tree, (entry) => entry.props && entry.props.role === 'dialog')[0];
}

function radioRows(tree) {
  return findAll(tree, (entry) => entry.type === 'button' && entry.props && entry.props.role === 'radio');
}

describe('notify target chip', () => {
  test('the chip names the target title, and 未設定 when no target is stored', async () => {
    const withTarget = await renderBoard(fixture({ session_id: 's2', title: 'Eval sweep', updated_at: NOW }));
    try {
      const chip = chipOf(withTarget.tree);
      assert.ok(chip, 'the header carries the notify chip');
      assert.match(textOf(chip), /通知對象：Eval sweep/);
      assert.equal(chip.props['aria-expanded'], 'false');
    } finally {
      withTarget.dispose();
    }

    const withoutTarget = await renderBoard(fixture());
    try {
      const chip = chipOf(withoutTarget.tree);
      assert.ok(chip, 'the header carries the notify chip when unset');
      assert.match(textOf(chip), /通知對象：未設定/);
    } finally {
      withoutTarget.dispose();
    }
  });

  test('the panel lists the useSessions rows, and picking one posts {sessionId,title}', async () => {
    const board = await renderBoard(fixture());
    try {
      await board.click(chipOf(board.tree));
      const panel = panelOf(board.tree);
      assert.ok(panel, 'clicking the chip opens the picker');

      const text = textOf(panel);
      assert.match(text, /不通知（只記錄留言）/);
      ['Tune run', 'Eval sweep', 'Write-up'].forEach((title) => assert.match(text, new RegExp(title)));

      const row = findAll(panel, (entry) => entry.type === 'button' && textOf(entry).includes('Eval sweep'))[0];
      assert.ok(row, 'each session has a radio row');
      await board.click(row);

      assert.equal(board.requests.length, 1, 'one write request');
      assert.equal(board.requests[0].url, NOTIFY_ROUTE);
      assert.deepEqual(board.requests[0].body, { sessionId: 's2', title: 'Eval sweep' });
      assert.equal(panelOf(board.tree), undefined, 'a successful pick closes the panel');
      // The local payload is updated optimistically, before the next 3 s poll.
      assert.match(textOf(board.tree), /通知對象：Eval sweep/);
    } finally {
      board.dispose();
    }
  });

  test('picking 不通知 posts {clear:true} and the chip returns to 未設定', async () => {
    const board = await renderBoard(fixture({ session_id: 's2', title: 'Eval sweep', updated_at: NOW }));
    try {
      await board.click(chipOf(board.tree));
      const off = findAll(panelOf(board.tree), (entry) => entry.type === 'button' && textOf(entry).includes('不通知'))[0];
      assert.ok(off, 'the panel offers the do-not-notify row');
      await board.click(off);

      assert.equal(board.requests.length, 1);
      assert.deepEqual(board.requests[0].body, { clear: true });
      assert.match(textOf(board.tree), /通知對象：未設定/);
    } finally {
      board.dispose();
    }
  });

  test('a failed last push shows 推播失敗 plus the error on the chip title', async () => {
    const board = await renderBoard(
      fixture({ session_id: 's2', title: 'Eval sweep', updated_at: NOW }, { at: NOW, ok: false, error: 'session is gone' }),
    );
    try {
      const chip = chipOf(board.tree);
      assert.match(textOf(chip), /推播失敗/);
      assert.equal(chip.props.title, 'session is gone');
    } finally {
      board.dispose();
    }
  });

  test('saving disables every row; a failed save shows a role=alert line and keeps the panel open', async () => {
    const pending = () => new Promise(() => {});
    const saving = await renderBoard(fixture(), { post: pending });
    try {
      await saving.click(chipOf(saving.tree));
      const row = findAll(panelOf(saving.tree), (entry) => entry.type === 'button' && textOf(entry).includes('Tune run'))[0];
      await saving.click(row);

      const panel = panelOf(saving.tree);
      assert.ok(panel, 'the panel stays open while the write is pending');
      const buttons = findAll(panel, (entry) => entry.type === 'button');
      assert.ok(buttons.length >= 2, 'the panel has the off row and session rows');
      buttons.forEach((button) => assert.equal(button.props.disabled, true, 'every row is disabled while saving'));
      assert.match(textOf(panel), /儲存中…/);
    } finally {
      saving.dispose();
    }

    const failing = await renderBoard(fixture(), {
      post: () => jsonResponse({ ok: false, error: { code: 'invalid', message: 'title is empty' } }, 400),
    });
    try {
      await failing.click(chipOf(failing.tree));
      const row = findAll(panelOf(failing.tree), (entry) => entry.type === 'button' && textOf(entry).includes('Tune run'))[0];
      await failing.click(row);

      const panel = panelOf(failing.tree);
      assert.ok(panel, 'a failed write leaves the panel open');
      const alert = findAll(panel, (entry) => entry.props && entry.props.role === 'alert')[0];
      assert.ok(alert, 'the failure is a role=alert line');
      assert.match(textOf(alert), /title is empty/);
      assert.equal(alert.props.style.color !== undefined, true, 'the alert uses the red token');
    } finally {
      failing.dispose();
    }
  });

  test('the track page and the node page render the same chip', async () => {
    const board = await renderBoard(fixture({ session_id: 's2', title: 'Eval sweep', updated_at: NOW }));
    try {
      const openTrack = navigateButton(board.tree, 'Baseline');
      assert.ok(openTrack, 'the Baseline track link is on the board');
      await board.click(openTrack);
      assert.ok(chipOf(board.tree), 'the track page shows the chip');

      const openNode = navigateButton(board.tree, 'Tune schedule');
      assert.ok(openNode, 'the Tune schedule node link is on the track page');
      await board.click(openNode);
      assert.ok(chipOf(board.tree), 'the node page shows the chip');
    } finally {
      board.dispose();
    }
  });

  test('the chip and its panel never change the board view; Escape closes the panel', async () => {
    const board = await renderBoard(fixture({ session_id: 's2', title: 'Eval sweep', updated_at: NOW }));
    try {
      await board.click(chipOf(board.tree));
      assert.ok(panelOf(board.tree), 'the picker is open on the board page');
      assert.equal(chipOf(board.tree).props['aria-expanded'], 'true');
      // Opening the picker did not navigate away from the board.
      assert.ok(
        navigateButton(board.tree, 'Baseline'),
        'the board page is still rendered under the panel',
      );

      board.document.dispatch('keydown', { key: 'Escape' });
      await board.settle();
      assert.equal(panelOf(board.tree), undefined, 'Escape closes the panel');
      assert.match(textOf(board.tree), /Fixture board/);
    } finally {
      board.dispose();
    }

    const deep = await renderBoard(fixture({ session_id: 's2', title: 'Eval sweep', updated_at: NOW }));
    try {
      const openTrack = navigateButton(deep.tree, 'Baseline');
      await deep.click(openTrack);
      await deep.click(chipOf(deep.tree));
      const row = findAll(panelOf(deep.tree), (entry) => entry.type === 'button' && textOf(entry).includes('Write-up'))[0];
      await deep.click(row);
      assert.match(textOf(deep.tree), /通知對象：Write-up/, 'picking from the track page updates the chip');
      // Still the track page: the breadcrumb still offers the board crumb.
      assert.ok(navigateButton(deep.tree, 'Tune schedule'));
    } finally {
      deep.dispose();
    }
  });
});