/**
 * Client half of dsh-exp-board.
 *
 * Renders the agent-maintained experiment board (tracks → nodes with status,
 * summary and next step) as a live flow graph in the right sidebar. Data comes
 * from the same-origin route registered by index.js (GET /exp-board/state).
 *
 * Plain browser JavaScript in the module-loader factory form: no JSX and no
 * module imports; React comes from the page's module table.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-exp-board',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** Locale namespace for this plugin's own UI strings. */
    const NS = 'exp-board';

    /** Left-rail entry id; the same id keys the central page it opens. */
    const PANEL_ID = 'exp-board';

    /** Same-origin route registered by the Host half. */
    const ROUTE = '/exp-board/state';

    /** Write route for a new card; provided by the Host half. */
    const NODE_ROUTE = '/exp-board/node';

    /** Write route editing a card's own fields (#81); provided by the Host half. */
    const NODE_UPDATE_ROUTE = '/exp-board/node/update';

    /** Write route removing one card (with its subtree) or one track (#86). */
    const DELETE_ROUTE = '/exp-board/delete';

    /** Write route removing one of the reader's own comments (#82). */
    const COMMENT_REMOVE_ROUTE = '/exp-board/comment/remove';

    /** A one-sentence summary stays at or under this many characters. */
    const MAX_SUMMARY = 280;

    /** The edit form's optimistic paint is re-read from the Host after this long. */
    const NODE_UPDATE_REFRESH_MS = 2_000;

    /** Write route naming the session an `@agent` comment wakes (#39). */
    const NOTIFY_ROUTE = '/exp-board/notify-target';

    /** Poll cadence while the window is visible. */
    const POLL_MS = 3_000;

    /** Slower cadence while the window is hidden, so a docked tab stays warm. */
    const POLL_HIDDEN_MS = 15_000;

    /** Give up on one request after this long, so polling never wedges. */
    const FETCH_TIMEOUT_MS = 8_000;

    /** A board nobody wrote for this long is called out as stale. */
    const STALE_MS = 10 * 60_000;

    /** Width of one level column of the track graph, in CSS pixels. */
    const COLUMN_WIDTH = 332;

    /** Horizontal space between two level columns, wide enough to route edges. */
    const COLUMN_GAP = 44;
    /**
     * The recursive layer's vertical rhythm: the gap between two tree roots,
     * and between a card and the sub-step cards nested inside it. The first
     * child's gap is also where the parent → child arrow is drawn, so it has to
     * be taller than the 7px the nested cards used before (#90).
     */
    const LAYER_ROW_GAP = 16;
    const LAYER_INNER_GAP = 12;
    // #99: a layer card is a card, not a full-width band. It keeps the same
    // content as the overview tile but stops growing past this width, so a
    // deep chain reads as a column of small cards instead of huge rows.
    const LAYER_CARD_MAX_WIDTH = 560;
    /** Room an edge bus keeps between two stacked cards. */
    const EDGE_ROW_GAP = 24;

    /** Single-line budgets for a node tile, so a long summary cannot widen it. */
    const TILE_TITLE_MAX = 312;
    const TILE_SUMMARY_MAX = 376;

    /** Edge stroke width; the colour comes from the theme's tertiary label. */
    const EDGE_WIDTH = 2;

    /** Events shown on the track / node pages, newest first. */
    const HISTORY_LIMIT = 30;

    /** Relative times repaint on this cadence even when no poll lands. */
    const CLOCK_MS = 5_000;

    /** Text-size presets: compact fits more tracks on one screen, large is easiest to read. */
    const DENSITIES = [
      { id: 'compact', scale: 0.9 },
      { id: 'standard', scale: 1 },
      { id: 'large', scale: 1.25 },
    ];

    /** localStorage key remembering the chosen text size. */
    const DENSITY_KEY = 'exp-board-density';

    /** localStorage key prefix holding the newest comment this browser has read per node. */
    const SEEN_KEY_PREFIX = 'exp-board-seen:';

    function readDensity() {
      let stored = '';
      try {
        if (typeof localStorage !== 'undefined' && localStorage) stored = localStorage.getItem(DENSITY_KEY) || '';
      } catch (error) {
        stored = '';
      }
      const index = DENSITIES.findIndex((entry) => entry.id === stored);
      return index >= 0 ? index : 1;
    }

    function writeDensity(index) {
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          localStorage.setItem(DENSITY_KEY, DENSITIES[index] ? DENSITIES[index].id : 'standard');
        }
      } catch (error) {
        /* the board still works without persistence */
      }
    }

    /** The newest ISO timestamp among a node's comments, or '' when it has none. */
    function latestCommentAt(node) {
      let latest = '';
      list(node && node.comments).forEach((comment) => {
        if (!record(comment)) return;
        const at = text(comment.at);
        if (at > latest) latest = at;
      });
      return latest;
    }

    /**
     * The newest comment timestamp this browser has seen for `nodeId`:
     * '' when nothing is stored yet (every comment is newer), null when
     * storage cannot be read (every comment counts as read), otherwise the
     * stored ISO-8601 string.
     */
    function readSeenAt(nodeId) {
      try {
        if (typeof localStorage === 'undefined' || !localStorage) return null;
        const stored = localStorage.getItem(`${SEEN_KEY_PREFIX}${nodeId}`);
        return stored === null || stored === undefined ? '' : text(stored);
      } catch (error) {
        return null;
      }
    }

    /** Remember `at` as the newest comment read for `nodeId`; false when storage is unavailable. */
    function writeSeenAt(nodeId, at) {
      try {
        if (typeof localStorage === 'undefined' || !localStorage || !nodeId || !at) return false;
        localStorage.setItem(`${SEEN_KEY_PREFIX}${nodeId}`, at);
        return true;
      } catch (error) {
        return false;
      }
    }

    /** The four board statuses, in legend order. */
    const STATUSES = ['done', 'active', 'blocked', 'todo'];

    /** Content kinds, in the order the filter chips list them. */
    const KINDS = ['setup', 'run', 'sweep', 'eval', 'comparison', 'incident', 'decision', 'deliverable'];

    /**
     * #78: the board's view state lives in the URL hash as a whitelist query
     * string — `#track=track4&node=t4-3&kind=eval&q=loss&size=large&collapsed=0`.
     * Only these six keys are read. Ids are limited to the same shape the Host
     * accepts, so a hand-crafted `#track=<script>` is simply not an id; every
     * value is rendered as React text, never as markup. Unknown keys and
     * illegal values are dropped the next time the board writes the hash.
     */
    const VIEW_HASH_KEYS = ['track', 'node', 'kind', 'q', 'size', 'collapsed'];
    const VIEW_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
    const VIEW_QUERY_MAX = 200;

    /** The page's current hash, without the leading '#'. */
    function currentHash() {
      try {
        if (typeof window === 'undefined' || !window || !window.location) return '';
        return text(window.location.hash).replace(/^#/, '');
      } catch (error) {
        return '';
      }
    }

    function decodeHashValue(value) {
      try {
        return decodeURIComponent(value);
      } catch (error) {
        return '';
      }
    }

    /** Parse the hash into the six view fields, dropping anything not legal. */
    function parseViewHash(hash) {
      const out = { track: '', node: '', kind: '', q: '', size: '', collapsed: null };
      const raw = text(hash).replace(/^#/, '');
      if (raw === '') return out;
      raw.split('&').forEach((part) => {
        if (part === '') return;
        const at = part.indexOf('=');
        const key = at < 0 ? part : part.slice(0, at);
        if (VIEW_HASH_KEYS.indexOf(key) < 0) return;
        const value = decodeHashValue(at < 0 ? '' : part.slice(at + 1));
        if (key === 'track' || key === 'node') {
          if (VIEW_ID.test(value)) out[key] = value;
          return;
        }
        if (key === 'kind') {
          if (KINDS.indexOf(value) >= 0) out.kind = value;
          return;
        }
        if (key === 'q') {
          out.q = value.slice(0, VIEW_QUERY_MAX);
          return;
        }
        if (key === 'size') {
          if (DENSITIES.some((entry) => entry.id === value)) out.size = value;
          return;
        }
        if (value === '0' || value === '1') out.collapsed = value === '1';
      });
      return out;
    }

    /** The view a parsed hash asks for; null means the board overview. */
    function viewFromHash(parsed) {
      if (parsed.node !== '') return { kind: 'node', nodeId: parsed.node, trackId: parsed.track };
      if (parsed.track !== '') return { kind: 'track', trackId: parsed.track };
      return null;
    }

    /** Serialize one view plus the header state back into a hash string. */
    function viewHash(view, extra) {
      const parts = [];
      const trackId = view.kind === 'track' || view.kind === 'node' ? text(view.trackId) : '';
      if (trackId !== '') parts.push(`track=${encodeURIComponent(trackId)}`);
      if (view.kind === 'node' && text(view.nodeId) !== '') {
        parts.push(`node=${encodeURIComponent(text(view.nodeId))}`);
      }
      if (text(extra.kind) !== '') parts.push(`kind=${encodeURIComponent(text(extra.kind))}`);
      if (text(extra.q) !== '') parts.push(`q=${encodeURIComponent(text(extra.q))}`);
      parts.push(`size=${encodeURIComponent(text(extra.size) || 'standard')}`);
      parts.push(`collapsed=${extra.collapsed ? '1' : '0'}`);
      return `#${parts.join('&')}`;
    }

    /**
     * Replace the hash without touching the back/forward history: #72 keeps
     * owning Back, and a click must never push a browser history entry (#78).
     * Returns false when the environment has no location/history to write.
     */
    function writeViewHash(nextHash) {
      try {
        if (typeof window === 'undefined' || !window || !window.location) return false;
        if (text(window.location.hash) === nextHash) return false;
        const history = window.history;
        if (!history || typeof history.replaceState !== 'function') return false;
        const url = `${text(window.location.pathname)}${text(window.location.search)}${nextHash}`;
        history.replaceState(history.state === undefined ? null : history.state, '', url);
        return true;
      } catch (error) {
        return false;
      }
    }

    /**
     * Per-kind colours. A card is either a light surface (the sunken page, the
     * white map card) or one of the board tile's solid done / active / blocked
     * fills, and the chip has to read on both, so it has two branches like the
     * tile's own summary text (`soft = solid ? T.onSolid : T.text2`):
     *
     * - light surface: the specified 12–14% tint composited over white, emitted
     *   opaque, with this table's foreground on top;
     * - solid surface: a translucent black scrim with white text, so the chip
     *   stays an overlay on the status fill instead of punching a pale hole in
     *   it (which is what an opaque light tint looks like on a green tile).
     *
     * Run, eval and decision are a shade darker than the raw spec: the raw values
     * measure 4.32 / 4.40 / 3.95:1 on their own chips and the acceptance rule is
     * no new text below 4.5:1. Every ratio in the table is measured by
     * `tests/client/contract.test.js`, which fails if any pair drops below 4.5.
     */
    const KIND_STYLES = {
      setup: { color: '#5b6b7c', background: '#eaecee', borderColor: 'rgba(91, 107, 124, 0.45)' },
      run: { color: '#2d6bb7', background: '#e6eef7', borderColor: 'rgba(47, 111, 191, 0.45)' },
      sweep: { color: '#7a4fb5', background: '#efeaf6', borderColor: 'rgba(122, 79, 181, 0.45)' },
      eval: { color: '#1e766a', background: '#e4efed', borderColor: 'rgba(31, 122, 109, 0.45)' },
      comparison: { color: '#3b5fa8', background: '#e7ecf5', borderColor: 'rgba(59, 95, 168, 0.45)' },
      incident: { color: '#b23b3b', background: '#f6e7e7', borderColor: 'rgba(178, 59, 59, 0.45)' },
      decision: { color: '#8c600f', background: '#f1eade', borderColor: 'rgba(154, 106, 16, 0.45)' },
      deliverable: { color: '#2b7a3d', background: '#e6efe8', borderColor: 'rgba(43, 122, 61, 0.45)' },
    };

    const DICT = {
      en: {
        'meta.title': 'Experiment Board',
        'meta.description':
          'Agent-maintained experiment board: tracks and nodes with status, summary and next step, rendered as a live flow graph on its own page opened from the left sidebar.',
        title: 'Experiment Board',
        guide: 'Tracks and nodes the agent keeps up to date: status, one-line summary and next step.',
        back_to_chat: 'Back to chat',
        panel_label: 'Experiment Board',
        loading: 'Loading…',
        refresh: 'Refresh',
        filter_all: 'Filter: All',
        filter_actionable: 'Actionable only',
        filter_hint: 'Show only active and blocked nodes in full strength',
        search_label: 'Search the board',
        search_placeholder: 'Search id, title, summary, next, detail, kind, group, comments',
        search_hits: '“{query}” → {n} nodes',
        search_hits_one: '“{query}” → 1 node',
        search_track_matches: '{n} matches',
        search_track_match_one: '1 match',
        search_no_result: 'No matches for “{query}”',
        density: 'Text size',
        density_compact: 'Compact',
        density_standard: 'Standard',
        density_large: 'Large',
        density_hint: 'Compact fits more of the board on screen; Large is easiest to read',
        collapse_track: 'Collapse this track',
        collapse_group: 'Collapse group',
        expand_group: 'Expand group',
        collapse_project: 'Collapse {group}',
        expand_project: 'Expand {group}',
        ungrouped: 'Ungrouped',
        expand_track: 'Expand this track',
        collapsed_groups: '{n} nodes hidden',
        collapse_all: 'Collapse all',
        expand_all: 'Expand all',
        updated_ago: 'Updated {age}',
        stale: 'stale',
        stale_hint: 'The board has not been written for over 10 minutes',
        just_now: 'just now',
        seconds_ago: '{n}s ago',
        minutes_ago: '{n}m ago',
        hours_ago: '{n}h ago',
        days_ago: '{n}d ago',
        status_done: 'Done',
        status_active: 'Active',
        status_blocked: 'Blocked',
        status_todo: 'Todo',
        status_deleted: 'Deleted',
        kind_setup: 'Setup',
        kind_run: 'Run',
        kind_sweep: 'Sweep',
        kind_eval: 'Eval',
        kind_comparison: 'Compare',
        kind_incident: 'Incident',
        kind_decision: 'Decision',
        kind_deliverable: 'Deliverable',
        kind_filter_all: 'All',
        kind_filter_label: 'Filter by card kind',
        goal: 'Goal',
        board_title_default: 'Research Tracks',
        node_one: '{n} node',
        node_count: '{n} nodes',
        sub_steps_one: '+1 sub-step',
        sub_steps_count: '+{n} sub-steps',
        layer_substep_one: '1 sub-step',
        layer_substep_count: '{n} sub-steps',
        parent_of: 'Parent: {title}',
        parent_missing: 'Parent: {id} (no longer on the board)',
        expand_sub_steps: 'Expand sub-steps — {title}',
        collapse_sub_steps: 'Collapse sub-steps — {title}',
        empty_title: 'No tracks on the board yet',
        empty_body:
          'The agent adds tracks and nodes while it works; this panel only renders what the board file contains.',
        empty_track: 'No nodes in this track yet',
        empty_hint_label: 'Tool calls:',
        empty_hint_1: 'board_add_track { name: "Track 1", goal: "…" }',
        empty_hint_2: 'board_add_node { track: "track1", title: "Data Prep", status: "active" }',
        error_unreachable: 'Could not reach the board service — {message}',
        error_board: 'The board file could not be read — {message}',
        error_generic: 'The board request failed.',
        error_timeout: 'The board request timed out',
        no_summary: 'No summary yet.',
        no_next: 'No next step recorded.',
        untitled_track: '(untitled track)',
        untitled_node: '(untitled node)',
        crumb_board: 'Board',
        back: 'Back',
        back_previous: 'Back to the previous page',
        open_track: 'Open track page — {name}',
        open_node: 'Open node page — {title}',
        focus_hint: 'Latest done → current work',
        show_all_nodes: 'Show all {n} nodes',
        focus_only: 'Only latest done → current',
        expand_node: 'Expand card — {title}',
        collapse_node: 'Collapse card — {title}',
        collapse_node_short: 'collapse',
        open_detail: 'Open node page',
        detail_heading: 'Detail',
        detail_empty: 'No detail recorded yet — the agent fills this with board_update { detail }.',
        detail_chars: '{n} / 4000 characters',
        track_one: '1 track',
        track_count: '{n} tracks',
        history_heading: 'History',
        history_trimmed: 'Board log: {kept} of {total} events kept · oldest {dropped} trimmed',
        history_empty_track: 'No history recorded in this track yet.',
        history_empty_node: 'No history recorded for this node yet.',
        history_dwell: 'dwell {age}',
        created_ago: 'created {age}',
        next_blocker: 'Next / blocker',
        depends_on_heading: 'Depends on',
        blocks_heading: 'Blocks',
        relations_heading: 'Relations',
        depends_none: 'Nothing — this node starts from scratch.',
        blocks_none: 'Nothing yet.',
        node_meta: '{id} · {updated}',
        images: 'Images',
        image_one: '{n} image',
        image_count: '{n} images',
        insert_image: 'Insert image',
        image_uploading: 'Uploading…',
        image_upload_failed: 'Could not upload the image: {message}',
        image_too_large: '"{name}" is larger than 4 MiB.',
        image_bad_type: 'Only PNG, JPEG, GIF and WebP images are allowed.',
        image_limit: 'This node already has 8 images — remove one before adding another.',
        image_default_label: 'image',
        image_added_one: 'Added {n} image ({total} / {max}).',
        image_added: 'Added {n} images ({total} / {max}).',
        image_missing: 'Image {id} does not exist on this node',
        orphan_one: '1 image not embedded',
        orphan_count: '{n} images not embedded',
        remove_image: 'Remove image — {label}',
        open_image: 'Open the original image',
        zoom_image: 'Enlarge image',
        close_image: 'Close',
        image_generic: 'Image',
        image_added_ago: 'added {age}',
        comments: 'Comments',
        new_comments: '{n} new comments',
        no_comments: 'No comments yet — write one below to leave a note for the agent.',
        comment_placeholder: 'Write a comment; type @agent to ask the agent to look.',
        post_comment: 'Comment',
        mention_agent: '@agent',
        edit_detail: 'Edit',
        edit_fields: 'Edit fields',
        edit_fields_in: 'Edit fields — {title}',
        edit_title: 'Title',
        edit_summary: 'Summary',
        edit_next: 'Next step',
        edit_status: 'Status',
        edit_kind: 'Kind',
        edit_kind_none: 'None',
        edit_title_required: 'A card needs a title.',
        edit_summary_count: '{n} / 280 characters',
        edit_summary_over: '{n} / 280 — shorten the summary before saving.',
        edit_failed: 'Could not save the card: {message}',
        edit_hint: 'The server validates every field; id, dependencies, comments and images belong to their own controls.',
        delete_card: 'Delete card',
        delete_track: 'Delete this track',
        delete_dialog_card: 'Delete card “{title}”?',
        delete_dialog_track: 'Delete track “{name}”?',
        delete_impact: 'This also deletes {cards} and {events}.',
        delete_cards_sub_one: '1 sub-card',
        delete_cards_sub_count: '{n} sub-cards',
        delete_cards_one: '1 card',
        delete_cards_count: '{n} cards',
        delete_events_one: '1 history entry',
        delete_events_count: '{n} history entries',
        delete_no_undo: 'There is no undo.',
        delete_confirm: 'Delete',
        delete_failed: 'Could not delete: {message}',
        delete_comment: 'Delete',
        delete_comment_label: 'Delete this comment',
        delete_comment_dialog: 'Delete this comment?',
        delete_comment_body: 'The agent will not see this comment again after it is deleted.',
        delete_comment_unread: 'This @agent mention has not been read yet.',
        delete_comment_failed: 'Could not delete the comment: {message}',
        deleted_notice: 'Deleted {id}',
        save: 'Save',
        cancel: 'Cancel',
        comment_failed: 'Could not post the comment: {message}',
        detail_failed: 'Could not save the detail: {message}',
        detail_hint: 'Up to 4000 characters; multiple lines are fine.',
        task_todo: 'Not done',
        task_done: 'Done',
        comment_author_you: 'you',
        add_card: 'Add a card',
        add_card_in: 'Add a card — {name}',
        add_card_track: 'Track',
        add_card_title: 'Card title',
        add_card_summary: 'One-line summary (optional)',
        create: 'Create',
        creating: 'Creating…',
        create_failed: 'Could not create the card:',
        card_created: 'Created {id} “{title}” · position: last in this track',
        notify_target: 'Notify: {title}',
        notify_unset: 'Notify: not set',
        notify_off: 'Do not notify (record comments only)',
        notify_failed: 'Push failed',
        notify_pick: 'Pick the session an @agent comment wakes',
        notify_missing: '(not in the session list)',
        notify_saving: 'Saving…',
        notify_save_failed: 'Could not save the notify target: {message}',
      },
      zh: {
        'meta.title': '實驗看板',
        'meta.description':
          '由 Agent 維護的實驗看板：以 track 與節點記錄狀態、摘要與下一步，並從左側欄開啟成完整頁面呈現即時流程圖。',
        title: '實驗看板',
        guide: 'Agent 持續更新的 track 與節點：狀態、一句話摘要與下一步。',
        back_to_chat: '回到對話',
        panel_label: '實驗看板',
        loading: '載入中…',
        refresh: '重新整理',
        filter_all: '篩選：全部',
        filter_actionable: '只看待處理',
        filter_hint: '僅以正常亮度顯示 active 與 blocked 節點',
        search_label: '搜尋看板',
        search_placeholder: '搜尋 id、標題、摘要、下一步、detail、kind、group、留言',
        search_hits: '「{query}」→ {n} 個節點',
        search_hits_one: '「{query}」→ 1 個節點',
        search_track_matches: '{n} 個匹配',
        search_track_match_one: '1 個匹配',
        search_no_result: '找不到「{query}」',
        density: '字級',
        density_compact: '緊湊',
        density_standard: '標準',
        density_large: '大',
        density_hint: '緊湊可以在一螢幕塞下更多看板；大字最好讀',
        collapse_track: '收合這條 track',
        collapse_group: '收合分組',
        expand_group: '展開分組',
        collapse_project: '收合 {group}',
        expand_project: '展開 {group}',
        ungrouped: '未分組',
        expand_track: '展開這條 track',
        collapsed_groups: '收合中，共 {n} 個節點',
        collapse_all: '全部收合',
        expand_all: '全部展開',
        updated_ago: '更新於 {age}',
        stale: '已過期',
        stale_hint: '看板超過 10 分鐘沒有寫入',
        just_now: '剛剛',
        seconds_ago: '{n} 秒前',
        minutes_ago: '{n} 分鐘前',
        hours_ago: '{n} 小時前',
        days_ago: '{n} 天前',
        status_done: '完成',
        status_active: '進行中',
        status_blocked: '受阻',
        status_todo: '待辦',
        status_deleted: '已刪除',
        kind_setup: '設定',
        kind_run: '單次 run',
        kind_sweep: '掃描',
        kind_eval: '評測',
        kind_comparison: '比較',
        kind_incident: '事故',
        kind_decision: '決策',
        kind_deliverable: '交付',
        kind_filter_all: '全部',
        kind_filter_label: '依卡片類型篩選',
        goal: '目標',
        board_title_default: '研究進度',
        node_one: '{n} 個節點',
        node_count: '{n} 個節點',
        sub_steps_one: '+1 子步驟',
        sub_steps_count: '+{n} 子步驟',
        layer_substep_one: '1 個子步驟',
        layer_substep_count: '{n} 個子步驟',
        parent_of: '承接自:{title}',
        parent_missing: '承接自:{id}(已不在看板)',
        expand_sub_steps: '展開子步驟 — {title}',
        collapse_sub_steps: '收合子步驟 — {title}',
        empty_title: '看板目前沒有任何 track',
        empty_body: 'Agent 會在推進工作時新增 track 與節點；這個面板只渲染看板檔案裡的內容。',
        empty_track: '這個 track 尚無節點',
        empty_hint_label: '工具呼叫：',
        empty_hint_1: 'board_add_track { name: "Track 1", goal: "…" }',
        empty_hint_2: 'board_add_node { track: "track1", title: "Data Prep", status: "active" }',
        error_unreachable: '無法連線到看板服務 — {message}',
        error_board: '看板檔案讀取失敗 — {message}',
        error_generic: '看板請求失敗。',
        error_timeout: '看板請求逾時',
        no_summary: '尚無摘要。',
        no_next: '尚未記錄下一步。',
        untitled_track: '（未命名 track）',
        untitled_node: '（未命名節點）',
        crumb_board: '看板',
        back: '返回',
        // WCAG 2.5.3: the accessible name must contain the visible label
        back_previous: '返回上一頁',
        open_track: '開啟 track 頁面 — {name}',
        open_node: '開啟節點頁面 — {title}',
        focus_hint: '最近完成 → 目前進行',
        show_all_nodes: '顯示全部 {n} 個節點',
        focus_only: '只看最近完成 → 目前進行',
        expand_node: '展開卡片 — {title}',
        collapse_node: '收合卡片 — {title}',
        collapse_node_short: '收合',
        open_detail: '開啟節點頁',
        detail_heading: '詳細內容',
        detail_empty: '這個節點還沒有詳細內容 — agent 會用 board_update { detail } 補上。',
        detail_chars: '{n} / 4000 字元',
        track_one: '1 條線',
        track_count: '{n} 條線',
        history_heading: '歷史',
        history_trimmed: '看板事件紀錄：保留 {kept} / {total} 筆 · 最舊 {dropped} 筆已裁掉',
        history_empty_track: '這條 track 尚無歷史紀錄。',
        history_empty_node: '這個節點尚無歷史紀錄。',
        history_dwell: '停留 {age}',
        created_ago: '建立於 {age}',
        next_blocker: '下一步 / 阻礙',
        depends_on_heading: '依賴',
        blocks_heading: '被依賴',
        relations_heading: '關聯',
        depends_none: '沒有依賴 — 從頭開始。',
        blocks_none: '目前沒有。',
        node_meta: '{id} · {updated}',
        images: '圖片',
        image_one: '{n} 張圖',
        image_count: '{n} 張圖',
        insert_image: '插入圖片',
        image_uploading: '上傳中…',
        image_upload_failed: '圖片上傳失敗：{message}',
        image_too_large: '「{name}」超過 4 MiB 上限。',
        image_bad_type: '只支援 PNG、JPEG、GIF、WebP 圖片。',
        image_limit: '這個節點已經有 8 張圖片 — 請先移除一張。',
        image_default_label: '圖片',
        image_added_one: '已加入 {n} 張（共 {total}／{max}）',
        image_added: '已加入 {n} 張（共 {total}／{max}）',
        image_missing: '圖片 {id} 不存在於這個節點',
        orphan_one: '未嵌入的圖：{n} 張',
        orphan_count: '未嵌入的圖：{n} 張',
        remove_image: '移除圖片 — {label}',
        open_image: '開啟原始圖片',
        zoom_image: '放大圖片',
        close_image: '關閉',
        image_generic: '圖片',
        image_added_ago: '加入於 {age}',
        comments: '留言',
        new_comments: '{n} 則新留言',
        no_comments: '還沒有留言 — 在下面寫一則，留話給 Agent。',
        comment_placeholder: '寫留言；輸入 @agent 讓 Agent 來看。',
        post_comment: '留言',
        mention_agent: '@agent',
        edit_detail: '編輯',
        edit_fields: '編輯欄位',
        edit_fields_in: '編輯欄位 — {title}',
        edit_title: '標題',
        edit_summary: '摘要',
        edit_next: '下一步',
        edit_status: '狀態',
        edit_kind: '類型',
        edit_kind_none: '無',
        edit_title_required: '卡片不能沒有標題。',
        edit_summary_count: '{n} / 280 字元',
        edit_summary_over: '{n} / 280 — 請縮短摘要再儲存。',
        edit_failed: '卡片儲存失敗：{message}',
        edit_hint: '伺服器會再驗證每個欄位；id、相依、留言與圖片各自有對應的操作。',
        delete_card: '刪除卡片',
        delete_track: '刪除這條 track',
        delete_dialog_card: '刪除卡片「{title}」？',
        delete_dialog_track: '刪除 track「{name}」？',
        delete_impact: '這會一起刪除 {cards}、{events}。',
        delete_cards_sub_one: '1 張子卡片',
        delete_cards_sub_count: '{n} 張子卡片',
        delete_cards_one: '1 張卡片',
        delete_cards_count: '{n} 張卡片',
        delete_events_one: '1 筆歷史',
        delete_events_count: '{n} 筆歷史',
        delete_no_undo: '刪除後無法復原。',
        delete_confirm: '刪除',
        delete_failed: '刪除失敗：{message}',
        delete_comment: '刪除',
        delete_comment_label: '刪除這則留言',
        delete_comment_dialog: '刪除這則留言？',
        delete_comment_body: '刪除後 agent 不會再看到這則留言。',
        delete_comment_unread: '這則 @agent 提醒還沒被讀取',
        delete_comment_failed: '留言刪除失敗：{message}',
        deleted_notice: '已刪除 {id}',
        save: '儲存',
        cancel: '取消',
        comment_failed: '留言送出失敗：{message}',
        detail_failed: '詳細內容儲存失敗：{message}',
        detail_hint: '最多 4000 字，可多行。',
        task_todo: '未完成',
        task_done: '已完成',
        comment_author_you: '你',
        add_card: '新增卡片',
        add_card_in: '新增卡片 — 「{name}」',
        add_card_track: 'Track',
        add_card_title: '卡片標題',
        add_card_summary: '一句話摘要（可空）',
        create: '建立',
        creating: '建立中…',
        create_failed: '新增卡片失敗：',
        card_created: '已建立 {id}「{title}」· 位置：本 track 最後',
        notify_target: '通知對象：{title}',
        notify_unset: '通知對象：未設定',
        notify_off: '不通知（只記錄留言）',
        notify_failed: '推播失敗',
        notify_pick: '選擇 @agent 留言要喚醒的 session',
        notify_missing: '（已不在清單）',
        notify_saving: '儲存中…',
        notify_save_failed: '儲存通知對象失敗：{message}',
      },
    };

    /** Theme tokens: the panel inherits the active Harness theme. */
    const T = {
      bg: 'var(--dsw-alias-bg-layer-2, #ffffff)',
      sunken: 'var(--dsw-alias-bg-layer-3, rgba(127, 127, 127, 0.14))',
      border: 'var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.12))',
      text: 'var(--dsw-alias-label-primary, #1f2328)',
      text2: 'var(--dsw-alias-label-secondary, #57606a)',
      text3: 'var(--dsw-alias-label-tertiary, #6e7781)',
      green: 'var(--dsw-static-green-500, #22c55e)',
      blue: 'var(--dsw-static-blue-500, #3b82f6)',
      red: 'var(--dsw-static-red-500, #ef4444)',
      /** Destructive fill: white text on it measures 4.83:1 (#86). */
      danger: 'var(--dsw-static-red-600, #dc2626)',
      onSolid: 'var(--dsw-static-neutral-bluish-00, #ffffff)',
    };

    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    const NUM = { fontVariantNumeric: 'tabular-nums' };

    /** Generated, unique class prefix so the injected sheet cannot collide. */
    const PREFIX = `exb-${Math.random().toString(36).slice(2, 8)}`;

    const MAX_IMAGES = 8;
    const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
    const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
    const ASSET_ID = /^[0-9a-f]{16}$/u;

    /** One small stylesheet for the states inline styles cannot express. */
    const CSS = [
      `.${PREFIX}-clip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }`,
      `.${PREFIX}-wrap { overflow-wrap: anywhere; }`,
      `.${PREFIX}-link:hover { text-decoration: underline; }`,
      // #82: a comment's own delete action stays out of the reading line until
      // the row is hovered or something inside it has focus; a touch screen
      // (no hover) keeps it visible so the action is reachable.
      `.${PREFIX}-comment-del { opacity: 0; transition: opacity 120ms ease; }`,
      `.${PREFIX}-comment:hover .${PREFIX}-comment-del, .${PREFIX}-comment:focus-within .${PREFIX}-comment-del { opacity: 1; }`,
      `@media (hover: none) { .${PREFIX}-comment-del { opacity: 1; } }`,
      `.${PREFIX}-kind { display: inline-flex; align-items: center; margin-left: 6px; padding: 0 4px; border-radius: 4px; font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; line-height: 15px; white-space: nowrap; flex-shrink: 0; vertical-align: middle; }`,
      `.${PREFIX}-error { background: var(--dsw-alias-bg-layer-3, rgba(127, 127, 127, 0.14)); }`,
      `@supports (background: color-mix(in srgb, currentColor 10%, transparent)) { .${PREFIX}-error { background: color-mix(in srgb, var(--dsw-static-red-500, rgba(239, 68, 68, 1)) 12%, transparent); } }`,
      `.${PREFIX}-root { scrollbar-width: thin; scrollbar-color: var(--dsw-alias-bg-layer-3, rgba(127, 127, 127, 0.3)) transparent; }`,
      `.${PREFIX}-root::-webkit-scrollbar { width: 8px; }`,
      `.${PREFIX}-root::-webkit-scrollbar-thumb { background: var(--dsw-alias-bg-layer-3, rgba(127, 127, 127, 0.3)); border-radius: 4px; }`,
    ].join('\n');

    /** Append the stylesheet exactly once; returns a disposer for plugin unload. */
    function injectStyles() {
      if (typeof document === 'undefined' || !document.head) return undefined;
      const id = `${PREFIX}-style`;
      if (!document.getElementById(id)) {
        const el = document.createElement('style');
        el.id = id;
        el.textContent = CSS;
        document.head.appendChild(el);
      }
      return () => {
        const el = document.getElementById(id);
        if (el && el.parentNode) el.parentNode.removeChild(el);
      };
    }

    function tpl(textValue, values) {
      let out = textValue;
      Object.keys(values).forEach((key) => {
        out = out.split(`{${key}}`).join(String(values[key]));
      });
      return out;
    }

    function text(value) {
      return typeof value === 'string' ? value : '';
    }

    function list(value) {
      return Array.isArray(value) ? value : [];
    }

    function record(value) {
      return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    }

    /** Finite numbers only; every count in the payload may be missing. */
    function num(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    }

    function numOr(value, fallback) {
      return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    }

    function normalizeStatus(value) {
      const status = text(value);
      return STATUSES.indexOf(status) >= 0 ? status : 'todo';
    }

    /**
     * Status colours for the legend dots (the only caller: node cards draw a
     * colour bar plus the status word, and kind/status chips have their own
     * tint branches). Kept as the one place the four status colours live.
     */
    function statusStyle(status) {
      if (status === 'done') return { background: T.green, borderColor: T.green, color: T.onSolid };
      if (status === 'active') return { background: T.blue, borderColor: T.blue, color: T.onSolid };
      if (status === 'blocked') return { background: T.red, borderColor: T.red, color: T.onSolid };
      return { background: T.sunken, borderColor: T.border, color: T.text2 };
    }

    function statusColor(status) {
      if (status === 'done') return T.green;
      if (status === 'active') return T.blue;
      if (status === 'blocked') return T.red;
      return T.text3;
    }

    function statusWord(t, status) {
      return t(`status_${status}`);
    }

    /** A node's content kind, or '' when the field is missing or unknown. */
    function kindOf(node) {
      const kind = text(node && node.kind);
      return KINDS.indexOf(kind) >= 0 ? kind : '';
    }

    /** Localized label for a legal kind; '' for a missing or unknown one. */
    function kindLabel(t, kind) {
      return KINDS.indexOf(kind) >= 0 ? t(`kind_${kind}`) : '';
    }

    /**
     * The small kind badge. A node without a legal kind renders nothing at all
     * (no empty span), and the badge stays a text label so it can be queried.
     */
    function kindTag(t, node) {
      const kind = kindOf(node);
      if (!kind) return null;
      const palette = KIND_STYLES[kind];
      const label = kindLabel(t, kind);
      return h(
        'span',
        {
          className: `${PREFIX}-kind`,
          'data-kind': kind,
          'data-node-field': 'kind',
          title: label,
          style: {
            color: palette.color,
            background: palette.background,
            border: `1px solid ${palette.borderColor}`,
          },
        },
        label,
      );
    }

    /**
     * History labels include `deleted`, which is an event target rather than a
     * node state: `normalizeStatus` would coerce it to Todo, so map it here and
     * leave every real transition on the ordinary status keys.
     */
    function statusLabel(t, value) {
      const status = text(value);
      return status === 'deleted' ? t('status_deleted') : statusWord(t, normalizeStatus(status));
    }

    /**
     * One "Depends on / Blocks" row inside the read panel: the arrow is easy to
     * miss in a wide graph, so the panel states the relation in words too.
     */
    function chipRow(labelKey, links) {
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
        h('span', { style: metaLabelStyle() }, translateTop(labelKey)),
        links.map((link, index) =>
          h(
            'span',
            {
              key: `${link.id}-${index}`,
              title: link.title,
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                maxWidth: 220,
                padding: '2px 7px',
                borderRadius: 999,
                border: `1px solid ${T.border}`,
                background: T.bg,
                fontSize: fs('meta'),
                color: T.text,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            },
            h('span', { style: dotStyle(statusColor(link.status)), 'aria-hidden': 'true' }),
            h('span', { style: { fontFamily: MONO, color: T.text3 } }, link.id),
            link.title ? h('span', { style: { color: T.text2 } }, link.title) : null,
          ),
        ),
      );
    }

    function dotStyle(color) {
      return { width: 8, height: 8, borderRadius: 4, background: color, flexShrink: 0, display: 'inline-block' };
    }

    /** Whole-unit relative time for a non-negative millisecond gap; '' when unknown. */
    function ageText(ms, t) {
      if (!Number.isFinite(ms) || ms < 0) return '';
      const seconds = Math.round(ms / 1000);
      if (seconds < 5) return t('just_now');
      if (seconds < 60) return tpl(t('seconds_ago'), { n: seconds });
      const minutes = Math.round(seconds / 60);
      if (minutes < 60) return tpl(t('minutes_ago'), { n: minutes });
      const hours = Math.round(minutes / 60);
      if (hours < 24) return tpl(t('hours_ago'), { n: hours });
      return tpl(t('days_ago'), { n: Math.round(hours / 24) });
    }

    /** Age in milliseconds of an ISO timestamp, or null when it cannot be parsed. */
    function ageOf(iso, now) {
      const ms = Date.parse(text(iso));
      return Number.isFinite(ms) ? Math.max(0, now - ms) : null;
    }

    /** POST JSON to a board write route; a server error message wins over "HTTP n". */
    async function postJson(path, payload) {
      const response = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      let body = null;
      try {
        body = await response.json();
      } catch (error) {
        body = null;
      }
      const failure = record(body) && record(body.error) ? text(body.error.message) : '';
      if (!response.ok || (record(body) && body.ok === false)) {
        throw new Error(failure || `HTTP ${response.status}`);
      }
      return body;
    }

    /**
     * Split a comment body into plain-text and @mention runs for rendering. A
     * mention starts at the beginning or after a character outside [\w.@], so
     * an email address or a doubled @ is never highlighted. Each run becomes
     * its own React element; comment bodies never go through innerHTML.
     */
    function mentionParts(body) {
      const value = text(body);
      const parts = [];
      const mention = /@[A-Za-z][A-Za-z0-9_-]{0,31}/g;
      let last = 0;
      let match;
      while ((match = mention.exec(value)) !== null) {
        const at = match.index;
        const before = at > 0 ? value[at - 1] : '';
        if (before !== '' && /[\w.@]/.test(before)) continue;
        if (at > last) parts.push({ text: value.slice(last, at) });
        parts.push({ text: match[0], mention: true });
        last = at + match[0].length;
      }
      if (last < value.length) parts.push({ text: value.slice(last) });
      return parts;
    }

    /**
     * Split a node's detail into plain-text and inline-image runs. The only
     * image syntax accepted is `![alt](asset:<16 lowercase hex>)`; everything
     * else — external URLs, javascript:, raw HTML — stays ordinary text, so the
     * page never becomes an outbound loader or an HTML sink.
     */
    function detailSegments(body) {
      const value = text(body);
      const parts = [];
      const image = /!\[([^\]]*)\]\(asset:([0-9a-f]{16})\)/g;
      let last = 0;
      let match;
      while ((match = image.exec(value)) !== null) {
        if (match.index > last) parts.push({ type: 'text', text: value.slice(last, match.index) });
        parts.push({ type: 'image', alt: match[1], id: match[2] });
        last = match.index + match[0].length;
      }
      if (last < value.length) parts.push({ type: 'text', text: value.slice(last) });
      return parts;
    }

    /** Base64 of an ArrayBuffer without spreading megabytes into one call. */
    function base64Of(buffer) {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
      }
      return btoa(binary);
    }

    /** One browser File as a data URL the image route accepts. */
    async function dataUrlOf(file) {
      if (!file || typeof file.arrayBuffer !== 'function') throw new Error('the image could not be read');
      const buffer = await file.arrayBuffer();
      return `data:${text(file.type).toLowerCase()};base64,${base64Of(buffer)}`;
    }

    /**
     * Caption default: the file name without its extension, capped at 60 chars.
     * A bracket would change the Markdown alt, so `[` and `]` are folded to their
     * visually equivalent fullwidth forms before the label becomes inline syntax.
     */
    function imageLabelOf(file, fallback) {
      const base = text(file && file.name)
        .replace(/\.[^./\\]*$/u, '')
        .replace(/\s+/gu, ' ')
        .replace(/\[/gu, '［')
        .replace(/\]/gu, '］')
        .trim();
      return (base === '' ? fallback : base).slice(0, 60);
    }

    /** Open one stored asset in a new tab; a test stub has no `window.open`. */
    function openAsset(id) {
      if (typeof window !== 'undefined' && window && typeof window.open === 'function') {
        window.open(`/exp-board/asset?id=${id}`, '_blank', 'noopener');
      }
    }

    function boardOf(payload) {
      return record(payload && payload.board) || {};
    }

    function tracksOf(board) {
      return list(board && board.tracks).filter(record);
    }

    function nodesOf(track) {
      return list(track && track.nodes).filter(record);
    }

    function countsOf(payload, board) {
      const out = { done: 0, active: 0, blocked: 0, todo: 0 };
      let seen = 0;
      tracksOf(board).forEach((track) => {
        nodesOf(track).forEach((node) => {
          out[normalizeStatus(node.status)] += 1;
          seen += 1;
        });
      });
      if (seen === 0) {
        // An empty board still carries Host-side totals worth showing verbatim.
        const given = record(payload && payload.counts) || {};
        STATUSES.forEach((status) => {
          out[status] = numOr(given[status], 0);
        });
      }
      return out;
    }

    /**
     * Incoming edges per node, in render order.
     * Explicit `depends_on` decides; without it each node depends on the one
     * before it. Dangling and cross-track ids are dropped so no arrow is drawn
     * to a pill that is not on screen, and a node never depends on itself.
     */
    function edgesOf(nodes) {
      const byId = Object.create(null);
      nodes.forEach((node) => {
        const id = text(node.id);
        if (id) byId[id] = node;
      });
      return nodes.map((node, index) => {
        const explicit = Array.isArray(node.depends_on)
          ? node.depends_on.filter((id) => typeof id === 'string' && id !== node.id && byId[id])
          : null;
        if (explicit !== null) return explicit;
        const previous = index > 0 ? text(nodes[index - 1].id) : '';
        return previous && previous !== text(node.id) ? [previous] : [];
      });
    }

    /**
     * Layered DAG for one track. `level(node)` is the longest path from any
     * root, so a diamond or a fan-out keeps its shape instead of collapsing
     * into a row. Pure: ragged data (missing ids, duplicate ids, cycles,
     * dangling or cross-track depends_on) degrades to something renderable.
     */
    function graphOf(nodes, edges) {
      const ids = nodes.map((node) => text(node.id));
      const indexById = Object.create(null);
      ids.forEach((id, index) => {
        if (id && !(id in indexById)) indexById[id] = index;
      });

      const incoming = nodes.map(() => []);
      const pairs = [];
      const seen = Object.create(null);
      edges.forEach((list_, target) => {
        list(list_).forEach((id) => {
          const source = indexById[text(id)];
          if (source === undefined || source === target) return;
          const key = `${source}>${target}`;
          if (seen[key]) return;
          seen[key] = true;
          incoming[target].push(source);
          pairs.push([source, target]);
        });
      });

      // Longest-path relaxation. Capped growth makes a cycle settle instead of
      // looping, and the pass count bounds the work on a malformed board.
      const levels = nodes.map(() => 0);
      const rounds = Math.min(nodes.length, 64) + 1;
      for (let round = 0; round < rounds; round += 1) {
        let changed = false;
        incoming.forEach((sources, target) => {
          sources.forEach((source) => {
            const candidate = levels[source] + 1;
            if (candidate > levels[target] && candidate < nodes.length) {
              levels[target] = candidate;
              changed = true;
            }
          });
        });
        if (!changed) break;
      }

      const columns = [];
      levels.forEach((level, index) => {
        const column = columns.find((entry) => entry.level === level);
        if (column) column.items.push(index);
        else columns.push({ level, items: [index] });
      });
      columns.sort((left, right) => left.level - right.level);
      return { levels, columns, pairs };
    }

    /**
     * One type scale for the whole board: four sizes, nothing in between.
     * `scaleNow` is the text-size preset in force; BoardPanel sets it before it
     * builds its element tree, so every nested component reads the same scale.
     */
    const TYPE = { meta: 11.5, body: 13, title: 15, heading: 18 };
    let scaleNow = 1;
    function fs(level) {
      const size = TYPE[level] ? TYPE[level] : TYPE.body;
      return Math.round(size * scaleNow * 10) / 10;
    }

    /** Two decimal-free pixels are plenty for an edge path. */
    function px(value) {
      return Math.round(value * 10) / 10;
    }

    /**
     * Cubic from a source tile's right edge to a target's left. Returns null for
     * a degenerate pair (a backward or same-column edge from malformed data):
     * a curve with negative coordinates would be worse than no curve.
     */
    function edgeGeometry(sourceRect, targetRect, origin) {
      const x1 = sourceRect.right - origin.left + 2;
      const y1 = sourceRect.top - origin.top + sourceRect.height / 2;
      const x2 = targetRect.left - origin.left - 7;
      const y2 = targetRect.top - origin.top + targetRect.height / 2;
      if (x2 - x1 < 8) return null;
      const bend = Math.max(18, (x2 - x1) / 2);
      return {
        d: `M ${px(x1)} ${px(y1)} C ${px(x1 + bend)} ${px(y1)}, ${px(x2 - bend)} ${px(y2)}, ${px(x2)} ${px(y2)}`,
        arrow: `M ${px(x2 + 1)} ${px(y2)} L ${px(x2 - 8)} ${px(y2 - 5.5)} L ${px(x2 - 5.5)} ${px(y2)} L ${px(x2 - 8)} ${px(y2 + 5.5)} Z`,
      };
    }

    function edgeGeometryVertical(sourceRect, targetRect, origin) {
      const x1 = sourceRect.left - origin.left + sourceRect.width / 2;
      const y1 = sourceRect.bottom - origin.top + 3;
      const x2 = targetRect.left - origin.left + targetRect.width / 2;
      const y2 = targetRect.top - origin.top - 8;
      if (y2 - y1 < 6) return null;
      const bend = Math.max(10, (y2 - y1) / 2);
      return {
        d: `M ${px(x1)} ${px(y1)} C ${px(x1)} ${px(y1 + bend)}, ${px(x2)} ${px(y2 - bend)}, ${px(x2)} ${px(y2)}`,
        arrow: `M ${px(x2)} ${px(y2 + 2)} L ${px(x2 - 5.5)} ${px(y2 - 8)} L ${px(x2 + 5.5)} ${px(y2 - 8)} Z`,
      };
    }

    /**
     * Route lanes for stacked cards. Edges that leave the same row share one
     * horizontal bus, and every distinct source gets its own bus height inside
     * the gap between the two rows, so a fan-out never collapses into a single
     * thick line. An edge that skips a row keeps the plain curve: a bus would
     * run straight across the cards of the row in between.
     */
    function busLanes(entries) {
      const lanes = new Array(entries.length).fill(null);
      const rows = new Map();
      entries.forEach((entry, index) => {
        const key = Math.round(entry.a.bottom);
        if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push(index);
      });
      rows.forEach((indices) => {
        const sources = [];
        indices.forEach((index) => {
          const left = entries[index].a.left;
          if (sources.every((known) => Math.abs(known - left) > 1)) sources.push(left);
        });
        sources.sort((left, right) => left - right);
        const top = Math.max(...indices.map((index) => entries[index].a.bottom));
        const bottom = Math.min(
          ...indices.map((index) => Math.min(entries[index].b.top, entries[index].a.bottom + EDGE_ROW_GAP)),
        );
        if (!(bottom - top > 8)) return;
        indices.forEach((index) => {
          const entry = entries[index];
          if (entry.b.top - entry.a.bottom > EDGE_ROW_GAP + 8) return;
          lanes[index] = {
            top,
            bottom,
            lane: Math.max(0, sources.findIndex((left) => Math.abs(left - entry.a.left) <= 1)),
            laneCount: sources.length,
          };
        });
      });
      return lanes;
    }

    /**
     * A sub-step card lives *inside* its parent's card, so the parent's bottom
     * edge is below the child: the stacked route above cannot be used. The
     * relation is drawn instead in the parent's left gutter — a 2px line leaves
     * the parent's own content (its foot row), runs down beside the parent's
     * padding past any earlier sibling, and ends in a filled head over the child
     * card's top edge. Two children therefore never cross each other's card.
     */
    function edgeGeometryNested(sourceRect, targetRect, origin) {
      const x = targetRect.left - origin.left - 6;
      const y1 = sourceRect.bottom - origin.top + 3;
      const tipY = targetRect.top - origin.top - 3;
      const endY = tipY - 9;
      if (!(endY - y1 >= 3)) return null;
      return {
        d: `M ${px(x)} ${px(y1)} L ${px(x)} ${px(endY)}`,
        arrow: `M ${px(x)} ${px(tipY)} L ${px(x - 5.5)} ${px(tipY - 9)} L ${px(x + 5.5)} ${px(tipY - 9)} Z`,
      };
    }

    /**
     * A dependency whose target sits above its source (a later card another card
     * depends on) cannot go down. It leaves the source's left edge, runs up the
     * free margin left of the cards and enters the target's left edge, so the
     * arrow still says which card the dependency starts from.
     */
    function edgeGeometryBack(sourceRect, targetRect, origin) {
      const y1 = sourceRect.top - origin.top + sourceRect.height / 2;
      const y2 = targetRect.top - origin.top + targetRect.height / 2;
      if (!(y1 - y2 > 18)) return null;
      const x1 = sourceRect.left - origin.left;
      const x2 = targetRect.left - origin.left;
      const gutter = Math.min(x1, x2) - 7;
      if (gutter < -14) return null;
      return {
        d: [
          `M ${px(x1)} ${px(y1)}`,
          `L ${px(gutter)} ${px(y1)}`,
          `L ${px(gutter)} ${px(y2)}`,
          `L ${px(x2 - 9)} ${px(y2)}`,
        ].join(' '),
        arrow: `M ${px(x2)} ${px(y2)} L ${px(x2 - 9)} ${px(y2 - 5.5)} L ${px(x2 - 9)} ${px(y2 + 5.5)} Z`,
      };
    }

    /**
     * Orthogonal route for the vertical map: down out of the source, along the
     * source's bus line, then straight down into the target's top edge, with the
     * two corners rounded. A pair that shares a centre is one straight line.
     */
    function edgeGeometryBus(sourceRect, targetRect, origin, corridor) {
      const x1 = sourceRect.left - origin.left + sourceRect.width / 2;
      const y1 = sourceRect.bottom - origin.top + 3;
      const x2 = targetRect.left - origin.left + targetRect.width / 2;
      const tipY = targetRect.top - origin.top - 2;
      const endY = tipY - 9;
      if (endY - y1 < 10) return null;
      const arrow = `M ${px(x2)} ${px(tipY)} L ${px(x2 - 5.5)} ${px(tipY - 9)} L ${px(x2 + 5.5)} ${px(tipY - 9)} Z`;
      if (Math.abs(x2 - x1) < 1) {
        return { d: `M ${px(x1)} ${px(y1)} L ${px(x2)} ${px(endY)}`, arrow };
      }
      const span = Math.max(0, corridor.bottom - corridor.top);
      const count = Math.max(1, corridor.laneCount);
      const busY =
        count === 1
          ? corridor.top - origin.top + span / 2
          : corridor.top - origin.top + (span * (corridor.lane + 1)) / (count + 1);
      const direction = x2 > x1 ? 1 : -1;
      const radius = Math.min(6, Math.abs(x2 - x1) / 2, Math.abs(busY - y1) / 2, Math.abs(endY - busY) / 2);
      const d = [
        `M ${px(x1)} ${px(y1)}`,
        `L ${px(x1)} ${px(busY - radius)}`,
        `Q ${px(x1)} ${px(busY)} ${px(x1 + direction * radius)} ${px(busY)}`,
        `L ${px(x2 - direction * radius)} ${px(busY)}`,
        `Q ${px(x2)} ${px(busY)} ${px(x2)} ${px(busY + radius)}`,
        `L ${px(x2)} ${px(endY)}`,
      ].join(' ');
      return { d, arrow };
    }

    function sameEdges(left, right) {
      if (!Array.isArray(left) || !Array.isArray(right)) return false;
      if (left.length !== right.length) return false;
      for (let index = 0; index < left.length; index += 1) {
        if (left[index].d !== right[index].d) return false;
      }
      return true;
    }

    /**
     * Edge paths measured from the live DOM. Anything unmeasurable is simply
     * left out: the layer never throws and never draws a guessed arrow.
     *
     * A pair is `[fromId, toId, sourceKey?, route?]`. `fromId`/`toId` name the
     * nodes — the source's status colours the arrow; `sourceKey` is the element
     * to measure when the source is not the card itself (a card's foot row);
     * `route` picks the geometry: `nested` (a sub-step inside its parent card),
     * `down` (stacked cards), `back` (target above the source) or omitted (the
     * board's left-to-right curve).
     */
    function useEdgePaths(wrapRef, tileRefs, pairs, signature) {
      const [paths, setPaths] = React.useState([]);

      React.useEffect(() => {
        let frame = 0;
        let disposed = false;
        const measure = () => {
          if (disposed) return;
          const wrap = wrapRef.current;
          if (!wrap || typeof wrap.getBoundingClientRect !== 'function') {
            setPaths((previous) => (Array.isArray(previous) && previous.length === 0 ? previous : []));
            return;
          }
          const origin = wrap.getBoundingClientRect();
          if (!(origin.width > 0) || !(origin.height > 0)) {
            setPaths((previous) => (Array.isArray(previous) && previous.length === 0 ? previous : []));
            return;
          }
          const wanted = [];
          pairs.forEach((pair) => {
            const source = tileRefs.current[pair[2] || pair[0]];
            const target = tileRefs.current[pair[1]];
            if (!source || !target) return;
            if (typeof source.getBoundingClientRect !== 'function') return;
            if (typeof target.getBoundingClientRect !== 'function') return;
            const a = source.getBoundingClientRect();
            const b = target.getBoundingClientRect();
            if (!(a.width > 0) || !(b.width > 0)) return;
            wanted.push({ pair, a, b });
          });
          // Only the stacked route shares a bus; the nested route owns its own
          // gutter and the lateral route only needs a corner.
          const laneAt = new Array(wanted.length).fill(null);
          const downIndexes = [];
          wanted.forEach((entry, index) => {
            const route = text(entry.pair[3]);
            // `auto` may still resolve to the lateral route; a lane is only used
            // when the dependency card really sits above the dependent one.
            if (route === 'down' || route === 'auto') downIndexes.push(index);
          });
          if (downIndexes.length > 0) {
            const lanes = busLanes(downIndexes.map((index) => wanted[index]));
            lanes.forEach((lane, at) => {
              laneAt[downIndexes[at]] = lane;
            });
          }
          const next = [];
          wanted.forEach((entry, index) => {
            const { pair, a, b } = entry;
            const route = text(pair[3]);
            const lane = laneAt[index];
            // A bus needs the taller gap; in the ordinary stack gap the plain
            // curve fits and the bus would have no room left after its offsets.
            const stacked = () =>
              lane && b.top - a.bottom >= EDGE_ROW_GAP + 8
                ? edgeGeometryBus(a, b, origin, lane)
                : edgeGeometryVertical(a, b, origin);
            let geometry = null;
            if (route === 'nested') geometry = edgeGeometryNested(a, b, origin);
            else if (route === 'back') geometry = edgeGeometryBack(a, b, origin);
            else if (route === 'down') geometry = stacked();
            else if (route === 'auto') {
              // A dependency: down into the dependent card when it sits below,
              // otherwise up the free margin into the card it depends on.
              geometry = b.top - a.bottom >= 10 ? stacked() : edgeGeometryBack(a, b, origin);
            } else geometry = edgeGeometry(a, b, origin);
            if (!geometry) return;
            next.push({ key: `${pair[0]}>${pair[1]}`, from: pair[0], ...geometry });
          });
          setPaths((previous) => (sameEdges(previous, next) ? previous : next));
        };
        const schedule = () => {
          if (frame || disposed) return;
          if (typeof requestAnimationFrame === 'function') {
            frame = requestAnimationFrame(() => {
              frame = 0;
              measure();
            });
          } else {
            measure();
          }
        };

        measure();

        let observer = null;
        if (typeof ResizeObserver === 'function' && wrapRef.current) {
          try {
            observer = new ResizeObserver(schedule);
            observer.observe(wrapRef.current);
            Object.keys(tileRefs.current).forEach((key) => {
              const tile = tileRefs.current[key];
              if (tile && typeof tile === 'object') {
                try {
                  observer.observe(tile);
                } catch (error) {
                  /* a tile the observer refuses is simply not watched */
                }
              }
            });
          } catch (error) {
            observer = null;
          }
        }
        const hasWindow = typeof window !== 'undefined' && window && typeof window.addEventListener === 'function';
        if (hasWindow) window.addEventListener('resize', schedule);

        return () => {
          disposed = true;
          if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
          if (observer && typeof observer.disconnect === 'function') observer.disconnect();
          if (hasWindow) window.removeEventListener('resize', schedule);
        };
      }, [signature]);

      return paths;
    }

    /**
     * Dependency arrows are the only thing that says "these two cards are
     * connected", so they are drawn in the source node's status colour, two
     * pixels wide, at full opacity, with a filled 9 px head — a pale hairline
     * is invisible against the borders it runs next to.
     */
    const EDGE_COLOR = {
      done: 'var(--dsw-static-green-600, #16a34a)',
      active: 'var(--dsw-static-blue-600, #2563eb)',
      blocked: 'var(--dsw-static-red-600, #dc2626)',
      todo: 'var(--dsw-alias-label-tertiary, #6e7781)',
    };

    function EdgeLayer(props) {
      const opacity = props.dimmed ? 0.32 : 1;
      const statusOf = props.statusOf || {};
      const edges = list(props.edges);
      const children = [];
      edges.forEach((edge) => {
        const stroke = EDGE_COLOR[statusOf[edge.from]] || EDGE_COLOR.todo;
        children.push(
          h('path', {
            key: `edge-${edge.key}`,
            d: edge.d,
            fill: 'none',
            stroke,
            strokeWidth: EDGE_WIDTH,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            opacity,
          }),
        );
        children.push(h('path', { key: `arrow-${edge.key}`, d: edge.arrow, fill: stroke, opacity }));
      });
      return h(
        'svg',
        {
          'aria-hidden': 'true',
          // Measured edges actually drawn, and how many the layer asked for:
          // the pair is the only way to see a missed measurement from outside.
          'data-edge-count': String(edges.length),
          'data-edge-expected': String(numOr(props.expected, edges.length)),
          'data-edge-keys': edges.map((edge) => edge.key).join(','),
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            zIndex: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
            overflow: 'visible',
          },
        },
        children,
      );
    }

    function useNow(intervalMs) {
      const [now, setNow] = React.useState(() => Date.now());
      React.useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(timer);
      }, [intervalMs]);
      return now;
    }

    function buttonStyle(active) {
      return {
        font: 'inherit',
        fontSize: fs('meta'),
        lineHeight: '18px',
        padding: '2px 8px',
        borderRadius: 6,
        border: `1px solid ${active ? T.text2 : T.border}`,
        background: active ? T.sunken : 'transparent',
        color: active ? T.text : T.text2,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      };
    }

    /**
     * #70: the one shape for buttons that live inside a page. `quiet` stays
     * header chrome; `secondary` and `primary` carry a surface so Edit / Save
     * / Cancel never read as body copy. A disabled
     * button keeps its fill and border and only loses its label colour.
     */
    function actionButton(kind, disabled) {
      const variant = kind === 'primary' || kind === 'secondary' ? kind : 'quiet';
      const style = {
        font: 'inherit',
        fontSize: fs('body'),
        lineHeight: 1.2,
        minHeight: 28,
        padding: '4px 12px',
        borderRadius: 6,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      };
      if (variant === 'primary') {
        style.background = 'var(--dsw-static-blue-600, #2563eb)';
        style.color = '#fff';
        style.border = '1px solid transparent';
      } else if (variant === 'secondary') {
        style.background = T.sunken;
        style.color = T.text;
        style.border = `1px solid ${T.border}`;
      } else {
        style.background = 'transparent';
        style.color = T.text2;
        style.border = `1px solid ${T.border}`;
      }
      if (disabled) {
        style.color = T.text3;
        style.cursor = 'default';
        style.opacity = 1;
      }
      return style;
    }

    /**
     * #86: the one destructive button. Same metrics as `actionButton`, but a
     * solid red fill with white text, so a delete never reads as body chrome.
     */
    function dangerButton(disabled) {
      const style = actionButton('primary');
      style.background = T.danger;
      style.color = T.onSolid;
      style.border = '1px solid transparent';
      if (disabled) {
        style.opacity = 0.55;
        style.cursor = 'default';
      }
      return style;
    }

    /**
     * #70: the focus-visible ring for actionButton, carried as element props
     * because the renderer has no stylesheet.
     */
    const ACTION_FOCUS = {
      onFocus: (event) => {
        const element = event && event.target;
        if (!element || !element.style) return;
        element.style.outline = '2px solid var(--dsw-static-blue-600, #2563eb)';
        element.style.outlineOffset = '2px';
      },
      onBlur: (event) => {
        const element = event && event.target;
        if (!element || !element.style) return;
        element.style.outline = '';
        element.style.outlineOffset = '';
      },
    };

    function metaLabelStyle() {
      return { fontSize: fs('meta'), letterSpacing: '0.05em', textTransform: 'uppercase', color: T.text2 };
    }

    /** Shared connected-graph glyph; the guide entry supplies the label. */
    function BoardIcon(props) {
      const size = (props && props.size) || 16;
      const className = props && props.className;
      return h(
        'svg',
        {
          width: size,
          height: size,
          className,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('rect', { x: 1.25, y: 2.25, width: 4.5, height: 4.5, rx: 1 }),
        h('rect', { x: 1.25, y: 9.25, width: 4.5, height: 4.5, rx: 1 }),
        h('rect', { x: 10.25, y: 5.75, width: 4.5, height: 4.5, rx: 1 }),
        h('path', { d: 'M5.75 4.5h2.25v3.5h2.25M5.75 11.5h2.25V8h2.25' }),
      );
    }

/**
     * A track's nodes form a forest of any depth: `parent` may name any node in
     * the same track, and a parent may itself be a child. A node whose parent
     * is missing (or points at itself) is a root. A cycle in hand-edited data
     * cannot be rendered recursively forever, so the ancestor walk below breaks
     * it by treating the offending node as a root.
     */
    function nodeForest(nodes) {
      const entries = new Map();
      list(nodes).filter(record).forEach((node) => {
        const id = text(node.id);
        if (!id || entries.has(id)) return;
        entries.set(id, { id, node, parent: text(node.parent), children: [] });
      });
      const cycles = (entry, parent) => {
        let cursor = parent;
        let guard = 0;
        while (cursor && guard < 256) {
          if (cursor === entry) return true;
          cursor = cursor.parent ? entries.get(cursor.parent) : null;
          guard += 1;
        }
        return guard >= 256;
      };
      const roots = [];
      entries.forEach((entry) => {
        const parent = entry.parent && entry.parent !== entry.id ? entries.get(entry.parent) : null;
        if (parent && !cycles(entry, parent)) parent.children.push(entry);
        else roots.push(entry);
      });
      return roots;
    }

    /** Every entry of a forest, keyed by node id, for "find this node's subtree". */
    function indexForest(forest) {
      const index = new Map();
      const visit = (entry) => {
        if (!entry || index.has(entry.id)) return;
        index.set(entry.id, entry);
        entry.children.forEach(visit);
      };
      list(forest).forEach(visit);
      return index;
    }

    /**
     * The comment marker on a node card (#83): a small dot plus the total
     * comment count, so a card says "this node has notes" without opening it.
     *
     * No comments draws nothing at all. The dot is filled blue while the node
     * carries comments newer than the last visit to its page, and stays a grey
     * hollow ring otherwise; the count itself is always the total. The whole
     * marker is one inline item in the card's existing meta row, so it never
     * adds a line of its own. Seen state lives in this browser only.
     */
    function CommentBadge(props) {
      const t = props.t;
      const node = record(props.node) || {};
      const comments = list(node.comments).filter(record);
      if (comments.length === 0) return null;
      const seen = readSeenAt(text(node.id));
      const newCount =
        seen === null ? 0 : comments.filter((comment) => text(comment.at) > seen).length;
      const label = newCount > 0 ? tpl(t('new_comments'), { n: newCount }) : '';
      return h(
        'span',
        {
          'data-node-field': 'comments',
          'data-comment-badge': text(node.id),
          'data-comment-count': String(comments.length),
          'data-comment-new': newCount > 0 ? String(newCount) : undefined,
          'aria-label': label || undefined,
          title: label || undefined,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            marginLeft: 'auto',
            fontSize: fs('meta'),
            color: T.text3,
            ...NUM,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          },
        },
        h('span', {
          'aria-hidden': 'true',
          style: {
            width: 8,
            height: 8,
            borderRadius: 4,
            boxSizing: 'border-box',
            border: `1px solid ${newCount > 0 ? T.blue : T.text3}`,
            background: newCount > 0 ? T.blue : 'transparent',
            display: 'inline-block',
            flexShrink: 0,
          },
        }),
        String(comments.length),
      );
    }

    /**
     * Search (#77): a case-insensitive substring match over every text field a
     * card carries. The query never leaves the client and never reaches the
     * board file; the index is rebuilt from the polled payload on each render,
     * so it always covers the whole board, not just the open track.
     */
    const SEARCH_FIELDS = ['id', 'title', 'summary', 'next', 'detail', 'kind', 'group'];

    function nodeMatchesQuery(node, needle) {
      if (!needle) return false;
      for (let index = 0; index < SEARCH_FIELDS.length; index += 1) {
        const field = text(node && node[SEARCH_FIELDS[index]]);
        if (field && field.toLowerCase().indexOf(needle) >= 0) return true;
      }
      const comments = list(node && node.comments);
      for (let index = 0; index < comments.length; index += 1) {
        const comment = record(comments[index]);
        const body = text(comment && comment.body);
        if (body && body.toLowerCase().indexOf(needle) >= 0) return true;
      }
      return false;
    }

    /**
     * One track's hits. `matches` is the matching ids; `keep` adds every
     * ancestor so a nested hit is never hidden behind a filtered-out parent.
     */
    function searchTrack(track, needle) {
      const nodes = nodesOf(track);
      const byId = Object.create(null);
      nodes.forEach((node) => {
        const id = text(node.id);
        if (id && !byId[id]) byId[id] = node;
      });
      const matches = Object.create(null);
      let count = 0;
      Object.keys(byId).forEach((id) => {
        if (!nodeMatchesQuery(byId[id], needle)) return;
        matches[id] = true;
        count += 1;
      });
      const keep = Object.create(null);
      const keepAncestors = (id, guard) => {
        if (!id || guard > 256 || keep[id]) return;
        keep[id] = true;
        const node = byId[id];
        const parent = text(node && node.parent);
        if (parent && parent !== id) keepAncestors(parent, guard + 1);
      };
      Object.keys(matches).forEach((id) => keepAncestors(id, 0));
      return { matches, keep, count };
    }

    /**
     * The whole-board result: per-track hits, the first hit in board order
     * (track order, then a depth-first walk of that track's forest), and the
     * total the header reports. An empty query returns an inert result.
     */
    function searchBoard(tracks, query) {
      const needle = text(query).toLowerCase();
      const result = {
        query: text(query),
        needle,
        matches: Object.create(null),
        keep: Object.create(null),
        byTrack: Object.create(null),
        total: 0,
        firstId: '',
      };
      if (!needle) return result;
      list(tracks)
        .filter(record)
        .forEach((track) => {
          const hits = searchTrack(track, needle);
          if (hits.count === 0) return;
          result.byTrack[text(track.id) || ''] = hits;
          result.total += hits.count;
          Object.keys(hits.matches).forEach((id) => {
            result.matches[id] = true;
          });
          Object.keys(hits.keep).forEach((id) => {
            result.keep[id] = true;
          });
          if (result.firstId) return;
          // Depth-first in payload order is the board order the issue names:
          // the track list first, then each tree from its root down.
          const visit = (entry) => {
            if (result.firstId || !entry) return;
            if (hits.matches[entry.id]) {
              result.firstId = entry.id;
              return;
            }
            entry.children.forEach(visit);
          };
          nodeForest(nodesOf(track)).forEach(visit);
        });
      return result;
    }

    /** The `「query」→ N 個節點` line above the cards or the track grid. */
    function searchHitsLine(t, query, count) {
      return h(
        'div',
        {
          'data-search-hits': String(count),
          style: { fontSize: fs('body'), color: T.text2, marginBottom: 8, ...NUM },
        },
        tpl(t(count === 1 ? 'search_hits_one' : 'search_hits'), { query, n: count }),
      );
    }

    /** The empty state a query with no hits gets instead of a blank board. */
    function searchEmptyState(t, query) {
      return h(
        'div',
        {
          'data-search-empty': 'true',
          role: 'status',
          style: {
            fontSize: fs('body'),
            color: T.text2,
            background: T.sunken,
            border: `1px solid ${T.border}`,
            borderRadius: 8,
            padding: '12px 14px',
            marginBottom: 12,
          },
        },
        tpl(t('search_no_result'), { query }),
      );
    }

    /**
     * One node, rendered by one component at every level.
     *
     * The field set never changes with `depth`: the status marker and its word,
     * the kind badge (only when the node has a kind), the id, the title, the
     * summary, the sub-step control and the time. `depth` changes presentation
     * only — the background tier (even levels on the page, odd levels on the
     * sunken layer), padding, radius and the left indent — never which fields
     * are drawn. Children are the same component again at `depth + 1`, so a
     * node tree nests to any depth with a single visual language.
     *
     * The card is a bordered box at every level, so "card inside a card" stays
     * visible instead of flattening into plain text.
     */
    function NodeView(props) {
      const t = props.t;
      const node = record(props.node) || {};
      const depth = Math.max(0, numOr(props.depth, 0));
      const scale = props.scale || 1;
      const now = props.now;
      const nodeId = text(node.id);
      const title = text(node.title) || nodeId || t('untitled_node');
      const summary = text(node.summary);
      const status = normalizeStatus(node.status);
      const children = list(props.children).filter(record);
      // #77: a query narrows the cards around its hits. `searchKeep` is the
      // matches plus their ancestors, so exactly the path to a hit is drawn;
      // `searchMatches` runs the outline and the data attribute tests read.
      const searchKeep = record(props.searchKeep);
      const searchMatches = record(props.searchMatches);
      const visibleChildren = searchKeep
        ? children.filter((child) => searchKeep[text(child.node && child.node.id)] === true)
        : children;
      const childCount = visibleChildren.length;
      const searchMatched = Boolean(searchMatches && searchMatches[nodeId] === true);
      const updated = ageText(numOr(ageOf(node.updated_at, now), null), t);
      // A layer may own the expansion state (so it can count the visible cards
      // and their edges); everywhere else the card keeps its own.
      const controlled = typeof props.isExpanded === 'function';
      const [localExpanded, setLocalExpanded] = React.useState(props.expanded !== false && childCount > 0);
      const expanded =
        (controlled ? props.isExpanded(nodeId) && childCount > 0 : localExpanded) ||
        Boolean(searchKeep && childCount > 0);
      const wrap = props.wrap === true;
      const tier = depth % 2 === 0 ? T.bg : T.sunken;
      const padding = ['12px 14px 13px', '10px 12px 11px', '8px 10px 9px'][Math.min(depth, 2)];
      const radius = [8, 7, 6][Math.min(depth, 2)];
      const indent = Math.min(depth, 1) * 12;
      const interactive = typeof props.onOpen === 'function';
      const highlighted = text(props.highlightId) !== '' && text(props.highlightId) === nodeId;
      const dimmed = Boolean(props.dimmed) && status !== 'active' && status !== 'blocked';
      const ellipsis = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
      const wrapText = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
      const openLabel =
        text(props.openLabel) || tpl(t('open_node'), { title });
      // `onChildOpen` names the node the child click should open; without it a
      // nested card inherits the root's callback unchanged.
      const openChild =
        typeof props.onChildOpen === 'function'
          ? props.onChildOpen
          : typeof props.onOpen === 'function'
            ? () => props.onOpen()
            : null;

      const activate = (event) => {
        if (!interactive) return;
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
        props.onOpen();
      };
      const toggleChildren = (event) => {
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
        if (controlled) {
          if (typeof props.onToggleExpanded === 'function') props.onToggleExpanded(nodeId);
          return;
        }
        setLocalExpanded((value) => !value);
      };
      const subStepsLabel = tpl(t(childCount === 1 ? 'sub_steps_one' : 'sub_steps_count'), {
        n: childCount,
      });
      // WCAG 2.5.3: the accessible name starts with the visible "+N sub-steps".
      const toggleAction = tpl(t(expanded ? 'collapse_sub_steps' : 'expand_sub_steps'), { title });
      const toggleLabel = `${subStepsLabel} — ${toggleAction}`;

      return h(
        'article',
        {
          ref: props.nodeRef,
          'data-node-view': nodeId,
          'data-node-id': nodeId,
          'data-search-match': searchMatched ? 'true' : undefined,
          'data-depth': String(depth),
          'data-substep-row': depth > 0 ? nodeId : undefined,
          className: `${PREFIX}-view`,
          // The card is a group, not one giant button: it contains its own
          // sub-step and detail controls, and the title below is the keyboard-
          // reachable control that opens the page (a click anywhere still does).
          role: 'group',
          // A group always carries a name: the open action while the card is
          // interactive, the node title on a page whose root card is plain
          // content (the node page). The aria-controls target below exists only
          // while expanded, so it is omitted otherwise.
          'aria-label': interactive ? openLabel : title,
          onClick: interactive ? activate : undefined,
          style: {
            boxSizing: 'border-box',
            display: 'block',
            // Auto width already excludes the 12px indent, so a nested card
            // stays inside the parent's content box instead of overflowing.
            // A nested card is inset by `indent`, so a plain 100% would push its
            // right edge that many pixels past the parent's content box. Subtract it.
            width: indent > 0 ? `calc(100% - ${indent}px)` : '100%',
            maxWidth: px(LAYER_CARD_MAX_WIDTH),
            alignSelf: 'flex-start',
            minWidth: 0,
            textAlign: 'left',
            font: 'inherit',
            color: T.text,
            background: tier,
            border: `1px solid ${T.border}`,
            borderRadius: radius,
            padding,
            marginLeft: indent,
            opacity: dimmed ? 0.3 : 1,
            outline: highlighted || searchMatched ? '2px solid var(--dsw-static-blue-600, #2563eb)' : 'none',
            outlineOffset: 1,
            cursor: interactive ? 'pointer' : 'default',
            transition: 'opacity 120ms ease, outline-color 150ms ease',
          },
        },
        h(
          'div',
          {
            className: `${PREFIX}-view-meta`,
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              flexWrap: 'wrap',
              fontSize: fs('meta'),
              lineHeight: 1.5,
              color: T.text3,
              ...NUM,
            },
          },
          h('span', {
            'data-status': status,
            'aria-hidden': 'true',
            style: {
              width: 3,
              height: 13,
              borderRadius: 2,
              background: statusColor(status),
              display: 'inline-block',
              flexShrink: 0,
            },
          }),
          h(
            'span',
            {
              'data-node-field': 'status',
              style: { color: T.text2, fontWeight: 600, whiteSpace: 'nowrap' },
            },
            statusWord(t, status),
          ),
          kindTag(t, node),
          nodeId
            ? h(
                'span',
                {
                  'data-node-field': 'id',
                  style: {
                    fontFamily: MONO,
                    color: T.text3,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                },
                nodeId,
              )
            : null,
          h(CommentBadge, { key: 'comments', t, node }),
        ),
        interactive
          ? h(
              'button',
              {
                type: 'button',
                'data-node-field': 'title',
                title: openLabel,
                'aria-expanded':
                  typeof props.expandedControl === 'boolean'
                    ? props.expandedControl
                      ? 'true'
                      : 'false'
                    : undefined,
                onClick: (event) => {
                  if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
                  props.onOpen();
                },
                style: {
                  display: 'block',
                  width: '100%',
                  boxSizing: 'border-box',
                  font: 'inherit',
                  fontSize: fs('title'),
                  fontWeight: 600,
                  textAlign: 'left',
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  color: T.text,
                  lineHeight: 1.4,
                  marginTop: 3,
                  cursor: 'pointer',
                  ...(wrap ? wrapText : ellipsis),
                },
              },
              title,
            )
          : h(
              'div',
              {
                'data-node-field': 'title',
                style: {
                  fontSize: fs('title'),
                  fontWeight: 600,
                  color: T.text,
                  lineHeight: 1.4,
                  marginTop: 3,
                  ...(wrap ? wrapText : ellipsis),
                },
              },
              title,
            ),
        h(
          'div',
          {
            'data-node-field': 'summary',
            style: {
              fontSize: fs('body'),
              color: summary ? T.text2 : T.text3,
              lineHeight: 1.5,
              marginTop: 2,
              ...(wrap ? wrapText : ellipsis),
            },
          },
          summary || t('no_summary'),
        ),
        h(
          'div',
          {
            ref: props.footRef,
            className: `${PREFIX}-view-foot`,
            style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 5 },
          },
          childCount > 0
            ? h(
                'button',
                {
                  type: 'button',
                  'data-node-field': 'substeps',
                  'data-substeps-toggle': nodeId,
                  'data-substeps-count': nodeId,
                  'aria-expanded': expanded ? 'true' : 'false',
                  'aria-controls': expanded ? `substeps-${nodeId}` : undefined,
                  'aria-label': toggleLabel,
                  title: toggleLabel,
                  onClick: toggleChildren,
                  style: {
                    font: 'inherit',
                    fontSize: fs('meta'),
                    lineHeight: '18px',
                    padding: '0 7px',
                    borderRadius: 5,
                    border: `1px solid ${T.border}`,
                    background: expanded ? T.sunken : T.bg,
                    color: expanded ? T.text : T.text2,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    ...NUM,
                  },
                },
                // The open/closed state must be visible, not only in the
                // accessible name: main's caret was dropped by the rewrite.
                // The glyph is decorative; the name keeps the "+N sub-steps"
                // prefix (WCAG 2.5.3).
                h('span', { 'aria-hidden': 'true', style: { marginRight: 5 } }, expanded ? '\u25be' : '\u25b8'),
                subStepsLabel,
              )
            : null,
          updated
            ? h(
                'span',
                {
                  'data-node-field': 'time',
                  style: { fontSize: fs('meta'), color: T.text3, whiteSpace: 'nowrap', ...NUM },
                },
                updated,
              )
            : null,
        ),
        childCount > 0 && expanded
          ? h(
              'div',
              {
                id: `substeps-${nodeId}`,
                'data-substeps': nodeId,
                'data-node-substeps': props.subStepsMarker === true ? nodeId : undefined,
                className: `${PREFIX}-view-children`,
                style: { marginTop: LAYER_INNER_GAP, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: LAYER_INNER_GAP },
              },
              visibleChildren.map((child) => {
                const childId = text(child.node && child.node.id);
                // A layer measures every visible card and the foot row of the
                // card it hangs from; elsewhere both refs stay unused.
                const anchor = typeof props.anchors === 'function' ? props.anchors : null;
                return h(NodeView, {
                  key: childId || 'child',
                  t,
                  node: child.node,
                  children: child.children,
                  depth: depth + 1,
                  scale,
                  now,
                  wrap,
                  expanded: false,
                  searchKeep: searchKeep || undefined,
                  searchMatches: searchMatches || undefined,
                  onOpen: openChild
                    ? () => openChild(child.node)
                    : undefined,
                  onChildOpen: typeof props.onChildOpen === 'function' ? props.onChildOpen : undefined,
                  nodeRef: anchor ? (element) => anchor(childId, 'card', element) : undefined,
                  footRef: anchor ? (element) => anchor(childId, 'foot', element) : undefined,
                  anchors: anchor || undefined,
                  isExpanded: props.isExpanded,
                  onToggleExpanded: props.onToggleExpanded,
                });
              }),
            )
          : null,
      );
    }

    /**
     * The board overview's node card: the same NodeView, with the board's own
     * interaction (a click opens the read panel for that node). The board's
     * track card is the only top-level surface allowed its own layout; the
     * nodes inside it are still NodeView.
     */
    function NodePill(props) {
      const t = props.t;
      const node = record(props.node) || {};
      const title = text(node.title) || text(node.id) || t('untitled_node');
      return h(NodeView, {
        t,
        node,
        children: list(props.children),
        depth: 0,
        scale: props.scale,
        now: props.now,
        expanded: false,
        wrap: false,
        onOpen: props.onToggle,
        onChildOpen: (childNode) => props.onOpenNode(text(childNode.id)),
        openLabel: tpl(t(props.expanded ? 'collapse_node' : 'expand_node'), { title }),
        expandedControl: Boolean(props.expanded),
        nodeRef: props.nodeRef,
        dimmed: props.dimmed,
        highlightId: props.highlightId,
        searchKeep: props.searchKeep,
        searchMatches: props.searchMatches,
      });
    }

    /**
     * The read panel a click on a board card opens. It is the same node card at
     * full width, with its children nested, the rich detail text (code fences
     * and pipe tables included) and the dependency/blocker chips spelled out.
     */
    function NodePeek(props) {
      const t = props.t;
      const node = record(props.node) || {};
      const scale = props.scale || 1;
      const title = text(node.title) || text(node.id) || t('untitled_node');
      const next = text(node.next);
      const detail = text(node.detail);
      const dependsLinks = list(props.dependsLinks);
      const blocksLinks = list(props.blocksLinks);
      const imageById = Object.create(null);
      list(node.images)
        .filter(record)
        .forEach((image) => {
          imageById[text(image.id)] = image;
        });

      return h(
        'section',
        {
          'aria-label': tpl(t('open_node'), { title }),
          style: {
            position: 'relative',
            zIndex: 2,
            marginTop: 9,
            padding: '9px 11px 11px',
            borderRadius: 8,
            border: `1px solid ${T.border}`,
            background: T.sunken,
            boxShadow: '0 6px 18px rgba(0, 0, 0, 0.12)',
          },
        },
        h(NodeView, {
          t,
          node,
          children: list(props.children),
          depth: 0,
          scale,
          now: props.now,
          expanded: true,
          wrap: true,
          onOpen: () => props.onOpenThis(),
          onChildOpen: (childNode) => props.onOpenNode(text(childNode.id)),
          searchKeep: props.searchKeep,
          searchMatches: props.searchMatches,
        }),
        next
          ? h(
              'div',
              { style: { marginTop: 9, fontSize: fs('body'), lineHeight: 1.6, color: T.text, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } },
              h('span', { style: { color: T.text3 } }, `${t('next_blocker')}: `),
              next,
            )
          : null,
        dependsLinks.length || blocksLinks.length
          ? h(
              'div',
              { style: { marginTop: 9, display: 'grid', gap: 5 } },
              dependsLinks.length ? chipRow('depends_on_heading', dependsLinks) : null,
              blocksLinks.length ? chipRow('blocks_heading', blocksLinks) : null,
            )
          : null,
        detail
          ? h(
              'div',
              { style: { marginTop: 9, fontSize: fs('body'), lineHeight: 1.6, color: T.text } },
              renderRichDetail(detail, imageById, t),
            )
          : null,
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 9 } },
          h(
            'button',
            {
              type: 'button',
              onClick: props.onOpenThis,
              className: `${PREFIX}-link`,
              title: tpl(t('open_node'), { title }),
              style: {
                font: 'inherit',
                fontSize: fs('body'),
                background: 'transparent',
                border: 'none',
                padding: 0,
                color: T.text2,
                cursor: 'pointer',
              },
            },
            `${t('open_detail')} \u2192`,
          ),
          h('span', { style: { flex: 1 } }),
          h(
            'button',
            {
              type: 'button',
              onClick: props.onCollapse,
              className: `${PREFIX}-link`,
              style: {
                font: 'inherit',
                fontSize: fs('meta'),
                background: 'transparent',
                border: 'none',
                padding: 0,
                color: T.text3,
                cursor: 'pointer',
              },
            },
            t('collapse_node_short'),
          ),
        ),
      );
    }

    function Legend(props) {
      const t = props.t;
      const counts = props.counts;
      const scale = props.scale || 1;
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            marginBottom: props.inline ? 0 : 10,
          },
        },
        STATUSES.map((status) =>
          h(
            'span',
            {
              key: status,
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: fs('body'),
                color: T.text,
              },
            },
            h('span', { style: dotStyle(statusStyle(status).background), 'aria-hidden': 'true' }),
            statusWord(t, status),
            h('span', { style: { color: T.text3, ...NUM } }, String(counts[status])),
          ),
        ),
      );
    }

    /**
     * Inline "new card" form shown above a track's graph. It owns the draft so
     * closing (cancel, Esc, success) throws the text away, and posts the same
     * JSON body the host route validates through the shared `postJson` helper.
     * The board refresh is left to the caller, which keeps the panel's single
     * polling loop authoritative.
     */
    function AddCardForm(props) {
      const t = props.t;
      const trackId = text(props.trackId);
      const trackName = text(props.trackName);
      const [title, setTitle] = React.useState('');
      const [status, setStatus] = React.useState('todo');
      const [summary, setSummary] = React.useState('');
      const [creating, setCreating] = React.useState(false);
      const [error, setError] = React.useState('');

      const inputStyle = {
        font: 'inherit',
        fontSize: fs('body'),
        lineHeight: '20px',
        padding: '4px 7px',
        borderRadius: 6,
        border: `1px solid ${T.border}`,
        background: T.bg,
        color: T.text,
        width: '100%',
        boxSizing: 'border-box',
      };

      const submit = async () => {
        const titleValue = title.trim();
        if (creating || !titleValue) return;
        setCreating(true);
        setError('');
        // The merged host route rejects an empty "summary" rather than treating
        // it as absent, so omit the key when the user left it blank.
        const summaryValue = summary.trim();
        const body = { track: trackId, title: titleValue, status };
        if (summaryValue) body.summary = summaryValue;
        try {
          const created = await postJson(NODE_ROUTE, body);
          props.onCreated(created);
        } catch (fetchError) {
          const message = text(fetchError && fetchError.message) || String(fetchError);
          setError(`${t('create_failed')} ${message}`);
        } finally {
          setCreating(false);
        }
      };

      const cancel = () => {
        if (creating) return;
        props.onCancel();
      };

      return h(
        'section',
        {
          'data-add-card': 'true',
          onKeyDown: (event) => {
            if (event && event.key === 'Escape') {
              if (typeof event.preventDefault === 'function') event.preventDefault();
              cancel();
            }
          },
          style: {
            background: T.sunken,
            borderRadius: 8,
            border: `1px solid ${T.border}`,
            padding: '10px 12px',
            marginBottom: 9,
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
          },
        },
        h(
          'div',
          {
            'data-add-card-track': 'true',
            style: { fontSize: fs('meta'), color: T.text3, fontWeight: 600 },
          },
          `${t('add_card_track')}: ${trackName}`,
        ),
        h('input', {
          type: 'text',
          value: title,
          maxLength: 160,
          placeholder: t('add_card_title'),
          'aria-label': t('add_card_title'),
          onChange: (event) => setTitle(event.target.value),
          onKeyDown: (event) => {
            if (event && event.key === 'Enter') {
              if (typeof event.preventDefault === 'function') event.preventDefault();
              void submit();
            }
          },
          style: inputStyle,
        }),
        h(
          'select',
          {
            value: status,
            onChange: (event) => setStatus(event.target.value),
            style: { ...inputStyle, width: 'auto', minWidth: 140, alignSelf: 'flex-start' },
          },
          STATUSES.map((id) => h('option', { key: id, value: id }, t(`status_${id}`))),
        ),
        h('input', {
          type: 'text',
          value: summary,
          maxLength: 280,
          placeholder: t('add_card_summary'),
          'aria-label': t('add_card_summary'),
          onChange: (event) => setSummary(event.target.value),
          style: inputStyle,
        }),
        error
          ? h(
              'div',
              { role: 'alert', style: { color: T.red, fontSize: fs('meta'), lineHeight: 1.5 } },
              error,
            )
          : null,
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 1 } },
          h(
            'button',
            {
              type: 'button',
              onClick: () => void submit(),
              disabled: creating || title.trim() === '',
              style: { ...actionButton('primary', creating || title.trim() === ''), fontWeight: 600 },
              ...ACTION_FOCUS,
            },
            creating ? t('creating') : t('create'),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: cancel,
              style: actionButton('secondary'),
              ...ACTION_FOCUS,
            },
            t('cancel'),
          ),
        ),
      );
    }

    /**
     * One track card: its nodes laid out as a left-to-right layered DAG, with
     * measured edges behind the tiles so branches and fan-ins stay readable.
     */
    function TrackCard(props) {
      const t = props.t;
      const scale = props.scale || 1;
      const px = (value) => Math.round(value * scale * 10) / 10;
      const track = props.track;
      const nodes = nodesOf(track);
      // #77: while a query is live the card only draws the roots on a path to
      // a hit, states how many hits this track has, and never folds down to
      // the focus pair — the hit has to stay visible.
      const searchKeep = record(props.searchKeep);
      const searchMatches = record(props.searchMatches);
      const searching = Boolean(searchKeep);
      const searchCount = numOr(props.searchCount, 0);
      // A track's nodes form a tree: the map draws the top level, and each
      // card nests its own children (recursively) when expanded. Counts and
      // tallies below still cover every node.
      const forest = nodeForest(nodes);
      const treeIndex = indexForest(forest);
      const shown = forest
        .filter((entry) => !searching || searchKeep[entry.id] === true)
        .map((entry) => entry.node);
      const edges = edgesOf(shown);
      const graph = graphOf(shown, edges);
      // Keyed by node id because arrows are measured by id (frames re-index).
      const statusOf = {};
      shown.forEach((node) => {
        const statusId = text(node.id);
        if (statusId) statusOf[statusId] = normalizeStatus(node.status);
      });
      const name = text(track.name) || text(track.id) || t('untitled_track');
      const goal = text(track.goal);
      const updatedAt = text(props.updatedAt);

      const wrapRef = React.useRef(null);
      const tileRefs = React.useRef(Object.create(null));
      const keys = shown.map((node, index) => text(node.id) || `node-${index}`);
      const [expandedId, setExpandedId] = React.useState(null);
      const collapsed = props.collapsed === true;
      const tally = STATUSES.map((status) => ({
        id: status,
        count: nodes.filter((node) => normalizeStatus(node.status) === status).length,
      })).filter((entry) => entry.count > 0);
      // A node that left the board (or moved track) simply loses its expansion.
      const expanded = nodes.some((node) => text(node.id) === expandedId) ? expandedId : null;
      const expandedNode = expanded ? nodes.find((node) => text(node.id) === expanded) : null;
      const expandedEntry = expanded ? treeIndex.get(expanded) : null;
      // Arrows are measured by node id, not by array position: a grouped track
      // re-indexes every frame's nodes, so positions are not comparable.
      const idPairs = [];
      edges.forEach((deps, index) => {
        deps.forEach((dep) => idPairs.push([text(dep), keys[index]]));
      });
      const [collapsedGroups, setCollapsedGroups] = React.useState({});
      const [showAll, setShowAll] = React.useState(false);
      const signature = [
        updatedAt,
        keys.join(','),
        idPairs.map((pair) => `${pair[0]}>${pair[1]}`).join(','),
        expanded || '',
        JSON.stringify(collapsedGroups),
        String(shown.length),
        showAll ? 'all' : 'focus',
      ].join('|');
      const paths = useEdgePaths(wrapRef, tileRefs, idPairs, signature);

      // The panel spells the arrows out: which cards this one waits for and
      // which cards wait for it, with their titles instead of bare ids.
      const linkChips = (idList) =>
        list(idList)
          .filter((id) => typeof id === 'string' && id)
          .map((id) => {
            const hit = nodes.find((node) => text(node.id) === text(id));
            return {
              id: text(id),
              title: hit ? text(hit.title) : '',
              status: hit ? normalizeStatus(hit.status) : 'todo',
            };
          });
      const dependsLinks = expandedNode ? linkChips(expandedNode.depends_on) : [];
      const blocksLinks = expanded
        ? nodes
            .filter((node) => list(node.depends_on).indexOf(expanded) >= 0)
            .map((node) => ({
              id: text(node.id),
              title: text(node.title),
              status: normalizeStatus(node.status),
            }))
        : [];

      // Grouped cards: nodes sharing a `group` label are drawn inside one frame
      // with its own header; nodes without a label fall into a trailing
      // "Ungrouped" frame. Frames are per track and each gets its own DAG
      // layout, so a group reads as one module of the track. A sub-step is
      // listed on its parent's card, so frames are built from the top level
      // the graph actually draws.
      const groupNames = [];
      shown.forEach((node) => {
        const groupName = text(node.group);
        if (groupName && groupNames.indexOf(groupName) < 0) groupNames.push(groupName);
      });
      const hasGroups = groupNames.length > 0;
      const frames = hasGroups
        ? groupNames
            .map((groupName) => ({
              key: groupName,
              label: groupName,
              nodes: shown.filter((node) => text(node.group) === groupName),
            }))
            .concat(
              shown.some((node) => !text(node.group))
                ? [
                    {
                      key: '',
                      label: t('ungrouped'),
                      nodes: shown.filter((node) => !text(node.group)),
                    },
                  ]
                : [],
            )
        : [{ key: '', label: null, nodes: shown }];

      const frameTally = (frameNodes) =>
        STATUSES.map((status) => ({
          id: status,
          count: frameNodes.filter((node) => normalizeStatus(node.status) === status).length,
        })).filter((entry) => entry.count > 0);

      // One frame's DAG: levels are computed inside the frame so its branches
      // stay compact; the arrows themselves are drawn board-wide by tile id.
      const renderColumns = (frameNodes) => {
        const frameGraph = graphOf(frameNodes, edgesOf(frameNodes));
        return frameGraph.columns.map((column) =>
          h(
            'div',
            {
              key: `level-${column.level}`,
              'data-level': String(column.level),
              style: {
                position: 'relative',
                zIndex: 1,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                flexShrink: 0,
                width: COLUMN_WIDTH,
              },
            },
            column.items.map((index) => {
              const node = frameNodes[index];
              // The arrow layer is keyed by the track-wide tile key, so a nameless
              // node keeps the same `node-N` fallback here and in `idPairs`.
              const tileId = keys[shown.indexOf(node)] || text(node.id);
              const nodeId = text(node.id);
              const entry = treeIndex.get(nodeId);
              return h(NodePill, {
                key: `tile-${tileId}`,
                t,
                scale,
                now: Date.now(),
                node,
                children: entry ? entry.children : [],
                onOpenNode: props.onOpenNode,
                nodeRef: (element) => {
                  if (element) tileRefs.current[tileId] = element;
                  else delete tileRefs.current[tileId];
                },
                dimmed: props.actionableOnly,
                expanded: nodeId === expanded,
                onToggle: () => setExpandedId((current) => (current === nodeId ? null : nodeId)),
                searchKeep: searchKeep || undefined,
                searchMatches: searchMatches || undefined,
              });
            }),
          ),
        );
      };

      const frameBody = (frameNodes) =>
        h(
          'div',
          { style: { display: 'flex', alignItems: 'flex-start', gap: COLUMN_GAP } },
          renderColumns(frameNodes),
        );

      const renderFrame = (frame) => {
        // A folded scan group reopens while a query is live: its hits must not
        // stay behind a fold the reader set before searching.
        const frameCollapsed = !searching && collapsedGroups[frame.key] === true;
        return h(
          'section',
          {
            key: `frame-${frame.key || 'ungrouped'}`,
            role: 'group',
            'aria-label': frame.label,
            'aria-expanded': frameCollapsed ? 'false' : 'true',
            style: {
              position: 'relative',
              zIndex: 1,
              border: `1px solid ${T.border}`,
              borderRadius: 10,
              background: T.sunken,
              padding: '6px 9px 9px',
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                flexWrap: 'wrap',
                marginBottom: frameCollapsed ? 0 : 7,
              },
            },
            h(
              'button',
              {
                type: 'button',
                onClick: () =>
                  setCollapsedGroups((current) =>
                    Object.assign({}, current, { [frame.key]: current[frame.key] !== true }),
                  ),
                title: frameCollapsed ? t('expand_group') : t('collapse_group'),
                'aria-label': frameCollapsed ? t('expand_group') : t('collapse_group'),
                'aria-expanded': frameCollapsed ? 'false' : 'true',
                className: `${PREFIX}-link`,
                style: {
                  font: 'inherit',
                  fontSize: fs('meta'),
                  lineHeight: '14px',
                  background: 'transparent',
                  border: `1px solid ${T.border}`,
                  borderRadius: 5,
                  padding: '0 5px',
                  color: T.text2,
                  cursor: 'pointer',
                  flexShrink: 0,
                },
              },
              frameCollapsed ? '\u25b8' : '\u25be',
            ),
            h(
              'span',
              {
                className: `${PREFIX}-wrap`,
                style: { fontSize: fs('meta'), fontWeight: 600, color: T.text2, letterSpacing: '0.04em' },
              },
              frame.label,
            ),
            h(
              'span',
              { style: { fontSize: fs('meta'), color: T.text3, whiteSpace: 'nowrap' } },
              tpl(t(frame.nodes.length === 1 ? 'node_one' : 'node_count'), { n: frame.nodes.length }),
            ),
            h('span', { style: { flex: 1 } }),
            frameTally(frame.nodes).map((entry) =>
              h(
                'span',
                {
                  key: `frame-tally-${frame.key}-${entry.id}`,
                  style: {
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: fs('meta'),
                    color: T.text2,
                    whiteSpace: 'nowrap',
                  },
                },
                h('span', { style: dotStyle(statusColor(entry.id)), 'aria-hidden': 'true' }),
                `${entry.count}`,
              ),
            ),
          ),
          frameCollapsed ? null : frameBody(frame.nodes),
        );
      };

      // Board-level focus: a long track shows only the latest finished stage and
      // whatever is being worked on now, so the overview stays two layers deep.
      let lastDone = null;
      let current = null;
      shown.forEach((node) => {
        if (normalizeStatus(node.status) === 'done') lastDone = node;
      });
      shown.forEach((node) => {
        if (current) return;
        if (normalizeStatus(node.status) === 'active') current = node;
      });
      if (!current) {
        shown.forEach((node) => {
          if (current) return;
          if (normalizeStatus(node.status) === 'todo') current = node;
        });
      }
      const focused = [];
      [lastDone, current].forEach((node) => {
        if (node && focused.indexOf(node) < 0) focused.push(node);
      });
      const focusMode =
        !searching && !showAll && !hasGroups && shown.length > 2 && focused.length > 0 && focused.length < shown.length;
      const focusButton = {
        font: 'inherit',
        fontSize: fs('meta'),
        color: T.text2,
        background: 'transparent',
        border: 'none',
        padding: '2px 0',
        cursor: 'pointer',
        textAlign: 'left',
      };

      const graphArea = focusMode
        ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 7 } },
            h('div', { style: { ...metaLabelStyle() } }, t('focus_hint')),
            frameBody(focused),
            h(
              'button',
              {
                type: 'button',
                onClick: () => setShowAll(true),
                'aria-label': tpl(t('show_all_nodes'), { n: shown.length }),
                style: focusButton,
              },
              tpl(t('show_all_nodes'), { n: shown.length }),
            ),
          )
        : hasGroups
        ? h(
            'div',
            {
              'data-groups': String(groupNames.length),
              style: { display: 'flex', flexDirection: 'column', gap: 10 },
            },
            frames.map(renderFrame),
          )
        : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            frameBody(shown),
            // The focus toggle belongs to the unfolded overview, not to a
            // query result the reader asked to be narrowed.
            !searching && shown.length > 2
              ? h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => setShowAll(false),
                    'aria-label': t('focus_only'),
                    style: focusButton,
                  },
                  t('focus_only'),
                )
              : null,
          );

      return h(
        'section',
        {
          role: 'group',
          'aria-label': name,
          style: {
            border: `1px solid ${T.border}`,
            borderRadius: 8,
            background: T.bg,
            padding: '12px 14px 13px',
            marginBottom: 12,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 5, marginBottom: goal ? 2 : 7 } },
          h(
            'button',
            {
              type: 'button',
              onClick: props.onOpenTrack,
              title: tpl(t('open_track'), { name }),
              'aria-label': tpl(t('open_track'), { name }),
              className: `${PREFIX}-link`,
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                flex: 1,
                minWidth: 0,
                textAlign: 'left',
                font: 'inherit',
                background: 'transparent',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
              },
            },
            h(
              'span',
              { className: `${PREFIX}-wrap`, style: { fontSize: fs('heading'), fontWeight: 600, color: T.text } },
              name,
            ),
            h('span', { 'aria-hidden': 'true', style: { color: T.text3, fontSize: fs('body') } }, '›'),
            h(
              'span',
              { style: { fontSize: fs('body'), color: T.text3, whiteSpace: 'nowrap' } },
              tpl(t(nodes.length === 1 ? 'node_one' : 'node_count'), { n: nodes.length }),
            ),
            h('span', { style: { flex: 1 } }),
          ),
          searchCount > 0
            ? h(
                'span',
                {
                  'data-search-matches': String(searchCount),
                  style: { fontSize: fs('meta'), color: T.text2, whiteSpace: 'nowrap', ...NUM },
                },
                tpl(t(searchCount === 1 ? 'search_track_match_one' : 'search_track_matches'), { n: searchCount }),
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              onClick: (event) => {
                if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
                props.onToggleCollapse();
              },
              title: collapsed ? t('expand_track') : t('collapse_track'),
              'aria-label': collapsed ? t('expand_track') : t('collapse_track'),
              'aria-expanded': collapsed ? 'false' : 'true',
              className: `${PREFIX}-link`,
              style: {
                font: 'inherit',
                fontSize: fs('body'),
                lineHeight: '16px',
                background: 'transparent',
                border: `1px solid ${T.border}`,
                borderRadius: 5,
                padding: '0 6px',
                color: T.text2,
                cursor: 'pointer',
                flexShrink: 0,
              },
            },
            collapsed ? '\u25b8' : '\u25be',
          ),
        ),
        collapsed
          ? h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 4 } },
              h(
                'span',
                { style: { fontSize: fs('meta'), color: T.text3 } },
                tpl(t('collapsed_groups'), { n: nodes.length }),
              ),
              tally.map((entry) =>
                h(
                  'span',
                  {
                    key: `tally-${entry.id}`,
                    style: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: fs('meta'), color: T.text2 },
                  },
                  h('span', { style: dotStyle(statusColor(entry.id)), 'aria-hidden': 'true' }),
                  `${entry.count} ${statusWord(t, entry.id)}`,
                ),
              ),
            )
          : null,
        goal
          ? h(
              'div',
              {
                className: `${PREFIX}-wrap`,
                style: { fontSize: fs('body'), lineHeight: 1.5, color: T.text2, marginBottom: 9 },
              },
              `${t('goal')}: ${goal}`,
            )
          : null,
        collapsed
          ? null
          : nodes.length > 0
          ? h(
              'div',
              {
                'data-edges': String(idPairs.length),
                style: { position: 'relative', overflowX: 'auto', overflowY: 'hidden', marginTop: 2 },
              },
              h(
                'div',
                {
                  ref: wrapRef,
                  style: {
                    position: 'relative',
                    display: 'block',
                    width: 'max-content',
                    minWidth: '100%',
                    padding: '2px 2px 6px',
                  },
                },
                h(EdgeLayer, { edges: paths, dimmed: props.actionableOnly, statusOf }),
                graphArea,
              ),
            )
          : h('div', { style: { fontSize: fs('body'), color: T.text3 } }, t('empty_track')),
        collapsed || !expandedNode
          ? null
          : h(NodePeek, {
              key: 'peek',
              t,
              scale,
              now: Date.now(),
              node: expandedNode,
              children: expandedEntry ? expandedEntry.children : [],
              dependsLinks,
              blocksLinks,
              onCollapse: () => setExpandedId(null),
              onOpenNode: props.onOpenNode,
              onOpenThis: () => props.onOpenNode(text(expandedNode.id)),
              searchKeep: searchKeep || undefined,
              searchMatches: searchMatches || undefined,
            }),
      );
    }

    /** Resolve a node id anywhere on the board; null when it is gone. */
    function findNode(tracks, nodeId) {
      const wanted = text(nodeId);
      if (!wanted) return null;
      let found = null;
      tracks.some((track) => {
        return nodesOf(track).some((node) => {
          if (text(node.id) !== wanted) return false;
          found = { node, track };
          return true;
        });
      });
      return found;
    }

    /** Board-level breadcrumb; every segment but the last navigates. */
    function Breadcrumb(props) {
      const t = props.t;
      const trail = list(props.trail);
      const items = [];
      trail.forEach((crumb, index) => {
        if (index > 0) {
          items.push(
            h(
              'span',
              { key: `sep-${index}`, 'aria-hidden': 'true', style: { color: T.text3, fontSize: fs('meta') } },
              '/',
            ),
          );
        }
        const label = text(crumb && crumb.label) || '—';
        if (crumb && crumb.onClick) {
          items.push(
            h(
              'button',
              {
                key: `crumb-${index}`,
                type: 'button',
                onClick: crumb.onClick,
                title: label,
                className: `${PREFIX}-link`,
                style: {
                  font: 'inherit',
                  fontSize: fs('body'),
                  fontWeight: 600,
                  color: T.text2,
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  maxWidth: 240,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
              },
              label,
            ),
          );
        } else {
          items.push(
            h(
              'span',
              {
                key: `crumb-${index}`,
                'aria-current': 'page',
                className: `${PREFIX}-wrap`,
                style: { fontSize: fs('body'), fontWeight: 600, color: T.text, minWidth: 0 },
              },
              label,
            ),
          );
        }
      });
      return h(
        'nav',
        {
          'aria-label': t('crumb_board'),
          style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', minWidth: 0 },
        },
        items,
      );
    }

    /** The uppercase "stale" marker shared by the board and track pages. */
    function staleBadge(t) {
      return h(
        'span',
        {
          title: t('stale_hint'),
          style: {
            fontSize: fs('meta'),
            fontWeight: 600,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
            padding: '0 5px',
            borderRadius: 4,
            border: `1px solid ${T.red}`,
            color: T.red,
            whiteSpace: 'nowrap',
          },
        },
        t('stale'),
      );
    }

    /**
     * Kind chips above a track's cards: "All" plus only the kinds that track
     * really contains. Purely a client-side view filter.
     */
    function KindFilter(props) {
      const t = props.t;
      const value = text(props.value);
      const chip = (kind, label) =>
        h(
          'button',
          {
            key: kind || 'all',
            type: 'button',
            'data-kind': kind,
            'aria-pressed': value === kind ? 'true' : 'false',
            onClick: () => props.onChange(kind),
            style: buttonStyle(value === kind),
          },
          label,
        );
      return h(
        'div',
        {
          role: 'group',
          'aria-label': t('kind_filter_label'),
          style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 9 },
        },
        chip('', t('kind_filter_all')),
        list(props.kinds).map((kind) => chip(kind, kindLabel(t, kind))),
      );
    }

    /**
     * Newest-first history events. `titleOf` names the node (track page) and the
     * dwell time of a status change is measured against the next older entry; an
     * `edited` event has no `from` → `to` and no dwell, it just names the fields
     * it changed in its summary. `eventsTotal` is how many events the log ever
     * accepted; once it exceeds the kept list the footer says how many oldest
     * entries the 200-event cap dropped.
     */
    function HistoryList(props) {
      const t = props.t;
      const now = props.now;
      // Board-wide numbers: the route ships only the newest 20 events, so the
      // kept count comes from the payload, not from this filtered list.
      const kept = numOr(props.eventsKept, list(props.events).filter(record).length);
      const seen = numOr(props.eventsTotal, kept);
      const trimmed = seen > kept ? seen - kept : 0;
      const ordered = list(props.events)
        .filter(record)
        .map((event, index) => ({ event, index, at: Date.parse(text(event.at)) }))
        .sort((left, right) => {
          const leftAt = Number.isFinite(left.at) ? left.at : 0;
          const rightAt = Number.isFinite(right.at) ? right.at : 0;
          return rightAt - leftAt || right.index - left.index;
        })
        .slice(0, HISTORY_LIMIT);

      const rows = [];
      ordered.forEach((entry, index) => {
        const event = entry.event;
        const older = ordered[index + 1];
        const when = ageText(Number.isFinite(entry.at) ? Math.max(0, now - entry.at) : NaN, t);
        const from = text(event.from);
        const to = text(event.to);
        const who = typeof props.titleOf === 'function' ? text(props.titleOf(text(event.node))) : '';
        // An edit is not a status transition, so it has no dwell to report.
        const isEdited = text(event.kind) === 'edited';
        const dwell =
          !isEdited && older && Number.isFinite(entry.at) && Number.isFinite(older.at)
            ? ageText(Math.max(0, entry.at - older.at), t)
            : '';
        rows.push(
          h(
            'li',
            {
              key: `${text(event.node)}-${text(event.at)}-${index}`,
              style: {
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'baseline',
                gap: 5,
                padding: '3px 0',
                fontSize: fs('meta'),
                lineHeight: 1.5,
                color: T.text2,
                borderTop: index === 0 ? 'none' : `1px solid ${T.border}`,
              },
            },
            h('span', { style: { color: T.text3, fontSize: fs('meta'), whiteSpace: 'nowrap', ...NUM } }, when || '—'),
            h('span', { 'aria-hidden': 'true', style: { color: T.text3 } }, '·'),
            who ? h('span', { className: `${PREFIX}-wrap`, style: { fontWeight: 600, color: T.text, minWidth: 0 } }, who) : null,
            who ? h('span', { 'aria-hidden': 'true', style: { color: T.text3 } }, '·') : null,
            from && to
              ? h(
                  'span',
                  { style: { whiteSpace: 'nowrap' } },
                  h(
                    'span',
                    from === 'deleted' ? { style: { color: T.text3 } } : null,
                    statusLabel(t, from),
                  ),
                  ' → ',
                  h(
                    'span',
                    to === 'deleted' ? { style: { color: T.text3 } } : null,
                    statusLabel(t, to),
                  ),
                )
              : null,
            h(
              'span',
              { className: `${PREFIX}-wrap`, style: { flex: 1, minWidth: 60, color: T.text2 } },
              text(event.summary) || '—',
            ),
            dwell
              ? h(
                  'span',
                  { style: { color: T.text3, whiteSpace: 'nowrap', fontSize: fs('meta') } },
                  tpl(t('history_dwell'), { age: dwell }),
                )
              : null,
          ),
        );
      });

      return h(
        'div',
        { style: { minWidth: 0 } },
        rows.length
          ? h('ul', { style: { listStyle: 'none', margin: 0, padding: 0 } }, rows)
          : h(
              'div',
              { className: `${PREFIX}-wrap`, style: { fontSize: fs('meta'), color: T.text3, lineHeight: 1.5 } },
              t(props.emptyKey || 'history_empty_track'),
            ),
        trimmed > 0
          ? h(
              'div',
              {
                className: `${PREFIX}-wrap`,
                'data-history-trim': 'true',
                style: { fontSize: fs('meta'), color: T.text3, lineHeight: 1.5, marginTop: 6 },
              },
              tpl(t('history_trimmed'), { kept, total: seen, dropped: trimmed }),
            )
          : null,
      );
    }

    /* ----------------------------- the one layer ----------------------------- */

    /**
     * One section of the object a layer shows: a node's detail, comments, next
     * step, relations and history, or a track's history. It is a card on the
     * sunken layer, indented one step, so it reads as content *of* the object
     * card above it and never as loose page copy (#73).
     */
    function SectionCard(props) {
      const head = [];
      if (props.title) {
        head.push(h('span', { key: 'title', style: metaLabelStyle() }, props.title));
        if (props.meta) {
          head.push(
            h('span', { key: 'meta', style: { fontSize: fs('meta'), color: T.text3, ...NUM } }, props.meta),
          );
        }
        head.push(h('span', { key: 'gap', style: { flex: 1 } }));
        if (props.actions) {
          head.push(
            h('span', { key: 'actions', style: { display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 } }, props.actions),
          );
        }
      }
      const children = [];
      if (head.length) {
        children.push(
          h(
            'div',
            {
              key: 'head',
              style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', marginBottom: 6 },
            },
            head,
          ),
        );
      }
      children.push(h('div', { key: 'body', style: { minWidth: 0 } }, props.children));
      return h(
        'section',
        {
          'data-section': props.id,
          'aria-label': props.title || undefined,
          className: `${PREFIX}-section`,
          style: {
            boxSizing: 'border-box',
            minWidth: 0,
            background: T.sunken,
            border: `1px solid ${T.border}`,
            borderRadius: 8,
            padding: '12px 14px',
            marginLeft: 12,
            marginBottom: 12,
          },
        },
        children,
      );
    }

    /**
     * The node page's field editor (#81): title, summary, next, status and kind,
     * posted to `POST /exp-board/node/update`.
     *
     * The server route is the only authority. The form refuses the two drafts
     * that are certainly invalid before sending (an empty title, a summary over
     * 280 characters) and otherwise sends only the fields that differ from the
     * card it opened on, so an untouched empty summary is never mistaken for a
     * request to clear a required field. A successful save hands the stored node
     * back to the page for the optimistic paint; a failed one keeps the form and
     * the server's message on screen.
     */
    function NodeFieldEditor(props) {
      const t = props.t;
      const node = record(props.node) || {};
      const nodeId = text(node.id);
      const originalTitle = text(node.title);
      const originalSummary = text(node.summary);
      const originalNext = text(node.next);
      const originalStatus = normalizeStatus(node.status);
      const originalKind = kindOf(node);

      const [titleDraft, setTitleDraft] = React.useState(originalTitle);
      const [summaryDraft, setSummaryDraft] = React.useState(originalSummary);
      const [nextDraft, setNextDraft] = React.useState(originalNext);
      const [statusDraft, setStatusDraft] = React.useState(originalStatus);
      const [kindDraft, setKindDraft] = React.useState(originalKind);
      const [saving, setSaving] = React.useState(false);
      const [error, setError] = React.useState('');
      const [titleError, setTitleError] = React.useState('');

      const summaryOver = summaryDraft.length > MAX_SUMMARY;
      const changes = {};
      if (titleDraft !== originalTitle) changes.title = titleDraft;
      if (summaryDraft !== originalSummary) changes.summary = summaryDraft;
      if (nextDraft !== originalNext) changes.next = nextDraft;
      if (statusDraft !== originalStatus) changes.status = statusDraft;
      if (kindDraft !== originalKind) changes.kind = kindDraft;
      const dirty = Object.keys(changes).length > 0;

      const inputStyle = {
        font: 'inherit',
        fontSize: fs('body'),
        lineHeight: '20px',
        padding: '4px 7px',
        borderRadius: 6,
        border: `1px solid ${T.border}`,
        background: T.bg,
        color: T.text,
        width: '100%',
        boxSizing: 'border-box',
      };

      const save = async () => {
        if (saving || !nodeId) return;
        if (titleDraft.trim() === '') {
          setTitleError(t('edit_title_required'));
          return;
        }
        setTitleError('');
        if (summaryOver || !dirty) return;
        setSaving(true);
        setError('');
        try {
          const payload = await postJson(NODE_UPDATE_ROUTE, { node: nodeId, ...changes });
          const updated = record(payload) && record(payload.node) ? payload.node : null;
          if (!updated) throw new Error(t('error_generic'));
          if (typeof props.onSaved === 'function') props.onSaved(updated);
        } catch (fetchError) {
          setError(text(fetchError && fetchError.message) || String(fetchError));
        } finally {
          setSaving(false);
        }
      };

      const cancel = () => {
        if (saving) return;
        if (typeof props.onCancel === 'function') props.onCancel();
      };

      const field = (label, control) =>
        h(
          'label',
          { style: { display: 'grid', gap: 4, fontSize: fs('meta'), color: T.text2, minWidth: 0 } },
          h('span', { style: { fontWeight: 600 } }, label),
          control,
        );

      const chip = (key, label, selected, onClick) =>
        h(
          'button',
          {
            key,
            type: 'button',
            'aria-pressed': selected ? 'true' : 'false',
            onClick,
            style: buttonStyle(selected),
          },
          label,
        );

      return h(
        'section',
        {
          'data-node-edit-form': 'true',
          onKeyDown: (event) => {
            if (!event) return;
            if (event.key === 'Escape') {
              if (typeof event.preventDefault === 'function') event.preventDefault();
              cancel();
              return;
            }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              if (typeof event.preventDefault === 'function') event.preventDefault();
              void save();
            }
          },
          style: {
            display: 'grid',
            gap: 8,
            border: `1px solid ${T.border}`,
            borderRadius: 8,
            background: T.bg,
            padding: '12px 14px',
            marginBottom: 12,
          },
        },
        field(
          t('edit_title'),
          h('input', {
            type: 'text',
            value: titleDraft,
            maxLength: 160,
            'aria-label': t('edit_title'),
            onChange: (event) => {
              setTitleDraft(text(event && event.target && event.target.value));
              setTitleError('');
            },
            style: inputStyle,
          }),
        ),
        titleError
          ? h('div', { role: 'alert', style: { fontSize: fs('meta'), color: T.red } }, titleError)
          : null,
        field(
          t('edit_summary'),
          h('input', {
            type: 'text',
            value: summaryDraft,
            'aria-label': t('edit_summary'),
            onChange: (event) => setSummaryDraft(text(event && event.target && event.target.value)),
            style: inputStyle,
          }),
        ),
        h(
          'div',
          {
            'data-summary-count': String(summaryDraft.length),
            style: { fontSize: fs('meta'), color: summaryOver ? T.red : T.text3 },
          },
          tpl(t(summaryOver ? 'edit_summary_over' : 'edit_summary_count'), { n: summaryDraft.length }),
        ),
        field(
          t('edit_next'),
          h('input', {
            type: 'text',
            value: nextDraft,
            'aria-label': t('edit_next'),
            onChange: (event) => setNextDraft(text(event && event.target && event.target.value)),
            style: inputStyle,
          }),
        ),
        h(
          'div',
          {
            role: 'group',
            'aria-label': t('edit_status'),
            style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
          },
          h('span', { style: { fontSize: fs('meta'), color: T.text2, fontWeight: 600 } }, t('edit_status')),
          STATUSES.map((id) =>
            chip(`status-${id}`, statusWord(t, id), statusDraft === id, () => setStatusDraft(id)),
          ),
        ),
        h(
          'div',
          {
            role: 'group',
            'aria-label': t('edit_kind'),
            style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
          },
          h('span', { style: { fontSize: fs('meta'), color: T.text2, fontWeight: 600 } }, t('edit_kind')),
          [''].concat(KINDS).map((id) =>
            chip(`kind-${id || 'none'}`, id === '' ? t('edit_kind_none') : kindLabel(t, id), kindDraft === id, () =>
              setKindDraft(id),
            ),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 } },
          h(
            'button',
            {
              type: 'button',
              onClick: () => void save(),
              disabled: saving || !dirty,
              style: actionButton('primary', saving || !dirty),
              ...ACTION_FOCUS,
            },
            t('save'),
          ),
          h('button', { type: 'button', onClick: cancel, style: actionButton('secondary'), ...ACTION_FOCUS }, t('cancel')),
        ),
        h('div', { style: { fontSize: fs('meta'), color: T.text3 } }, t('edit_hint')),
        error
          ? h(
              'div',
              { role: 'alert', style: { fontSize: fs('meta'), color: T.red } },
              tpl(t('edit_failed'), { message: error }),
            )
          : null,
      );
    }

    /**
     * #86: the delete confirmation. A real modal, not `window.confirm`: the
     * title names the object, the body spells out how many cards and history
     * entries it takes with it, and the only two focusable controls are
     * Cancel and Delete. Escape cancels, focus starts on Cancel, Tab cycles
     * between the two buttons (the board behind the overlay is unreachable),
     * and a failed request leaves the dialog open with the Host's message.
     */
    function DeleteDialog(props) {
      const t = props.t;
      const target = record(props.target) || {};
      const kind = text(target.kind) === 'track' ? 'track' : 'node';
      const name = text(target.name) || text(target.id) || t(kind === 'track' ? 'untitled_track' : 'untitled_node');
      const id = text(target.id);
      const cards = numOr(target.cards, 0);
      const history = numOr(target.history, 0);
      const busy = props.busy === true;
      const cancelRef = React.useRef(null);
      const confirmRef = React.useRef(null);

      // Focus starts on Cancel, the safe choice.
      React.useEffect(() => {
        const element = cancelRef.current;
        if (element && typeof element.focus === 'function') element.focus();
      }, []);

      React.useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onKeyDown = (event) => {
          if (!event) return;
          if (event.key === 'Escape') {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            if (!busy && typeof props.onCancel === 'function') props.onCancel();
            return;
          }
          if (event.key !== 'Tab') return;
          // Only these two buttons exist inside the modal, so Tab can never
          // reach the page behind it.
          const items = [cancelRef.current, confirmRef.current].filter(Boolean);
          if (typeof event.preventDefault === 'function') event.preventDefault();
          if (items.length === 0) return;
          const active = typeof document.activeElement === 'undefined' ? null : document.activeElement;
          const current = items.indexOf(active);
          const step = event.shiftKey ? -1 : 1;
          const next = items[(current + step + items.length) % items.length];
          if (next && typeof next.focus === 'function') next.focus();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
      }, [busy, props.onCancel]);

      const title = tpl(t(kind === 'track' ? 'delete_dialog_track' : 'delete_dialog_card'), { name, title: name });
      const cardKey =
        kind === 'track'
          ? cards === 1
            ? 'delete_cards_one'
            : 'delete_cards_count'
          : cards === 1
            ? 'delete_cards_sub_one'
            : 'delete_cards_sub_count';
      const cardText = tpl(t(cardKey), { n: cards });
      const historyText = tpl(t(history === 1 ? 'delete_events_one' : 'delete_events_count'), { n: history });
      const impact = tpl(t('delete_impact'), { cards: cardText, events: historyText });
      const error = text(props.error);

      return h(
        'div',
        {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': `${PREFIX}-delete-title`,
          'data-delete-dialog': id,
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 1100,
            background: 'rgba(0, 0, 0, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            boxSizing: 'border-box',
          },
        },
        h('div', {
          key: 'backdrop',
          'aria-hidden': 'true',
          onClick: () => {
            if (!busy && typeof props.onCancel === 'function') props.onCancel();
          },
          style: { position: 'absolute', inset: 0 },
        }),
        h(
          'div',
          {
            key: 'panel',
            style: {
              position: 'relative',
              width: 'min(440px, 100%)',
              background: T.bg,
              color: T.text,
              border: `1px solid ${T.border}`,
              borderRadius: 10,
              boxShadow: '0 14px 40px rgba(0, 0, 0, 0.28)',
              padding: '16px 18px 14px',
              boxSizing: 'border-box',
              display: 'grid',
              gap: 9,
            },
          },
          h(
            'div',
            { id: `${PREFIX}-delete-title`, style: { fontSize: fs('heading'), fontWeight: 600 } },
            title,
          ),
          h('div', { style: { fontSize: fs('body'), color: T.text2, lineHeight: 1.5 } }, impact),
          h('div', { style: { fontSize: fs('meta'), color: T.text3 } }, t('delete_no_undo')),
          error
            ? h(
                'div',
                { role: 'alert', 'data-delete-error': 'true', style: { fontSize: fs('meta'), color: T.danger } },
                tpl(t('delete_failed'), { message: error }),
              )
            : null,
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
            h(
              'button',
              {
                ref: cancelRef,
                autoFocus: true,
                type: 'button',
                onClick: () => {
                  if (!busy && typeof props.onCancel === 'function') props.onCancel();
                },
                disabled: busy,
                style: actionButton('secondary', busy),
                ...ACTION_FOCUS,
              },
              t('cancel'),
            ),
            h(
              'button',
              {
                ref: confirmRef,
                type: 'button',
                onClick: () => {
                  if (!busy && typeof props.onConfirm === 'function') props.onConfirm();
                },
                disabled: busy,
                style: dangerButton(busy),
                ...ACTION_FOCUS,
              },
              t('delete_confirm'),
            ),
          ),
        ),
      );
    }

    /**
     * #82: the confirmation for one comment. The same modal rules as the card
     * dialog (#86) — Escape cancels, focus starts on Cancel, Tab cycles between
     * the two buttons — plus one extra line when the comment is an unread
     * `@agent` reminder, so deleting it also warns that the agent has not seen
     * it yet. A failed request keeps the dialog open with the Host's message.
     */
    function CommentDeleteDialog(props) {
      const t = props.t;
      const comment = record(props.comment) || {};
      const id = text(comment.id);
      const busy = props.busy === true;
      const cancelRef = React.useRef(null);
      const confirmRef = React.useRef(null);

      React.useEffect(() => {
        const element = cancelRef.current;
        if (element && typeof element.focus === 'function') element.focus();
      }, []);

      React.useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onKeyDown = (event) => {
          if (!event) return;
          if (event.key === 'Escape') {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            if (!busy && typeof props.onCancel === 'function') props.onCancel();
            return;
          }
          if (event.key !== 'Tab') return;
          const items = [cancelRef.current, confirmRef.current].filter(Boolean);
          if (typeof event.preventDefault === 'function') event.preventDefault();
          if (items.length === 0) return;
          const active = typeof document.activeElement === 'undefined' ? null : document.activeElement;
          const current = items.indexOf(active);
          const step = event.shiftKey ? -1 : 1;
          const next = items[(current + step + items.length) % items.length];
          if (next && typeof next.focus === 'function') next.focus();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
      }, [busy, props.onCancel]);

      const error = text(props.error);

      return h(
        'div',
        {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': `${PREFIX}-comment-delete-title`,
          'data-comment-delete-dialog': id,
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 1100,
            background: 'rgba(0, 0, 0, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            boxSizing: 'border-box',
          },
        },
        h('div', {
          key: 'backdrop',
          'aria-hidden': 'true',
          onClick: () => {
            if (!busy && typeof props.onCancel === 'function') props.onCancel();
          },
          style: { position: 'absolute', inset: 0 },
        }),
        h(
          'div',
          {
            key: 'panel',
            style: {
              position: 'relative',
              width: 'min(440px, 100%)',
              background: T.bg,
              color: T.text,
              border: `1px solid ${T.border}`,
              borderRadius: 10,
              boxShadow: '0 14px 40px rgba(0, 0, 0, 0.28)',
              padding: '16px 18px 14px',
              boxSizing: 'border-box',
              display: 'grid',
              gap: 9,
            },
          },
          h(
            'div',
            { id: `${PREFIX}-comment-delete-title`, style: { fontSize: fs('heading'), fontWeight: 600 } },
            t('delete_comment_dialog'),
          ),
          h('div', { style: { fontSize: fs('body'), color: T.text2, lineHeight: 1.5 } }, t('delete_comment_body')),
          props.unread === true
            ? h(
                'div',
                {
                  'data-comment-delete-warning': 'true',
                  style: { fontSize: fs('meta'), color: T.text2, lineHeight: 1.5, fontWeight: 600 },
                },
                t('delete_comment_unread'),
              )
            : null,
          error
            ? h(
                'div',
                { role: 'alert', 'data-comment-delete-error': 'true', style: { fontSize: fs('meta'), color: T.danger } },
                tpl(t('delete_comment_failed'), { message: error }),
              )
            : null,
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
            h(
              'button',
              {
                ref: cancelRef,
                autoFocus: true,
                type: 'button',
                onClick: () => {
                  if (!busy && typeof props.onCancel === 'function') props.onCancel();
                },
                disabled: busy,
                style: actionButton('secondary', busy),
                ...ACTION_FOCUS,
              },
              t('cancel'),
            ),
            h(
              'button',
              {
                ref: confirmRef,
                type: 'button',
                onClick: () => {
                  if (!busy && typeof props.onConfirm === 'function') props.onConfirm();
                },
                disabled: busy,
                style: dangerButton(busy),
                ...ACTION_FOCUS,
              },
              t('delete_confirm'),
            ),
          ),
        ),
      );
    }

    /**
     * The header every layer below the overview draws: the object's name, its own
     * actions, and one meta line whose slots always keep the same order — status
     * summary, count, age, staleness and, for a node, the track it belongs to.
     * Only the words and the actions change between a track and a node; the
     * boxes and their order do not (#90).
     */
    function LayerHeader(props) {
      const actions = list(props.actions).filter(Boolean);
      return h(
        'div',
        { style: { marginBottom: 10 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'flex-start', gap: 10 } },
          h(
            'div',
            { style: { flex: 1, minWidth: 0 } },
            h(
              'div',
              {
                className: `${PREFIX}-wrap`,
                style: { fontSize: fs('heading'), fontWeight: 600, color: T.text },
              },
              props.name,
            ),
            props.subtitle
              ? h(
                  'div',
                  {
                    className: `${PREFIX}-wrap`,
                    style: { fontSize: fs('meta'), color: T.text3, lineHeight: 1.5, marginTop: 2 },
                  },
                  props.subtitle,
                )
              : null,
          ),
          actions.length
            ? h(
                'div',
                { style: { display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 } },
                actions,
              )
            : null,
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 6 } },
          list(props.meta).filter(Boolean),
        ),
      );
    }

    /**
     * Every page below the board overview renders through this one component.
     *
     * A track root draws each top-level node of the track; a node root draws that
     * node. Below the roots there is no second layout: `NodeView` nests its own
     * sub-steps (depth only changes the card's background tier, padding, radius
     * and indent), the kind filter narrows the object's first tree level, and one
     * `EdgeLayer` draws an arrow for every visible parent → sub-step relation and
     * for every `depends_on` between two visible cards — at any depth, because
     * the pairs come from the same walk that draws the cards.
     *
     * `object.kind` decides two things only: what the header says and which node
     * or forest is the tree root. The object's own sections below the tree are
     * its content (a track has a history; a node also has detail, comments, next
     * and relations), drawn by the same `SectionCard` either way.
     */
    function LayerView(props) {
      const t = props.t;
      const now = props.now;
      const object = record(props.object) || {};
      const isNode = text(object.kind) === 'node';
      const track = record(object.track) || {};
      const rootNode = isNode ? record(object.node) || {} : null;
      const trackId = text(track.id);
      const rootNodeId = rootNode ? text(rootNode.id) : '';
      const trackNodes = nodesOf(track);
      const forest = nodeForest(trackNodes);
      const treeIndex = indexForest(forest);
      const rootEntry = rootNodeId ? treeIndex.get(rootNodeId) : null;

      // The kind filter narrows the object's first tree level — a track's roots,
      // or a node's direct sub-steps — and a matching card keeps its whole
      // subtree. The choice is view state; it never reaches the board data.
      const [localKind, setLocalKind] = React.useState('');
      const kindFilter = typeof props.kindFilter === 'string' ? props.kindFilter : localKind;
      const setKindFilter = typeof props.onKindFilter === 'function' ? props.onKindFilter : setLocalKind;
      // The node page's field editor is page state, not board data: closing it
      // or cancelling only throws the draft away (#81).
      const [editingFields, setEditingFields] = React.useState(false);
      // #83: opening a node page marks its newest comment as read in this
      // browser. The state bump repaints the cards in this same commit, so the
      // root card's dot turns hollow now instead of on the next poll.
      const [, setSeenVersion] = React.useState(0);
      const nodeCommentAt = isNode && rootNode ? latestCommentAt(rootNode) : '';
      React.useEffect(() => {
        if (!isNode || !rootNodeId || nodeCommentAt === '') return;
        if (writeSeenAt(rootNodeId, nodeCommentAt)) setSeenVersion((value) => value + 1);
      }, [isNode, rootNodeId, nodeCommentAt]);
      // The delete confirmation (#86) is page state too: opening it writes
      // nothing, Cancel closes it, and Escape never reaches the board.
      const [deleteOpen, setDeleteOpen] = React.useState(false);
      const [deleteBusy, setDeleteBusy] = React.useState(false);
      const [deleteError, setDeleteError] = React.useState('');
      const firstLevel = isNode ? (rootEntry ? rootEntry.children : []) : forest;
      const presentKinds = KINDS.filter((kind) => firstLevel.some((entry) => kindOf(entry.node) === kind));
      const activeKind = presentKinds.indexOf(kindFilter) >= 0 ? kindFilter : '';
      const shownFirstLevel = activeKind
        ? firstLevel.filter((entry) => kindOf(entry.node) === activeKind)
        : firstLevel;
      // #77: one query for the whole board, narrowed on this page to the hits
      // plus their ancestors (the path to a nested hit). The kind filter above
      // still applies first, so the two compose instead of overriding.
      const searchQuery = text(props.searchQuery).trim();
      const needle = searchQuery.toLowerCase();
      const trackHits = needle ? searchTrack(track, needle) : null;
      const insideRoot = Object.create(null);
      if (isNode && rootEntry) {
        const mark = (entry) => {
          if (!entry) return;
          insideRoot[entry.id] = true;
          entry.children.forEach(mark);
        };
        mark(rootEntry);
      }
      const searchMatches = Object.create(null);
      const searchKeep = Object.create(null);
      let searchCount = 0;
      if (trackHits) {
        Object.keys(trackHits.matches).forEach((id) => {
          if (isNode && !insideRoot[id]) return;
          searchMatches[id] = true;
          searchCount += 1;
        });
        const keepPath = (id, guard) => {
          if (!id || guard > 256 || searchKeep[id]) return;
          if (isNode && !insideRoot[id]) return;
          searchKeep[id] = true;
          if (isNode && id === rootNodeId) return;
          const entry = treeIndex.get(id);
          const parent = entry ? text(entry.parent) : '';
          if (parent && parent !== id) keepPath(parent, guard + 1);
        };
        Object.keys(searchMatches).forEach((id) => keepPath(id, 0));
      }
      const searching = Boolean(trackHits);
      const keepEntry = (entry) => !searching || searchKeep[entry.id] === true;
      // The tree root is the only thing this branch picks: a track starts from
      // its forest, a node from itself.
      const roots = isNode
        ? rootEntry && keepEntry(rootEntry)
          ? [rootEntry]
          : []
        : shownFirstLevel.filter(keepEntry);
      const rootIds = roots.map((entry) => entry.id);
      // Roots open one level on arrival — exactly what the node page has always
      // shown — and the rest of the chain is one click away, so a deep track does
      // not unroll whole.
      const [expandedIds, setExpandedIds] = React.useState(rootIds);
      const rootSignature = rootIds.join('|');
      React.useEffect(() => {
        setExpandedIds((current) => {
          const kept = current.filter((id) => rootIds.indexOf(id) >= 0);
          rootIds.forEach((id) => {
            if (kept.indexOf(id) < 0) kept.push(id);
          });
          const same = kept.length === current.length && kept.every((id, index) => id === current[index]);
          return same ? current : kept;
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [rootSignature]);

      const toggleExpanded = (nodeId) =>
        setExpandedIds((current) =>
          current.indexOf(nodeId) >= 0
            ? current.filter((each) => each !== nodeId)
            : current.concat(nodeId),
        );

      // Walk exactly what the cards draw: a collapsed card hides its subtree, so
      // no arrow is ever routed to a card that is not on the page. Under a
      // query every card on a path to a hit is open, and only that path is kept.
      const childrenFor = (entry) => {
        const base = isNode && entry === rootEntry ? shownFirstLevel : entry.children;
        return searching ? base.filter((child) => searchKeep[child.id] === true) : base;
      };
      const isOpenEntry = (entry) =>
        searching ? childrenFor(entry).length > 0 : expandedIds.indexOf(entry.id) >= 0;
      const visible = [];
      const visit = (entry, parentId, depth) => {
        visible.push({ entry, parentId, depth });
        if (!isOpenEntry(entry)) return;
        childrenFor(entry).forEach((child) => visit(child, entry.id, depth + 1));
      };
      roots.forEach((entry) => visit(entry, '', 0));
      const visibleIds = Object.create(null);
      visible.forEach((each) => {
        visibleIds[each.entry.id] = true;
      });

      // One arrow per relation the reader can see: the containing card → its
      // sub-step, and dependency → dependent. A relation that is both is drawn
      // once — the containing arrow already says where the card hangs.
      const pairs = [];
      const seenPairs = Object.create(null);
      const addPair = (fromId, toId, sourceKey, route) => {
        if (!fromId || !toId || fromId === toId) return;
        const key = `${fromId}>${toId}`;
        if (seenPairs[key]) return;
        seenPairs[key] = true;
        pairs.push([fromId, toId, sourceKey, route]);
      };
      visible.forEach((each) => {
        if (each.parentId) addPair(each.parentId, each.entry.id, `foot:${each.parentId}`, 'nested');
      });
      visible.forEach((each) => {
        list(each.entry.node.depends_on).forEach((id) => {
          const sourceId = text(id);
          if (!visibleIds[sourceId]) return;
          // `auto`: stacked when the dependency sits above the dependent,
          // otherwise the lateral route back up (see useEdgePaths).
          addPair(sourceId, each.entry.id, '', 'auto');
        });
      });

      const statusOf = Object.create(null);
      visible.forEach((each) => {
        statusOf[each.entry.id] = normalizeStatus(each.entry.node.status);
      });
      const anchors = React.useRef(Object.create(null));
      const registerAnchor = (nodeId, part, element) => {
        if (!nodeId) return;
        const key = part === 'foot' ? `foot:${nodeId}` : nodeId;
        if (element) anchors.current[key] = element;
        else delete anchors.current[key];
      };
      const treeRef = React.useRef(null);
      const signature = [
        visible.map((each) => `${each.entry.id}:${each.depth}`).join('|'),
        pairs.map((pair) => `${pair[0]}>${pair[1]}`).join('|'),
      ].join(';');
      const paths = useEdgePaths(treeRef, anchors, pairs, signature);

      /* ------------------------- created-card feedback ------------------------ */

      const [addingCard, setAddingCard] = React.useState(false);
      const [createdCard, setCreatedCard] = React.useState(null);
      const [highlightId, setHighlightId] = React.useState('');
      const [confirmation, setConfirmation] = React.useState(null);
      const [confirmationFading, setConfirmationFading] = React.useState(false);
      const highlightTimer = React.useRef(0);
      const confirmationTimer = React.useRef(0);
      const confirmationFadeTimer = React.useRef(0);
      const highlightedCard = React.useRef('');
      // The POST response names the new node, but the board only contains it on
      // the next refresh. Mark and scroll once that payload lands, then let the
      // outline fade after two seconds.
      const createdPresent = Boolean(
        createdCard && trackNodes.some((node) => text(node.id) === createdCard.id),
      );
      React.useEffect(() => {
        if (!createdCard || !createdPresent) return;
        if (highlightedCard.current === createdCard.id) return;
        highlightedCard.current = createdCard.id;
        setHighlightId(createdCard.id);
        const element = anchors.current[createdCard.id];
        if (element && typeof element.scrollIntoView === 'function') {
          element.scrollIntoView({ block: 'center' });
        }
        if (highlightTimer.current) clearTimeout(highlightTimer.current);
        highlightTimer.current = setTimeout(() => {
          highlightTimer.current = 0;
          setHighlightId('');
        }, 2000);
      }, [createdCard, createdPresent]);
      React.useEffect(
        () => () => {
          if (highlightTimer.current) clearTimeout(highlightTimer.current);
          if (confirmationTimer.current) clearTimeout(confirmationTimer.current);
          if (confirmationFadeTimer.current) clearTimeout(confirmationFadeTimer.current);
        },
        [],
      );

      const cardCreated = (result) => {
        setAddingCard(false);
        if (typeof props.onRefresh === 'function') props.onRefresh();
        const created = record(result) && record(result.node) ? record(result.node) : null;
        const id = created ? text(created.id) : '';
        if (!id) return;
        const card = { id, title: text(created.title) || id };
        highlightedCard.current = '';
        setHighlightId('');
        setCreatedCard(card);
        setConfirmation(card);
        setConfirmationFading(false);
        if (confirmationTimer.current) clearTimeout(confirmationTimer.current);
        if (confirmationFadeTimer.current) clearTimeout(confirmationFadeTimer.current);
        confirmationTimer.current = setTimeout(() => {
          confirmationTimer.current = 0;
          setConfirmationFading(true);
          confirmationFadeTimer.current = setTimeout(() => {
            confirmationFadeTimer.current = 0;
            setConfirmation(null);
          }, 400);
        }, 5000);
      };

      /* -------------------------------- header -------------------------------- */

      const name = isNode
        ? text(rootNode.title) || rootNodeId || t('untitled_node')
        : text(track.name) || trackId || t('untitled_track');
      const goal = isNode ? '' : text(track.goal);
      const status = isNode ? normalizeStatus(rootNode.status) : '';
      const updatedAt = isNode
        ? text(rootNode.updated_at)
        : text(track.updated_at) || text(props.boardUpdatedAt);
      const updatedAge = numOr(ageOf(updatedAt, now), null);
      const updated = ageText(updatedAge, t);
      const stale = updatedAge !== null && updatedAge > STALE_MS;
      const created = isNode ? ageText(numOr(ageOf(rootNode.created_at, now), null), t) : '';
      const tally = { done: 0, active: 0, blocked: 0, todo: 0 };
      trackNodes.forEach((node) => {
        tally[normalizeStatus(node.status)] += 1;
      });
      const subStepCount = rootEntry ? rootEntry.children.length : 0;
      const trackName = text(track.name) || trackId || t('untitled_track');
      const addCardLabel = tpl(t('add_card_in'), { name });
      const editFieldsLabel = tpl(t('edit_fields_in'), { title: name });

      /* ------------------------------ delete #86 ------------------------------ */

      // What the confirmation promises. A node takes its whole subtree with it;
      // a track takes every node it holds. The history count is what this page
      // can see (the Host serves the newest events), so it is an honest lower
      // bound rather than a silent guess.
      let deleteTarget = null;
      if (isNode && rootEntry) {
        const ids = [];
        const collect = (entry) => {
          ids.push(entry.id);
          list(entry.children).forEach(collect);
        };
        collect(rootEntry);
        deleteTarget = {
          kind: 'node',
          id: rootNodeId,
          name,
          cards: ids.length - 1,
          history: list(props.events).filter((event) => record(event) && ids.indexOf(text(event.node)) >= 0).length,
          body: { node: rootNodeId },
        };
      } else if (!isNode) {
        deleteTarget = {
          kind: 'track',
          id: trackId,
          name,
          cards: trackNodes.length,
          history: list(props.events).filter((event) => record(event) && text(event.track) === trackId).length,
          body: { track: trackId, cascade: true },
        };
      }

      const openDelete = () => {
        setDeleteOpen(true);
        setDeleteError('');
      };

      const closeDelete = () => {
        if (deleteBusy) return;
        setDeleteOpen(false);
        setDeleteError('');
      };

      const confirmDelete = () => {
        if (deleteBusy || !deleteTarget) return;
        setDeleteBusy(true);
        setDeleteError('');
        postJson(DELETE_ROUTE, deleteTarget.body)
          .then((result) => {
            setDeleteBusy(false);
            setDeleteOpen(false);
            // The page the reader came from is one level up: a node returns to
            // its track, a track to the board. The board confirms the removal.
            if (typeof props.onDeleted === 'function') {
              props.onDeleted({ kind: deleteTarget.kind, id: deleteTarget.id, trackId, result });
            }
          })
          .catch((fetchError) => {
            setDeleteBusy(false);
            setDeleteError(text(fetchError && fetchError.message) || String(fetchError));
          });
      };

      const meta = [];
      if (isNode) {
        meta.push(
          h(
            'span',
            { key: 'status', style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: fs('meta') } },
            h('span', {
              'data-status': status,
              'aria-hidden': 'true',
              style: {
                width: 8,
                height: 8,
                borderRadius: 4,
                background: statusColor(status),
                display: 'inline-block',
              },
            }),
            h('span', { style: { color: T.text2, fontWeight: 600, whiteSpace: 'nowrap' } }, statusWord(t, status)),
          ),
        );
        meta.push(kindTag(t, rootNode));
        meta.push(
          h(
            'span',
            { style: { fontSize: fs('meta'), color: T.text3 } },
            tpl(t(subStepCount === 1 ? 'layer_substep_one' : 'layer_substep_count'), { n: subStepCount }),
          ),
        );
      } else {
        meta.push(h(Legend, { key: 'legend', t, counts: tally, inline: true, scale: props.scale }));
        meta.push(
          h(
            'span',
            { style: { fontSize: fs('meta'), color: T.text3 } },
            tpl(t(trackNodes.length === 1 ? 'node_one' : 'node_count'), { n: trackNodes.length }),
          ),
        );
      }
      if (created) {
        meta.push(h('span', { style: { fontSize: fs('meta'), color: T.text3, ...NUM } }, tpl(t('created_ago'), { age: created })));
      }
      if (updated) {
        meta.push(
          h('span', { style: { fontSize: fs('meta'), color: T.text3, ...NUM } }, tpl(t('updated_ago'), { age: updated })),
        );
      }
      if (stale) meta.push(staleBadge(t));
      if (isNode && trackId) {
        meta.push(
          h(
            'button',
            {
              key: 'track',
              type: 'button',
              onClick: props.onOpenTrack,
              title: tpl(t('open_track'), { name: trackName }),
              className: `${PREFIX}-link`,
              style: {
                font: 'inherit',
                fontSize: fs('meta'),
                color: T.text2,
                background: 'transparent',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
              },
            },
            trackName,
          ),
        );
      }

      const parentId = isNode ? text(rootNode.parent) : '';
      const parentNode =
        parentId && parentId !== rootNodeId
          ? trackNodes.filter((each) => text(each.id) === parentId)[0] || null
          : null;
      const parentTitle = parentNode ? text(parentNode.title) || parentId : '';
      const parentRow = parentId
        ? h(
            'div',
            {
              'data-node-parent-row': parentId,
              style: {
                display: 'flex',
                alignItems: 'baseline',
                gap: 6,
                flexWrap: 'wrap',
                fontSize: fs('meta'),
                color: T.text3,
                marginBottom: 10,
              },
            },
            parentNode
              ? h(
                  'button',
                  {
                    type: 'button',
                    'data-node-parent': parentId,
                    onClick: () => props.onOpenNode(parentId),
                    title: tpl(t('open_node'), { title: parentTitle }),
                    'aria-label': tpl(t('open_node'), { title: parentTitle }),
                    className: `${PREFIX}-link`,
                    style: {
                      font: 'inherit',
                      fontSize: fs('meta'),
                      color: T.text2,
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                    },
                  },
                  `${tpl(t('parent_of'), { title: parentTitle })} (`,
                  h('span', { style: { fontFamily: MONO, color: T.text3 } }, parentId),
                  ') \u2192',
                )
              : h('span', {}, tpl(t('parent_missing'), { id: parentId })),
          )
        : null;

      /* -------------------------------- the tree ------------------------------- */

      const tree =
        searching && searchCount === 0
          ? searchEmptyState(t, searchQuery)
          : visible.length
          ? h(
            'div',
            {
              ref: treeRef,
              'data-layer': 'tree',
              'data-layer-nodes': String(visible.length),
              'data-layer-edges': String(pairs.length),
              // Which status each planned arrow uses, in path order: the
              // measured paths below take the same order, so a test can check
              // the colour rule without a DOM.
              'data-layer-edge-sources': pairs.map((pair) => statusOf[pair[0]] || 'todo').join(','),
              'data-layer-pairs': pairs.map((pair) => `${pair[0]}>${pair[1]}`).join(','),
              className: `${PREFIX}-layer`,
              style: {
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                gap: LAYER_ROW_GAP,
                marginBottom: 14,
              },
            },
            pairs.length
              ? h(EdgeLayer, { edges: paths, dimmed: Boolean(props.actionableOnly), statusOf, expected: pairs.length })
              : null,
            roots.map((entry) =>
              h(NodeView, {
                key: entry.id,
                t,
                node: entry.node,
                children: childrenFor(entry),
                depth: 0,
                scale: props.scale,
                now,
                expanded: isOpenEntry(entry),
                isExpanded: (nodeId) => {
                  const nested = treeIndex.get(nodeId);
                  return nested ? isOpenEntry(nested) : false;
                },
                onToggleExpanded: toggleExpanded,
                wrap: true,
                dimmed: Boolean(props.actionableOnly),
                highlightId,
                searchKeep: searching ? searchKeep : undefined,
                searchMatches: searching ? searchMatches : undefined,
                subStepsMarker: isNode && entry === rootEntry,
                onOpen:
                  isNode || typeof props.onOpenNode !== 'function'
                    ? undefined
                    : () => props.onOpenNode(entry.id),
                onChildOpen:
                  typeof props.onOpenNode === 'function'
                    ? (childNode) => props.onOpenNode(text(childNode.id))
                    : undefined,
                nodeRef: (element) => registerAnchor(entry.id, 'card', element),
                footRef: (element) => registerAnchor(entry.id, 'foot', element),
                anchors: registerAnchor,
              }),
            ),
          )
        : h(
            'div',
            { style: { fontSize: fs('meta'), color: T.text3, marginBottom: 12 } },
            t('empty_track'),
          );

      /* ------------------------------- sections ------------------------------- */

      const sections = isNode
        ? h(NodeSections, {
            key: `sections-${rootNodeId}`,
            t,
            now,
            node: rootNode,
            track,
            tracks: props.tracks,
            events: props.events,
            eventsKept: props.eventsKept,
            eventsTotal: props.eventsTotal,
            onRefresh: props.onRefresh,
            onOpenNode: props.onOpenNode,
          })
        : h(
            SectionCard,
            { key: 'track-history', id: 'history', title: t('history_heading') },
            h(HistoryList, {
              t,
              now,
              events: list(props.events)
                .filter(record)
                .filter((event) => text(event.track) === trackId),
              eventsKept: props.eventsKept,
              eventsTotal: props.eventsTotal,
              titleOf: (nodeId) => {
                const hit = trackNodes.filter((node) => text(node.id) === text(nodeId))[0];
                return hit ? text(hit.title) || text(hit.id) : text(nodeId);
              },
              emptyKey: 'history_empty_track',
            }),
          );

      return h(
        'div',
        {},
        h(LayerHeader, {
          name,
          subtitle: goal ? `${t('goal')}: ${goal}` : '',
          actions: isNode
            ? [
                rootNodeId && !editingFields
                  ? h(
                      'button',
                      {
                        key: 'edit-fields',
                        type: 'button',
                        onClick: () => setEditingFields(true),
                        title: editFieldsLabel,
                        'aria-label': editFieldsLabel,
                        style: actionButton('primary'),
                        ...ACTION_FOCUS,
                      },
                      t('edit_fields'),
                    )
                  : null,
                deleteTarget
                  ? h(
                      'button',
                      {
                        key: 'delete-card',
                        type: 'button',
                        onClick: openDelete,
                        title: t('delete_card'),
                        'aria-label': t('delete_card'),
                        style: dangerButton(false),
                        ...ACTION_FOCUS,
                      },
                      t('delete_card'),
                    )
                  : null,
              ].filter(Boolean)
            : [
                h(
                  'button',
                  {
                    key: 'add-card',
                    type: 'button',
                    onClick: () => setAddingCard((open) => !open),
                    title: addCardLabel,
                    'aria-label': addCardLabel,
                    'aria-expanded': addingCard ? 'true' : 'false',
                    style: { ...buttonStyle(false), fontWeight: 600 },
                  },
                  `+ ${t('add_card')}`,
                ),
                deleteTarget
                  ? h(
                      'button',
                      {
                        key: 'delete-track',
                        type: 'button',
                        onClick: openDelete,
                        title: t('delete_track'),
                        'aria-label': t('delete_track'),
                        style: dangerButton(false),
                        ...ACTION_FOCUS,
                      },
                      t('delete_track'),
                    )
                  : null,
              ].filter(Boolean),
          meta,
        }),
        editingFields && isNode
          ? h(NodeFieldEditor, {
              key: `node-fields-${rootNodeId}`,
              t,
              node: rootNode,
              onCancel: () => setEditingFields(false),
              onSaved: (updated) => {
                setEditingFields(false);
                if (typeof props.onNodeSaved === 'function') props.onNodeSaved(updated);
              },
            })
          : null,
        parentRow,
        confirmation
          ? h(
              'div',
              {
                role: 'status',
                'data-card-created': confirmation.id,
                style: {
                  fontSize: fs('body'),
                  color: T.text2,
                  background: T.sunken,
                  border: `1px solid ${T.border}`,
                  borderRadius: 6,
                  padding: '5px 8px',
                  marginBottom: 9,
                  opacity: confirmationFading ? 0 : 1,
                  transition: 'opacity 400ms ease',
                },
              },
              tpl(t('card_created'), { id: confirmation.id, title: confirmation.title }),
            )
          : null,
        addingCard
          ? h(AddCardForm, {
              key: 'add-card-form',
              t,
              trackId,
              trackName: name,
              onCancel: () => setAddingCard(false),
              onCreated: cardCreated,
            })
          : null,
        presentKinds.length >= 2
          ? h(KindFilter, { key: 'kind-filter', t, kinds: presentKinds, value: activeKind, onChange: setKindFilter })
          : null,
        searching && searchCount > 0 ? searchHitsLine(t, searchQuery, searchCount) : null,
        tree,
        sections,
        deleteOpen && deleteTarget
          ? h(DeleteDialog, {
              key: 'delete-dialog',
              t,
              target: deleteTarget,
              busy: deleteBusy,
              error: deleteError,
              onCancel: closeDelete,
              onConfirm: confirmDelete,
            })
          : null,
      );
    }

    /**
     * Render a node's detail as elements: a ``` fence becomes a <pre><code>
     * block (an unclosed fence runs to the end), a GitHub-style pipe table (a
     * header row followed by a `|---|---|` delimiter row) becomes a <table>,
     * paired backticks become inline <code>, and every other character —
     * newlines and indentation included — stays text inside a pre-wrap chunk.
     * No HTML string is built.
     */
    function renderRichDetail(value, imageById, t, options) {
      // #92: the node page opens its inline images in a full-screen view. The
      // caller passes the opener; without one (a card's detail peek) the image
      // keeps its old new-tab behaviour.
      const opener = options && typeof options.onZoom === 'function' ? options.onZoom : null;
      // The host normalizes line endings, but a hand-edited state file must not
      // leave a stray \r at the end of a fence line or a block.
      const source = text(value).replace(/\r\n?/g, '\n');
      if (!source) return [];
      const lines = source.split('\n');
      const blocks = [];
      let blockIndex = 0;
      let pending = [];
      const inlinePattern = /`([^`\n]+)`/g;
      const imagePattern = /!\[([^\]]*)\]\(asset:([0-9a-f]{16})\)/g;

      // #68: inline links. Only http(s) becomes an anchor; every other scheme
      // (javascript:, data:, file:, protocol-relative //host and relative
      // paths) stays literal text. Fences never reach this function and inline
      // code is split out first, so code is never linkified.
      const linkStyle = {
        color: 'var(--dsw-static-blue-600, #2563eb)',
        textDecoration: 'underline',
        wordBreak: 'break-all',
        cursor: 'pointer',
      };
      const linkPattern = /\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s]+)/gi;
      const isWebLink = (url) => /^https?:\/\//i.test(text(url));
      const anchor = (url, label, key) =>
        h(
          'a',
          {
            key,
            href: url,
            target: '_blank',
            rel: 'noreferrer noopener',
            style: linkStyle,
          },
          label,
        );
      // Linkify one text run: `[label](url)` and bare URLs, with a trailing
      // `.`/`,`/`)` left as text. An image marker is left alone for the image
      // pass, so `![alt](url)` never turns into an anchor.
      const linkParts = (chunk, keyPrefix) => {
        const parts = [];
        let cursor = 0;
        let links = 0;
        linkPattern.lastIndex = 0;
        let match = linkPattern.exec(chunk);
        while (match) {
          const markdown = match[1] !== undefined;
          if (markdown && match.index > 0 && chunk[match.index - 1] === '!') {
            if (match.index - 1 > cursor) parts.push(chunk.slice(cursor, match.index - 1));
            parts.push(chunk.slice(match.index - 1, match.index + match[0].length));
            cursor = match.index + match[0].length;
            match = linkPattern.exec(chunk);
            continue;
          }
          if (match.index > cursor) parts.push(chunk.slice(cursor, match.index));
          if (markdown) {
            if (isWebLink(match[2])) parts.push(anchor(match[2], match[1], `${keyPrefix}-link-${links}`));
            else parts.push(match[0]);
            cursor = match.index + match[0].length;
          } else {
            const raw = match[3];
            const url = raw.replace(/[.,)]+$/u, '');
            parts.push(anchor(url, url, `${keyPrefix}-link-${links}`));
            const tail = raw.slice(url.length);
            if (tail) parts.push(tail);
            cursor = match.index + match[0].length;
          }
          links += 1;
          match = linkPattern.exec(chunk);
        }
        if (cursor < chunk.length) parts.push(chunk.slice(cursor));
        return parts;
      };

      // #76: `**bold**`, `*italic*` and `***both***` on one line. The scan runs
      // before linkParts so an emphasis span may wrap a link label; the span's
      // own text still goes through linkParts, and inline code is split out
      // before either runs, so code is never emphasised. An unmatched marker
      // (`2 * 3`, a lone `*`) stays literal text because only closed pairs match.
      const emphasisPattern = /\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
      const emphasisParts = (chunk, keyPrefix) => {
        const parts = [];
        let cursor = 0;
        let spans = 0;
        emphasisPattern.lastIndex = 0;
        let match = emphasisPattern.exec(chunk);
        while (match) {
          if (match.index > cursor) {
            linkParts(chunk.slice(cursor, match.index), `${keyPrefix}-e${spans}`).forEach((piece) => parts.push(piece));
          }
          const both = match[1] !== undefined;
          const strongOnly = match[2] !== undefined;
          const body = both ? match[1] : strongOnly ? match[2] : match[3];
          const inner = linkParts(body, `${keyPrefix}-e${spans}-body`);
          let rendered;
          if (both) {
            rendered = h(
              'strong',
              { key: `${keyPrefix}-b${spans}`, style: { fontWeight: 600 } },
              h('em', { key: `${keyPrefix}-bi${spans}`, style: { fontStyle: 'italic' } }, inner),
            );
          } else if (strongOnly) {
            rendered = h('strong', { key: `${keyPrefix}-b${spans}`, style: { fontWeight: 600 } }, inner);
          } else {
            rendered = h('em', { key: `${keyPrefix}-i${spans}`, style: { fontStyle: 'italic' } }, inner);
          }
          parts.push(rendered);
          spans += 1;
          cursor = match.index + match[0].length;
          match = emphasisPattern.exec(chunk);
        }
        if (cursor < chunk.length) {
          linkParts(chunk.slice(cursor), `${keyPrefix}-e${spans}`).forEach((piece) => parts.push(piece));
        }
        return parts;
      };

      // Paired backticks on one line become <code>; everything else is text.
      // Shared by the plain chunks and by table cells, so a cell reads like the
      // rest of the detail.
      const inlineParts = (chunk, keyPrefix) => {
        const parts = [];
        let cursor = 0;
        inlinePattern.lastIndex = 0;
        let match = inlinePattern.exec(chunk);
        while (match) {
          if (match.index > cursor) {
            emphasisParts(chunk.slice(cursor, match.index), `${keyPrefix}-t${cursor}`).forEach((piece) => parts.push(piece));
          }
          parts.push(
            h(
              'code',
              {
                key: `${keyPrefix}-inline-${match.index}`,
                style: {
                  fontFamily: MONO,
                  fontSize: 'inherit',
                  color: T.text,
                  background: T.sunken,
                  padding: '0 4px',
                },
              },
              match[1],
            ),
          );
          cursor = match.index + match[0].length;
          match = inlinePattern.exec(chunk);
        }
        if (cursor < chunk.length) {
          emphasisParts(chunk.slice(cursor), `${keyPrefix}-t${cursor}`).forEach((piece) => parts.push(piece));
        }
        return parts;
      };

      // GFM pipe-table helpers. A block is a table only when the header line is
      // followed by a delimiter row (pipes with only dashes and optional
      // colons); a line that merely contains `|` stays pre-wrap text otherwise.
      const splitCells = (line) => {
        const trimmed = line.trim();
        const body = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed;
        const inner = body.endsWith('|') && !body.endsWith('\\|') ? body.slice(0, -1) : body;
        // `\|` is a literal pipe inside a cell (GFM escape), so it neither
        // splits the row nor disappears from the rendered text.
        const cells = [];
        let current = '';
        for (let at = 0; at < inner.length; at += 1) {
          const ch = inner[at];
          if (ch === '\\' && inner[at + 1] === '|') {
            current += '|';
            at += 1;
            continue;
          }
          if (ch === '|') {
            cells.push(current.trim());
            current = '';
            continue;
          }
          current += ch;
        }
        cells.push(current.trim());
        return cells;
      };
      const delimiterCells = (line) => {
        if (line.indexOf('|') === -1) return null;
        const aligns = [];
        for (const cell of splitCells(line)) {
          const match = /^(:?)-+(:?)$/.exec(cell);
          if (!match) return null;
          aligns.push(match[1] && match[2] ? 'center' : match[2] ? 'right' : match[1] ? 'left' : null);
        }
        return aligns.length ? aligns : null;
      };
      const tableStart = (at) => {
        if (at + 1 >= lines.length) return null;
        const header = lines[at];
        if (header.indexOf('|') === -1) return null;
        const aligns = delimiterCells(lines[at + 1]);
        if (!aligns) return null;
        const rows = [];
        let cursor = at + 2;
        while (cursor < lines.length) {
          const candidate = lines[cursor];
          const trimmed = candidate.trim();
          if (!trimmed || candidate.indexOf('|') === -1) break;
          if (trimmed.startsWith('```')) break;
          rows.push(splitCells(candidate));
          cursor += 1;
        }
        return { header: splitCells(header), aligns, rows, next: cursor };
      };
      const tableBlock = (spec) => {
        const columns = Math.max(spec.header.length, spec.aligns.length);
        const cellStyle = (align) => ({
          border: `1px solid ${T.border}`,
          padding: '4px 8px',
          textAlign: align || 'left',
        });
        const renderRow = (cells, tag, rowKey) => {
          const out = [];
          for (let column = 0; column < columns; column += 1) {
            const value = cells[column] === undefined ? '' : cells[column];
            out.push(
              h(
                tag,
                { key: `${rowKey}-${column}`, style: cellStyle(spec.aligns[column]) },
                inlineParts(value, `${rowKey}-${column}`),
              ),
            );
          }
          return h('tr', { key: rowKey }, out);
        };
        const children = [h('thead', { key: 'head' }, renderRow(spec.header, 'th', 'head-row'))];
        if (spec.rows.length) {
          children.push(
            h(
              'tbody',
              { key: 'body' },
              spec.rows.map((cells, row) => renderRow(cells, 'td', `body-row-${row}`)),
            ),
          );
        }
        return h(
          'div',
          { key: `detail-table-${blockIndex}`, style: { overflowX: 'auto', margin: '4px 0' } },
          h(
            'table',
            { style: { borderCollapse: 'collapse', fontSize: fs('meta'), color: T.text } },
            children,
          ),
        );
      };

      // One run of inline content: inline `![alt](asset:<id>)` images render in
      // the flow (block, full width, no frame); any other Markdown image syntax
      // stays text, and paired backticks keep their inline-code treatment.
      // Shared by the plain blocks, headings and list items (#76), so a heading
      // or a bullet never swallows the code and image markers on its line.
      const flowParts = (chunk, keyPrefix) => {
        const parts = [];
        let cursor = 0;
        let imageKey = 0;
        imagePattern.lastIndex = 0;
        let match = imagePattern.exec(chunk);
        while (match) {
          if (match.index > cursor) {
            inlineParts(chunk.slice(cursor, match.index), `${keyPrefix}-t${cursor}`).forEach((piece) => parts.push(piece));
          }
          const alt = match[1];
          const id = match[2];
          const image = imageById ? imageById[id] : undefined;
          if (!image) {
            parts.push(
              h(
                'div',
                {
                  key: `${keyPrefix}-missing-${id}-${imageKey}`,
                  role: 'alert',
                  style: { fontSize: fs('meta'), color: T.red, margin: '6px 0' },
                },
                tpl(t('image_missing'), { id }),
              ),
            );
          } else {
            const label = text(image.label) || id;
            // #92: on the node page the image is its own control — focusable,
            // with Enter/Space as well as a click — and it hands the element
            // back so closing the view can return focus to this spot.
            const imageProps = {
              src: `/exp-board/asset?id=${id}`,
              alt: alt || label,
              title: opener ? t('zoom_image') : t('open_image'),
              loading: 'lazy',
              onClick: (event) => {
                if (opener) opener(image, event && event.currentTarget);
                else openAsset(id);
              },
              style: {
                display: 'block',
                maxWidth: '100%',
                height: 'auto',
                margin: '10px 0',
                cursor: 'zoom-in',
              },
            };
            if (opener) {
              imageProps.tabIndex = 0;
              imageProps.role = 'button';
              imageProps['aria-label'] = t('zoom_image');
              imageProps.onKeyDown = (event) => {
                if (!event) return;
                if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
                if (typeof event.preventDefault === 'function') event.preventDefault();
                opener(image, event.currentTarget);
              };
            }
            parts.push(
              h(
                'figure',
                { key: `${keyPrefix}-image-${id}-${imageKey}`, style: { margin: 0 } },
                h('img', imageProps),
                alt
                  ? h('figcaption', { style: { fontSize: fs('meta'), color: T.text2, marginTop: 3 } }, alt)
                  : null,
              ),
            );
          }
          imageKey += 1;
          cursor = match.index + match[0].length;
          match = imagePattern.exec(chunk);
        }
        if (cursor < chunk.length) {
          inlineParts(chunk.slice(cursor), `${keyPrefix}-t${cursor}`).forEach((piece) => parts.push(piece));
        }
        return parts;
      };

      // One text block: the pre-wrap wrapper keeps newlines and indentation, as
      // before; only the inline markers inside it are rendered.
      const plainBlock = (chunk) =>
        h(
          'div',
          { key: `detail-text-${blockIndex}`, style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } },
          flowParts(chunk, `detail-${blockIndex}`),
        );

      const flushPlain = () => {
        if (!pending.length) return;
        blocks.push(plainBlock(pending.join('\n')));
        pending = [];
        blockIndex += 1;
      };

      // #76: headings, lists, task lists and rules. The fence and pipe-table
      // checks still win over these, and a table cell only runs the inline
      // pass, so nothing below grows inside a table.
      const headingPattern = /^(#{1,3})\s+(.*)$/;
      const rulePattern = /^(?:-{3,}|\*{3,})$/;
      // A list line: an optional indent (2+ means the one nesting level this
      // supports), a bullet or an ordered marker, then one space.
      const listLinePattern = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
      const taskPattern = /^\[([ xX])\](?:\s+(.*))?$/;

      const listLine = (line) => {
        const match = listLinePattern.exec(line);
        if (!match) return null;
        const ordered = /\d/.test(match[2][0]);
        let content = match[3];
        let task = null;
        if (!ordered) {
          const box = taskPattern.exec(content);
          if (box) {
            task = box[1] !== ' ';
            content = box[2] === undefined ? '' : box[2];
          }
        }
        return { ordered, content, task, nested: match[1].length >= 2 };
      };

      // Consecutive list lines become one list; the first non-list line ends it.
      // A list only nests one level deep (this ticket's scope), so a deeper
      // indent still attaches to the current item, and a change of marker type
      // at the top level closes the list.
      const listStart = (at) => {
        const first = listLine(lines[at]);
        if (!first) return null;
        const items = [];
        let current = null;
        let cursor = at;
        while (cursor < lines.length) {
          const parsed = listLine(lines[cursor]);
          if (!parsed) break;
          if (!parsed.nested || !current) {
            if (parsed.ordered !== first.ordered) break;
            current = { ordered: parsed.ordered, task: parsed.task, content: parsed.content, children: [] };
            items.push(current);
          } else {
            const entry = { ordered: parsed.ordered, task: parsed.task, content: parsed.content, children: [] };
            const group = current.children[current.children.length - 1];
            if (group && group.ordered === parsed.ordered) group.items.push(entry);
            else current.children.push({ ordered: parsed.ordered, items: [entry] });
          }
          cursor += 1;
        }
        return { ordered: first.ordered, items, next: cursor };
      };

      // A task box is a picture, not a control: the board does not own the
      // checkbox state, the agent rewrites the `- [ ]` / `- [x]` marker.
      const taskBox = (done, key) =>
        h(
          'span',
          {
            key,
            role: 'img',
            'aria-label': done ? t('task_done') : t('task_todo'),
            'data-task': done ? 'done' : 'todo',
            style: {
              display: 'inline-block',
              width: 11,
              height: 11,
              marginRight: 5,
              lineHeight: '11px',
              textAlign: 'center',
              fontSize: 9,
              borderRadius: 2,
              border: `1px solid ${done ? T.text3 : T.border}`,
              background: done ? T.text3 : 'transparent',
              color: T.bg,
            },
          },
          done ? '\u2713' : '',
        );

      const listItemNode = (item, key) => {
        const children = [];
        if (item.task !== null) children.push(taskBox(item.task, `${key}-box`));
        flowParts(item.content, `${key}-c`).forEach((piece) => children.push(piece));
        item.children.forEach((group, groupAt) => {
          children.push(
            h(
              group.ordered ? 'ol' : 'ul',
              { key: `${key}-n${groupAt}`, style: { margin: '3px 0', paddingLeft: 18 } },
              group.items.map((child, childAt) => listItemNode(child, `${key}-n${groupAt}-${childAt}`)),
            ),
          );
        });
        return h('li', { key, style: { margin: '1px 0' } }, children);
      };

      const listBlock = (spec) =>
        h(
          spec.ordered ? 'ol' : 'ul',
          { key: `detail-list-${blockIndex}`, style: { margin: '4px 0', paddingLeft: 20 } },
          spec.items.map((item, at) => listItemNode(item, `detail-list-${blockIndex}-${at}`)),
        );

      // The board has one type scale, so the heading ladder is the existing
      // tokens: h1=heading, h2=title, h3=body, all at 600 weight.
      const HEADING_TOKENS = ['heading', 'title', 'body'];
      const headingBlock = (rank, content) =>
        h(
          `h${rank}`,
          {
            key: `detail-heading-${blockIndex}`,
            style: {
              fontSize: fs(HEADING_TOKENS[rank - 1] || 'body'),
              fontWeight: 600,
              lineHeight: 1.35,
              margin: '10px 0 4px',
              color: T.text,
            },
          },
          flowParts(content, `detail-heading-${blockIndex}`),
        );

      const ruleBlock = () =>
        h('hr', {
          key: `detail-rule-${blockIndex}`,
          style: { border: 'none', borderTop: `1px solid ${T.border}`, margin: '10px 0' },
        });

      let index = 0;
      while (index < lines.length) {
        const trimmed = lines[index].trim();
        if (trimmed.startsWith('```')) {
          flushPlain();
          const language = trimmed.slice(3).trim().split(/\s+/)[0].slice(0, 16);
          const content = [];
          index += 1;
          while (index < lines.length && lines[index].trim() !== '```') {
            content.push(lines[index]);
            index += 1;
          }
          if (index < lines.length) index += 1;
          const codeProps = {
            key: `detail-code-${blockIndex}`,
            style: { fontFamily: MONO, fontSize: 'inherit', whiteSpace: 'pre', color: T.text },
          };
          if (language) codeProps['data-lang'] = language;
          blocks.push(
            h(
              'pre',
              {
                key: `detail-pre-${blockIndex}`,
                style: {
                  fontFamily: MONO,
                  fontSize: fs('meta'),
                  whiteSpace: 'pre',
                  overflowX: 'auto',
                  tabSize: 2,
                  background: T.sunken,
                  border: `1px solid ${T.border}`,
                  borderRadius: 6,
                  padding: '8px 10px',
                  color: T.text,
                },
              },
              h('code', codeProps, content.join('\n')),
            ),
          );
          blockIndex += 1;
          continue;
        }
        const table = tableStart(index);
        if (table) {
          flushPlain();
          blocks.push(tableBlock(table));
          blockIndex += 1;
          index = table.next;
          continue;
        }
        const heading = headingPattern.exec(trimmed);
        if (heading) {
          flushPlain();
          blocks.push(headingBlock(heading[1].length, heading[2]));
          blockIndex += 1;
          index += 1;
          continue;
        }
        if (rulePattern.test(trimmed)) {
          flushPlain();
          blocks.push(ruleBlock());
          blockIndex += 1;
          index += 1;
          continue;
        }
        const list = listStart(index);
        if (list) {
          flushPlain();
          blocks.push(listBlock(list));
          blockIndex += 1;
          index = list.next;
          continue;
        }
        pending.push(lines[index]);
        index += 1;
      }
      flushPlain();
      return blocks;
    }

    /**
     * #92: one inline image, full screen. A fixed dialog over the page with the
     * dark backdrop, the image capped to the viewport, one meta line (label ·
     * node id · relative time) and a close button. Clicking the backdrop, the
     * close button or pressing Escape closes it; the caller restores the focus
     * it took from the image that opened the view.
     */
    function ImageOverlay(props) {
      const t = props.t;
      const image = record(props.image) || {};
      const id = text(image.id);
      const label = text(image.label) || t('image_generic');
      const added = ageText(numOr(ageOf(image.added_at, props.now), null), t);
      const meta = [label === id ? '' : label, id, added ? tpl(t('image_added_ago'), { age: added }) : '']
        .filter(Boolean)
        .join(' \u00b7 ');
      const onClose = props.onClose;
      const closeRef = React.useRef(null);

      // Put focus inside the modal as it opens; closing returns it to the image
      // that opened the view (the caller owns that half).
      React.useEffect(() => {
        const element = closeRef.current;
        if (element && typeof element.focus === 'function') element.focus();
      }, []);

      React.useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onKeyDown = (event) => {
          if (!event || event.key !== 'Escape') return;
          if (typeof event.preventDefault === 'function') event.preventDefault();
          onClose();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
      }, [onClose]);

      return h(
        'div',
        {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': label,
          'data-image-zoom': id,
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(0, 0, 0, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            boxSizing: 'border-box',
          },
        },
        h('div', {
          key: 'backdrop',
          'data-image-zoom-backdrop': 'true',
          'aria-hidden': 'true',
          onClick: onClose,
          style: { position: 'absolute', inset: 0, cursor: 'zoom-out' },
        }),
        h(
          'div',
          {
            key: 'content',
            style: {
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              maxWidth: '100%',
              maxHeight: '100%',
            },
          },
          h('img', {
            src: `/exp-board/asset?id=${id}`,
            alt: label,
            loading: 'eager',
            style: {
              display: 'block',
              maxWidth: '92vw',
              maxHeight: '88vh',
              objectFit: 'contain',
              background: 'transparent',
            },
          }),
          meta
            ? h(
                'div',
                {
                  style: {
                    fontSize: fs('meta'),
                    color: T.onSolid,
                    textAlign: 'center',
                    overflowWrap: 'anywhere',
                    opacity: 0.86,
                  },
                },
                meta,
              )
            : null,
        ),
        h(
          'button',
          {
            key: 'close',
            ref: closeRef,
            type: 'button',
            onClick: onClose,
            'aria-label': t('close_image'),
            title: t('close_image'),
            style: {
              position: 'absolute',
              top: 14,
              right: 16,
              width: 34,
              height: 34,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 17,
              border: '1px solid rgba(255, 255, 255, 0.32)',
              background: 'rgba(255, 255, 255, 0.14)',
              color: T.onSolid,
              fontSize: 18,
              lineHeight: 1,
              cursor: 'pointer',
            },
          },
          '\u2715',
        ),
      );
    }

    /**
     * The node object's own sections: detail (with its editor), comments, the
     * next step, its relations and its history. Every one of them is a
     * `SectionCard`, so a section looks the same on a node page as a track's
     * history looks on a track page — the layer draws the boxes, this component
     * only fills them (#73).
     */
    function NodeSections(props) {
      const t = props.t;
      const node = record(props.node) || {};
      const track = record(props.track) || {};
      const now = props.now;
      const status = normalizeStatus(node.status);
      const nodeId = text(node.id);
      const next = text(node.next);
      const detail = text(node.detail);
      const serverImages = list(node.images)
        .filter(record)
        .filter((image) => ASSET_ID.test(text(image.id)));
      // Newest first; a missing or unparseable timestamp keeps array order and
      // a newer array index wins so equal-timestamp comments stay newest-first.
      // #82: a comment deleted from this page is dropped locally right away, so
      // the row and the section's count disappear without waiting for the poll;
      // the next refresh brings the Host's list, which no longer has it either.
      const [removedComments, setRemovedComments] = React.useState([]);
      const comments = list(node.comments)
        .filter(record)
        .filter((comment) => removedComments.indexOf(text(comment.id)) < 0)
        .map((comment, index) => ({ comment, index }))
        .sort((left, right) => {
          const leftAt = Date.parse(text(left.comment.at));
          const rightAt = Date.parse(text(right.comment.at));
          const leftValue = Number.isFinite(leftAt) ? leftAt : -Infinity;
          const rightValue = Number.isFinite(rightAt) ? rightAt : -Infinity;
          if (leftValue !== rightValue) return rightValue - leftValue;
          return right.index - left.index;
        })
        .map((entry) => entry.comment);

      const [editingDetail, setEditingDetail] = React.useState(false);
      const [detailDraft, setDetailDraft] = React.useState(detail);
      const [savingDetail, setSavingDetail] = React.useState(false);
      const [detailError, setDetailError] = React.useState('');
      const [commentDraft, setCommentDraft] = React.useState('');
      const [postingComment, setPostingComment] = React.useState(false);
      const [commentError, setCommentError] = React.useState('');
      // #82: the comment whose confirmation is open, the one being deleted, and
      // the Host's refusal. All page state: nothing is written until Confirm.
      const [confirmingComment, setConfirmingComment] = React.useState(null);
      const [deletingComment, setDeletingComment] = React.useState('');
      const [deleteCommentError, setDeleteCommentError] = React.useState('');
      const commentRef = React.useRef(null);
      const detailRef = React.useRef(null);
      // #92: the inline image currently open in the full-screen view, plus the
      // element that opened it — closing returns focus to that exact image.
      const [zoomedImage, setZoomedImage] = React.useState(null);
      const zoomOrigin = React.useRef(null);
      const openZoom = (image, element) => {
        zoomOrigin.current = element || null;
        setZoomedImage(record(image) || null);
      };
      const closeZoom = () => {
        const element = zoomOrigin.current;
        zoomOrigin.current = null;
        setZoomedImage(null);
        if (element && typeof element.focus === 'function') element.focus();
      };

      // The editor opens at minHeight and then grows to the full draft size, so
      // a long detail never scrolls inside the textarea.
      React.useEffect(() => {
        if (!editingDetail) return;
        const element = detailRef.current;
        if (!element || !element.style) return;
        element.style.height = 'auto';
        element.style.height = `${element.scrollHeight}px`;
      }, [editingDetail]);

      // Images just uploaded from this page: shown immediately, without waiting
      // for the next poll. The server list wins once it carries the same id.
      const [localImages, setLocalImages] = React.useState([]);
      const [uploadingImages, setUploadingImages] = React.useState(false);
      const [imageError, setImageError] = React.useState('');
      const [imageNotice, setImageNotice] = React.useState('');
      const [orphansOpen, setOrphansOpen] = React.useState(false);
      const [removingImage, setRemovingImage] = React.useState('');

      const images = [
        ...localImages.filter((image) => !serverImages.some((server) => text(server.id) === text(image.id))),
        ...serverImages,
      ];
      const imageById = Object.create(null);
      images.forEach((image) => {
        imageById[text(image.id)] = image;
      });
      const segments = detailSegments(detail);
      const embeddedIds = Object.create(null);
      segments.forEach((segment) => {
        if (segment.type === 'image') embeddedIds[segment.id] = true;
      });
      const orphanImages = images.filter((image) => !embeddedIds[text(image.id)]);

      const entries = [];
      list(props.tracks).forEach((each) => {
        nodesOf(each).forEach((eachNode) => entries.push({ node: eachNode, track: each }));
      });
      const byId = Object.create(null);
      entries.forEach((entry) => {
        const id = text(entry.node.id);
        if (id) byId[id] = entry;
      });

      const depends = list(node.depends_on)
        .filter((id) => typeof id === 'string' && byId[id])
        .map((id) => byId[id]);
      const blocks = entries.filter((entry) => list(entry.node.depends_on).indexOf(nodeId) >= 0);
      const trackId = text(track.id);
      const link = (entry, key) => {
        const entryId = text(entry.node.id);
        const entryTitle = text(entry.node.title) || entryId;
        const entryTrackId = text(entry.track && entry.track.id);
        const entryTrackName = text(entry.track && entry.track.name) || entryTrackId;
        return h(
          'button',
          {
            key,
            type: 'button',
            onClick: () => props.onOpenNode(entryId),
            title: tpl(t('open_node'), { title: entryTitle }),
            className: `${PREFIX}-link`,
            style: {
              font: 'inherit',
              display: 'inline-flex',
              alignItems: 'baseline',
              gap: 5,
              maxWidth: '100%',
              fontSize: fs('meta'),
              color: T.text,
              background: T.bg,
              border: `1px solid ${T.border}`,
              borderRadius: 6,
              padding: '1px 7px',
              cursor: 'pointer',
            },
          },
          h(
            'span',
            {
              className: `${PREFIX}-wrap`,
              style: { minWidth: 0, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            },
            entryTitle,
          ),
          h('span', { style: { fontFamily: MONO, fontSize: fs('meta'), color: T.text3 } }, entryId),
          entryTrackId && entryTrackId !== trackId
            ? h(
                'span',
                {
                  style: {
                    fontSize: fs('meta'),
                    color: T.text3,
                    maxWidth: 92,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                },
                entryTrackName,
              )
            : null,
        );
      };

      const events = list(props.events)
        .filter(record)
        .filter((event) => text(event.node) === nodeId);

      const startEdit = () => {
        setDetailDraft(detail);
        setDetailError('');
        setEditingDetail(true);
      };

      const cancelEdit = () => {
        setEditingDetail(false);
        setDetailError('');
        setDetailDraft(detail);
      };

      const saveDetail = async () => {
        if (savingDetail || !nodeId) return;
        setSavingDetail(true);
        setDetailError('');
        try {
          await postJson('/exp-board/detail', { node: nodeId, detail: detailDraft });
          setEditingDetail(false);
          if (typeof props.onRefresh === 'function') props.onRefresh();
        } catch (error) {
          setDetailError(text(error && error.message) || String(error));
        } finally {
          setSavingDetail(false);
        }
      };

      /** Insert image syntax at the textarea cursor (falls back to the end). */
      const insertDetailSyntax = (snippets, anchor) => {
        if (snippets.length === 0) return;
        const block = snippets.join('\n');
        const field = anchor || detailRef.current;
        let cursor = 0;
        setDetailDraft((current) => {
          const value = text(current);
          const start = field && Number.isFinite(field.selectionStart) ? field.selectionStart : value.length;
          const end = field && Number.isFinite(field.selectionEnd) ? field.selectionEnd : value.length;
          const from = Math.max(0, Math.min(start, end));
          const to = Math.max(start, end);
          cursor = from + block.length;
          return `${value.slice(0, from)}${block}${value.slice(to)}`;
        });
        if (field) {
          setTimeout(() => {
            try {
              field.focus();
              field.setSelectionRange(cursor, cursor);
              if (field.style) {
                field.style.height = 'auto';
                field.style.height = `${field.scrollHeight}px`;
              }
            } catch (error) {
              /* a stub textarea still received the syntax */
            }
          }, 0);
        }
      };

      /**
       * Validate files in the browser first, then upload one by one and insert
       * every returned asset id in one block at the cursor. A rejected file
       * never reaches the route; a failed upload leaves the text untouched.
       */
      const uploadImages = async (files, anchor) => {
        if (uploadingImages || !nodeId) return;
        const list = Array.from(files || []).filter(Boolean);
        if (list.length === 0) return;
        if (images.length >= MAX_IMAGES) {
          setImageNotice('');
          setImageError(t('image_limit'));
          return;
        }
        const candidates = [];
        for (const file of list) {
          if (!IMAGE_TYPES.includes(text(file.type).toLowerCase())) {
            setImageError(t('image_bad_type'));
            continue;
          }
          if (Number(file.size) > MAX_IMAGE_BYTES) {
            setImageError(tpl(t('image_too_large'), { name: text(file.name) || t('image_default_label') }));
            continue;
          }
          candidates.push(file);
        }
        if (candidates.length === 0) return;
        if (images.length + candidates.length > MAX_IMAGES) {
          setImageNotice('');
          setImageError(t('image_limit'));
          return;
        }

        setUploadingImages(true);
        setImageError('');
        setImageNotice('');
        const snippets = [];
        let totalCount = images.length;
        try {
          for (const file of candidates) {
            try {
              const data = await dataUrlOf(file);
              const label = imageLabelOf(file, t('image_default_label'));
              const payload = await postJson('/exp-board/image', { node: nodeId, data, label });
              const image = record(payload && payload.image);
              const id = text(image && image.id);
              if (!ASSET_ID.test(id)) throw new Error('the image route returned no asset id');
              const count = Number(payload && payload.count);
              if (Number.isInteger(count) && count >= 0) totalCount = count;
              snippets.push(`![${label}](asset:${id})`);
              setLocalImages((current) => [
                {
                  id,
                  label: text(image.label) || label,
                  added_at: text(image.added_at),
                },
                ...current.filter((each) => text(each.id) !== id),
              ]);
            } catch (error) {
              setImageError(tpl(t('image_upload_failed'), { message: text(error && error.message) || String(error) }));
              break;
            }
          }
        } finally {
          setUploadingImages(false);
        }
        if (snippets.length === 0) return;
        insertDetailSyntax(snippets, anchor);
        setImageNotice(
          tpl(t(snippets.length === 1 ? 'image_added_one' : 'image_added'), {
            n: snippets.length,
            total: totalCount,
            max: MAX_IMAGES,
          }),
        );
      };

      const removeOrphanImage = async (id) => {
        if (removingImage || !nodeId) return;
        setRemovingImage(id);
        setImageError('');
        try {
          await postJson('/exp-board/image/remove', { node: nodeId, id });
          setLocalImages((current) => current.filter((image) => text(image.id) !== id));
          if (typeof props.onRefresh === 'function') props.onRefresh();
        } catch (error) {
          setImageError(tpl(t('image_upload_failed'), { message: text(error && error.message) || String(error) }));
        } finally {
          setRemovingImage('');
        }
      };

      const insertMention = () => {
        const field = commentRef.current;
        const value = commentDraft;
        const start = field && Number.isFinite(field.selectionStart) ? field.selectionStart : value.length;
        const end = field && Number.isFinite(field.selectionEnd) ? field.selectionEnd : value.length;
        const from = Math.max(0, Math.min(start, end));
        const to = Math.max(start, end);
        const next = `${value.slice(0, from)}@agent ${value.slice(to)}`;
        setCommentDraft(next);
        if (field) {
          setTimeout(() => {
            try {
              field.focus();
              field.setSelectionRange(from + 7, from + 7);
            } catch (error) {
              /* an element that cannot hold a selection still received the text */
            }
          }, 0);
        }
      };

      const postComment = async () => {
        if (postingComment || !nodeId || commentDraft.trim() === '') return;
        setPostingComment(true);
        setCommentError('');
        try {
          await postJson('/exp-board/comment', { node: nodeId, body: commentDraft });
          setCommentDraft('');
          if (typeof props.onRefresh === 'function') props.onRefresh();
        } catch (error) {
          setCommentError(text(error && error.message) || String(error));
        } finally {
          setPostingComment(false);
        }
      };

      /** A human comment nobody has read yet: the confirmation warns about it. */
      const commentUnread = (comment) => {
        const holder = record(comment) || {};
        if (text(holder.kind) === 'agent') return false;
        if (text(holder.agent_read_at) !== '') return false;
        return list(holder.mentions).indexOf('agent') >= 0;
      };

      const openCommentDelete = (comment) => {
        if (deletingComment) return;
        setConfirmingComment(record(comment) || {});
        setDeleteCommentError('');
      };

      const closeCommentDelete = () => {
        if (deletingComment) return;
        setConfirmingComment(null);
        setDeleteCommentError('');
      };

      const confirmCommentDelete = () => {
        const target = record(confirmingComment) || {};
        const id = text(target.id);
        if (deletingComment || !nodeId || id === '') return;
        setDeletingComment(id);
        setDeleteCommentError('');
        postJson(COMMENT_REMOVE_ROUTE, { node: nodeId, id })
          .then(() => {
            setDeletingComment('');
            setConfirmingComment(null);
            setRemovedComments((current) => (current.indexOf(id) >= 0 ? current : current.concat(id)));
            if (typeof props.onRefresh === 'function') props.onRefresh();
          })
          .catch((error) => {
            setDeletingComment('');
            setDeleteCommentError(text(error && error.message) || String(error));
          });
      };

      return h(
        'div',
        {},
        h(
          SectionCard,
          {
            key: 'detail',
            id: 'detail',
            title: t('detail_heading'),
            meta: (editingDetail ? detailDraft : detail)
              ? tpl(t('detail_chars'), { n: (editingDetail ? detailDraft : detail).length })
              : '',
            actions:
              !editingDetail && nodeId
                ? h(
                    'button',
                    {
                      type: 'button',
                      onClick: startEdit,
                      title: t('edit_detail'),
                      style: actionButton('primary'),
                      ...ACTION_FOCUS,
                    },
                    t('edit_detail'),
                  )
                : null,
          },
          [
            editingDetail
              ? h(
                  'div',
                  { key: 'editor' },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 5 } },
                    h(
                      'label',
                      {
                        title: t('insert_image'),
                        style: {
                          ...actionButton('secondary', uploadingImages),
                          position: 'relative',
                          display: 'inline-flex',
                          alignItems: 'center',
                        },
                      },
                      uploadingImages ? t('image_uploading') : t('insert_image'),
                      h('input', {
                        type: 'file',
                        accept: IMAGE_TYPES.join(','),
                        multiple: true,
                        disabled: uploadingImages,
                        'aria-label': t('insert_image'),
                        onChange: (event) => {
                          const files = event && event.target && event.target.files;
                          void uploadImages(files);
                          if (event && event.target) {
                            try {
                              event.target.value = '';
                            } catch (error) {
                              /* some browsers keep the picker value read-only */
                            }
                          }
                        },
                        style: { position: 'absolute', left: 0, top: 0, width: 1, height: 1, opacity: 0 },
                      }),
                    ),
                    imageNotice
                      ? h('span', { role: 'status', style: { fontSize: fs('meta'), color: T.text2 } }, imageNotice)
                      : null,
                    imageError
                      ? h(
                          'span',
                          { role: 'alert', style: { fontSize: fs('meta'), color: T.red, minWidth: 0 } },
                          imageError,
                        )
                      : null,
                  ),
                  h('textarea', {
                    ref: detailRef,
                    value: detailDraft,
                    maxLength: 4000,
                    'aria-label': t('detail_heading'),
                    onChange: (event) => {
                      const element = event && event.target;
                      setDetailDraft(text(element && element.value));
                      if (!element || !element.style) return;
                      element.style.height = 'auto';
                      element.style.height = `${element.scrollHeight}px`;
                    },
                    onPaste: (event) => {
                      const items = event && event.clipboardData && event.clipboardData.items;
                      if (!items || typeof items.length !== 'number') return;
                      const files = [];
                      for (let index = 0; index < items.length; index += 1) {
                        const item = items[index];
                        if (!item || item.kind !== 'file' || !/^image\//u.test(text(item.type))) continue;
                        if (typeof item.getAsFile !== 'function') continue;
                        const file = item.getAsFile();
                        if (file) files.push(file);
                      }
                      if (files.length === 0) return;
                      if (typeof event.preventDefault === 'function') event.preventDefault();
                      void uploadImages(files, event && event.target);
                    },
                    onKeyDown: (event) => {
                      if (!event) return;
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        cancelEdit();
                        return;
                      }
                      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        void saveDetail();
                      }
                    },
                    style: {
                      width: '100%',
                      boxSizing: 'border-box',
                      minHeight: 240,
                      resize: 'vertical',
                      font: 'inherit',
                      fontSize: fs('body'),
                      lineHeight: 1.6,
                      color: T.text,
                      background: T.bg,
                      border: `1px solid ${T.border}`,
                      borderRadius: 6,
                      padding: '7px 9px',
                    },
                  }),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 5 } },
                    h(
                      'button',
                      {
                        type: 'button',
                        onClick: () => void saveDetail(),
                        disabled: savingDetail,
                        style: actionButton('primary', savingDetail),
                        ...ACTION_FOCUS,
                      },
                      t('save'),
                    ),
                    h(
                      'button',
                      { type: 'button', onClick: cancelEdit, style: actionButton('secondary'), ...ACTION_FOCUS },
                      t('cancel'),
                    ),
                  ),
                  h('div', { style: { fontSize: fs('meta'), color: T.text3, marginTop: 3 } }, t('detail_hint')),
                  detailError
                    ? h(
                        'div',
                        { role: 'alert', style: { fontSize: fs('meta'), color: T.red, marginTop: 4 } },
                        tpl(t('detail_failed'), { message: detailError }),
                      )
                    : null,
                )
              : h(
                  'div',
                  {
                    key: 'text',
                    style: {
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                      width: '100%',
                      fontSize: fs('title'),
                      lineHeight: 1.7,
                      color: detail ? T.text : T.text3,
                    },
                  },
                  detail ? renderRichDetail(detail, imageById, t, { onZoom: openZoom }) : t('detail_empty'),
                ),
            orphanImages.length
              ? h(
                  'div',
                  { key: 'orphans', style: { marginTop: 10 } },
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => setOrphansOpen((value) => !value),
                      'aria-expanded': orphansOpen ? 'true' : 'false',
                      'aria-label': tpl(t(orphanImages.length === 1 ? 'orphan_one' : 'orphan_count'), {
                        n: orphanImages.length,
                      }),
                      title: tpl(t(orphanImages.length === 1 ? 'orphan_one' : 'orphan_count'), {
                        n: orphanImages.length,
                      }),
                      style: { ...buttonStyle(false), display: 'inline-flex', alignItems: 'center', gap: 5 },
                    },
                    tpl(t(orphanImages.length === 1 ? 'orphan_one' : 'orphan_count'), { n: orphanImages.length }),
                    h('span', { 'aria-hidden': 'true', style: { color: T.text3 } }, orphansOpen ? '▾' : '▸'),
                  ),
                  orphansOpen
                    ? h(
                        'div',
                        { style: { display: 'flex', gap: 7, flexWrap: 'wrap', marginTop: 7 } },
                        orphanImages.map((image) => {
                          const id = text(image.id);
                          const label = text(image.label) || id;
                          return h(
                            'div',
                            { key: `orphan-${id}`, style: { position: 'relative', width: 84 } },
                            h('img', {
                              src: `/exp-board/asset?id=${id}`,
                              alt: label,
                              title: label,
                              loading: 'lazy',
                              onClick: () => openAsset(id),
                              style: {
                                display: 'block',
                                width: 84,
                                height: 84,
                                objectFit: 'cover',
                                borderRadius: 6,
                                background: T.sunken,
                                cursor: 'zoom-in',
                              },
                            }),
                            h(
                              'button',
                              {
                                type: 'button',
                                title: tpl(t('remove_image'), { label }),
                                'aria-label': tpl(t('remove_image'), { label }),
                                onClick: () => void removeOrphanImage(id),
                                disabled: removingImage === id,
                                style: {
                                  ...buttonStyle(false),
                                  position: 'absolute',
                                  top: 2,
                                  right: 2,
                                  padding: '0 5px',
                                  lineHeight: '16px',
                                  background: T.bg,
                                  opacity: removingImage === id ? 0.55 : 1,
                                },
                              },
                              '✕',
                            ),
                          );
                        }),
                      )
                    : null,
                )
              : null,
          ],
        ),
        h(
          SectionCard,
          {
            key: 'comments',
            id: 'comments',
            title: t('comments'),
            meta: comments.length ? String(comments.length) : '',
          },
          [
            comments.length
              ? h(
                  'div',
                  { key: 'list' },
                  comments.map((comment, index) => {
                    const author = text(comment.author) || t('comment_author_you');
                    const at = ageText(numOr(ageOf(comment.at, now), null), t);
                    const id = text(comment.id);
                    // #82: the interface may delete only a human's own comment;
                    // an agent's message is not offered the action at all.
                    const canDelete = id !== '' && text(comment.kind) !== 'agent';
                    // Read-state marker the confirmation and later read UI share;
                    // it carries no layout, so a row's height never changes.
                    const unread = commentUnread(comment);
                    return h(
                      'div',
                      {
                        key: `comment-${id || 'id'}-${index}`,
                        className: `${PREFIX}-comment`,
                        'data-comment-id': id || undefined,
                        'data-comment-unread': unread ? 'true' : undefined,
                        style: {
                          background: T.bg,
                          border: `1px solid ${T.border}`,
                          borderRadius: 6,
                          padding: '6px 9px',
                          marginBottom: 6,
                        },
                      },
                      [
                        h(
                          'div',
                          {
                            key: 'meta',
                            style: {
                              display: 'flex',
                              alignItems: 'baseline',
                              gap: 8,
                              flexWrap: 'wrap',
                              marginBottom: 3,
                            },
                          },
                          [
                            h(
                              'span',
                              { key: 'author', style: { fontSize: fs('meta'), fontWeight: 600, color: T.text } },
                              author,
                            ),
                            at
                              ? h(
                                  'span',
                                  { key: 'at', style: { fontSize: fs('meta'), color: T.text3, ...NUM } },
                                  at,
                                )
                              : null,
                            h('span', { key: 'spacer', style: { flex: 1 } }),
                            canDelete
                              ? h(
                                  'button',
                                  {
                                    key: 'delete',
                                    type: 'button',
                                    className: `${PREFIX}-comment-del`,
                                    'data-delete-comment': id,
                                    title: t('delete_comment_label'),
                                    'aria-label': t('delete_comment_label'),
                                    disabled: deletingComment === id,
                                    onClick: () => openCommentDelete(comment),
                                    style: {
                                      ...buttonStyle(false),
                                      color: deletingComment === id ? T.text3 : T.danger,
                                      padding: '0 6px',
                                      lineHeight: '18px',
                                      cursor: deletingComment === id ? 'default' : 'pointer',
                                    },
                                    ...ACTION_FOCUS,
                                  },
                                  t('delete_comment'),
                                )
                              : null,
                          ].filter(Boolean),
                        ),
                        h(
                          'div',
                          {
                            key: 'body',
                            className: `${PREFIX}-wrap`,
                            style: { whiteSpace: 'pre-wrap', fontSize: fs('body'), lineHeight: 1.6, color: T.text },
                          },
                          mentionParts(text(comment.body)).map((part, partIndex) =>
                            part.mention
                              ? h(
                                  'span',
                                  {
                                    key: `part-${partIndex}`,
                                    className: `${PREFIX}-mention`,
                                    'data-mention': part.text,
                                    style: { fontWeight: 600, color: T.text },
                                  },
                                  part.text,
                                )
                              : h('span', { key: `part-${partIndex}` }, part.text),
                          ),
                        ),
                      ],
                    );
                  }),
                )
              : h(
                  'div',
                  { key: 'empty', style: { fontSize: fs('meta'), color: T.text3, marginBottom: 6 } },
                  t('no_comments'),
                ),
            h(
              'div',
              { key: 'composer' },
              h('textarea', {
                ref: commentRef,
                value: commentDraft,
                placeholder: t('comment_placeholder'),
                maxLength: 2000,
                'aria-label': t('comment_placeholder'),
                onChange: (event) => setCommentDraft(text(event && event.target && event.target.value)),
                onKeyDown: (event) => {
                  if (event && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void postComment();
                  }
                },
                style: {
                  width: '100%',
                  boxSizing: 'border-box',
                  minHeight: 64,
                  resize: 'vertical',
                  font: 'inherit',
                  fontSize: fs('body'),
                  lineHeight: 1.55,
                  color: T.text,
                  background: T.bg,
                  border: `1px solid ${T.border}`,
                  borderRadius: 6,
                  padding: '6px 8px',
                },
              }),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 5, flexWrap: 'wrap' } },
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: insertMention,
                    title: t('mention_agent'),
                    style: { ...actionButton('secondary'), fontFamily: MONO },
                    ...ACTION_FOCUS,
                  },
                  t('mention_agent'),
                ),
                h('span', { style: { flex: 1 } }),
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => void postComment(),
                    disabled: postingComment || commentDraft.trim() === '',
                    style: actionButton('primary', postingComment || commentDraft.trim() === ''),
                    ...ACTION_FOCUS,
                  },
                  t('post_comment'),
                ),
              ),
              commentError
                ? h(
                    'div',
                    { role: 'alert', style: { fontSize: fs('meta'), color: T.red, marginTop: 4 } },
                    tpl(t('comment_failed'), { message: commentError }),
                  )
                : null,
            ),
          ],
        ),
        h(
          SectionCard,
          { key: 'next', id: 'next', title: t('next_blocker') },
          h(
            'div',
            {
              className: `${PREFIX}-wrap`,
              style: {
                whiteSpace: 'pre-wrap',
                fontSize: fs('body'),
                lineHeight: 1.55,
                color: next ? (status === 'blocked' ? T.red : T.text) : T.text3,
              },
            },
            next || t('no_next'),
          ),
        ),
        h(SectionCard, { key: 'relations', id: 'relations', title: t('relations_heading') }, [
          h('div', { key: 'depends', style: { marginBottom: 8 } }, [
            h('div', { key: 'label', style: { ...metaLabelStyle(), marginBottom: 4 } }, t('depends_on_heading')),
            depends.length
              ? h(
                  'div',
                  { key: 'links', style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
                  depends.map((entry, index) => link(entry, `dep-${index}-${text(entry.node.id)}`)),
                )
              : h('div', { key: 'none', style: { fontSize: fs('meta'), color: T.text3 } }, t('depends_none')),
          ]),
          h('div', { key: 'blocks' }, [
            h('div', { key: 'label', style: { ...metaLabelStyle(), marginBottom: 4 } }, t('blocks_heading')),
            blocks.length
              ? h(
                  'div',
                  { key: 'links', style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
                  blocks.map((entry, index) => link(entry, `blk-${index}-${text(entry.node.id)}`)),
                )
              : h('div', { key: 'none', style: { fontSize: fs('meta'), color: T.text3 } }, t('blocks_none')),
          ]),
        ]),
        h(
          SectionCard,
          { key: 'history', id: 'history', title: t('history_heading') },
          h(HistoryList, {
            t,
            now,
            events,
            eventsKept: props.eventsKept,
            eventsTotal: props.eventsTotal,
            emptyKey: 'history_empty_node',
          }),
        ),
        confirmingComment
          ? h(CommentDeleteDialog, {
              key: `comment-delete-${text(confirmingComment.id)}`,
              t,
              comment: confirmingComment,
              unread: commentUnread(confirmingComment),
              busy: deletingComment !== '',
              error: deleteCommentError,
              onCancel: closeCommentDelete,
              onConfirm: confirmCommentDelete,
            })
          : null,
        zoomedImage && text(zoomedImage.id)
          ? h(ImageOverlay, {
              key: `image-zoom-${text(zoomedImage.id)}`,
              t,
              image: zoomedImage,
              now,
              onClose: closeZoom,
            })
          : null,
      );
    }

    function ErrorBanner(props) {
      const t = props.t;
      const rows = [];
      if (props.payloadError) {
        rows.push(h('div', { key: 'board' }, tpl(t('error_board'), { message: props.payloadError })));
      } else if (props.degraded) {
        rows.push(h('div', { key: 'generic' }, t('error_generic')));
      }
      if (props.fetchError) {
        rows.push(h('div', { key: 'fetch' }, tpl(t('error_unreachable'), { message: props.fetchError })));
      }
      if (rows.length === 0) return null;

      return h(
        'div',
        {
          className: `${PREFIX}-error`,
          role: 'status',
          style: {
            border: `1px solid ${T.red}`,
            borderRadius: 8,
            padding: '6px 9px',
            marginBottom: 9,
            color: T.red,
            fontSize: fs('meta'),
            lineHeight: 1.5,
          },
        },
        rows,
      );
    }

    function EmptyState(props) {
      const t = props.t;
      const hintStyle = {
        display: 'block',
        fontFamily: MONO,
        fontSize: fs('meta'),
        lineHeight: 1.55,
        color: T.text2,
        background: T.sunken,
        borderRadius: 5,
        padding: '4px 7px',
        marginTop: 4,
        overflowX: 'auto',
        whiteSpace: 'pre',
      };
      return h(
        'div',
        {
          style: {
            border: `1px solid ${T.border}`,
            borderRadius: 8,
            background: T.bg,
            padding: '11px 12px 12px',
          },
        },
        h('div', { style: { fontSize: fs('body'), fontWeight: 600, color: T.text, marginBottom: 4 } }, t('empty_title')),
        h(
          'div',
          { className: `${PREFIX}-wrap`, style: { fontSize: fs('meta'), color: T.text2, lineHeight: 1.55 } },
          t('empty_body'),
        ),
        h('div', { style: { ...metaLabelStyle(), marginTop: 9 } }, t('empty_hint_label')),
        h('code', { style: hintStyle }, t('empty_hint_1')),
        h('code', { style: hintStyle }, t('empty_hint_2')),
      );
    }

    /**
     * Session rows for the notify picker. The shell hands every `main` slot
     * component the global `useSessions` selector hook; the test harness
     * assembles this component without it, so the fallback keeps one hook seat
     * and yields an empty list instead of throwing.
     */
    function useNotifySessions(useSessions) {
      const fallback = React.useState(null)[0];
      const selector = typeof useSessions === 'function' ? useSessions : () => fallback;
      const state = record(selector((snapshot) => snapshot));
      const byId = record(state && state.byId) || {};
      const rows = [];
      list(state && state.ids).forEach((id) => {
        const key = text(id);
        if (key === '') return;
        const row = record(byId[key]);
        if (!row) return;
        rows.push({ id: key, title: text(row.title) || text(row.displayTitle) || key });
      });
      return rows;
    }

    /** The header chip: the current notify target plus the last push outcome. */
    function NotifyChip(props) {
      const t = props.t;
      const target = record(props.target);
      const last = record(props.last);
      const failed = Boolean(last) && last.ok === false;
      const title = target ? text(target.title) || text(target.session_id) : '';
      const label = target ? tpl(t('notify_target'), { title }) : t('notify_unset');
      const hint = failed ? text(last && last.error) || t('notify_failed') : t('notify_pick');
      return h(
        'button',
        {
          type: 'button',
          onClick: props.onToggle,
          'aria-expanded': props.open ? 'true' : 'false',
          'aria-label': label,
          title: hint,
          style: buttonStyle(props.open),
        },
        label,
        failed
          ? h('span', {
              'aria-hidden': 'true',
              style: {
                display: 'inline-block',
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: T.red,
                margin: '0 4px 1px 6px',
              },
            })
          : null,
        failed ? h('span', { style: { color: T.red } }, t('notify_failed')) : null,
      );
    }

    /** The picker panel: one "do not notify" row plus one radio row per session. */
    function NotifyPanel(props) {
      const t = props.t;
      const target = record(props.target);
      const targetId = target ? text(target.session_id) : '';
      const saving = props.saving === true;
      const rowStyle = (selected) => ({
        ...buttonStyle(selected),
        display: 'block',
        width: '100%',
        textAlign: 'left',
        marginTop: 4,
        whiteSpace: 'normal',
        opacity: saving ? 0.55 : 1,
        cursor: saving ? 'default' : 'pointer',
      });
      const radio = (selected) => (selected ? '●' : '○');
      return h(
        'div',
        {
          role: 'dialog',
          'aria-label': t('notify_pick'),
          style: {
            marginTop: 6,
            padding: '8px 10px 10px',
            border: `1px solid ${T.border}`,
            borderRadius: 8,
            background: T.bg,
            boxShadow: '0 6px 18px rgba(0, 0, 0, 0.14)',
            maxWidth: 560,
          },
        },
        h(
          'button',
          {
            type: 'button',
            role: 'radio',
            'aria-checked': targetId === '' ? 'true' : 'false',
            disabled: saving,
            onClick: () => props.onPick(null),
            style: rowStyle(targetId === ''),
          },
          `${radio(targetId === '')} ${t('notify_off')}`,
        ),
        list(props.rows).map((row, index) =>
          h(
            'button',
            {
              key: `notify-${text(row.id) || index}`,
              type: 'button',
              role: 'radio',
              'aria-checked': text(row.id) === targetId ? 'true' : 'false',
              disabled: saving,
              onClick: () => props.onPick(row),
              style: rowStyle(text(row.id) === targetId),
            },
            `${radio(text(row.id) === targetId)} ${row.title}${row.missing ? ` ${t('notify_missing')}` : ''}`,
          ),
        ),
        saving
          ? h('div', { style: { fontSize: fs('meta'), color: T.text3, marginTop: 4 } }, t('notify_saving'))
          : null,
        props.error
          ? h(
              'div',
              { role: 'alert', style: { fontSize: fs('meta'), color: T.red, marginTop: 4 } },
              tpl(t('notify_save_failed'), { message: props.error }),
            )
          : null,
      );
    }

    /**
     * The board body: polls the Host route, keeps the last good payload across
     * failures, and renders header, legend, tracks and detail. Rendered both on
     * the full page (`variant: 'page'`) and, unchanged, inside a narrow pane.
     */
    function BoardPanel(props) {
      const variant = props.variant === 'page' ? 'page' : 'pane';
      const page = variant === 'page';
      const closePanel = props.closePanel;
      const t = props.t || translateTop;
      const tRef = React.useRef(t);
      tRef.current = t;

      const [payload, setPayload] = React.useState(null);
      const [fetchError, setFetchError] = React.useState('');
      const [fetching, setFetching] = React.useState(false);
      // #78: restore the page (and the header choices below) from the hash
      // before the first paint. The pane variant lives inside a chat tab and
      // must not rewrite the page URL, so it always starts at the board.
      const firstHash = parseViewHash(page ? currentHash() : '');
      const [view, setView] = React.useState(() => viewFromHash(firstHash) || { kind: 'board' });
      const [actionableOnly, setActionableOnly] = React.useState(false);
      // One kind filter for the whole drill-down: the track page filters its
      // top-level cards, a node page filters that node's direct sub-steps, and
      // the choice survives the trip between the two.
      const [kindFilter, setKindFilter] = React.useState(firstHash.kind);
      // #77: one query for the whole board. It is view state only — nothing
      // about it reaches the host, a route or the board file.
      const [search, setSearch] = React.useState(firstHash.q);
      // Where Escape returns to: the page the first keystroke left behind.
      const searchReturn = React.useRef(null);
      // #78: an explicit hash size wins over the remembered localStorage one
      // (a link shows exactly the state its author saw).
      const [density, setDensity] = React.useState(() => {
        const index = DENSITIES.findIndex((entry) => entry.id === firstHash.size);
        return index >= 0 ? index : readDensity();
      });
      const scale = DENSITIES[density] ? DENSITIES[density].scale : 1;
      // Every nested component reads the same type scale; render is synchronous
      // so setting it here lands before any child style object is built.
      scaleNow = scale;
      const pickDensity = (index) => {
        setDensity(index);
        writeDensity(index);
      };
      // #69: a board opens folded — every track is a header + tallies until
      // the reader opens it. Nothing about that is remembered across visits,
      // so the next reader (or the same one tomorrow) always starts here;
      // #78 lets a hash ask for the unfolded page instead.
      const [collapsedAll, setCollapsedAll] = React.useState(
        firstHash.collapsed === null ? true : firstHash.collapsed,
      );
      const [collapsedMap, setCollapsedMap] = React.useState({});
      // Project headings are folded independently of the track cards inside
      // them; the state is keyed by the group label ('' is "Ungrouped").
      const [collapsedProjects, setCollapsedProjects] = React.useState({});
      // Notify target picker (#40): a header chip that opens a small session
      // list. The chip is view state only and never changes `view`.
      const notifyRows = useNotifySessions(props.useSessions);
      const [notifyOpen, setNotifyOpen] = React.useState(false);
      const [notifySaving, setNotifySaving] = React.useState(false);
      const [notifyError, setNotifyError] = React.useState('');
      const payloadRef = React.useRef(null);
      const loadRef = React.useRef(null);
      const nodeRefreshTimer = React.useRef(0);
      // #86: "Deleted <id>" lives for five seconds on the page one level up.
      const deletedTimer = React.useRef(0);
      const [deletedNotice, setDeletedNotice] = React.useState(null);
      const now = useNow(CLOCK_MS);

      // A page that closes while an optimistic edit is waiting for its re-read
      // must not keep the timer alive.
      React.useEffect(
        () => () => {
          if (nodeRefreshTimer.current) clearTimeout(nodeRefreshTimer.current);
          if (deletedTimer.current) clearTimeout(deletedTimer.current);
        },
        [],
      );

      React.useEffect(() => {
        let disposed = false;
        let timer = 0;
        let busy = false;
        let pendingRefresh = false;
        let controller = null;

        const hidden = () => typeof document !== 'undefined' && document.visibilityState !== 'visible';

        const schedule = () => {
          if (disposed) return;
          if (timer) clearTimeout(timer);
          const delay = hidden() ? POLL_HIDDEN_MS : POLL_MS;
          timer = setTimeout(() => {
            timer = 0;
            void load();
          }, delay);
        };

        const load = async () => {
          if (disposed) return;
          if (busy) {
            // A create/save asked for fresh data while a poll was in flight.
            // Dropping it leaves the new card waiting for the next 3 s poll,
            // even though the confirmation already says it is there, so hold
            // the request and run it as soon as the poll settles.
            pendingRefresh = true;
            return;
          }
          busy = true;
          setFetching(true);
          if (timer) {
            clearTimeout(timer);
            timer = 0;
          }
          const abort = new AbortController();
          controller = abort;
          const guard = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
          try {
            const response = await fetch(ROUTE, {
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: abort.signal,
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const body = await response.json();
            if (disposed) return;
            const next = record(body) || {};
            payloadRef.current = next;
            setPayload(next);
            setFetchError('');
          } catch (err) {
            if (disposed) return;
            const aborted = Boolean(err) && err.name === 'AbortError';
            const message = aborted ? tRef.current('error_timeout') : text(err && err.message) || String(err);
            setFetchError(message);
          } finally {
            clearTimeout(guard);
            if (controller === abort) controller = null;
            busy = false;
            if (!disposed) {
              setFetching(false);
              if (pendingRefresh) {
                pendingRefresh = false;
                void load();
              } else {
                schedule();
              }
            }
          }
        };

        loadRef.current = () => {
          void load();
        };

        const onVisibility = () => {
          if (disposed) return;
          if (hidden()) {
            schedule();
            return;
          }
          if (timer) {
            clearTimeout(timer);
            timer = 0;
          }
          void load();
        };

        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', onVisibility);
        }
        void load();

        return () => {
          disposed = true;
          if (timer) clearTimeout(timer);
          if (controller) controller.abort();
          if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisibility);
          }
          loadRef.current = null;
        };
      }, []);

      // Escape closes the notify picker without touching the board view.
      React.useEffect(() => {
        if (!notifyOpen) return undefined;
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onKeyDown = (event) => {
          if (event && event.key === 'Escape') {
            setNotifyOpen(false);
            setNotifyError('');
          }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
      }, [notifyOpen]);

      const board = boardOf(payload);
      const tracks = tracksOf(board);
      // The whole-box index: every track, every node, every field a card can
      // show. It is rebuilt from the polled payload, so a refresh re-filters.
      const searchQuery = text(search).trim();
      const searchResult = searchQuery ? searchBoard(tracks, searchQuery) : null;
      const searching = Boolean(searchResult);
      const searchTotal = searching ? searchResult.total : 0;
      const visibleTracks = searching
        ? tracks.filter((track) => Boolean(searchResult.byTrack[text(track.id) || '']))
        : tracks;
      const counts = countsOf(payload, board);
      const total = STATUSES.reduce((sum, status) => sum + counts[status], 0);
      const title = text(board.title) || t('board_title_default');
      const boardAge = ageOf(board.updated_at, now);
      const updatedText = boardAge === null ? '' : tpl(t('updated_ago'), { age: ageText(boardAge, t) });
      const stale = boardAge !== null && boardAge > STALE_MS;
      const payloadError = text(payload && payload.error);
      const degraded = Boolean(payload) && payload.ok === false && !payloadError;
      const loading = !payload && !fetchError;

      /* -------------------------------- depth ---------------------------------- */

      // Resolve the current view against the freshly polled board; a page whose
      // track/node vanished falls back one level in the effect below.
      const currentNode = view.kind === 'node' ? findNode(tracks, view.nodeId) : null;
      let currentTrack = null;
      if (view.kind === 'track' || view.kind === 'node') {
        const wantedTrack = text(view.trackId);
        currentTrack = tracks.filter((track) => text(track.id) === wantedTrack)[0] || null;
      }
      if (currentNode) currentTrack = currentNode.track;
      const atNode = view.kind === 'node' && Boolean(currentNode);
      const atTrack = Boolean(currentTrack) && !atNode;
      const depth = atNode ? 3 : atTrack ? 2 : 1;
      const breadcrumbTrack = currentTrack || (currentNode ? currentNode.track : null);
      const trackName = breadcrumbTrack
        ? text(breadcrumbTrack.name) || text(breadcrumbTrack.id) || t('untitled_track')
        : '';
      const nodeTitle = currentNode
        ? text(currentNode.node.title) || text(currentNode.node.id) || t('untitled_node')
        : '';

      const fallbackKey = `${view.kind}:${text(view.trackId)}:${text(view.nodeId)}`;
      React.useEffect(() => {
        if (!payload) return;
        if (view.kind === 'node' && !currentNode) {
          setView(currentTrack ? { kind: 'track', trackId: text(currentTrack.id) } : { kind: 'board' });
          return;
        }
        if (view.kind === 'track' && !currentTrack) setView({ kind: 'board' });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [payload, fallbackKey, Boolean(currentNode), Boolean(currentTrack)]);

      // #78: every view or header choice writes the same state back into the
      // hash with replaceState — never pushState — so a click does not pollute
      // browser history and #72's in-app Back keeps owning its own stack.
      // While the first payload is still loading the requested ids are kept as
      // typed, so a slow load cannot drop the deep link; the fallback above
      // clears a ghost id on the next render once the board is known.
      const hashTrackId = breadcrumbTrack
        ? text(breadcrumbTrack.id)
        : view.kind === 'track' || view.kind === 'node'
          ? text(view.trackId)
          : '';
      const hashNodeId = view.kind === 'node' ? text(atNode ? currentNode.node.id : view.nodeId) : '';
      const hashSize = DENSITIES[density] ? DENSITIES[density].id : 'standard';
      React.useEffect(() => {
        if (!page) return;
        writeViewHash(
          viewHash(
            { kind: hashNodeId ? 'node' : hashTrackId ? 'track' : 'board', trackId: hashTrackId, nodeId: hashNodeId },
            { kind: kindFilter, q: searchQuery, size: hashSize, collapsed: collapsedAll },
          ),
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [page, hashTrackId, hashNodeId, kindFilter, searchQuery, hashSize, collapsedAll]);

      const refresh = React.useCallback(() => {
        if (loadRef.current) loadRef.current();
      }, []);

      // #81 + #51: paint the stored node the route returned right away, then let
      // the ordinary load path re-read the Host two seconds later. refresh()
      // goes through that queue, so a poll already in flight absorbs this via
      // `pendingRefresh` instead of racing it.
      const applyNodeUpdate = React.useCallback(
        (updated) => {
          const next = record(updated);
          const updatedId = next ? text(next.id) : '';
          if (updatedId === '') return;
          setPayload((current) => {
            const currentBoard = boardOf(current);
            if (!record(currentBoard)) return current;
            let touched = false;
            const nextTracks = list(currentBoard.tracks).map((track) => {
              if (!record(track)) return track;
              let hit = false;
              const nextNodes = list(track.nodes).map((entry) => {
                if (!record(entry) || text(entry.id) !== updatedId) return entry;
                hit = true;
                return { ...entry, ...next };
              });
              if (!hit) return track;
              touched = true;
              return { ...track, nodes: nextNodes };
            });
            if (!touched) return current;
            return {
              ...current,
              board: {
                ...currentBoard,
                tracks: nextTracks,
                updated_at: text(next.updated_at) || currentBoard.updated_at,
              },
            };
          });
          if (nodeRefreshTimer.current) clearTimeout(nodeRefreshTimer.current);
          nodeRefreshTimer.current = setTimeout(() => {
            nodeRefreshTimer.current = 0;
            refresh();
          }, NODE_UPDATE_REFRESH_MS);
        },
        [refresh],
      );
      const toggleFilter = React.useCallback(() => setActionableOnly((value) => !value), []);

      // #86: a delete success steps one level up (node -> track, track ->
      // board) and names what went away for five seconds. The refresh is the
      // ordinary load path, so a poll already in flight absorbs it.
      const handleDeleted = React.useCallback(
        (info) => {
          const deletedId = text(info && info.id);
          const trackId = text(info && info.trackId);
          if (text(info && info.kind) === 'node') {
            const trackStillThere = tracks.some((track) => text(track.id) === trackId);
            setView(trackStillThere ? { kind: 'track', trackId } : { kind: 'board' });
          } else {
            setView({ kind: 'board' });
          }
          setDeletedNotice(deletedId === '' ? null : { id: deletedId });
          if (deletedTimer.current) clearTimeout(deletedTimer.current);
          deletedTimer.current = setTimeout(() => {
            deletedTimer.current = 0;
            setDeletedNotice(null);
          }, 5000);
          refresh();
        },
        [tracks, refresh],
      );

      const notifyTarget = record(board.notify_target);
      const notifyLast = record(board.notify_last);
      const notifyTargetId = notifyTarget ? text(notifyTarget.session_id) : '';
      // A stored target whose session left the list is still shown, marked, so
      // the header never silently claims an unreachable push target.
      const notifySessionRows =
        notifyTargetId !== '' && !notifyRows.some((row) => row.id === notifyTargetId)
          ? [{ id: notifyTargetId, title: text(notifyTarget.title) || notifyTargetId, missing: true }].concat(notifyRows)
          : notifyRows;
      const pickNotifyTarget = (row) => {
        if (notifySaving) return;
        const nextTarget = row
          ? { session_id: text(row.id), title: text(row.title), updated_at: new Date().toISOString() }
          : null;
        setNotifySaving(true);
        setNotifyError('');
        postJson(NOTIFY_ROUTE, row ? { sessionId: text(row.id), title: text(row.title) } : { clear: true })
          .then(() => {
            // Optimistic write into the local payload; the next poll (3 s)
            // replaces it with the server's truth.
            setPayload((current) =>
              record(current)
                ? { ...current, board: { ...boardOf(current), notify_target: nextTarget } }
                : current,
            );
            setNotifyOpen(false);
          })
          .catch((err) => {
            setNotifyError(text(err && err.message) || String(err));
          })
          .finally(() => setNotifySaving(false));
      };

      // #72: Back is a real history, not a rule. Every jump records the page
      // it left behind, so a board -> node jump returns to the board and a
      // chip jump between nodes returns to the previous node. The board is
      // the floor; a breadcrumb jump truncates the recorded branch.
      const viewStack = React.useRef([]);
      const entryFromView = (next) => {
        if (next.kind === 'node') {
          return { view: 'node', trackId: text(next.trackId), nodeId: text(next.nodeId) };
        }
        if (next.kind === 'track') return { view: 'track', trackId: text(next.trackId) };
        return { view: 'board' };
      };
      const sameEntry = (left, right) =>
        Boolean(left) &&
        Boolean(right) &&
        left.view === right.view &&
        text(left.trackId) === text(right.trackId) &&
        text(left.nodeId) === text(right.nodeId);
      const navigate = (next, truncated) => {
        if (truncated) {
          viewStack.current = truncated.slice();
        } else {
          const current = entryFromView(view);
          const stack = viewStack.current;
          if (!sameEntry(stack[stack.length - 1], current)) stack.push(current);
        }
        setView(next);
      };
      const openBoard = () => navigate({ kind: 'board' }, []);
      const openTrack = (trackId) => navigate({ kind: 'track', trackId: text(trackId) });
      const openTrackCrumb = (trackId) =>
        navigate({ kind: 'track', trackId: text(trackId) }, [{ view: 'board' }]);
      const openNode = (nodeId) => {
        const wanted = text(nodeId);
        const entry = findNode(tracks, wanted);
        navigate({ kind: 'node', nodeId: wanted, trackId: entry ? text(entry.track.id) : text(view.trackId) });
      };
      const goBack = () => {
        const stack = viewStack.current;
        while (stack.length > 0) {
          const target = stack.pop();
          if (target.view === 'board') {
            setView({ kind: 'board' });
            return;
          }
          if (target.view === 'track') {
            const track = tracks.filter((entry) => text(entry.id) === text(target.trackId))[0];
            if (track) {
              setView({ kind: 'track', trackId: text(track.id) });
              return;
            }
            continue;
          }
          const found = findNode(tracks, target.nodeId);
          if (found) {
            setView({ kind: 'node', nodeId: text(found.node.id), trackId: text(found.track.id) });
            return;
          }
        }
        setView({ kind: 'board' });
      };

      // The search box (#77): Enter opens the first hit in board order; Escape
      // clears the query and returns to the page the search started from.
      const clearSearch = (restore) => {
        if (search.trim() === '') return;
        setSearch('');
        const back = searchReturn.current;
        searchReturn.current = null;
        if (restore && back) setView(back);
      };
      const onSearchChange = (event) => {
        const next = text(event && event.target && event.target.value);
        if (searchReturn.current === null && search.trim() === '' && next.trim() !== '') {
          searchReturn.current = view;
        }
        if (next.trim() === '') searchReturn.current = null;
        setSearch(next);
      };
      const onSearchKeyDown = (event) => {
        if (!event) return;
        if (event.key === 'Enter') {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          if (!searchResult || !searchResult.firstId) return;
          if (searchReturn.current === null) searchReturn.current = view;
          openNode(searchResult.firstId);
          return;
        }
        if (event.key === 'Escape') {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          clearSearch(true);
        }
      };

      // The breadcrumb follows what is open, not the page depth: board, then the
      // track, then the node. Every part but the last navigates.
      const trail = [{ label: t('crumb_board'), onClick: breadcrumbTrack ? openBoard : undefined }];
      if (breadcrumbTrack) {
        trail.push({
          label: trackName,
          onClick: atNode ? () => openTrackCrumb(text(breadcrumbTrack.id)) : undefined,
        });
      }
      if (atNode) trail.push({ label: nodeTitle });
      if (!breadcrumbTrack) trail[0] = { label: title };

      const events = list(board.events).filter(record);
      const eventsTotal = numOr(board.events_total, events.length);
      const eventsKept = Math.min(numOr(board.events_kept, eventsTotal), eventsTotal);
      const body = [];
      if (loading) {
        body.push(
          h('div', { key: 'loading', style: { fontSize: fs('body'), color: T.text3, padding: '6px 0' } }, t('loading')),
        );
      } else if (depth === 1 && searching && searchTotal === 0) {
        // #77: a query with no hits gets a named empty state, never a blank
        // board. Only the overview is replaced: a track or node page keeps its
        // own header, sections and open editors, and LayerView states the empty
        // result inside that page instead.
        body.push(searchEmptyState(t, searchQuery));
      } else if (payload && tracks.length === 0 && !payloadError && !degraded) {
        body.push(h(EmptyState, { key: 'empty', t }));
      } else if (atNode || atTrack) {
        // #90: a track page and a node page are the same page. Only the object
        // they show differs — the layer below the overview has no second layout.
        const layerObject = atNode
          ? { kind: 'node', node: currentNode.node, track: currentNode.track }
          : { kind: 'track', track: currentTrack };
        const layerId = atNode ? text(currentNode.node.id) : text(currentTrack.id);
        body.push(
          h(LayerView, {
            key: `layer-${text(layerObject.kind)}-${layerId}`,
            t,
            now,
            object: layerObject,
            tracks,
            events,
            eventsKept,
            eventsTotal,
            boardUpdatedAt: text(board.updated_at),
            actionableOnly,
            kindFilter,
            onKindFilter: setKindFilter,
            searchQuery: searching ? searchQuery : '',
            onOpenNode: openNode,
            onOpenTrack: () => openTrack(text((layerObject.track && layerObject.track.id) || '')),
            onRefresh: refresh,
            onNodeSaved: applyNodeUpdate,
            onDeleted: handleDeleted,
          }),
        );
      } else {
        const gridStyle = page
          ? { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(560px, 1fr))', gap: 12, alignContent: 'start' }
          : { display: 'block' };
        const renderCard = (track, index) => {
          const trackId = text(track.id) || `track-${index}`;
          const hits = searching ? searchResult.byTrack[text(track.id) || ''] : null;
          return h(TrackCard, {
            key: trackId,
            t,
            scale,
            // A hit must stay visible: while a query is live the card opens
            // regardless of the folded default or the per-card override.
            collapsed: searching
              ? false
              : Object.prototype.hasOwnProperty.call(collapsedMap, trackId)
                ? collapsedMap[trackId]
                : collapsedAll,
            searchQuery: searching ? searchQuery : '',
            searchCount: hits ? hits.count : 0,
            searchKeep: hits ? hits.keep : undefined,
            searchMatches: hits ? hits.matches : undefined,
            onToggleCollapse: () =>
              setCollapsedMap((current) => {
                const next = { ...current };
                const effective = Object.prototype.hasOwnProperty.call(current, trackId) ? current[trackId] : collapsedAll;
                next[trackId] = !effective;
                return next;
              }),
            track,
            updatedAt: text(board.updated_at),
            actionableOnly,
            onOpenTrack: () => openTrack(trackId),
            onOpenNode: openNode,
          });
        };

        // Project grouping is opt-in: tracks sharing a group label are
        // collected under one collapsible heading, in first-appearance order.
        // Tracks without a label collect in a trailing "Ungrouped" section;
        // when no track carries a label the board stays the old flat grid.
        const projects = [];
        const projectIndex = Object.create(null);
        let ungroupedProject = null;
        visibleTracks.forEach((track, index) => {
          const label = text(track.group).trim();
          if (label === '') {
            if (ungroupedProject === null) ungroupedProject = { key: '', label: '', items: [] };
            ungroupedProject.items.push({ track, index });
            return;
          }
          if (!Object.prototype.hasOwnProperty.call(projectIndex, label)) {
            projectIndex[label] = projects.length;
            projects.push({ key: label, label, items: [] });
          }
          projects[projectIndex[label]].items.push({ track, index });
        });
        const grouped = projects.length > 0;
        if (grouped && ungroupedProject !== null) projects.push(ungroupedProject);

        if (!grouped) {
          body.push(h('div', { key: 'tracks', style: gridStyle }, visibleTracks.map(renderCard)));
        } else {
          const projectNodes = [];
          projects.forEach((project) => {
            const collapsed = searching
              ? false
              : Object.prototype.hasOwnProperty.call(collapsedProjects, project.key)
                ? collapsedProjects[project.key] === true
                : false;
            const label = project.label || t('ungrouped');
            const projectKey = project.key === '' ? 'ungrouped' : `group-${project.key}`;
            const heading = h(
              'div',
              {
                key: `project-${projectKey}-head`,
                className: `${PREFIX}-project-head`,
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 10px',
                  marginTop: 4,
                  marginBottom: 8,
                  background: T.sunken,
                  border: `1px solid ${T.border}`,
                  borderRadius: 7,
                },
              },
              h(
                'button',
                {
                  type: 'button',
                  'aria-expanded': collapsed ? 'false' : 'true',
                  'aria-label': tpl(t(collapsed ? 'expand_project' : 'collapse_project'), { group: label }),
                  title: tpl(t(collapsed ? 'expand_project' : 'collapse_project'), { group: label }),
                  onClick: () =>
                    setCollapsedProjects((current) => ({ ...current, [project.key]: !collapsed })),
                  style: {
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    width: 16,
                    color: T.text3,
                    cursor: 'pointer',
                    fontSize: fs('title'),
                    lineHeight: 1,
                  },
                },
                collapsed ? '▸' : '▾',
              ),
              h('span', { style: { fontSize: fs('title'), fontWeight: 600, color: T.text } }, label),
              h(
                'span',
                { style: { fontSize: fs('meta'), color: T.text3, ...NUM } },
                tpl(t(project.items.length === 1 ? 'track_one' : 'track_count'), { n: project.items.length }),
              ),
            );
            projectNodes.push(
              h(
                'section',
                {
                  key: `project-${projectKey}`,
                  className: `${PREFIX}-project`,
                  role: 'group',
                  'aria-label': label,
                  'aria-expanded': collapsed ? 'false' : 'true',
                  style: { marginBottom: 12 },
                },
                heading,
                collapsed ? null : h('div', { style: gridStyle }, project.items.map((item) => renderCard(item.track, item.index))),
              ),
            );
          });
          body.push(h('div', { key: 'projects' }, projectNodes));
        }
      }

      return h(
        'div',
        {
          className: `${PREFIX}-root`,
          role: 'region',
          'aria-label': t('title'),
          'aria-busy': fetching ? 'true' : 'false',
          style: {
            boxSizing: 'border-box',
            height: '100%',
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: page ? '16px 20px 24px' : '12px 12px 16px',
            color: T.text,
            fontSize: Math.round(TYPE.body * scaleNow * 10) / 10,
            lineHeight: 1.45,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 } },
          depth > 1
            ? h(
                'button',
                {
                  type: 'button',
                  onClick: goBack,
                  title: t('back_previous'),
                  'aria-label': t('back_previous'),
                  style: { ...buttonStyle(false), padding: '2px 7px' },
                },
                `‹ ${t('back')}`,
              )
            : null,
          h(Breadcrumb, { t, trail }),
          h(
            'div',
            {
              key: 'search',
              role: 'search',
              'aria-label': t('search_label'),
              style: { display: 'inline-flex', alignItems: 'center', minWidth: 0, flex: '0 1 240px' },
            },
            h('input', {
              type: 'search',
              value: search,
              placeholder: t('search_placeholder'),
              'aria-label': t('search_label'),
              'data-board-search': 'true',
              onChange: onSearchChange,
              onKeyDown: onSearchKeyDown,
              style: {
                font: 'inherit',
                fontSize: fs('body'),
                lineHeight: '20px',
                boxSizing: 'border-box',
                width: '100%',
                minWidth: 120,
                padding: '2px 8px',
                borderRadius: 6,
                border: `1px solid ${T.border}`,
                background: T.bg,
                color: T.text,
              },
            }),
          ),
          h('span', { style: { flex: 1 } }),
          page && typeof closePanel === 'function'
            ? h(
                'button',
                {
                  type: 'button',
                  onClick: closePanel,
                  title: t('back_to_chat'),
                  style: buttonStyle(false),
                },
                t('back_to_chat'),
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              onClick: refresh,
              disabled: fetching,
              title: t('refresh'),
              'aria-label': t('refresh'),
              style: { ...buttonStyle(false), opacity: fetching ? 0.55 : 1, cursor: fetching ? 'default' : 'pointer' },
            },
            t('refresh'),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: toggleFilter,
              title: t('filter_hint'),
              'aria-pressed': actionableOnly ? 'true' : 'false',
              style: buttonStyle(actionableOnly),
            },
            t(actionableOnly ? 'filter_actionable' : 'filter_all'),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => {
                // #69: the fold is view state of this visit only, so the
                // per-track overrides are dropped with it and nothing is
                // written to localStorage.
                setCollapsedAll((current) => !current);
                setCollapsedMap({});
              },
              'aria-pressed': collapsedAll ? 'true' : 'false',
              title: collapsedAll ? t('expand_all') : t('collapse_all'),
              style: buttonStyle(collapsedAll),
            },
            t(collapsedAll ? 'expand_all' : 'collapse_all'),
          ),
          h(
            'div',
            {
              role: 'group',
              'aria-label': t('density'),
              title: t('density_hint'),
              style: { display: 'inline-flex', alignItems: 'center', gap: 2 },
            },
            h('span', { style: { fontSize: fs('meta'), color: T.text3, marginRight: 3 } }, t('density')),
            DENSITIES.map((entry, index) =>
              h(
                'button',
                {
                  key: `density-${entry.id}`,
                  type: 'button',
                  onClick: () => pickDensity(index),
                  'aria-pressed': index === density ? 'true' : 'false',
                  title: t(`density_${entry.id}`),
                  style: {
                    ...buttonStyle(index === density),
                    padding: '2px 7px',
                    fontSize: fs('meta'),
                  },
                },
                t(`density_${entry.id}`),
              ),
            ),
          ),
          h(NotifyChip, {
            key: 'notify-chip',
            t,
            target: notifyTarget,
            last: notifyLast,
            open: notifyOpen,
            onToggle: () => {
              setNotifyOpen((value) => !value);
              setNotifyError('');
            },
          }),
        ),
        notifyOpen
          ? h(NotifyPanel, {
              key: 'notify-panel',
              t,
              target: notifyTarget,
              rows: notifySessionRows,
              saving: notifySaving,
              error: notifyError,
              onPick: pickNotifyTarget,
            })
          : null,
        depth === 1
          ? h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 9 } },
              updatedText
                ? h('span', { style: { fontSize: fs('meta'), color: T.text2, ...NUM } }, updatedText)
                : null,
              h(
                'span',
                { style: { fontSize: fs('meta'), color: T.text2 } },
                tpl(t(total === 1 ? 'node_one' : 'node_count'), { n: total }),
              ),
              stale ? staleBadge(t) : null,
            )
          : null,
        deletedNotice
          ? h(
              'div',
              {
                role: 'status',
                'data-deleted-notice': deletedNotice.id,
                style: {
                  fontSize: fs('body'),
                  color: T.text2,
                  background: T.sunken,
                  border: `1px solid ${T.border}`,
                  borderRadius: 6,
                  padding: '5px 8px',
                  marginBottom: 9,
                },
              },
              tpl(t('deleted_notice'), { id: deletedNotice.id }),
            )
          : null,
        h(ErrorBanner, { key: 'banner', t, payloadError, fetchError, degraded }),
        depth === 1 ? h(Legend, { key: 'legend', t, counts, scale }) : null,
        depth === 1 && searching && searchTotal > 0 ? searchHitsLine(t, searchQuery, searchTotal) : null,
        body,
      );
    }

    /**
     * The full page opened from the left-rail entry: the same board body, laid
     * out wide enough for several tracks side by side.
     */
    function BoardPage(props) {
      return h(BoardPanel, Object.assign({}, props, { variant: 'page' }));
    }

    /**
     * Translator bound to this plugin's namespace in `apply`; components fall
     * back to it when the slot forwards no `t` prop.
     */
    let translateTop = (key) => (DICT.en[key] !== undefined ? DICT.en[key] : key);

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        const locale = ctx.locale;
        if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
          try {
            ctx.effect(() => locale.register(NS, DICT), 'exp-board: dictionaries');
            translateTop = locale.bind(NS);
          } catch (err) {
            console.error('[exp-board] locale registration failed, falling back to English', err);
          }
        }

        const t = (key) => translateTop(key);

        ctx.effect(() => injectStyles(), 'exp-board: styles');

        const backToChat = () => {
          const layout = ctx.layout;
          if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null);
        };

        /* The page itself, keyed by the same id the rail entry below carries. */
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: NS,
              inject: () => ({ closePanel: backToChat }),
            },
            BoardPage,
          ),
        );

        /* The left-rail entry: its id is what the shell dispatches to `main`. */
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 10,
              locale: NS,
              label: () => t('panel_label'),
            },
            BoardIcon,
          ),
        );
      },
    };
  },
});
