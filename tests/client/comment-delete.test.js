/**
 * Contract checks for deleting one of your own comments (#82).
 *
 * The real `client.js` is loaded through the stub `window.__ModuleLoader__`
 * contract and rendered with the committed stub React into a plain object tree;
 * `fetch` is the only Host boundary. The reader walks board → track → node, so
 * the delete actions are exercised where they actually render.
 *
 * #79 (per-comment read labels and its `N 則未讀` header count) is not in
 * `main`, so the client has no unread counter yet. This suite therefore pins
 * what this change owns: the unread marker each row already derives from
 * `agent_read_at` (`data-comment-unread`), the confirmation warning, and the
 * fact that removing an unread comment takes it out of that derived count and
 * drops the section's comment count by one.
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

/** One stored comment in the canonical host shape. */
function comment(id, at, body, extra = {}) {
  return {
    id,
    at,
    author: 'you',
    kind: 'human',
    body,
    mentions: [],
    agent_read_at: null,
    ...extra,
  };
}

/**
 * `t1-2` carries four comments, newest first: `c4` (unread @agent), `c3` (plain,
 * no mention), `c2` (unread @agent), `c1` (written by the agent).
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
            {
              id: 't1-1',
              title: 'Prepare data',
              status: 'done',
              summary: 'prepared',
              next: 'train',
              updated_at: NOW,
              created_at: NOW,
              depends_on: [],
            },
            {
              id: 't1-2',
              title: 'Tune schedule',
              status: 'active',
              summary: 'LR 1e-4',
              next: 'Raise LR to 2e-4',
              updated_at: NOW,
              created_at: NOW,
              depends_on: [],
              comments: [
                comment('c1', '2026-12-02T13:01:00.000Z', 'agent reply', {
                  author: 'agent',
                  kind: 'agent',
                  agent_read_at: null,
                }),
                comment('c2', '2026-12-02T13:02:00.000Z', '@agent older request', { mentions: ['agent'] }),
                comment('c3', '2026-12-02T13:03:00.000Z', 'plain note about the run'),
                comment('c4', '2026-12-02T13:04:00.000Z', '@agent latest request', { mentions: ['agent'] }),
              ],
            },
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

/** Build the module the way the browser does and apply it to a stub context. */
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
 * Render the board, open the Baseline track and then its Tune schedule node.
 * `options.respond` answers the remove route; a successful answer also updates
 * the board the next GET serves, which is what a real Host would do.
 */
async function renderNodePage(options = {}) {
  const client = loadClient(options.locale || 'en');
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const board = fixtureBoard();
  const posts = [];
  const respond =
    options.respond ||
    (async (body) => {
      const node = board.board.tracks[0].nodes.find((entry) => entry.id === body.node);
      node.comments = node.comments.filter((entry) => entry.id !== body.id);
      return { body: { ok: true, node: body.node, removed: body.id, count: node.comments.length } };
    });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, request = {}) => {
    if (request.method === 'POST') {
      const body = JSON.parse(request.body);
      posts.push({ url, body });
      const answer = await respond(body);
      return {
        ok: answer.status === undefined ? true : answer.status < 400,
        status: answer.status || 200,
        json: async () => answer.body,
      };
    }
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(board)) };
  };

  try {
    client.renderer.render(client.React.createElement(main.component, {}));
    await client.renderer.settle();

    const openTrackLabel =
      options.locale === 'zh' ? '開啟 track 頁面 — Baseline' : 'Open track page — Baseline';
    const openNodeLabel =
      options.locale === 'zh' ? '開啟節點頁面 — Tune schedule' : 'Open node page — Tune schedule';
    const openTrack = labelled(client.renderer.tree, openTrackLabel);
    assert.equal(openTrack.length, 1, 'the Baseline track is on the board');
    click(client, openTrack[0]);
    const openNode = labelled(client.renderer.tree, openNodeLabel);
    assert.ok(openNode.length > 0, 'Tune schedule is on the track page');
    click(client, openNode[0]);
    await client.renderer.settle();
  } catch (error) {
    client.renderer.unmount();
    globalThis.fetch = originalFetch;
    throw error;
  }

  return {
    ...client,
    posts,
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

function rows(tree) {
  return findAll(tree, (entry) => entry.props && entry.props['data-comment-id']);
}

function rowOf(tree, id) {
  return rows(tree).find((entry) => entry.props['data-comment-id'] === id);
}

function deleteButtonIn(row) {
  return findAll(
    row,
    (entry) => entry.type === 'button' && entry.props && entry.props['data-delete-comment'] !== undefined,
  )[0];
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

function commentSection(tree) {
  return findAll(tree, (entry) => entry.props && entry.props['data-section'] === 'comments')[0];
}

/** The count SectionCard shows next to its "Comments" title. */
function sectionMeta(tree) {
  const section = commentSection(tree);
  assert.ok(section, 'the comments section is on the node page');
  const head = findAll(section, (entry) => entry.type === 'div' && entry.props && entry.props.style && entry.props.style.marginBottom === 6)[0];
  const text = textOf(head || section).replace(/^Comments/u, '');
  return text;
}

function unreadRows(tree) {
  return rows(tree).filter((entry) => entry.props['data-comment-unread'] === 'true');
}

/** A minimal `document` so the dialog's Escape/focus-trap effects can run. */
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

describe('delete one of your own comments', () => {
  test('only a human comment offers Delete; the agent reply does not', async () => {
    const page = await renderNodePage();
    try {
      const tree = page.renderer.tree;
      assert.equal(rows(tree).length, 4, 'all four comments are rendered');

      for (const id of ['c2', 'c3', 'c4']) {
        const row = rowOf(tree, id);
        const button = deleteButtonIn(row);
        assert.ok(button, `comment ${id} has a delete action`);
        assert.equal(button.type, 'button');
        assert.equal(button.props['aria-label'], 'Delete this comment');
        assert.equal(textOf(button), 'Delete', 'the accessible name contains the visible label');
        assert.equal(button.props.disabled, false);
        assert.match(String(button.props.style.color), /red-600|#dc2626/u);
        assert.match(String(button.props.className), /-comment-del$/u);
      }

      const agentRow = rowOf(tree, 'c1');
      assert.equal(deleteButtonIn(agentRow), undefined, 'an agent comment offers no delete action');
      assert.equal(page.posts.length, 0, 'opening the page writes nothing');
    } finally {
      page.dispose();
    }
  });

  test('the confirmation names the consequence and warns about an unread @agent comment', async () => {
    const page = await renderNodePage();
    try {
      const tree = click(page, deleteButtonIn(rowOf(page.renderer.tree, 'c4')));
      const dialog = dialogOf(tree);
      assert.ok(dialog, 'the confirmation dialog is open');
      assert.equal(dialog.props['aria-modal'], 'true');
      assert.equal(dialog.props['data-comment-delete-dialog'], 'c4');
      assert.match(textOf(dialog), /Delete this comment\?/u);
      assert.match(textOf(dialog), /The agent will not see this comment again after it is deleted\./u);
      const warning = findAll(dialog, (entry) => entry.props && entry.props['data-comment-delete-warning'] === 'true')[0];
      assert.ok(warning, 'an unread @agent comment gets the extra warning');
      assert.equal(textOf(warning), 'This @agent mention has not been read yet.');
      assert.ok(buttonIn(dialog, 'Cancel'));
      assert.ok(buttonIn(dialog, 'Delete'));
      assert.equal(page.posts.length, 0, 'opening the dialog writes nothing');
    } finally {
      page.dispose();
    }
  });

  test('a comment without an unread @agent mention gets no warning', async () => {
    const page = await renderNodePage();
    try {
      const tree = click(page, deleteButtonIn(rowOf(page.renderer.tree, 'c3')));
      const dialog = dialogOf(tree);
      assert.ok(dialog);
      assert.equal(
        findAll(dialog, (entry) => entry.props && entry.props['data-comment-delete-warning'] === 'true').length,
        0,
      );
    } finally {
      page.dispose();
    }
  });

  test('Cancel and Escape close the dialog without writing', async () => {
    const page = await renderNodePage();
    try {
      let tree = click(page, deleteButtonIn(rowOf(page.renderer.tree, 'c4')));
      tree = click(page, buttonIn(dialogOf(tree), 'Cancel'));
      assert.equal(dialogOf(tree), undefined, 'Cancel closes the dialog');
      assert.equal(page.posts.length, 0);

      const doc = withDocument();
      try {
        tree = click(page, deleteButtonIn(rowOf(page.renderer.tree, 'c4')));
        assert.ok(dialogOf(tree));
        assert.equal(doc.keydown('Tab'), true, 'Tab is intercepted instead of leaving the modal');
        doc.keydown('Escape');
        tree = page.renderer.flush();
        assert.equal(dialogOf(tree), undefined, 'Escape closes the dialog');
        assert.equal(page.posts.length, 0, 'Escape writes nothing');
      } finally {
        doc.restore();
      }
    } finally {
      page.dispose();
    }
  });

  test('confirming removes the row in place, decrements the counts and posts the id', async () => {
    const page = await renderNodePage();
    try {
      assert.equal(rows(page.renderer.tree).length, 4);
      assert.equal(unreadRows(page.renderer.tree).length, 2, 'c2 and c4 are unread before the delete');
      assert.equal(sectionMeta(page.renderer.tree), '4');

      const tree = click(page, deleteButtonIn(rowOf(page.renderer.tree, 'c4')));
      click(page, buttonIn(dialogOf(tree), 'Delete'));
      await page.settle();

      assert.equal(page.posts.length, 1);
      assert.equal(page.posts[0].url, '/exp-board/comment/remove');
      assert.deepEqual(page.posts[0].body, { node: 't1-2', id: 'c4' });

      const after = page.renderer.tree;
      assert.equal(dialogOf(after), undefined, 'a successful delete closes the dialog');
      assert.equal(rowOf(after, 'c4'), undefined, 'the row is removed in place');
      assert.equal(rows(after).length, 3);
      assert.equal(sectionMeta(after), '3', 'the comments count drops by one');
      assert.equal(unreadRows(after).length, 1, 'the unread comment leaves the derived unread count');
      assert.equal(rowOf(after, 'c2').props['data-comment-unread'], 'true', 'the other unread comment stays');

      // The poll refresh brings the Host's shorter list; the badge agrees.
      const badge = findAll(after, (entry) => entry.props && entry.props['data-comment-badge'] === 't1-2')[0];
      assert.ok(badge, 'the root card carries the comment badge');
      assert.equal(badge.props['data-comment-count'], '3');
    } finally {
      page.dispose();
    }
  });

  test('a refused delete keeps the dialog open, shows the Host message and removes nothing', async () => {
    const page = await renderNodePage({
      respond: async () => ({
        status: 403,
        body: {
          ok: false,
          error: { code: 'forbidden', message: 'Comment c4 was written by an agent; agent comments cannot be deleted from the interface.' },
        },
      }),
    });
    try {
      const tree = click(page, deleteButtonIn(rowOf(page.renderer.tree, 'c4')));
      click(page, buttonIn(dialogOf(tree), 'Delete'));
      await page.settle();

      assert.equal(page.posts.length, 1);
      const after = page.renderer.tree;
      const dialog = dialogOf(after);
      assert.ok(dialog, 'the dialog stays open');
      const alert = findAll(dialog, (entry) => entry.props && entry.props['data-comment-delete-error'] === 'true')[0];
      assert.ok(alert, 'the Host message is shown inside the dialog');
      assert.match(textOf(alert), /Could not delete the comment: Comment c4 was written by an agent/u);
      assert.ok(rowOf(after, 'c4'), 'the comment is still on the page');
      assert.equal(rows(after).length, 4);
      assert.equal(unreadRows(after).length, 2);
    } finally {
      page.dispose();
    }
  });

  test('the row button is disabled while the request is in flight', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const page = await renderNodePage({
      respond: async () => {
        await gate;
        return { body: { ok: true, node: 't1-2', removed: 'c4', count: 3 } };
      },
    });
    try {
      const tree = click(page, deleteButtonIn(rowOf(page.renderer.tree, 'c4')));
      click(page, buttonIn(dialogOf(tree), 'Delete'));

      const busyRow = rowOf(page.renderer.tree, 'c4');
      assert.equal(busyRow.props['data-comment-id'], 'c4', 'the row is still rendered while deleting');
      const busyButton = deleteButtonIn(busyRow);
      assert.equal(busyButton.props.disabled, true, 'the row delete button is disabled while in flight');
      assert.equal(dialogOf(page.renderer.tree).props['aria-modal'], 'true', 'the dialog is still open');

      // A second click on the row's delete button must not queue another post.
      click(page, busyButton);
      assert.equal(page.posts.length, 1);

      release();
      await page.settle();
      const after = page.renderer.tree;
      assert.equal(dialogOf(after), undefined);
      assert.equal(rowOf(after, 'c4'), undefined);
    } finally {
      page.dispose();
    }
  });

  test('the Chinese locale uses the spec wording', async () => {
    const page = await renderNodePage({ locale: 'zh' });
    try {
      const button = deleteButtonIn(rowOf(page.renderer.tree, 'c4'));
      assert.equal(button.props['aria-label'], '刪除這則留言');
      assert.equal(textOf(button), '刪除');

      const tree = click(page, button);
      const dialog = dialogOf(tree);
      assert.match(textOf(dialog), /刪除這則留言？/u);
      assert.match(textOf(dialog), /刪除後 agent 不會再看到這則留言。/u);
      const warning = findAll(dialog, (entry) => entry.props && entry.props['data-comment-delete-warning'] === 'true')[0];
      assert.equal(textOf(warning), '這則 @agent 提醒還沒被讀取');
      assert.ok(buttonIn(dialog, '取消'));
      assert.ok(buttonIn(dialog, '刪除'));
    } finally {
      page.dispose();
    }
  });
});
