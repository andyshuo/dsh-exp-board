// Behavioural tests for node comments (#14): the stored comment shape, mention
// parsing, the three comment tools and the board_view unread additions. Each
// test runs against a real board file inside its own `.scratch/node-test-*`
// sandbox and drives the tools through the same `apply(ctx)` registration the
// host uses.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createSandbox, readBoard, readBytes, sampleBoard, seedBoard } from './support/harness.js';

/** Sandbox plus the shared sample board. */
function setup(t, board = sampleBoard()) {
  const box = createSandbox(t);
  seedBoard(box.stateFile, board);
  return box;
}

/** Find a node in a parsed board. */
function nodeOf(board, id) {
  for (const track of board.tracks) {
    const node = track.nodes.find(candidate => candidate.id === id);
    if (node !== undefined) return node;
  }
  throw new Error(`node ${id} not found`);
}

/** A stored comment in the shape a browser or an older file would contain. */
function comment(id, body, overrides = {}) {
  return {
    id,
    at: '2026-12-02T11:00:00.000Z',
    author: 'you',
    kind: 'human',
    body,
    mentions: [],
    agent_read_at: null,
    ...overrides,
  };
}

/** Assert that a rejected call throws exactly `message`. */
async function rejectsWith(promise, message) {
  await assert.rejects(promise, error => {
    assert.equal(error.message, message);
    return true;
  });
}

/* -------------------------------------------------------------------------- */
/* comment shape and mention parsing                                          */
/* -------------------------------------------------------------------------- */

test('board_comment stores the canonical comment shape and parses mentions', async t => {
  const box = setup(t);
  const result = await box.call('board_comment', {
    node: 't1-2',
    body: '  @Agent look at this: a@b.com, @@agent, @ alone, @agent,  ',
    author: '  you  ',
  });
  assert.equal(
    result.content,
    'Commented on t1-2 (you) — "@Agent look at this: a@b.com, @@agent, @ alone, @agent," — 1 comment.\nMentions: agent',
  );

  const stored = nodeOf(readBoard(box.stateFile), 't1-2');
  assert.equal(stored.comments.length, 1);
  assert.deepEqual(Object.keys(stored.comments[0]).sort(), [
    'agent_read_at',
    'at',
    'author',
    'body',
    'id',
    'kind',
    'mentions',
  ]);
  assert.equal(stored.comments[0].id, 'c1');
  assert.ok(Number.isFinite(Date.parse(stored.comments[0].at)));
  assert.equal(stored.comments[0].author, 'you');
  assert.equal(stored.comments[0].kind, 'agent');
  assert.equal(stored.comments[0].body, '@Agent look at this: a@b.com, @@agent, @ alone, @agent,');
  assert.deepEqual(stored.comments[0].mentions, ['agent']);
  assert.equal(stored.comments[0].agent_read_at, null);
});

test('mentions are case-insensitive, deduplicated and capped at eight', async t => {
  const box = setup(t);

  await box.call('board_comment', { node: 't1-1', body: '@Agent @agent @AGENT @agent' });
  assert.deepEqual(nodeOf(readBoard(box.stateFile), 't1-1').comments.at(-1).mentions, ['agent']);

  await box.call('board_comment', { node: 't1-1', body: '@a1 @a2 @a3 @a4 @a5 @b6 @b7 @b8 @b9 @b10' });
  assert.deepEqual(nodeOf(readBoard(box.stateFile), 't1-1').comments.at(-1).mentions, [
    'a1',
    'a2',
    'a3',
    'a4',
    'a5',
    'b6',
    'b7',
    'b8',
  ]);
});

test('a body without mentions omits the Mentions line and defaults the author to agent', async t => {
  const box = setup(t);
  const result = await box.call('board_comment', { node: 't1-1', body: 'plain note' });
  assert.equal(result.content, 'Commented on t1-1 (agent) — "plain note" — 1 comment.');
  const stored = nodeOf(readBoard(box.stateFile), 't1-1').comments.at(-1);
  assert.equal(stored.author, 'agent');
  assert.deepEqual(stored.mentions, []);
});

/* -------------------------------------------------------------------------- */
/* validation                                                                 */
/* -------------------------------------------------------------------------- */

test('board_comment normalizes CRLF, trims and keeps a 2000-character body', async t => {
  const box = setup(t);
  await box.call('board_comment', { node: 't1-1', body: '  line one\r\nline two\rline three  ' });
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').comments.at(-1).body, 'line one\nline two\nline three');

  const exactly = 'x'.repeat(2000);
  const result = await box.call('board_comment', { node: 't1-1', body: exactly });
  assert.match(result.content, /^Commented on t1-1 \(agent\) — "x{80}…" — 2 comments\.$/);
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').comments.at(-1).body.length, 2000);
});

test('board_comment rejects empty, over-long and over-long-author bodies with the exact strings', async t => {
  const box = setup(t);
  const before = readBytes(box.stateFile);

  await rejectsWith(box.call('board_comment', { node: 't1-1' }), 'board_comment "body" must not be empty.');
  await rejectsWith(box.call('board_comment', { node: 't1-1', body: '' }), 'board_comment "body" must not be empty.');
  await rejectsWith(
    box.call('board_comment', { node: 't1-1', body: '   \r\n  ' }),
    'board_comment "body" must not be empty.',
  );
  await rejectsWith(
    box.call('board_comment', { node: 't1-1', body: 'x'.repeat(2001) }),
    'board_comment "body" is 2001 characters; a comment is at most 2000 characters.',
  );
  await rejectsWith(
    box.call('board_comment', { node: 't1-1', body: 'note', author: 'a'.repeat(52) }),
    'board_comment "author" is 52 characters; an author name is at most 40 characters.',
  );
  await rejectsWith(
    box.call('board_comment', { node: 't1-1', body: 'note', author: 7 }),
    'board_comment "author" must be a string.',
  );
  await assert.rejects(box.call('board_comment', { node: 't9-9', body: 'note' }), /Unknown node "t9-9"\./);
  assert.deepEqual(readBytes(box.stateFile), before);
});

test('board_comment keeps a 40-character author and an 80-character summary un-cut', async t => {
  const box = setup(t);
  const author = 'a'.repeat(40);
  const summary = 's'.repeat(80);
  const result = await box.call('board_comment', { node: 't1-1', body: summary, author });
  assert.equal(result.content, `Commented on t1-1 (${author}) — "${summary}" — 1 comment.`);
  assert.equal(nodeOf(readBoard(box.stateFile), 't1-1').comments.at(-1).author.length, 40);
});

/* -------------------------------------------------------------------------- */
/* sequence and persistence                                                   */
/* -------------------------------------------------------------------------- */

test('comment ids grow globally and keep growing after the file is read back', async t => {
  const box = setup(t);
  await box.call('board_comment', { node: 't1-1', body: 'one' });
  await box.call('board_comment', { node: 't1-2', body: 'two' });
  await box.call('board_comment', { node: 't2-1', body: 'three' });

  let board = readBoard(box.stateFile);
  const ids = board.tracks.flatMap(track => track.nodes.flatMap(node => (node.comments ?? []).map(entry => entry.id)));
  assert.deepEqual(ids, ['c1', 'c2', 'c3']);
  assert.equal(board.comment_seq, 3);

  // A hand-edited file whose stored sequence lags behind an existing comment id
  // must still be read forward, never reused.
  board = sampleBoard();
  nodeOf(board, 't1-1').comments = [comment('c7', 'from another writer')];
  seedBoard(box.stateFile, board);
  const result = await box.call('board_comment', { node: 't1-1', body: 'after a hand edit' });
  assert.match(result.content, /^Commented on t1-1 \(agent\)/);
  board = readBoard(box.stateFile);
  assert.equal(board.comment_seq, 8);
  assert.deepEqual(nodeOf(board, 't1-1').comments.map(entry => entry.id), ['c7', 'c8']);
});

/* -------------------------------------------------------------------------- */
/* board_comments                                                             */
/* -------------------------------------------------------------------------- */

test('board_comments renders newest first with four-space multi-line bodies', async t => {
  // Relative timestamps keep the rendered age stable whenever the suite runs.
  const newerAt = new Date(Date.now() - (12 * 60 + 30) * 1000).toISOString();
  const olderAt = new Date(Date.now() - (2 * 24 * 60 * 60 + 30 * 60) * 1000).toISOString();
  const board = sampleBoard();
  nodeOf(board, 't1-2').comments = [
    comment('c1', 'older note', { at: olderAt }),
    comment('c2', '@agent @you newer note\n  indented line', { at: newerAt, author: 'you' }),
  ];
  const box = setup(t, board);
  const { content } = await box.call('board_comments', { node: 't1-2' });
  assert.match(content, /^Comments on t1-2 — 2 total$/m);
  assert.match(content, /^c2 · 12m ago · you · @agent @you$/m);
  assert.match(content, /^    @agent @you newer note$/m);
  assert.match(content, /^      indented line$/m);
  assert.match(content, /^c1 · 2d ago · you$/m);
  assert.ok(content.indexOf('c2 ·') < content.indexOf('c1 ·'), content);
});

test('board_comments caps and clamps the limit and handles an empty node', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-2').comments = [
    comment('c1', 'one'),
    comment('c2', 'two'),
    comment('c3', 'three'),
  ];
  const box = setup(t, board);

  const clampedLow = await box.call('board_comments', { node: 't1-2', limit: 0 });
  assert.match(clampedLow.content, /^Comments on t1-2 — 3 total$/m);
  assert.equal(clampedLow.content.split('\n').filter(line => line.startsWith('c')).length, 1);

  const clampedHigh = await box.call('board_comments', { node: 't1-2', limit: 999 });
  assert.equal(clampedHigh.content.split('\n').filter(line => line.startsWith('c')).length, 3);

  const none = await box.call('board_comments', { node: 't2-1' });
  assert.equal(none.content, 'Comments on t2-1 — no comments yet.');
  await assert.rejects(box.call('board_comments', { node: 't9-9' }), /Unknown node "t9-9"\./);
});

/* -------------------------------------------------------------------------- */
/* board_inbox                                                                */
/* -------------------------------------------------------------------------- */

test('board_inbox lists only unread mentioning comments, newest first', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-1').comments = [
    comment('c1', '@agent first mention'),
    comment('c2', 'no mention here'),
    comment('c3', '@agent already read', { agent_read_at: '2026-12-02T12:00:00.000Z' }),
    comment('c4', '@agent third mention'),
  ];
  board.comment_seq = 4;
  const box = setup(t, board);

  const { content } = await box.call('board_inbox', {});
  assert.match(content, /^Inbox — 2 unread comments mention an agent$/m);
  assert.match(content, /^c4 · .+ · you · track1\/t1-1 Data Prep — @agent third mention$/m);
  assert.match(content, /^c1 · .+ · you · track1\/t1-1 Data Prep — @agent first mention$/m);
  assert.doesNotMatch(content, /no mention here|already read/);
  assert.ok(content.indexOf('c4 ·') < content.indexOf('c1 ·'), content);
});

test('board_inbox mark reads only the returned comments and the rest stay unread', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-1').comments = [comment('c1', '@agent older'), comment('c2', '@agent newer')];
  board.comment_seq = 2;
  const box = setup(t, board);

  const marked = await box.call('board_inbox', { limit: 1, mark: true });
  assert.match(marked.content, /^Inbox — 2 unread comments mention an agent$/m);
  assert.match(marked.content, /^Marked 1 comment as read\.$/m);

  let stored = readBoard(box.stateFile);
  assert.equal(nodeOf(stored, 't1-1').comments.find(entry => entry.id === 'c2').agent_read_at !== null, true);
  assert.equal(nodeOf(stored, 't1-1').comments.find(entry => entry.id === 'c1').agent_read_at, null);

  const remaining = await box.call('board_inbox', {});
  assert.equal(remaining.content.split('\n')[0], 'Inbox — 1 unread comment mentions an agent');
  assert.match(remaining.content, /^c1 ·/m);

  const cleared = await box.call('board_inbox', { mark: true });
  assert.match(cleared.content, /^Marked 1 comment as read\.$/m);

  const empty = await box.call('board_inbox', {});
  assert.equal(empty.content, 'Inbox — no unread comments mention an agent.');
  stored = readBoard(box.stateFile);
  assert.equal(nodeOf(stored, 't1-1').comments.every(entry => entry.agent_read_at !== null), true);
});

test('board_inbox clamps its limit and summarizes long bodies on one line', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-1').comments = [
    comment('c1', `@agent ${'x'.repeat(100)}\nsecond line`),
    comment('c2', '@agent second'),
  ];
  board.comment_seq = 2;
  const box = setup(t, board);

  const { content } = await box.call('board_inbox', { limit: 0 });
  assert.match(content, /^Inbox — 2 unread comments mention an agent$/m);
  assert.match(content, /^c2 · .+ — @agent second$/m);
  assert.equal(content.split('\n').filter(line => line.startsWith('c')).length, 1);

  const all = await box.call('board_inbox', { limit: 999 });
  const long = all.content.split('\n').find(line => line.startsWith('c1 ·'));
  assert.match(long, new RegExp(`^c1 · .+ — @agent x{${80 - '@agent '.length}}…$`));
});

/* -------------------------------------------------------------------------- */
/* comments survive unrelated writes; deletion removes them                   */
/* -------------------------------------------------------------------------- */

test('an unrelated board_update keeps comments and board_edit moves them with the node', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-2').comments = [comment('c1', '@agent keep me')];
  board.comment_seq = 1;
  const box = setup(t, board);

  await box.call('board_update', { node: 't1-2', status: 'done' });
  let stored = readBoard(box.stateFile);
  assert.deepEqual(nodeOf(stored, 't1-2').comments.map(entry => entry.body), ['@agent keep me']);
  assert.equal(nodeOf(stored, 't1-2').comments[0].agent_read_at, null);

  await box.call('board_edit', { target: 'node', node: 't1-2', track: 'track2' });
  stored = readBoard(box.stateFile);
  assert.deepEqual(nodeOf(stored, 't1-2').comments.map(entry => entry.id), ['c1']);
  assert.equal('comments' in nodeOf(stored, 't1-1'), false);

  const inbox = await box.call('board_inbox', {});
  assert.match(inbox.content, /track2\/t1-2 Train Baseline — @agent keep me/);
});

test('deleting a node also removes its comments from the inbox', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-1').comments = [comment('c1', '@agent on the deleted node')];
  nodeOf(board, 't1-2').comments = [comment('c2', '@agent on the survivor')];
  board.comment_seq = 2;
  const box = setup(t, board);
  assert.match((await box.call('board_inbox', {})).content, /2 unread comments/);

  await box.call('board_delete', { node: 't1-1' });
  const { content } = await box.call('board_inbox', {});
  assert.match(content, /^Inbox — 1 unread comment mentions an agent$/m);
  assert.doesNotMatch(content, /deleted node/);
  assert.doesNotMatch(JSON.stringify(readBoard(box.stateFile)), /on the deleted node/);
});

/* -------------------------------------------------------------------------- */
/* the 120-comment cap                                                        */
/* -------------------------------------------------------------------------- */

test('the 121st comment trims the oldest and reports the trim', async t => {
  const board = sampleBoard();
  const comments = [];
  for (let index = 1; index <= 120; index += 1) {
    comments.push(comment(`c${index}`, `note ${index}`));
  }
  nodeOf(board, 't1-2').comments = comments;
  board.comment_seq = 120;
  const box = setup(t, board);

  const result = await box.call('board_comment', { node: 't1-2', body: '@agent newest' });
  assert.match(result.content, /^Trimmed to the newest 120 comments\.$/m);
  assert.match(result.content, /^Commented on t1-2 \(agent\) — "@agent newest" — 120 comments\.$/m);

  const stored = nodeOf(readBoard(box.stateFile), 't1-2').comments;
  assert.equal(stored.length, 120);
  assert.equal(stored[0].id, 'c2');
  assert.equal(stored.at(-1).id, 'c121');
  assert.equal(stored.at(-1).body, '@agent newest');
  assert.equal(readBoard(box.stateFile).comment_seq, 121);

  const newest = await box.call('board_comments', { node: 't1-2', limit: 3 });
  const ids = newest.content.split('\n').filter(line => line.startsWith('c')).map(line => line.split(' ·')[0]);
  assert.deepEqual(ids, ['c121', 'c120', 'c119']);
});

/* -------------------------------------------------------------------------- */
/* board_view                                                                 */
/* -------------------------------------------------------------------------- */

test('board_view without unread mentions is byte-identical to the old output', async t => {
  const board = sampleBoard();
  board.updated_at = new Date().toISOString();
  const box = setup(t, board);
  const expected = [
    'Research Tracks — updated just now · 3 nodes (1 done, 1 active, 0 blocked, 1 todo)',
    '# Track 1: Dataset A — baseline',
    '- done    t1-1 Data Prep — done prep → train',
    '- active  t1-2 Train Baseline — val 0.42 → eval',
    '',
    '# Track 2: Dataset B — scaling',
    '- todo    t2-1 Data Prep',
  ].join('\n');
  assert.equal((await box.call('board_view', {})).content, expected);
});

test('board_view adds the unread-mention count and the full comments line', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-2').comments = [
    comment('c1', '@agent look at the loss'),
    comment('c2', 'plain note'),
    comment('c3', '@agent second', { agent_read_at: '2026-12-02T12:00:00.000Z' }),
  ];
  board.comment_seq = 3;
  const box = setup(t, board);

  const compact = await box.call('board_view', {});
  assert.match(
    compact.content,
    /^Research Tracks — updated .+ · 3 nodes \(1 done, 1 active, 0 blocked, 1 todo\) · 1 unread mention$/m,
  );

  const full = await box.call('board_view', { full: true });
  assert.match(full.content, /^  comments: 3 \(1 unread\)$/m);

  await box.call('board_inbox', { mark: true });
  const after = await box.call('board_view', {});
  assert.doesNotMatch(after.content, /unread mention/);
  assert.match((await box.call('board_view', { full: true })).content, /^  comments: 3 \(0 unread\)$/m);
});

/* -------------------------------------------------------------------------- */
/* malformed files                                                            */
/* -------------------------------------------------------------------------- */

test('a non-array comments field loads as empty instead of breaking the board', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-1').comments = 'not an array';
  nodeOf(board, 't1-2').comments = { nope: true };
  const box = setup(t, board);

  assert.match((await box.call('board_view', {})).content, /# Track 1: Dataset A/);
  assert.equal((await box.call('board_comments', { node: 't1-1' })).content, 'Comments on t1-1 — no comments yet.');

  await box.call('board_comment', { node: 't1-1', body: '@agent recovered' });
  const stored = nodeOf(readBoard(box.stateFile), 't1-1');
  assert.equal(stored.comments.length, 1);
  assert.equal(stored.comments[0].id, 'c1');
});

test('malformed entries inside a comments array are dropped, valid ones survive', async t => {
  const board = sampleBoard();
  nodeOf(board, 't1-1').comments = [
    null,
    'not a comment',
    { id: 'bad-id', body: 'nope' },
    { id: 'c4', body: '   ' },
    { id: 'c01', body: 'zero-padded id' },
    comment('c5', '@Agent valid'),
    comment('c6', '@agent bad read stamp', { agent_read_at: 'nope' }),
  ];
  board.comment_seq = 0;
  const box = setup(t, board);

  // A write round-trips the file through normalizeNode, which is where the
  // malformed entries are dropped.
  await box.call('board_update', { node: 't1-1', status: 'active' });
  const stored = nodeOf(readBoard(box.stateFile), 't1-1').comments;
  assert.deepEqual(stored.map(entry => entry.id), ['c5', 'c6']);
  assert.deepEqual(stored[0].mentions, ['agent']);
  assert.equal(stored[1].agent_read_at, null);
  assert.equal(readBoard(box.stateFile).comment_seq, 6);
});