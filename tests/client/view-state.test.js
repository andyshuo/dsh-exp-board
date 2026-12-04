/**
 * View state in the URL hash (#78).
 *
 * The board page puts `track`, `node`, `kind`, `q`, `size` and `collapsed`
 * into the hash, restores them on load, falls back one level (and clears the
 * dead id) when a linked track/node is gone, and only ever calls
 * `history.replaceState` — the browser Back stays #72's in-app stack.
 *
 * The real `client.js` is loaded through the stub `window.__ModuleLoader__`
 * and rendered with the stub React; `window.location` / `window.history` are
 * plain objects whose `replaceState` records every call and updates the
 * simulated hash, so no browser is involved.
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createReact } from './react-stub.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLIENT = join(ROOT, 'client.js');

const NOW = '2026-12-04T10:00:00.000Z';
const BACK = 'Back to the previous page';
const DETAIL = 'ep300 detail marker: tried LR 1e-4, val 0.42';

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
 * Two tracks: `track4` is the deep-link target (the issue's own example ids)
 * and `track1` mixes setup / run / eval so the kind chips and a live search
 * have something to narrow.
 */
function viewFixture() {
  return {
    ok: true,
    board: {
      version: 1,
      title: 'View state board',
      updated_at: NOW,
      tracks: [
        {
          id: 'track4',
          name: 'Vision',
          goal: 'Deep-link target',
          nodes: [
            node('t4-1', 'Prepare data', 'done', { kind: 'setup' }),
            node('t4-3', 'Evaluate ep300', 'active', {
              kind: 'eval',
              summary: 'ep300 run at 18k',
              detail: DETAIL,
            }),
            node('t4-3a', 'Sweep LR', 'done', { kind: 'sweep', parent: 't4-3' }),
          ],
        },
        {
          id: 'track1',
          name: 'Baseline',
          goal: 'Kind filter and search fixture',
          nodes: [
            node('t1-1', 'Prepare', 'done', { kind: 'setup' }),
            node('t1-2', 'Train ep300', 'active', { kind: 'run', detail: 'tried LR 1e-4' }),
            node('t1-3', 'Evaluate', 'todo', { kind: 'eval' }),
          ],
        },
      ],
      events: [],
    },
    file: '/fixture/state.json',
    ageMs: 0,
    counts: { done: 3, active: 2, blocked: 0, todo: 1 },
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

beforeEach(() => {
  globalThis.localStorage = undefined;
});

after(() => {
  globalThis.window = undefined;
  globalThis.localStorage = undefined;
});

/**
 * Install a controllable page window. `replaceState` behaves like a browser:
 * it records the call and swaps the hash, so the next mount reads the state
 * the board just wrote. `pushState` is deliberately hostile — #78 forbids it.
 */
function installWindow(hash = '') {
  const calls = [];
  const location = { pathname: '/', search: '', hash };
  const history = {
    state: { app: 'dsh' },
    replaceState(state, title, url) {
      calls.push({ method: 'replaceState', state, title, url: String(url) });
      const at = String(url).indexOf('#');
      location.hash = at >= 0 ? String(url).slice(at) : '';
      history.state = state;
    },
    pushState() {
      throw new Error('the board must never push a browser history entry');
    },
  };
  globalThis.window = {
    __ModuleLoader__: {
      load(module) {
        loaded = module;
      },
    },
    location,
    history,
  };
  return { location, history, calls };
}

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

async function renderAt(payload, hash = '') {
  const env = installWindow(hash);
  const client = loadClient();
  const main = client.registrations.find((entry) => entry.meta.name === 'main');
  assert.ok(main, 'main slot was registered');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => JSON.parse(JSON.stringify(payload)),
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
    env,
    lastHash() {
      return env.location.hash;
    },
    lastCall() {
      return env.calls[env.calls.length - 1];
    },
    click(element) {
      assert.ok(element && typeof element.props.onClick === 'function', 'element has an onClick');
      element.props.onClick();
      tree = client.renderer.flush();
      this.tree = tree;
      return tree;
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

/** Elements whose aria-label is exactly `label` (cards, controls, crumbs). */
function labelled(tree, label) {
  return findAll(tree, (node) => node.props && node.props['aria-label'] === label);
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

function buttonWithText(tree, text) {
  return findAll(tree, (node) => node.type === 'button' && textOf(node) === text)[0];
}

function backButtons(tree) {
  return labelled(tree, BACK);
}

/** The kind filter chips above the layer's cards ('' is the "All" chip). */
function kindChips(tree) {
  return findAll(
    tree,
    (node) => node.type === 'button' && node.props && typeof node.props['data-kind'] === 'string',
  );
}

function searchInput(tree) {
  return findAll(tree, (node) => node.props && node.props['data-board-search'] === 'true')[0];
}

function densityButton(tree, label) {
  return findAll(
    tree,
    (node) => node.type === 'button' && node.props && node.props['aria-pressed'] !== undefined && textOf(node) === label,
  ).find((button) => button.props['aria-pressed'] === 'true');
}

/** A cheap way to prove no raw markup path exists: find any innerHTML prop. */
function innerHtmlProps(tree) {
  return findAll(
    tree,
    (node) =>
      Boolean(node.props) &&
      (Object.prototype.hasOwnProperty.call(node.props, 'innerHTML') ||
        Object.prototype.hasOwnProperty.call(node.props, 'dangerouslySetInnerHTML')),
  );
}

describe('deep link restore (#78)', () => {
  test('an initial #track opens the track page directly', async () => {
    const page = await renderAt(viewFixture(), '#track=track4');
    try {
      assert.equal(backButtons(page.tree).length, 1, 'the track page offers Back');
      assert.equal(labelledStarting(page.tree, 'Open node page — ').length, 3);
      assert.equal(
        labelled(page.tree, 'Open node page — Evaluate ep300').length,
        1,
        'the linked track page is drawn',
      );
      assert.equal(
        labelled(page.tree, 'Open track page — Vision').length,
        0,
        'the board overview is not drawn underneath',
      );

      const hash = page.lastHash();
      assert.match(hash, /^#track=track4(?:&|$)/u);
      assert.match(hash, /size=standard/u);
      assert.match(hash, /collapsed=1/u);
    } finally {
      page.dispose();
    }
  });

  test('an initial #track&node opens the node page directly', async () => {
    const page = await renderAt(viewFixture(), '#track=track4&node=t4-3');
    try {
      assert.equal(backButtons(page.tree).length, 1, 'the node page offers Back');
      assert.match(textOf(page.tree), /ep300 detail marker/u);
      assert.equal(
        labelled(page.tree, 'Open track page — Vision').length,
        0,
        'the track overview is replaced by the node page',
      );

      const hash = page.lastHash();
      assert.match(hash, /track=track4/u);
      assert.match(hash, /node=t4-3/u);
    } finally {
      page.dispose();
    }
  });

  test('a #node without #track resolves the track from the board', async () => {
    const page = await renderAt(viewFixture(), '#node=t4-3');
    try {
      assert.match(textOf(page.tree), /ep300 detail marker/u);
      assert.match(page.lastHash(), /track=track4/u, 'the resolved track is written into the link');
      assert.match(page.lastHash(), /node=t4-3/u);
    } finally {
      page.dispose();
    }
  });

  test('clicking a track, a node and Back updates the hash with replaceState only', async () => {
    const page = await renderAt(viewFixture(), '');
    try {
      const trackLink = labelled(page.tree, 'Open track page — Vision')[0];
      page.click(trackLink);
      assert.match(page.lastHash(), /track=track4/u, 'opening the track is linkable');

      const nodeLink = labelled(page.tree, 'Open node page — Evaluate ep300')[0];
      page.click(nodeLink);
      assert.match(page.lastHash(), /node=t4-3/u, 'opening the node is linkable');

      const back = backButtons(page.tree)[0];
      page.click(back);
      assert.doesNotMatch(page.lastHash(), /node=/u, 'Back leaves the node out of the link');
      assert.match(page.lastHash(), /track=track4/u, 'Back lands on the track it came from');

      assert.ok(
        page.env.calls.length > 0 && page.env.calls.every((call) => call.method === 'replaceState'),
        'every hash update is a replaceState',
      );
      assert.ok(
        page.env.calls.every((call) => call.url.includes('#')),
        'each call writes the full pathname plus hash',
      );
      assert.ok(
        page.env.calls.every((call) => call.state && call.state.app === 'dsh'),
        'the existing history state is preserved',
      );
    } finally {
      page.dispose();
    }
  });

  test('Back from a deep-linked node returns to the board (the #72 stack is empty)', async () => {
    const page = await renderAt(viewFixture(), '#track=track4&node=t4-3');
    try {
      page.click(backButtons(page.tree)[0]);
      const hash = page.lastHash();
      assert.doesNotMatch(hash, /track=|node=/u, 'the board link carries no drill-down ids');
      assert.equal(labelled(page.tree, 'Open track page — Vision').length, 1, 'the board is rendered');
    } finally {
      page.dispose();
    }
  });
});

describe('dead ids fall back quietly (#78)', () => {
  test('a node that no longer exists drops back to its track and clears only #node', async () => {
    const page = await renderAt(viewFixture(), '#track=track1&node=ghost');
    try {
      assert.equal(
        labelled(page.tree, 'Open node page — Train ep300').length,
        1,
        'the track page is shown instead of an error page',
      );
      assert.equal(labelledStarting(page.tree, 'Open track page — ').length, 0);
      assert.doesNotMatch(textOf(page.tree), /ghost/u);

      const hash = page.lastHash();
      assert.doesNotMatch(hash, /node=/u, 'the dead node is removed from the hash');
      assert.match(hash, /track=track1/u, 'the surviving track stays linked');
    } finally {
      page.dispose();
    }
  });

  test('a track that no longer exists drops back to the board and clears #track/#node', async () => {
    const page = await renderAt(viewFixture(), '#track=ghost&node=ghost2');
    try {
      assert.equal(labelled(page.tree, 'Open track page — Vision').length, 1, 'the board is shown');
      const hash = page.lastHash();
      assert.doesNotMatch(hash, /track=|node=/u);
      assert.match(hash, /size=standard/u, 'the header choices keep their place in the link');
    } finally {
      page.dispose();
    }
  });
});

describe('header choices round-trip through the hash (#78)', () => {
  test('kind, query, size and collapsed restore together and write back the same link', async () => {
    const page = await renderAt(
      viewFixture(),
      '#track=track1&kind=run&q=ep300&size=large&collapsed=0',
    );
    try {
      const chips = kindChips(page.tree);
      const run = chips.find((chip) => chip.props['data-kind'] === 'run');
      assert.equal(run.props['aria-pressed'], 'true', 'the kind filter is restored');
      assert.equal(searchInput(page.tree).props.value, 'ep300', 'the search box is restored');
      assert.equal(densityButton(page.tree, 'Large').props['aria-pressed'], 'true', 'the size is restored');
      assert.ok(buttonWithText(page.tree, 'Collapse all'), 'collapsed=0 starts unfolded');

      const hash = page.lastHash();
      assert.match(hash, /track=track1/u);
      assert.match(hash, /kind=run/u);
      assert.match(hash, /q=ep300/u);
      assert.match(hash, /size=large/u);
      assert.match(hash, /collapsed=0/u);

      // The same link is what a second visit sees: mount it again and the
      // effective state is identical, with no extra rewrite needed.
      page.dispose();
      const again = await renderAt(viewFixture(), hash);
      try {
        assert.equal(
          kindChips(again.tree).find((chip) => chip.props['data-kind'] === 'run').props['aria-pressed'],
          'true',
        );
        assert.equal(searchInput(again.tree).props.value, 'ep300');
        assert.equal(densityButton(again.tree, 'Large').props['aria-pressed'], 'true');
        assert.equal(again.lastHash(), hash, 'the canonical link is stable');
      } finally {
        again.dispose();
      }
    } finally {
      page.dispose();
    }
  });

  test('an explicit hash size beats the remembered localStorage size', async () => {
    const writes = [];
    globalThis.localStorage = {
      getItem: () => 'compact',
      setItem: (key, value) => writes.push({ key, value }),
    };
    const page = await renderAt(viewFixture(), '#track=track1&size=large');
    try {
      assert.equal(densityButton(page.tree, 'Large').props['aria-pressed'], 'true');
      assert.equal(densityButton(page.tree, 'Compact'), undefined);
      assert.match(page.lastHash(), /size=large/u);
      assert.deepEqual(writes, [], 'restoring a link does not overwrite the stored preference');
    } finally {
      page.dispose();
      globalThis.localStorage = undefined;
    }
  });

  test('changing size, search and the global fold writes each choice into the hash', async () => {
    const page = await renderAt(viewFixture(), '');
    try {
      const large = findAll(
        page.tree,
        (node) => node.type === 'button' && textOf(node) === 'Large',
      )[0];
      page.click(large);
      assert.match(page.lastHash(), /size=large/u);

      const input = searchInput(page.tree);
      input.props.onChange({ target: { value: 'ep300' } });
      page.tree = page.renderer.flush();
      assert.match(page.lastHash(), /q=ep300/u);

      const expand = buttonWithText(page.tree, 'Expand all');
      page.click(expand);
      assert.match(page.lastHash(), /collapsed=0/u);

      const collapse = buttonWithText(page.tree, 'Collapse all');
      page.click(collapse);
      assert.match(page.lastHash(), /collapsed=1/u);
    } finally {
      page.dispose();
    }
  });

  test('invalid size and kind values are ignored, then dropped from the hash', async () => {
    const page = await renderAt(viewFixture(), '#track=track1&kind=bogus&size=huge');
    try {
      assert.equal(
        kindChips(page.tree)[0].props['aria-pressed'],
        'true',
        'an unknown kind falls back to All',
      );
      assert.equal(densityButton(page.tree, 'Standard').props['aria-pressed'], 'true');
      const hash = page.lastHash();
      assert.doesNotMatch(hash, /kind=/u);
      assert.match(hash, /size=standard/u);
    } finally {
      page.dispose();
    }
  });
});

describe('the hash is a whitelist, not markup (#78)', () => {
  test('a crafted track/node/query cannot inject HTML and unknown keys are dropped', async () => {
    const hash =
      '#track=%3Cscript%3Ealert(1)%3C%2Fscript%3E&node=%3Cimg%20onerror%3Dalert(1)%3E' +
      '&q=%3Cscript%3Ealert(2)%3C%2Fscript%3E&evil=1&bogus=%3Cx%3E';
    const page = await renderAt(viewFixture(), hash);
    try {
      assert.equal(innerHtmlProps(page.tree).length, 0, 'no innerHTML/dangerouslySetInnerHTML path');
      assert.match(
        textOf(page.tree),
        /View state board/u,
        'the illegal ids fall back to the board instead of a page',
      );

      const written = page.lastHash();
      assert.doesNotMatch(written, /<(?:script|img)/iu, 'the hash carries no raw markup');
      assert.doesNotMatch(written, /evil=|bogus=/u, 'unknown keys are not preserved');
      assert.doesNotMatch(written, /track=|node=/u, 'the illegal ids are gone');
    } finally {
      page.dispose();
    }
  });

  test('unknown extra params on a valid link do not survive the first write', async () => {
    const page = await renderAt(viewFixture(), '#track=track1&utm_source=x&node=t1-2');
    try {
      assert.match(textOf(page.tree), /tried LR 1e-4/u, 'the valid part still restores');
      const hash = page.lastHash();
      assert.match(hash, /track=track1/u);
      assert.match(hash, /node=t1-2/u);
      assert.doesNotMatch(hash, /utm_source/u);
    } finally {
      page.dispose();
    }
  });
});
