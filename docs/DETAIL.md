# Experiment board: engineering note

Implementation reference for `@local/dsh-exp-board`. Behaviour here is the behaviour of `index.js`
and `client.js`; where prose and code disagree, the code wins.

Two halves, no build step:

- `index.js` — Host ESM module. Exports `name = 'exp-board'`,
  `inject = ['connection', 'webServer', 'tools']`, `apply(ctx)`.
  Owns the board file, the HTTP routes and the eight agent tools.
- `client.js` — browser module registered through
  `window.__ModuleLoader__.load({ id: '@local/dsh-exp-board', factory })`.
  Injects `slots`, `locale`, `layout`; registers the left-rail entry and the full page it opens.

## Board file

| Item | Value |
| --- | --- |
| Path | `EXP_BOARD_FILE`, else `$DSH_HOME/experiment-board/state.json`, else `~/.dsh/experiment-board/state.json` |
| Shape | `{ version:1, title, updated_at, tracks[], events[] }` |
| Write | serialize → `mkdirSync(recursive)` → `state.json.tmp-<pid>-<hex>` → `chmod 0644` → `renameSync` |
| Encoding | UTF-8, 2-space indent, trailing newline |
| Events | newest 200 kept, appended only when `status` changes |
| Missing file | empty board; first write creates the directory |
| Corrupt file | the route answers `200 ok:true` with an empty board plus `error: "board file is not valid JSON (<path>): <msg>"`; a write refuses instead of overwriting the unreadable file |
| Asset dir | `<state dir>/assets/`, next to the board file; one file per content hash (`<id>.<ext>`), mode 0644, written temp → rename |
| Asset refs | `node.images[] = { id, label, added_at }`; no file name, path, MIME or size is stored (the panel polls every 3 s, so the payload stays small and stable) |

Node shape: `{ id, title, status, summary, next, detail?, updated_at, created_at, depends_on?, group?, images? }` —
`created_at` is stamped by `board_add_node`, preserved by `board_update`/`board_edit`, and falls back to
`updated_at` for files written before v1.2. `detail` is dropped when empty. `images` is an optional array of
`{ id, label, added_at }` references, at most `MAX_IMAGES = 8` per node; the bytes live in `assets/` and only the
reference enters the JSON.
Track shape: `{ id, name, goal, group?, nodes[] }` — `group` is the optional project label (≤40 characters).
Tracks sharing it render under one collapsible heading on the board page; an absent label falls into the
trailing "Ungrouped" section. `normalizeBoard` preserves the stored label verbatim; the 40-character cap is a
tool-write rule, and a longer value is rejected instead of truncated.

Track ids are `track<N>` by default (`board_add_track`), node ids `<tN>-<M>` (`track1` → `t1-1`).
Both are suggested automatically and may be supplied explicitly; explicit ids must match
`^[A-Za-z0-9][A-Za-z0-9._-]*$` and be unique in their scope (node ids are unique board-wide).

## HTTP route

| Item | Value |
| --- | --- |
| Path | `/exp-board/state` |
| Registration | `ctx.webServer.register({ kind:'exact', path })` |
| Method | `GET`; anything else `405` with `Allow: GET` |
| Response | `application/json; charset=utf-8`, `cache-control: no-store` |
| Payload | `{ ok:true, board:{version,title,updated_at,tracks,events(last 20)}, file, ageMs, counts, error? }` |
| Guard | `ctx.connection.requestRejection(req)` before the method check; a non-null rejection ends the request with that status (non-numeric mapped to 403) |

`ageMs` is `null` until the board has been written at least once. `counts` sums node statuses across
the whole board. Internal failures never surface as 500 while the file is readable: the payload
carries `error` instead, so the panel can keep showing the last good board.

The route sits behind the same loopback/credential admission as every other DSH web route — an
unauthenticated `curl` from the same machine answers `401`, while the app page's own fetches are
admitted. That is intentional: the panel is the only consumer.

### `GET /exp-board/asset?id=<id>`

| Item | Value |
| --- | --- |
| Path | `/exp-board/asset`, `kind:'exact'`, registered next to the state route |
| Query | `id` = exactly 16 lowercase hex characters; validated before any file lookup |
| Method | `GET`; anything else `405` with `Allow: GET` |
| Success | `200`, content type from the file's magic bytes (`image/png` / `image/jpeg` / `image/gif` / `image/webp`), `content-length`, `x-content-type-options: nosniff`, `cache-control: public, max-age=31536000, immutable` |
| Bad id | `400 application/json` with `missing asset id` or `asset id must be 16 lowercase hex characters` |
| Unknown | `404 application/json` `unknown asset <id>` for a missing file, an unreadable file, or bytes that are not one of the four types |
| Guard | same `ctx.connection.requestRejection(req)` admission gate as the state route |

## Tools

Registered globally through `ctx.tools.register(plainObjectDefinition)` — one `ctx.effect` per tool.
Parameters are raw JSON Schema in the enforced subset; arguments are validated by hand inside
`execute` (the framework performs no dispatch-time validation for non-`defineTool` definitions),
and every failure throws a plain `Error` whose message names the offending field and the fix.

| Tool | Required | Optional |
| --- | --- | --- |
| `board_view` | — | `track` (id or exact name), `full` (adds `depends_on` + full `detail`) |
| `board_update` | `node` | `status`, `summary`, `next`, `detail`, `append_detail` (at least one) |
| `board_add_node` | `track`, `title` | `id`, `after`, `status`, `summary`, `next`, `depends_on[]`, `detail` |
| `board_add_track` | `name` | `goal`, `group` (project label), `id` |
| `board_edit` | `target` (`board`/`track`/`node`) | `track`, `node`, `title`, `name`, `goal`, `group` (track project label or node card label), `before`, `after`, `depends_on`, `detail` |
| `board_delete` | `node` xor `track` | `cascade` |
| `board_attach_image` | `node`, `path`, `label` | `alt` (validated, not stored) |
| `board_detach_image` | `node`, `id` | — |

All eight return the canonical value `{ content: string }` and render it as one text block. Content is
compact by design — the model re-reads it every turn, so it carries node ids, status, one-sentence
summary and the next step, never history.

`board_attach_image` sniffs magic bytes (PNG/JPEG/GIF/WebP only; SVG is refused on purpose), rejects files
over `MAX_IMAGE_BYTES = 4 * 1024 * 1024` and nodes already holding `MAX_IMAGES = 8` references, stores the
bytes once at `<state dir>/assets/<id>.<ext>`, and keeps only `{ id, label, added_at }` in the state file
(`label` is required, ≤60 characters; `alt` is validated, ≤200, but not persisted). Attaching the same bytes
to the same node is a no-op. `board_detach_image` removes the reference and leaves the file on disk — no tool
deletes assets and there is no orphan cleanup. Outputs: `Attached <id> to <track>/<node> — "<label>" (N images).`,
`Already attached <id> …`, `Detached <id> from <track>/<node> (N images).`

`summary` and `next` are capped at 280 characters with embedded newlines collapsed to a space, so a
log dump is rejected by length instead of being silently stored. `detail` is the opposite: multi-line is
kept (`\r\n` → `\n`, ends trimmed), capped at 4000 characters, and an empty string clears it — it is the
deep layer the node page renders, so a stack dump is still the wrong thing to put there. `detail` replaces the
field outright, so `append_detail` exists for the common "add one more fact" write: it joins the new block onto
the existing notes with a newline and rejects the write when the merged text would pass 4000 characters. `status` is one of
`done | active | blocked | todo`. `board_update` reports a warning line when a second node becomes
`active` inside the same track; it does not refuse, because parallel work happens.

`depends_on` ids may name nodes in any track (cross-track edges are stored and the node page resolves both
directions; the flow graph only draws same-track pairs and falls back to sequential order otherwise), so
`board_edit` keeps them across a move and only drops ids that no longer exist on the board, with a note.
`depends_on` may express a **branch** (several nodes pointing at one parent), a **merge** (one node
pointing at several parents) or a **cross-track** edge, but never a cycle: a host-side DFS over the whole
board graph rejects it with `Error: "depends_on" would create a cycle: t1-1 → t1-2 → t1-1.` and leaves the
state file untouched (the check runs before `writeState`).
`board_edit` renames the board, a track (name/goal) or a node, moves a node into another track, and moves it
before/after a sibling. `board_delete` removes one node or one track (`cascade: true` when the track still
has nodes) and strips every `depends_on` reference to the removed ids, reporting the count. Deletions append no event, and the deleted node's own `events` entries are pruned (a cascaded track
takes its nodes' events with it), reported as `Removed N history entries …` — the log records status
transitions, and a row that no longer exists has nowhere to point.

## Client panel

- Left-rail entry: `sidebar.panellist` list slot, `id: 'exp-board'`, `order: 10`, `label` from the
  locale dictionary; the component receives `{ size, active }` and draws the same connected-graph glyph.
- Full page: `main` keyed slot with `key: 'exp-board'` (same id the rail entry dispatches), `locale`,
  and an `inject` that supplies `closePanel` (`ctx.layout.selectPanel(null)`); the page component wraps
  the board body with `variant: 'page'`, which switches the header to include "Back to chat", widens the
  padding and lays the track cards out in a `repeat(auto-fit, minmax(520px, 1fr))` grid.
- `board_view { full: true }` is the agent-side equivalent of the node page: it prints each node's
  `depends_on` ids and its `detail` lines under the compact line, so deep notes and edges are verifiable from
  the tool.
- Polls `GET /exp-board/state` every 3 s while the document is visible and every 15 s while hidden,
  with an 8 s `AbortController` timeout. The last good payload is kept on failure and the failure is
  announced in a banner, so a dropped request never blanks the board.
- Header: board title, relative "updated N ago", stale chip past 10 min, Refresh, and an
  "Actionable only" filter. Counts in the header are computed from the rendered nodes (fallback to
  the server's `counts` when the board is empty), so the summary cannot disagree with the pills.
- Per track: name, goal, then a **layered DAG**: nodes are placed in level columns left→right, where
  `level(node)` is the longest path from any root, and each column stacks its nodes vertically. A track
  wider than the card scrolls horizontally inside its own frame instead of squashing.
- **Group frames**: a node may carry a short `group` label (≤40 chars). Cards sharing a label are drawn inside
  one framed box (`section[role=group][aria-label=<label>]`, sunken surface, 1 px border, radius 10) whose header
  shows a collapse chevron, the label, `N nodes` and the frame's own status tally; nodes without a label collect in
  a trailing "Ungrouped" frame. Each frame lays out **its own** DAG (levels are computed per frame, so a group
  reads as one module) while the arrow layer is still measured board-wide by tile id, so a cable from a card in
  one frame to a card in the next is drawn normally. Frames are per track; collapsing a frame hides only its
  cards (and their cables), and the collapse state lives in `TrackCard` (`collapsedGroups`, keyed by group label;
  the empty label is the ungrouped frame). A track with no groups keeps the old flat layout exactly.
- **Project sections (track grouping)**: a track may also carry a short `group` label (≤40 chars). When at least
  one track has one, the board page draws one `section[role=group][aria-label=<label>]` per label, in the order
  the labels first appear, followed by one trailing "Ungrouped" section for tracks without a label. A section
  header carries a chevron button (`aria-expanded`, localized `Collapse <label>` / `Expand <label>`), the label
  and `N tracks`; collapsing hides only that section's track cards and leaves its header in place. The collapse
  state lives in `BoardPanel` (`collapsedProjects`, keyed by label, `''` for Ungrouped; own-property lookup so a
  group named after an `Object.prototype` member does not start collapsed). When no track carries a group the
  board renders the old flat `repeat(auto-fit, minmax(560px, 1fr))` grid with no sections at all. Track project
  grouping and node group frames are independent: one groups tracks on the board page, the other frames nodes
  inside a track card.
- Edges are real curves, not `→` separators: an absolutely positioned SVG layer behind the tiles draws a
  cubic bezier from the source tile's right-centre to the target tile's left-centre. They are deliberately
  easy to follow — `2 px` stroke in the **source node's status colour** (`done` green-600, `active` blue-600,
  `blocked` red-600, `todo` grey), full opacity (0.32 when the filter dims the board), and a filled 9 px
  notched arrowhead whose tip sits on the target card's left edge. The expanded card's panel repeats the
  relation in words as `Depends on` / `Blocks` chips (status dot + id + title), so an arrow that runs off
  screen is never the only evidence of a connection. Positions are measured from the live DOM
  (`getBoundingClientRect` relative to the wrap) and
  re-measured on `ResizeObserver` (wrap + every tile), on window resize, and whenever the poll brings a new
  data signature (`updated_at|ids|edges`). Unmeasurable, backward or same-column pairs draw nothing rather
  than a bogus cable, so a ragged board or an accidental cycle settles visually instead of exploding.
- Edge sources are same-track `depends_on` targets (fan-out and fan-in both); a node without `depends_on`
  keeps the sequential rule (it points at the previous node). Cross-track ids draw no cable of their own —
  the node page resolves them, the track card shows the same-track graph. A **branch** (one parent, several
  children) and a **merge** (several parents, one child) therefore both look right on the board.
- **One type scale, four sizes**: `TYPE = { meta: 11.5, body: 13, title: 15, heading: 18 }` — every text
  style in the plugin is one of these four levels (`fs('meta'|'body'|'title'|'heading')`, multiplied by the
  text-size preset). `meta` = node ids, ages, counts, legend, hints; `body` = summaries, next steps, goals,
  list rows; `title` = tiles, reading text (peek summary, node-page summary and detail block); `heading` =
  track names and page titles. Adding an ad-hoc font size is a bug, not a tweak.
- Tiles stay compact but readable: title 15 px/600, summary 13 px, mono id 11.5 px, one line each with
  `maxWidth` (312 / 376 px) + `text-overflow: ellipsis`, so a long summary can never grow the card. Columns
  are `COLUMN_WIDTH = 332` px with a 44 px gap (wide enough that a typical summary is not cut mid-word).
- Big boards open *folded*, not shrunk: on the first visit every track starts as a header + status tallies
  (`exp-board-collapsed-all` in `localStorage` remembers an explicit expand/collapse-all choice), so a
  50-node board still fits one screen at readable type; expand one track when you want its graph.
  The summary colour is the **on-solid** colour on the filled `done`/`active`/`blocked` tiles — the muted
  secondary grey on a green/blue/red fill was unreadable, which is why the board used to be hard to read;
  `todo` tiles (quiet `sunken` fill) use the secondary text colour.
- Clicking a tile opens a **read panel inside the same track card**, below that track's graph
  (`expandedId` in the track card, `aria-expanded` on the tile): the panel spans the card width, so the
  text wraps and grows instead of widening the graph columns (widening them forced a horizontal scroll).
  Panel: 18 px title, 15 px summary in the primary text colour with `white-space: pre-wrap`, the next step
  at 12.5 px, a `collapse` control, the node's age, and its own `Open node page` button. A click, Enter,
  Space, or the panel's collapse control closes it. One panel open per track; it disappears if the node
  leaves the board.
- The filter dims non-`active`/non-`blocked` nodes to 30 % opacity and keeps the arrows, so the
  linear order stays legible — a filtered view is not three disconnected fragments.
- Three levels of depth, held in component state (`view`: `board` → `track` → `node`), with a clickable
  breadcrumb and a one-level-up control. Clicking a track header opens the track page; clicking a node
  pill expands it in place (see above), and the expanded pill's own `Open node page` link opens the node
  page. If the open track/node disappears after a poll, the view falls back one level
  (node → track → board), and a refresh of the GUI always returns to the board page.
- Track page: goal, status tallies, node count and `updated` age; one row per node (status pill, id, title,
  one-line summary, next step, update age, a `detail` badge, depends-on ids), then that track's status
  history from `events` (newest first, at most 30 entries).
- Node page: status/id/created/updated meta, summary, a Detail block rendering `detail` with
  `white-space: pre-wrap` on the sunken surface (with a hint when empty), an images block when `node.images`
  holds valid references (one `figure` per image after the detail box: `GET /exp-board/asset?id=<id>`, `alt` =
  label, `loading="lazy"`, contain at max 320 px, caption = label + relative age; cards and the in-card peek
  panel show no thumbnails), the next step or blocker, the
  nodes it depends on, the nodes that depend on it (resolved board-wide, both clickable and labelled with
  the counterpart title, plus the foreign track name for cross-track entries), and its own status timeline
  with the time spent in the previous status. Branches are readable in both directions: fan-out on the
  parent's "Blocks" list, fan-in on the child's "Depends on" list.
- Empty, loading and error states all explain how to populate the board with the tool-call form the Host
  actually prints.

All chrome uses theme tokens (`--dsw-alias-*`, `--dsw-static-*`); the only literal colours are status
dots with a token fallback. Every string goes through the `exp-board` locale namespace (en + zh).

### Board focus: two layers per track

A track with more than two nodes opens **focused**: `TrackCard` picks the last `done` node in array order and the current one (`active`, else the first `todo`), and renders just those two tiles under a `focus_hint` label ("Latest done → current work") with the usual measured cable between them; a `show_all_nodes` button switches that card to the full DAG and a `focus_only` button switches it back. Tracks with ≤2 nodes, grouped tracks (`group` frames) and tracks with nothing to focus on render exactly as before. The show-all flag is per card (`useState`) and is part of the edge signature, so cables are re-measured when the card changes depth.

### Track page dependency map

The track page renders `TrackGraph` (`client.js`, `function TrackGraph`) directly under the header: a read-only DAG of that track. Tiles are `-mini-node` cards (240 px wide, status colour on the left border, `role="button"`, `aria-label` = `open_node`): the title (2-line clamp, 15 px/600), then a meta row with the mono id, the status word in the status colour and the updated age.

The map is **stacked, not sideways**: `graph.columns` become rows top-to-bottom (`-mini-flow` = `flex-direction: column`, `rowGap: MINI_ROW_GAP` = 68 px, one `-mini-row` per level with `gap: MINI_COLUMN_GAP` = 30 px), each row a `flex-wrap` strip. A 14-node chain becomes 14 stacked rows and a wide branch wraps inside the page width — no horizontal scrolling, which was the user's complaint ("你這一條還要我滾").

The cable between two levels is **orthogonal, not a flat bezier**: `busLanes()` groups the edges by source level (same `Math.round(rect.bottom)`), gives every distinct source of that level its own bus height inside the gap (`top + span*(lane+1)/(laneCount+1)`) and hands the geometry to `edgeGeometryBus()`, which draws down out of the source, along that bus with two 6 px rounded corners (`Q`), then straight down into the target's top edge. A fan-out therefore reads as one clean comb instead of one thick line, and two sources never share a bus. Aligned pairs (same centre x) collapse to a single straight drop. A pair that skips a level falls back to `edgeGeometryVertical()` (the old bezier), because a bus would run across the cards of the level in between. Both variants finish with the same filled head: `M x tip L x-5.5 tip-9 L x+5.5 tip-9 Z`, tip 2 px above the target card. Clicking or pressing Enter/Space on a tile opens that node's page.

**The map replaces the node list.** When a track has more than one node the page shows only the map plus a one-line hint (`map_hint`: click a card for its full text or open its detail page); the old per-row summary/next/Depends list is gone, because everything it showed lives on the node page and the summary lives on the card. A single-node track still renders one ordinary row (there is no graph to draw), and an empty track keeps the `empty_track` line.

## Client contract tests

`tests/client/` pins the client contract with Node's built-in runner and no dependencies
(`npm test`, which is `node --test`; `node --test tests/client/contract.test.js` runs only this suite).

- `contract.test.js` loads `client.js` the way the DSH page does — through a stub
  `window.__ModuleLoader__.load` — then applies it to a stub Cordis context. It asserts the two slot
  registrations and nothing else: `main` with `key: 'exp-board'` (and a `closePanel` injected through
  `ctx.layout`), and `sidebar.panellist` with `id: 'exp-board'`, `order: 10` and its locale label. The
  module's `inject` list must stay `['slots', 'locale', 'layout']`.
- `react-stub.js` implements exactly the React surface `client.js` uses — `createElement`, `useState`,
  `useEffect`, `useRef`, `useCallback` — and renders components to a plain object tree. There is no DOM
  and no JSX, so refs stay null and the edge layer draws nothing; the tree is walked directly instead.
  Effects run after commit and state updates re-render, which lets the stub feed the poll's `fetch`
  response and settle the initial async load.
- The render checks protect: one `TrackCard` per track; the board's focus rule (a track with more than
  two ungrouped nodes shows only the last `done` plus the current node, with a `show_all_nodes` control
  that reveals every tile and a `focus_only` control that returns); a two-node track stays unfocused; the
  track page renders the per-track dependency map and the node page renders the detail block, next step
  and dependency lists; empty and all-`todo` fixtures render without throwing.
- Locale parity covers both layers: `locale/en.json` and `locale/zh.json` must flatten to identical key
  sets, and the in-module `DICT` handed to `locale.register` must keep identical `en` / `zh` keys.
- The poll contract is asserted too: one request to `/exp-board/state`, `cache: 'no-store'`,
  `accept: application/json`, and an `AbortSignal`. The test unmounts the tree so the poll timer does not
  outlive the process.

## Agent skill

Bundled at `skill/experiment-board/SKILL.md` (listed in `package.json` `files`) and installed as a copy at
`~/.dsh/skills/experiment-board/SKILL.md`. The filesystem skill provider scans that root, so the skill shows
up in every session's catalog without a restart, and the model loads the body when it decides the task is an
experiment-progress task. The body is the user-facing contract: exact tool parameters, call examples, the
summary/next/detail discipline, the blocked workflow, the "read before replying" rule, and the error strings
the tools actually throw. The skill is not part of the Host or Client module — it adds no runtime code.

## Known limits

- One board per profile. Multiple projects share it; use tracks to separate experiment lines.
- No cross-track cables in the flow graph (the track card draws same-track edges only; track and node
  *pages* do follow `depends_on` across tracks and label each edge with its title),
  no per-node owner/assignee, and the history views read the last 200 stored events, so an old node's
  status timeline eventually scrolls out.
- `detail` is a single text field (node images are separate attachments, not inline in `detail`): no per-note
  timestamps and no append-only notes list.
- Image assets are never deleted: `board_detach_image` drops only the reference, there is no orphan cleanup or
  GC route, so removed bytes stay in `assets/`.
- The panel has no optimistic update: after an agent write the next poll (≤3 s) repaints it.
- Node ids are immutable: `board_edit` cannot renumber a node, so deleting and re-adding is the only way
  to change an id, and that loses the node's events.

- **Text size control.** The page header carries a `Text size: Compact / Standard / Large` group that
  scales the board's type (`DENSITIES` = 0.86 / 1 / 1.15). The choice is remembered in `localStorage`
  under `exp-board-density`; a board with six or more tracks starts **Compact** on the first visit so the
  whole thing fits on screen, and an explicit pick always wins.
- **Collapsible track cards.** Every track card has a chevron next to its node count: collapsing hides that
  card's graph and shows a one-line tally (`12 nodes hidden · 9 Done · 2 Active · 1 Blocked`), so a long
  board can be scanned as a list. Clicking the track name still opens the track page; the chevron only
  folds the card. The header's `Collapse all` / `Expand all` button folds or restores every card at once
  (per-card chevrons still win for the cards you touch afterwards).

