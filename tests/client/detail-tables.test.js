/**
 * Contract checks for GitHub-style pipe tables on the node page.
 *
 * Same harness as `detail-codeblock.test.js`: the real `client.js` is loaded
 * through the stub `window.__ModuleLoader__`, the board is rendered with a stub
 * React and the node page is reached through the board's own links. No browser,
 * no DOM, no dependency beyond Node's test runner.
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

function detailTables(page) {
  return findAll(detailContainer(page), (element) => element.type === 'table');
}

/** Cell texts of one row, in document order. */
function cellTexts(row) {
  const cells = Array.isArray(row.props.children) ? row.props.children : [row.props.children];
  return cells.map((cell) => textOf(cell));
}

function rowsOf(table) {
  return findAll(table, (element) => element.type === 'tr');
}

describe('node page pipe-table rendering', () => {
  test('a header, delimiter and body row render one table with a th row and a td row', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| model | acc |\n|---|---|\n| base | 0.81 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const tables = detailTables(page);
      assert.equal(tables.length, 1, 'the block renders one table');

      const headers = findAll(tables[0], (element) => element.type === 'th');
      const cells = findAll(tables[0], (element) => element.type === 'td');
      assert.deepEqual(headers.map((cell) => textOf(cell)), ['model', 'acc']);
      assert.deepEqual(cells.map((cell) => textOf(cell)), ['base', '0.81']);

      const text = textOf(page);
      assert.equal(text.includes('|'), false, 'no pipe survives the table');
      assert.equal(text.includes('---'), false, 'no delimiter survives');
    } finally {
      board.dispose();
    }
  });

  test('every body row renders and the delimiter row never counts as data', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| k | v |\n|:--|--:|\n| a | 1 |\n| b | 2 |\n| c | 3 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      const rows = rowsOf(table);
      assert.equal(rows.length, 4, 'one header row plus three body rows');
      assert.deepEqual(cellTexts(rows[1]), ['a', '1']);
      assert.deepEqual(cellTexts(rows[2]), ['b', '2']);
      assert.deepEqual(cellTexts(rows[3]), ['c', '3']);
    } finally {
      board.dispose();
    }
  });

  test('the delimiter alignment sets textAlign on the header and body cells', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| l | c | r |\n|:--|:--:|--:|\n| 1 | 2 | 3 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      const headers = findAll(table, (element) => element.type === 'th');
      assert.deepEqual(
        headers.map((cell) => cell.props.style.textAlign),
        ['left', 'center', 'right'],
      );
      const cells = findAll(table, (element) => element.type === 'td');
      assert.deepEqual(
        cells.map((cell) => cell.props.style.textAlign),
        ['left', 'center', 'right'],
      );
    } finally {
      board.dispose();
    }
  });

  test('a table without outer pipes is still a table, and cells are trimmed', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: 'model | acc\n--- | ---\n base | 0.81 ',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      assert.ok(table, 'the table is recognised');
      assert.deepEqual(
        findAll(table, (element) => element.type === 'th').map((cell) => textOf(cell)),
        ['model', 'acc'],
      );
      assert.deepEqual(
        findAll(table, (element) => element.type === 'td').map((cell) => textOf(cell)),
        ['base', '0.81'],
      );
    } finally {
      board.dispose();
    }
  });

  test('pipes without a delimiter row stay literal pre-wrap text', async () => {
    const detail = '| a | b |\n| 1 | 2 |';
    const target = node('t1-2', 'Sweep', { detail });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.equal(detailTables(page).length, 0, 'no table is produced');
      assert.equal(textOf(detailContainer(page)), detail, 'the pipes stay text verbatim');
    } finally {
      board.dispose();
    }
  });

  test('a cell carrying markup renders the characters as text, not as elements', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| x |\n|---|\n| <b>bold</b> |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const cells = findAll(detailTables(page)[0], (element) => element.type === 'td');
      assert.equal(textOf(cells[0]), '<b>bold</b>', 'the markup text is preserved literally');
      assert.equal(findAll(cells[0], (element) => element.type === 'b').length, 0, 'no <b> element is created');
    } finally {
      board.dispose();
    }
  });

  test('an unclosed table at the end of the detail still renders its rows', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: 'before\n| h |\n|---|\n| v1 |\n| v2 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const tables = detailTables(page);
      assert.equal(tables.length, 1, 'the table runs to the end of the detail');
      const cells = findAll(tables[0], (element) => element.type === 'td');
      assert.deepEqual(cells.map((cell) => textOf(cell)), ['v1', 'v2']);
      assert.match(textOf(page), /before/);
    } finally {
      board.dispose();
    }
  });

  test('a blank line ends the table and the rest stays text', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| h | v |\n|---|---|\n| a | 1 |\n\nafter the table',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      assert.equal(findAll(table, (element) => element.type === 'td').map((cell) => textOf(cell)).length, 2);
      const containerText = textOf(detailContainer(page));
      assert.match(containerText, /after the table/);
    } finally {
      board.dispose();
    }
  });

  test('a short row is padded with empty cells to the header width', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| a | b | c |\n|---|---|---|\n| 1 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const cells = findAll(detailTables(page)[0], (element) => element.type === 'td');
      assert.deepEqual(cells.map((cell) => textOf(cell)), ['1', '', '']);
    } finally {
      board.dispose();
    }
  });

  test('a pipe table inside a ``` fence is not turned into a table', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '```md\n| a | b |\n|---|---|\n| 1 | 2 |\n```',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      assert.equal(detailTables(page).length, 0, 'a fenced table stays code');
      const code = findAll(detailContainer(page), (element) => element.type === 'code')[0];
      assert.equal(textOf(code), '| a | b |\n|---|---|\n| 1 | 2 |', 'the fence body keeps every pipe');
    } finally {
      board.dispose();
    }
  });

  test('a table with no data rows renders only the header row', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| only | header |\n|---|---|',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      assert.ok(table, 'the header-only table renders');
      assert.equal(findAll(table, (element) => element.type === 'th').length, 2);
      assert.equal(findAll(table, (element) => element.type === 'td').length, 0);
    } finally {
      board.dispose();
    }
  });

  test('a CRLF detail with a table renders like the same text with LF', async () => {
    const lf = 'lead\n| h | v |\n|---|---|\n| a | 1 |\ntail';
    const target = node('t1-2', 'Sweep', { detail: lf.replace(/\n/g, '\r\n') });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      assert.ok(table, 'the table still opens on CRLF input');
      assert.deepEqual(
        findAll(table, (element) => element.type === 'td').map((cell) => textOf(cell)),
        ['a', '1'],
      );
      const containerText = textOf(detailContainer(page));
      assert.equal(containerText.includes('\r'), false, 'no carriage return survives');
      assert.match(containerText, /lead/);
      assert.match(containerText, /tail/);
    } finally {
      board.dispose();
    }
  });

  test('paired backticks inside a cell render inline code, like the rest of the detail', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| cmd | note |\n|---|---|\n| `lr=0.1` | ok |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const cells = findAll(detailTables(page)[0], (element) => element.type === 'td');
      const inline = findAll(cells[0], (element) => element.type === 'code');
      assert.equal(inline.length, 1, 'the cell contains one inline code element');
      assert.equal(textOf(inline[0]), 'lr=0.1');
      assert.equal(textOf(cells[0]).includes('`'), false, 'no backtick survives in the cell');
    } finally {
      board.dispose();
    }
  });

  test('a delimiter row shorter than the header leaves the extra columns left-aligned', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| a | b | c |\n|---|---|\n| 1 | 2 | 3 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const headers = findAll(detailTables(page)[0], (element) => element.type === 'th');
      assert.deepEqual(headers.map((cell) => textOf(cell)), ['a', 'b', 'c'], 'every header column renders');
      assert.deepEqual(
        headers.map((cell) => cell.props.style.textAlign),
        ['left', 'left', 'left'],
      );
    } finally {
      board.dispose();
    }
  });

  test('the table wrapper keeps overflowX auto so a wide table scrolls, not widens the page', async () => {
    const target = node('t1-2', 'Sweep', { detail: '| a | b |\n|---|---|\n| 1 | 2 |' });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      const wrapper = findAll(
        detailContainer(page),
        (element) =>
          element.type === 'div' &&
          element.props &&
          element.props.style &&
          element.props.style.overflowX === 'auto',
      )[0];
      assert.ok(wrapper, 'the table sits in its own scroll wrapper');
      assert.equal(wrapper.props.style.margin, '4px 0');
      assert.ok(findAll(wrapper, (element) => element.type === 'table').length > 0);
    } finally {
      board.dispose();
    }
  });

  test('a 200-column table still renders every column inside the scroll wrapper', async () => {
    const columns = 200;
    const header = Array.from({ length: columns }, (_, index) => `c${index}`);
    const row = header.map(() => '0');
    const target = node('t1-2', 'Sweep', {
      detail: `| ${header.join(' | ')} |\n|${header.map(() => '---').join('|')}|\n| ${row.join(' | ')} |`,
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      assert.ok(table, 'a very wide table renders');
      assert.equal(findAll(table, (element) => element.type === 'th').length, columns);
      assert.equal(findAll(table, (element) => element.type === 'td').length, columns);
      const wrapper = findAll(
        detailContainer(page),
        (element) =>
          element.type === 'div' &&
          element.props &&
          element.props.style &&
          element.props.style.overflowX === 'auto',
      )[0];
      assert.ok(wrapper, 'the wide table keeps its scroll wrapper');
    } finally {
      board.dispose();
    }
  });

  test('escaped pipes stay inside one cell and do not drop trailing cells', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| note | ok |\n|---|---|\n| a \\| b | 1 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const table = detailTables(page)[0];
      assert.deepEqual(
        findAll(table, (element) => element.type === 'th').map((cell) => textOf(cell)),
        ['note', 'ok'],
      );
      assert.deepEqual(
        findAll(table, (element) => element.type === 'td').map((cell) => textOf(cell)),
        ['a | b', '1'],
        'the escaped pipe is literal text and the trailing cell survives',
      );
    } finally {
      board.dispose();
    }
  });

  test('an over-wide delimiter row yields an empty extra header cell', async () => {
    const target = node('t1-2', 'Sweep', {
      detail: '| a | b |\n|---|---|---|\n| 1 | 2 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const headers = findAll(detailTables(page)[0], (element) => element.type === 'th');
      assert.equal(headers.length, 3, 'the delimiter wins the column count');
      assert.deepEqual(headers.map((cell) => textOf(cell)), ['a', 'b', '']);
    } finally {
      board.dispose();
    }
  });

  test('two tables with no blank line between them merge into one table', async () => {
    // GFM breaks a table only on a blank line, a line without a pipe or a new
    // block, so the second header and delimiter are body rows of the first.
    const target = node('t1-2', 'Sweep', {
      detail: '| a | b |\n|---|---|\n| 1 | 2 |\n| c | d |\n|---|---|\n| 3 | 4 |',
    });
    const board = await renderBoard(target);
    try {
      const page = openNodePage(board, target);
      const tables = detailTables(page);
      assert.equal(tables.length, 1, 'no blank line keeps it one table');
      assert.deepEqual(
        findAll(tables[0], (element) => element.type === 'td').map((cell) => textOf(cell)),
        ['1', '2', 'c', 'd', '---', '---', '3', '4'],
      );
    } finally {
      board.dispose();
    }
  });

  test('the client never reaches for dangerouslySetInnerHTML', async () => {
    const src = await import('node:fs').then(({ readFileSync }) => readFileSync(CLIENT, 'utf8'));
    assert.equal(src.includes('dangerouslySetInnerHTML'), false);
  });
});
