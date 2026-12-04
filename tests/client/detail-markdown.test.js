/**
 * Contract checks for the Markdown block syntax on the node page detail (#76):
 * headings, unordered / ordered / task lists, bold / italic and rules.
 *
 * Like `detail-codeblock.test.js`, this loads the real `client.js` through the
 * stub `window.__ModuleLoader__`, renders the board with a stub React and
 * reaches the node page through the board's own links. No browser, no DOM, no
 * dependency beyond Node's test runner.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

function detailOf(page, type) {
  return findAll(detailContainer(page), (element) => element.type === type);
}

/** Render one detail on the node page and hand the container to `check`. */
async function withDetail(detail, check) {
  const target = node('t1-2', 'Tune schedule', { detail });
  const board = await renderBoard(target);
  try {
    const page = openNodePage(board, target);
    check(detailContainer(page), page);
  } finally {
    board.dispose();
  }
}

describe('node page detail markdown blocks', () => {
  test('a heading line becomes the matching h element with the type-scale size', async () => {
    await withDetail('# One\n## Two\n### Three', (detail) => {
      const headings = findAll(detail, (element) => /^h[1-3]$/.test(element.type));
      assert.deepEqual(
        headings.map((element) => element.type),
        ['h1', 'h2', 'h3'],
      );
      assert.deepEqual(
        headings.map((element) => textOf(element)),
        ['One', 'Two', 'Three'],
      );
      assert.deepEqual(
        headings.map((element) => element.props.style.fontSize),
        [18, 15, 13],
        'the ladder is the existing heading / title / body tokens',
      );
      headings.forEach((element) => {
        assert.equal(element.props.style.fontWeight, 600);
        assert.ok(element.props.style.margin, 'a heading carries its own margins');
      });
      assert.equal(textOf(detail).includes('#'), false, 'no hash marker survives');
    });
  });

  test('a heading keeps the inline code and image markers on its line', async () => {
    const id = 'c414cd0e204de974';
    const payload = node('t1-2', 'Tune schedule', {
      detail: `## Run \`lr=0.1\` ![curve](asset:${id})`,
      images: [{ id, label: 'curve', added_at: NOW }],
    });
    const board = await renderBoard(payload);
    try {
      const page = openNodePage(board, payload);
      const detail = detailContainer(page);
      const heading = findAll(detail, (element) => element.type === 'h2')[0];
      assert.ok(heading, 'the heading renders');
      const code = findAll(heading, (element) => element.type === 'code');
      assert.equal(code.length, 1, 'inline code inside a heading still renders');
      assert.equal(textOf(code[0]), 'lr=0.1');
      const image = findAll(heading, (element) => element.type === 'img');
      assert.equal(image.length, 1, 'an asset image inside a heading still renders');
      assert.equal(image[0].props.src, `/exp-board/asset?id=${id}`);
      assert.equal(textOf(heading).includes('`'), false, 'the backticks are gone');
      assert.equal(textOf(heading).includes('!['), false, 'the image marker is gone');
      assert.equal(textOf(heading), 'Run lr=0.1 curve', 'the words and the image caption stay');
    } finally {
      board.dispose();
    }
  });

  test('consecutive bullets become one ul with one li each, and a text line ends it', async () => {
    await withDetail('- a\n- b\n- c\nafter the list', (detail) => {
      const lists = findAll(detail, (element) => element.type === 'ul');
      assert.equal(lists.length, 1, 'three bullet lines are one list');
      const items = findAll(lists[0], (element) => element.type === 'li');
      assert.deepEqual(
        items.map((element) => textOf(element)),
        ['a', 'b', 'c'],
      );
      const text = textOf(detail);
      assert.equal(text.includes('- '), false, 'no bullet marker survives');
      assert.match(text, /after the list/, 'the plain line after the list still renders');
      const plain = findAll(
        detail,
        (element) =>
          element !== detail &&
          element.type === 'div' &&
          element.props.style &&
          element.props.style.whiteSpace === 'pre-wrap',
      );
      assert.equal(plain.length, 1, 'the trailing text is its own plain block');
      assert.equal(textOf(plain[0]), 'after the list', 'the list ends at the first non-list line');
    });
  });

  test('ordered markers become one ol and "1)" is accepted', async () => {
    await withDetail('1. a\n2. b\n3) c', (detail) => {
      const lists = findAll(detail, (element) => element.type === 'ol');
      assert.equal(lists.length, 1, 'the ordered lines are one list');
      const items = findAll(lists[0], (element) => element.type === 'li');
      assert.deepEqual(
        items.map((element) => textOf(element)),
        ['a', 'b', 'c'],
      );
      assert.equal(textOf(detail).includes('1. '), false);
      assert.equal(textOf(detail).includes('3) '), false);
    });
  });

  test('a two-space indent nests one ul inside the previous li', async () => {
    await withDetail('- a\n  - a1\n- b', (detail) => {
      const outer = findAll(detail, (element) => element.type === 'ul');
      assert.equal(outer.length, 2, 'the outer list and the one nested list');
      const ownItems = (Array.isArray(outer[0].props.children) ? outer[0].props.children : [outer[0].props.children])
        .filter((element) => element && element.type === 'li');
      assert.equal(ownItems.length, 2, 'the outer list still has two items');
      const firstItem = ownItems[0];
      const nested = findAll(firstItem, (element) => element.type === 'ul');
      assert.equal(nested.length, 1, 'the nested list sits inside the first li');
      assert.equal(findAll(nested[0], (element) => element.type === 'li').length, 1);
      assert.equal(textOf(nested[0]), 'a1');
      assert.match(textOf(detail), /a.*a1.*b/s);
    });
  });

  test('task markers render a non-interactive box with the right label', async () => {
    await withDetail('- [ ] todo\n- [x] done\n- [X] also done', (detail) => {
      const boxes = findAll(detail, (element) => element.type === 'span' && element.props.role === 'img');
      assert.deepEqual(
        boxes.map((element) => element.props['aria-label']),
        ['Not done', 'Done', 'Done'],
      );
      assert.deepEqual(
        boxes.map((element) => element.props['data-task']),
        ['todo', 'done', 'done'],
      );
      assert.equal(findAll(detail, (element) => element.type === 'input').length, 0, 'never a checkbox input');
      assert.equal(boxes.every((element) => element.props.onClick === undefined), true, 'never clickable');
      const items = findAll(detail, (element) => element.type === 'li');
      assert.deepEqual(
        items.map((element) => textOf(element).replace('\u2713', '')),
        ['todo', 'done', 'also done'],
      );
      items.forEach((element) => {
        const first = Array.isArray(element.props.children) ? element.props.children[0] : element.props.children;
        assert.equal(first.type, 'span', 'the box comes before the item text');
        assert.equal(first.props.role, 'img');
      });
      assert.equal(textOf(detail).includes('[ ]'), false, 'no task marker survives');
    });
  });

  test('bold, italic, bold+italic and inline code all render inline', async () => {
    await withDetail('**b** and *i* and ***both*** and `c`', (detail) => {
      const strong = findAll(detail, (element) => element.type === 'strong');
      const em = findAll(detail, (element) => element.type === 'em');
      const code = findAll(detail, (element) => element.type === 'code');
      assert.deepEqual(
        strong.map((element) => textOf(element)),
        ['b', 'both'],
      );
      assert.deepEqual(
        em.map((element) => textOf(element)),
        ['i', 'both'],
        'the italic inside ***both*** is nested under the strong',
      );
      assert.equal(
        findAll(strong[1], (element) => element.type === 'em').length,
        1,
        '***both*** is a strong wrapping an em',
      );
      assert.deepEqual(
        code.map((element) => textOf(element)),
        ['c'],
      );
      assert.equal(textOf(detail), 'b and i and both and c', 'no marker character survives');
    });
  });

  test('a list item keeps its bold and inline code', async () => {
    await withDetail('- **bold** and `code`', (detail) => {
      const item = findAll(detail, (element) => element.type === 'li')[0];
      assert.ok(item, 'the bullet renders an li');
      assert.equal(textOf(item), 'bold and code');
      assert.equal(findAll(item, (element) => element.type === 'strong').length, 1);
      assert.equal(findAll(item, (element) => element.type === 'code').length, 1);
    });
  });

  test('a rule line becomes an hr and is not a bullet', async () => {
    await withDetail('before\n---\n***\nafter', (detail) => {
      assert.equal(findAll(detail, (element) => element.type === 'hr').length, 2);
      assert.equal(findAll(detail, (element) => element.type === 'ul').length, 0, 'no list is invented');
      assert.match(textOf(detail), /before/);
      assert.match(textOf(detail), /after/);
    });
  });

  test('a heading, a fence and a table all render, and a table cell stays text', async () => {
    const detail = '## 標題\n```js\nconst x = 1\n```\n| k | v |\n|---|---|\n| - a | 1 |';
    await withDetail(detail, (container) => {
      assert.equal(findAll(container, (element) => element.type === 'h2').length, 1);
      assert.equal(findAll(container, (element) => element.type === 'pre').length, 1);
      assert.equal(findAll(container, (element) => element.type === 'table').length, 1);

      const table = findAll(container, (element) => element.type === 'table')[0];
      assert.equal(findAll(table, (element) => element.type === 'ul').length, 0, 'a cell never grows a list');
      assert.equal(findAll(table, (element) => element.type === 'li').length, 0);
      assert.match(textOf(table), /- a/, 'the cell keeps the bullet marker as text');
    });
  });

  test('a fence keeps list and heading markers literal', async () => {
    await withDetail('```md\n- not a list\n## not a heading\n```', (detail) => {
      const code = findAll(detail, (element) => element.type === 'code')[0];
      assert.equal(textOf(code), '- not a list\n## not a heading');
      assert.equal(findAll(detail, (element) => element.type === 'ul').length, 0);
      assert.equal(findAll(detail, (element) => element.type === 'h2').length, 0);
    });
  });

  test('the task labels are localized', () => {
    const { dicts } = loadClient();
    assert.equal(dicts['exp-board'].zh.task_todo, '未完成');
    assert.equal(dicts['exp-board'].zh.task_done, '已完成');
    assert.equal(dicts['exp-board'].en.task_todo, 'Not done');
    assert.equal(dicts['exp-board'].en.task_done, 'Done');
  });

  test('the client never reaches for dangerouslySetInnerHTML', () => {
    const source = readFileSync(CLIENT, 'utf8');
    assert.equal(source.includes('dangerouslySetInnerHTML'), false);
    assert.doesNotMatch(source, /\binnerHTML\s*=/);
  });
});
