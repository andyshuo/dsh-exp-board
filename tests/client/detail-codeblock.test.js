/**
 * Contract checks for fenced code blocks and inline code on the node page.
 *
 * Like `images.test.js`, this loads the real `client.js` through the stub
 * `window.__ModuleLoader__`, renders the board with a stub React and reaches
 * the node page through the board's own links. No browser, no DOM, no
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

/** All code blocks (pre > code) inside the detail, in document order. */
function detailCodeBlocks(page) {
  const detail = detailContainer(page);
  return findAll(detail, (element) => element.type === 'pre');
}

/** All inline code elements inside the detail (code not nested in a pre). */
function detailInlineCode(page) {
  const detail = detailContainer(page);
  const inBlock = new Set();
  findAll(detail, (element) => element.type === 'pre').forEach((block) => {
    findAll(block, (element) => element.type === 'code').forEach((element) => inBlock.add(element));
  });
  return findAll(detail, (element) => element.type === 'code' && !inBlock.has(element));
}

describe('node page detail code rendering', () => {
  test('a fenced block becomes pre > code with the block text and no fence lines', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail: '設定\n```js\nconst x = `value`\nrun(x)\n```\n收尾',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const blocks = detailCodeBlocks(page);
      assert.equal(blocks.length, 1, 'one fenced block renders one pre');
      const code = findAll(blocks[0], (element) => element.type === 'code');
      assert.equal(code.length, 1, 'the pre contains one code element');
      assert.equal(
        textOf(code[0]),
        'const x = `value`\nrun(x)',
        'backticks inside the fence stay literal and the fence lines are not part of the code text',
      );

      const pageText = textOf(page);
      assert.equal(pageText.includes('```'), false, 'no backtick fence survives on the page');
      assert.match(pageText, /設定/);
      assert.match(pageText, /收尾/);

      const style = blocks[0].props.style;
      assert.equal(style.whiteSpace, 'pre');
      assert.equal(style.overflowX, 'auto');
      assert.equal(style.tabSize, 2);
      assert.equal(style.borderRadius, 6);
      assert.equal(style.padding, '8px 10px');
      assert.ok(style.background, 'the block carries the sunken background token');
      assert.ok(style.border, 'the block carries the border token');
      assert.ok(style.fontFamily && /mono/i.test(style.fontFamily), 'the block uses the mono stack');
    } finally {
      board.dispose();
    }
  });

  test('data-lang carries the opening fence token and is absent without one', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail:
        '```js\nconst x = 1\n```\n```\nplain block\n```\n```abcdefghijklmnopqrstuvwxyz\nlast\n```',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const blocks = detailCodeBlocks(page);
      assert.equal(blocks.length, 3, 'all fences render');
      const withLanguage = findAll(blocks[0], (element) => element.type === 'code')[0];
      const withoutLanguage = findAll(blocks[1], (element) => element.type === 'code')[0];
      const longLanguage = findAll(blocks[2], (element) => element.type === 'code')[0];
      assert.equal(withLanguage.props['data-lang'], 'js');
      assert.equal(withoutLanguage.props['data-lang'], undefined, 'no language leaves data-lang unset');
      assert.equal(longLanguage.props['data-lang'], 'abcdefghijklmnop', 'data-lang is capped at 16 characters');
    } finally {
      board.dispose();
    }
  });

  test('paired backticks become inline code and leave no backticks behind', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail: 'LR `lr=0.1` 與 `weight_decay=0.01` 一起調。',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const inline = detailInlineCode(page);
      assert.deepEqual(
        inline.map((element) => textOf(element)),
        ['lr=0.1', 'weight_decay=0.01'],
      );
      assert.equal(textOf(detailContainer(page)).includes('`'), false, 'no backtick survives');
      assert.match(textOf(detailContainer(page)), /LR .* 與 .* 一起調。/);
      inline.forEach((element) => {
        assert.ok(element.props.style.background, 'inline code has the sunken background');
        assert.ok(element.props.style.padding, 'inline code has horizontal padding');
        assert.equal(element.props.style.border, undefined, 'inline code has no border');
        assert.ok(/mono/i.test(element.props.style.fontFamily), 'inline code is monospace');
      });
    } finally {
      board.dispose();
    }
  });

  test('a lone backtick does not pair across a line break', async () => {
    // The line-1 backtick is lone; line 2 has its own real pair. The fix must
    // keep the lone backtick as text without swallowing the line-2 span.
    const detail = 'loss ` 0.42\n下一行用 `lr=0.1` 調';
    const target = node('t1-2', 'Tune schedule', { detail });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const inline = detailInlineCode(page);
      assert.deepEqual(
        inline.map((element) => textOf(element)),
        ['lr=0.1'],
        'only the pair on line 2 becomes inline code',
      );
      inline.forEach((element) => {
        assert.equal(textOf(element).includes('\n'), false, 'no inline span crosses a line break');
      });
      const containerText = textOf(detailContainer(page));
      assert.match(containerText, /loss ` 0\.42\n下一行用 lr=0\.1 調/);
      assert.equal((containerText.match(/`/g) || []).length, 1, 'only the lone backtick remains');
    } finally {
      board.dispose();
    }
  });

  test('a backtick opened on one line and closed on the next stays text', async () => {
    const detail = 'loss `0.42\n下一行 0.43` 收尾';
    const target = node('t1-2', 'Tune schedule', { detail });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.equal(detailInlineCode(page).length, 0, 'no inline code is created across the line break');
      assert.equal(textOf(detailContainer(page)), detail, 'both backticks and both lines stay text');
    } finally {
      board.dispose();
    }
  });

  test('an unclosed fence renders to the end of the detail and never shows the fence', async () => {
    const target = node('t1-2', 'Tune schedule', {
      detail: '前\n```python\nprint(1)\n未關閉',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const blocks = detailCodeBlocks(page);
      assert.equal(blocks.length, 1, 'the unclosed fence is still a code block');
      const code = findAll(blocks[0], (element) => element.type === 'code')[0];
      assert.equal(textOf(code), 'print(1)\n未關閉', 'the block runs to the end of the detail');
      const pageText = textOf(page);
      assert.equal(pageText.includes('```'), false, 'the opening fence is not rendered as text');
      assert.match(pageText, /前/);
    } finally {
      board.dispose();
    }
  });

  test('a hand-edited CRLF detail renders like the same text with LF', async () => {
    const lf = '前\n```js\nconst x = 1\n```\n後 `lr=0.1`';
    const target = node('t1-2', 'Tune schedule', { detail: lf.replace(/\n/g, '\r\n') });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const blocks = detailCodeBlocks(page);
      assert.equal(blocks.length, 1, 'the CRLF fence still opens and closes');
      const code = findAll(blocks[0], (element) => element.type === 'code')[0];
      assert.equal(textOf(code), 'const x = 1', 'no carriage return leaks into the block');
      assert.deepEqual(
        detailInlineCode(page).map((element) => textOf(element)),
        ['lr=0.1'],
      );
      const text = textOf(detailContainer(page));
      assert.equal(text.includes('\r'), false, 'no carriage return survives');
      assert.equal(text, '前const x = 1後 lr=0.1', 'the block boundaries are where the fences were');
    } finally {
      board.dispose();
    }
  });

  test('a detail without backticks keeps the existing text and framing', async () => {
    const detail = 'tried LR 1e-4\nval loss 0.42\nnext: warm restart';
    const target = node('t1-2', 'Tune schedule', { detail });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const container = detailContainer(page);
      assert.equal(textOf(container), detail, 'the text is unchanged');
      assert.equal(findAll(container, (element) => element.type === 'pre').length, 0);
      assert.equal(findAll(container, (element) => element.type === 'code').length, 0);
      assert.equal(container.props.style.overflowWrap, 'anywhere');
      assert.equal(container.props.style.fontSize, 15);
    } finally {
      board.dispose();
    }
  });

  test('a whitespace-only detail renders without throwing', async () => {
    const target = node('t1-2', 'Tune schedule', { detail: '   \n\n\t\n' });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.match(textOf(page), /Detail/);
      assert.equal(findAll(page, (element) => element.type === 'pre').length, 0);
      assert.equal(textOf(detailContainer(page)), '   \n\n\t\n');
    } finally {
      board.dispose();
    }
  });

  test('the client never reaches for dangerouslySetInnerHTML', () => {
    const source = readFileSync(CLIENT, 'utf8');
    assert.equal(source.includes('dangerouslySetInnerHTML'), false);
  });
});