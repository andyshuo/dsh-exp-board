/**
 * Contract checks for the node page's field editor (#81).
 *
 * The real `client.js` is loaded through the stub `window.__ModuleLoader__`
 * contract and rendered with the committed stub React into a plain object tree;
 * `fetch` is the only Host boundary. The board is reached through its own links,
 * so the tests exercise the same path a reader takes: board → track → node.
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

/** The editable target and one neighbour, so status counts stay realistic. */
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
            node('t1-3', 'Write report', { status: 'todo' }),
          ],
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
 * Render the board and navigate to the target's node page. Each POST is
 * recorded and answered by `respond`, so a test can pin the route, the body
 * and the failure path without a Host.
 */
async function renderNodePage(target = 't1-2', options = {}) {
  const client = loadClient();
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const posts = [];
  const gets = { count: 0 };
  const respond = options.respond || (() => ({ ok: true, node: { ...node(target, 'Updated title') } }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, request = {}) => {
    if (request.method === 'POST') {
      const body = JSON.parse(request.body);
      posts.push({ url, body });
      const answer = respond(body);
      return { ok: answer.status !== undefined ? answer.status < 400 : true, status: answer.status || 200, json: async () => answer.body };
    }
    gets.count += 1;
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(fixtureBoard())) };
  };

  let tree;
  try {
    tree = client.renderer.render(client.React.createElement(main.component, {}));
    tree = await client.renderer.settle();

    const boardTree = client.renderer.tree;
    const openTrack = labelled(boardTree, 'Open track page — Baseline');
    assert.equal(openTrack.length, 1, 'the Baseline track link is on the board');
    client.renderer.flush();
    const trackPage = click(client, openTrack[0]);
    const targetNode = fixtureBoard().board.tracks[0].nodes.find((entry) => entry.id === target);
    const openNode = labelled(trackPage, `Open node page — ${targetNode.title}`);
    assert.ok(openNode.length > 0, `the ${targetNode.title} node link is on the track page`);
    click(client, openNode[0]);
  } catch (error) {
    client.renderer.unmount();
    globalThis.fetch = originalFetch;
    throw error;
  }

  return {
    ...client,
    posts,
    gets,
    open() {
      const edit = labelled(client.renderer.tree, 'Edit fields — Tune schedule');
      assert.equal(edit.length, 1, 'the node page offers the field editor');
      return click(client, edit[0]);
    },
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

/** The open edit form (there is at most one). */
function formOf(tree) {
  return findAll(tree, (entry) => entry.props && entry.props['data-node-edit-form'] === 'true')[0];
}

function buttonIn(tree, text) {
  return findAll(
    tree,
    (entry) => entry.type === 'button' && entry.props && entry.props.onClick && textOf(entry) === text,
  )[0];
}

function inputIn(form, label) {
  const input = labelled(form, label).find((entry) => entry.type === 'input');
  assert.ok(input, `the form has a "${label}" input`);
  return input;
}

/** Type into one controlled input and let the component re-render. */
function type(client, input, value) {
  input.props.onChange({ target: { value } });
  return client.renderer.flush();
}

/** Run `work` with a fake timer table and give it back. */
async function withTimers(client, work) {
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

describe('node page field editor', () => {
  test('the header offers Edit fields; the form opens prefilled and Cancel closes it', async () => {
    const page = await renderNodePage();
    try {
      const tree = page.open();
      const form = formOf(tree);
      assert.ok(form, 'the form is on the page');
      assert.equal(inputIn(form, 'Title').props.value, 'Tune schedule');
      assert.equal(inputIn(form, 'Summary').props.value, 'LR 1e-4');
      assert.equal(inputIn(form, 'Next step').props.value, 'Raise LR to 2e-4');
      assert.match(textOf(form), /7 \/ 280 characters/u);
      assert.equal(buttonIn(form, 'Save').props.disabled, true, 'an untouched form cannot be saved');

      const closed = click(page, buttonIn(form, 'Cancel'));
      assert.equal(formOf(closed), undefined, 'Cancel closes the form');
      assert.equal(page.posts.length, 0, 'Cancel writes nothing');
      assert.equal(textOf(closed).includes('Tune schedule'), true);
    } finally {
      page.dispose();
    }
  });

  test('an empty title is refused before the request and the form stays open', async () => {
    const page = await renderNodePage();
    try {
      let tree = page.open();
      tree = type(page, inputIn(formOf(tree), 'Title'), '   ');
      const save = buttonIn(formOf(tree), 'Save');
      assert.equal(save.props.disabled, false);
      tree = click(page, save);
      assert.equal(page.posts.length, 0, 'nothing was sent');
      assert.match(textOf(formOf(tree)), /A card needs a title\./u);
      assert.ok(formOf(tree), 'the form stays open on a client-side refusal');
    } finally {
      page.dispose();
    }
  });

  test('a 281-character summary turns red and is never sent', async () => {
    const page = await renderNodePage();
    try {
      let tree = page.open();
      tree = type(page, inputIn(formOf(tree), 'Summary'), 'x'.repeat(281));
      const form = formOf(tree);
      assert.match(textOf(form), /281 \/ 280 — shorten the summary before saving\./u);
      const save = buttonIn(form, 'Save');
      tree = click(page, save);
      assert.equal(page.posts.length, 0, 'the over-long summary was not sent');
      assert.ok(formOf(tree), 'the form stays open');
    } finally {
      page.dispose();
    }
  });

  test('Save posts only the changed fields and paints the stored node immediately', async () => {
    const page = await renderNodePage('t1-2', {
      respond: (body) => ({
        body: {
          ok: true,
          node: { ...node('t1-2', 'Tune schedule'), ...body, title: 'Tune schedule v2', updated_at: '2026-12-02T14:00:00.000Z' },
        },
      }),
    });
    try {
      let tree = page.open();
      tree = type(page, inputIn(formOf(tree), 'Title'), 'Tune schedule v2');
      tree = click(page, buttonIn(formOf(tree), 'Save'));
      await page.settle();

      assert.equal(page.posts.length, 1);
      assert.equal(page.posts[0].url, '/exp-board/node/update');
      assert.deepEqual(page.posts[0].body, { node: 't1-2', title: 'Tune schedule v2' });

      tree = page.renderer.tree;
      assert.equal(formOf(tree), undefined, 'a successful save closes the form');
      assert.equal(textOf(tree).includes('Tune schedule v2'), true, 'the header shows the optimistic title');
    } finally {
      page.dispose();
    }
  });

  test('the saved card triggers exactly one refresh two seconds later', async () => {
    const page = await renderNodePage('t1-2', {
      respond: (body) => ({
        body: { ok: true, node: { ...node('t1-2', 'Tune schedule'), ...body } },
      }),
    });
    try {
      let tree = page.open();
      tree = type(page, inputIn(formOf(tree), 'Title'), 'Tune schedule v2');
      const timers = await withTimers(page, async () => {
        click(page, buttonIn(formOf(tree), 'Save'));
        await page.settle();
      });
      const refreshTimers = timers.filter((timer) => timer.ms === 2000);
      assert.equal(refreshTimers.length, 1, 'one two-second refresh is scheduled');
      const getsBefore = page.gets.count;
      refreshTimers[0].fn();
      await page.settle();
      assert.equal(page.gets.count, getsBefore + 1, 'the scheduled callback re-reads the Host');
    } finally {
      page.dispose();
    }
  });

  test('chips switch status and kind, and the request carries both', async () => {
    const page = await renderNodePage('t1-2', {
      respond: (body) => ({ body: { ok: true, node: { ...node('t1-2', 'Tune schedule'), ...body } } }),
    });
    try {
      let tree = page.open();
      const form = formOf(tree);
      tree = click(page, findAll(form, (entry) => entry.type === 'button' && textOf(entry) === 'Done')[0]);
      tree = click(page, findAll(formOf(tree), (entry) => entry.type === 'button' && textOf(entry) === 'Sweep')[0]);
      const pressed = findAll(
        formOf(tree),
        (entry) => entry.props && entry.props['aria-pressed'] === 'true',
      ).map((entry) => textOf(entry));
      assert.deepEqual(pressed, ['Done', 'Sweep']);
      click(page, buttonIn(formOf(tree), 'Save'));
      await page.settle();
      assert.deepEqual(page.posts[0].body, { node: 't1-2', status: 'done', kind: 'sweep' });
      assert.equal(textOf(page.renderer.tree).includes('Done'), true);
    } finally {
      page.dispose();
    }
  });

  test('a refused save keeps the form open, shows the server message and does not repaint success', async () => {
    const page = await renderNodePage('t1-2', {
      respond: () => ({
        status: 400,
        body: { ok: false, error: { code: 'invalid', message: 'board_edit "title" is 200 characters; keep it to at most 160.' } },
      }),
    });
    try {
      let tree = page.open();
      tree = type(page, inputIn(formOf(tree), 'Title'), 'T'.repeat(200));
      tree = click(page, buttonIn(formOf(tree), 'Save'));
      await page.settle();

      tree = page.renderer.tree;
      const form = formOf(tree);
      assert.ok(form, 'the form stays open');
      assert.match(textOf(form), /Could not save the card: board_edit "title" is 200 characters/u);
      assert.equal(inputIn(form, 'Title').props.value, 'T'.repeat(200), 'the draft is still visible');
      assert.equal(textOf(tree).includes('Tune schedule'), true, 'the card was not repainted as saved');
      assert.equal(page.posts.length, 1);
    } finally {
      page.dispose();
    }
  });
});
