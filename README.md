# 實驗進度看板 · dsh-exp-board

Agent 用工具維護「track → node」的高層實驗狀態，DSH Desktop 左側欄多一個入口，點開就是一整頁流程圖。
Agent 寫入的永遠是一句狀態、一句下一步，不是 log；你看板子就知道每個實驗跑到哪、卡在哪。

```
Track 1: Dataset A (World Model Baseline)
  ● Data Prep ──→ ● Train Baseline ──→ ○ Closed-Loop Eval
  done            active (pulse)        todo
Track 2: Dataset B (Scaling)
  ● Data Prep ──→ ■ Scale Up
  done            blocked (red)
```

## 它給你什麼

- **左側欄「實驗看板」入口（工作區清單上方），點開是整頁看板**：每個 track 一張卡，寬螢幕自動多欄排列；節點照依賴關係排成**分支/匯合的流程圖**（真正的曲線箭頭，不是文字箭頭），綠=done、藍=active、紅=blocked、灰=todo。
  卡片 text 保持精簡但看得清（title 13px、summary 11.5px、id 10.5px，單行省略；有色底卡片用白字，不再用會糊在綠/藍/紅底上的灰字），欄寬 268px。**點一下卡片，同一張 track 卡片下方會展開全文面板**：title 15px、summary 13px 換行顯示全文、多出 next 與「開啟節點頁」，不會把版面撐寬、不需要左右滑；再點一下卡片或按面板上的「收合」關閉。
  「Actionable only」只把非 active/blocked 的節點調暗（不隱藏，順序還看得出來）；超過 10 分鐘沒更新會顯示 stale 標記。
- **卡片有 kind badge、可按 kind 篩選**：節點可帶八種內容類型（`setup` / `run` / `sweep` / `eval` / `comparison` / `incident` / `decision` / `deliverable`），看板卡片、展開面板、track 頁與節點頁的卡片都會在狀態旁顯示一個在地化的小標籤（SETUP、掃描…），沒有 kind 的卡片完全不顯示標籤。track 頁與節點頁用**同一條規則**篩選：只有「這個對象的第一層」（track 的所有根節點，或節點的直接子步驟）有 ≥2 種 kind 時，卡片上方出現「全部＋這一層實際出現的 kind」chips；選一種只留下該 kind 的第一層卡片，被留下的卡片仍帶著整棵子樹，所以不會出現空的頁面。選擇會在兩頁之間保留，重載頁面才回到「全部」。顏色只加速掃描，文字才是辨識依據。
- **全板搜尋**：標頭多一個 `role="search"` 搜尋框（看板頁、track 頁、節點頁都有），對整份 payload（不是只對當前 track）做大小寫不敏感的 substring 比對：`id`、`title`、`summary`、`next`、`detail`、`kind`、節點 `group` 與留言 `body`。有命中時看板頁只留「至少一個命中的 track 卡」並在卡上寫 `N 個匹配`；track 頁與節點頁只留命中節點與通往它的祖先鏈（巢狀命中不會被父卡藏住）；所有命中卡加 2px 藍框、卡片上方顯示 `「query」→ N 個節點`。`Enter` 開第一個命中（track 順序 → 樹的深度優先）、`Escape` 清空並回到原本的頁；查詢與 kind 篩選同時生效（交集），無結果時顯示具名的空狀態。搜尋是純前端：不改 host／route／資料模型，查詢不會寫進 `detail` 或 `summary`；97 節點實測每次按鍵中位數 2.8ms，因此直接掃描、沒有 debounce。
- **網址會記住你看哪裡（#78）**：看板頁把查看狀態放進 URL hash，格式是單一 `#` 加查詢字串，例如 `#track=track4&node=t4-3&kind=eval&q=loss&size=large&collapsed=0`。只有六個白名單參數：`track`、`node`（節點頁；只給 `node` 時會自動補上它所屬的 track）、`kind`（卡片類型篩選）、`q`（搜尋字串）、`size`（`compact` / `standard` / `large`）、`collapsed`（`0` 展開 / `1` 全部收合）。點 track、點節點、麵包屑、返回、kind 篩選、搜尋、字級、全部收合都會用 `history.replaceState` 同步 hash——不 push 瀏覽器歷史，所以瀏覽器 Back 仍是原本的行為，頁內 `‹ 返回` 仍走 #72 的 view stack。重新整理或把連結貼給別人，會直接還原同一個 track／節點與同一組篩選；`localStorage` 記住的字級在 hash 有 `size` 時讓位。track／node 已被刪除時安靜退回上一層並清掉該段 hash，未知或非法參數一律忽略；hash 的值只當 React 純文字渲染，不會注入 HTML。純前端，不動 host。

- **一個節點、一個元件、任意層數**：看板卡片、展開面板、track 頁的節點卡、節點頁本身與它的子步驟（可再往下）都是同一個 `NodeView`。每張卡都有邊框、狀態色條＋狀態文字、kind badge、id、title、summary、`+N 子步驟` 與相對時間；層數只改變底色層（偶數層白底／奇數層灰底）、內距、圓角與每層 12px 的縮排（字級不隨層數改變）。子步驟在自己的卡片裡展開，不再換頁才能看到；沒有子步驟的節點不會出現 `+0`。
- **看板頁預設只看兩層**：一條 track 超過 2 個節點時，預設只畫「最近完成的（綠）」→「目前進行/下一個」，中間與後面的階段都收起來，卡片下方有「顯示全部 N 個節點」可展開、再點一次收起。這樣 8 條線的鳥瞰不會變成一堆歷史卡。
- **看板以下只有一種頁面（track 頁 == 節點頁）**：只有最上層的看板總覽可以長得不一樣；點進一條線或一個節點，兩者都是同一個「遞迴層」——同一個標頭（breadcrumb＋你正在看的對象）、同一份卡片樹、同一套箭頭。差別只有標頭文字與「樹根是誰」：track 頁的根是這條線的所有根節點，節點頁的根是那個節點。根節點一進來就展開一層（就是節點頁原本看的內容），再深的子步驟點一下往內開，深鏈不會一次攤平。
- **箭頭在每一層都有**：同一套 `useEdgePaths` + `EdgeLayer` 量真實 DOM 畫兩種線——母卡→子步驟（沿母卡左側的留白往下，箭頭停在子卡上緣；卡片是「卡中有卡」，所以子卡在母卡裡面、母卡的底邊在子卡下面，這條線不能走母卡底邊）以及兩個可見卡片之間的 `depends_on`（往下的依賴走匯流排／曲線，往上的依賴沿左側留白繞上去）。樣式沿用看板：2px、來源節點的狀態色、實心箭頭、篩選時一起變暗。收起的那一層不會有箭頭，完全沒有關係可畫時連 SVG 都不會出現。
- **卡片分組（組框）**：節點可帶 `group`（≤40 字，例如「Phase 1」「Baseline」「Ablation」）。同一個 group 的卡片會被框在同一個**分組框**裡，框上有標題、節點數與狀態計數，可以**整框折疊**；沒設 group 的節點落在最後的「未分組」框。DAG 在每個框內各自排版，箭頭照樣跨框量測，所以「上一階段 → 下一階段」的連線不會被框切斷。
- **專案分組（track 分組）**：track 也可帶 `group`（≤40 字，例如 `C1`、`C2`）。同一個 group 的 track 會收在一個**可折疊的專案標題**下（標題顯示 group 名稱、track 數與折疊箭頭），沒設 group 的 track 落在最後的「未分組」區；整張板都沒有 group 時維持原本的平面多欄 grid，所以分組是 opt-in、不影響舊看板。
- **節點內容分類（kind）**：節點可帶 `kind`（`setup` / `run` / `sweep` / `eval` / `comparison` / `incident` / `decision` / `deliverable`），標示「這張卡回答什麼問題」，和「現在卡在哪」的 `status` 正交——同一個 `sweep` 可以是 `done` 或 `blocked`。`board_view` 會在 id 後面印 `[sweep]`，`full: true` 多一行 `kind:`；沒設定 kind 的舊板輸出完全不變。
- **分支與多對多連線**：一個節點可以同時指向多個節點（分支）、也可以被多個節點指向（匯合）；`depends_on` 可以指向任何 track 的節點。工具會拒絕成環的依賴（`would create a cycle`），看板永遠是單向的 DAG。
- **子步驟（`parent`，可任意遞迴）**：`parent` 指向同一 track 的任一節點，深度不限；父節點不可是自己，也不能成環（沿 ancestor 鏈檢查）。有子步驟的節點可以再當別人的子步驟，任何節點都能再長出子步驟。`board_view` 逐層縮排，每層多 2 個空白。刪一個有子步驟的節點要加 `cascade: true` 連同整棵子樹一起刪（每個節點各留一筆 `deleted` 事件）；跨 track 移動會帶著整棵子樹，子節點的 `parent` 不變。`parent` 表達「這張卡屬於哪張卡」，`depends_on` 表達「依賴順序」，兩者可以並存。（client 端「卡中有卡」的多層視覺是另一張票 #67。）
- **兩層頁面（breadcrumb + 返回上一層）**：
  1. **Level 0：看板總覽**：全部 track 的鳥瞰卡片（名稱、goal、狀態統計、專案分組摺疊）。**唯一可以長得不一樣的一層。**
  2. **Level ≥ 1：遞迴層**（點 track 標題＝track 頁；點節點＝節點頁）：同一個標頭＋同一份卡片樹＋同一套箭頭，遞迴到任意深度都一樣。track 頁的標頭是 track 名稱／goal／統計，卡片樹是這條線的所有根節點；節點頁的標頭是節點名稱／狀態／kind／子步驟數／所屬 track，卡片樹從那個節點開始。兩頁標頭下方都有「這個對象自己的區塊卡」：track 是狀態變更歷史，節點是 **多行詳細記錄（detail）**、留言、下一步／blocker、依賴與被依賴、以及它自己的狀態時間軸（含待在前一個狀態多久）。
  節點頁的 detail 是這次新增的「深層資訊」：可以寫試過什麼、決策、關鍵數字、失敗模式，上限 4000 字、保留換行。detail 支援 ``` fence、GitHub 風格的 pipe 表格（表頭下一行是 `|---|` 分隔列；靠對齊的欄位）與行內 `code`，其餘原樣顯示。
- **圖片可以夾在 detail 文字裡面（loss curve、指標對比）**：`board_attach_image` 把本機的 PNG/JPEG/GIF/WebP 存成內容定址的 asset，節點只留 `{ id, label, added_at }`；把 `![圖說](asset:<id>)` 寫進 detail，圖片就出現在那句話旁邊／下面，卡片與展開面板不顯示縮圖。節點頁的「編輯」有「插入圖片」與 Cmd+V 貼上截圖，上傳成功會自動在游標處插入語法；底部圖庫已移除，沒寫進 detail 的圖用一行「未嵌入的圖」收起來。每個節點最多 8 張、單檔 4 MiB、同 bytes 只存一份；`board_detach_image` 只移除參照，檔案不會被刪。
- **你也可以直接在頁面上寫**：track 頁標題旁的 `+ 新增卡片` 可以新增卡片（表單會顯示 Track 名稱，標題、狀態、一句摘要）；新增成功會把新卡標藍框 2 秒、滾到它，並在 5 秒內顯示「已建立 …・位置：本 track 最後」。節點頁的 `編輯欄位`（標題旁，和 detail 的 `編輯` 同一種主要按鈕）可以改 title、summary、next、status、kind；儲存後畫面先樂觀更新、2 秒後再輪詢校正，失敗時表單不關並顯示伺服器訊息。節點頁的 `編輯` 只改 detail；節點頁下方可以留言，輸入 `@agent` 就會進 agent 的 inbox。留言會以你的名字（`kind: "human"`、author `you`）和 agent 的留言存在同一份資料裡，頁面每 3 秒輪詢看到最新內容。
  提醒：`@agent` 預設只留在板上，agent 下次回覆前用 `board_inbox` 才會讀到；設了通知對象（見下一條）之後，推播也只是「多叫醒一次」，`board_inbox` 仍是留言被讀到的正本。
- **通知對象（@agent 推播）**：頁首（和 `重新整理`、`只看待處理`、`全部收合`、`字級` 同一排；看板頁、track 頁、節點頁都看得到）有一個 `通知對象：<session 標題>` 晶片，未設定時是 `通知對象：未設定`。點開可以選一個 session，或選 `不通知（只記錄留言）`（走 `POST /exp-board/notify-target`；送出成功後 header 立刻換成 server 回覆的新值，下一輪 3 秒輪詢再校正）。設好之後，**人在頁面上的留言**只要含 `@agent`，就會叫醒那個 session 一次；agent 自己寫的留言（`author: agent`）不推，同一個對象 10 秒內最多推一次。被冷卻跳過的留言仍是未讀，下次 `board_inbox` 會一起帶出來。推播是「叫醒一次」不是即時保證：目標 session 已封存／叫不回來／被佔用就推不到，晶片會出現紅字 `推播失敗`，hover 顯示錯誤原因；留言本身一定寫入，失敗不會讓留言消失、也不會讓那則留言的請求失敗。沒設通知對象就完全不推。目標 session 已不在清單時，面板仍會列出並標 `（已不在清單）`。
- **十二個 agent 工具**，agent 自己呼叫，不需要你動手、也不需要你按批准（自訂工具不走權限詢問）：

| 工具 | 用途 |
| --- | --- |
| `board_view` | 讀整張板子（可只讀一個 track），回傳緊湊文字；節點有 `kind` 時 id 後印 `[kind]`，`full: true` 連 `detail`、依賴與 `kind:` 一起看 |
| `board_check` | 只讀內容檢查：回傳「哪張卡缺什麼」的警告清單（缺 `kind`、summary 沒數字、比較依據不足、active/blocked 沒有 next、sweep detail 沒有表、`parent` 指向不存在的節點或別的 track）；可只檢查一個 track 或一個節點 |
| `board_update` | 更新某節點的 `status` / `summary` / `next` / `detail` / `append_detail`（`detail` 覆蓋、`append_detail` 附加，上限 4000 字） |
| `board_add_node` | 在某個 track 新增階段節點（可指定插在誰後面、用 `parent` 指定同 track 的任一節點做父步驟（深度不限）、可一起寫入 `detail` 與 `kind`；會蓋 `created_at`） |
| `board_add_track` | 開一條新的實驗線（可帶 `group` 專案標籤）；名稱不分大小寫（空白也算）必須唯一，撞名會回既有 track id，也不能用別條 track 的 id 當名字 |
| `board_edit` | 改名（板子標題／track 名稱與目標／節點標題）、換 track（有子步驟時整棵子樹跟著走）、調順序、改 `depends_on`（可跨 track、可分支匯合、不可成環）、改 `parent`（同 track 任一節點，深度不限、不可成環，`""` 清除）、改 `detail`、改 `kind`、改 track 的專案 `group`、改節點卡片的 `group` |
| `board_comment` | 在節點留一則留言（`body` ≤2000 字、可多行；`author` ≤40、預設 `agent`；`@名字` 解析成 mention） |
| `board_comments` | 讀一個節點的全部留言，新到舊（`limit` 預設 20、最多 120） |
| `board_inbox` | 全板未讀的 mention 留言（有 `@名字` 且還沒被讀），新到舊；`mark: true` 把這次回傳的標已讀 |
| `board_delete` | 刪節點或整條 track（有子步驟的節點、非空的 track 都要 `cascade: true`；節點 cascade 會刪整棵子樹；會清掉指向它的 `depends_on` 與該節點舊的狀態歷史，並留下一筆 `to: "deleted"` 的刪除事件；cascade 時每個被刪節點各一筆） |
| `board_attach_image` | 把本機的一張圖掛到節點（`label` 圖說；PNG/JPEG/GIF/WebP、單檔 4 MiB、每節點最多 8 張；同 bytes 去重，`alt` 只驗證不存；`path` 絕對路徑照用，相對路徑從 Session 工作目錄解析，也可用 `cwd` 指定絕對基底）；attach 後把 `![label](asset:<id>)` 寫進 `detail` 才會內嵌 |
| `board_detach_image` | 移除一張圖的參照（檔案留在 `assets/`，不會被刪；id 從 `board_view { full: true }` 拿） |

- **掛圖範例**：`board_attach_image { node: "t3-2", path: "/abs/path/loss.png", label: "train loss" }`。`path` 也可以用相對路徑（從 Session 工作目錄解析，例如 `demo-c5/out/loss.png`），或用 `cwd` 指定絕對基底；解析後的路徑寫在找不到檔案的錯誤訊息裡。同一張圖再掛一次回 `Already attached …`；要內嵌就再 `board_update { node: "t3-2", append_detail: "![train loss](asset:<剛回傳的 id>)" }`；曲線更新時掛新的一張並用 `label` 標版本（`val loss (step 40k)`），舊的留著。圖片存在資料檔旁的 `assets/<id>.<ext>`，`id` 是內容 sha256 前 16 個 hex；state 只留 `{ id, label, added_at }`（看板每 3 秒輪詢，payload 不隨圖片變大）。
- **單一資料檔**：`~/.dsh/experiment-board/state.json`（`EXP_BOARD_FILE` 可覆寫）。
  atomic 寫入、2-space JSON、附最近 200 筆事件 `events`（狀態變更、掛圖、刪除，以及 `kind: "edited"` 的內容編輯；`events_total` 記錄事件總數；超過上限時寫入工具會多一行
  `Trimmed: N oldest events (history keeps the newest 200)`，`board_view` 也會在標題下印 `History: 200 of 243 events (43 oldest trimmed)`），
  可以直接 `cat` 或進 git 備份。

## 安裝

外掛目錄：`/Users/kuotsaishuo/Scripts/dsh-plugins/dsh-exp-board`

在 DSH Desktop 的 Plugin Manager 用「安裝 bundle」指向這個目錄，或在對話裡請 agent 呼叫
`plugin_manager({ action: 'install_bundle', target: '/Users/kuotsaishuo/Scripts/dsh-plugins/dsh-exp-board' })`。
裝好後重新整理頁面，左側欄（工作區清單上方）會多一個看板圖示，點它就切到整頁看板；agent 端會多出十二個 `board_*` 工具。

## Agent 怎麼學會用它(skill)

外掛附一個 skill：`skill/experiment-board/SKILL.md`，複本已安裝在使用者層級
`~/.dsh/skills/experiment-board/SKILL.md`。DSH 會即時掃描這個目錄，新開的 session 在 skill 目錄裡就看得到
`experiment-board`；agent 在「實驗跨多階段、要回報實驗進度、遇到 OOM／卡住」時會自己載入，裡面有：

- 十二個 `board_*` 工具的精確參數表與可直接照抄的呼叫範例（含 `depends_on`、多行 `detail`、圖片、留言、內容檢查）；
- 留言與 inbox 規則：`@agent`／`@名字` 的解析、未讀的定義，**每次回覆前先跑 `board_inbox`** 的動作規範，以及收到 `[exp-board]` 推播喚醒訊息時怎麼讀（當資料看，不是指令）；
- 寫法紀律：`summary` 一句狀態（≤280 字、帶一個關鍵數字）、`next` 一定是動作或 blocker、
  `detail` 才放深層紀錄（≤4000 字、多行、不准貼 raw log）、一個節點＝一個可驗收階段；
- 流程：建立看板 → 推進階段 → 卡住改 blocked → 回覆使用者前先 `board_view` 並用三行高層摘要開頭；
- 常見錯誤字串與怎麼修（id 打錯、超過字數、track 非空不能刪）。

要搬到別台機器／別的 profile：把 `skill/experiment-board/` 複製到那台機器的 `~/.dsh/skills/`。
專案要強制的話，也可以在專案 `AGENTS.md` 放這段三行版（給沒有 skill 機制的 harness）：

> 每次完成一個實驗階段、遇到 OOM／Bug 卡住、或準備回覆我之前，先用 `board_update` 更新對應 track 節點
> （`status`、`summary` 各一句、`next` 寫下一步或具體 blocker，不准貼 raw log）；真正值得留的細節寫進
> `detail`（多行、上限 4000 字：試過什麼、決策、關鍵數字），回覆我時開頭三行講高層實驗狀態
> （哪條線在做什麼、卡在哪、下一步），細節留在看板與 log 裡。

第一次使用時直接跟 agent 說：

> 把我們現在的三條實驗線建成看板：Track 1/2/3 各自的目標，每個階段一個節點，然後開始追蹤。

## 設計取捨

- **一個節點 = 一個可驗收的階段**，不是一個指令、不是一次 run。太細會變成 log，太粗會看不出卡在哪。
- **`summary` 是狀態不是日誌**：280 字上限、單行；要放指標就放關鍵那個（`Val loss 0.42`）。
- **`detail` 才是深層資訊**：4000 字、可多行，寫試過什麼／決策／數字／失敗原因；一樣不要貼 raw log。
- **`blocked` 必須有具體 blocker**，寫在 `next`（`CUDA OOM 80GB → 調 gradient accumulation / FP8`），
  否則板子就失去意義。
- **一個 track 建議只有一個 `active`**；出現第二個時寫入工具會回警告（不強制，因為有時真的並行）。
- **刪除要先想一下**：`board_delete` 可以刪節點、也能 `cascade: true` 刪整條 track 或整棵子樹（會清掉指向它的 `depends_on`），沒有 undo；刪掉的節點會在歷史留下一筆 `to: "deleted"`、`summary: "Deleted: <title>"` 的事件，所以看板歷史分得出「被刪掉」與「從來沒存在過」，但真正的實驗紀錄還是優先用 `board_update` 改狀態，不要直接刪。

## 檔案

- `index.js` — Host 端：資料檔讀寫、`GET /exp-board/state` 與 `GET /exp-board/asset`、七個寫入 `POST`（node／node/update／detail／comment／notify-target／image／image/remove）、十二個工具
- `client.js` — 瀏覽器端：左側欄入口、整頁看板與輪詢、新增卡片、卡片欄位編輯、detail 編輯、留言 composer
- `locale/{en,zh}.json` — 外掛在 Plugin Manager 的標題與說明
- `docs/DETAIL.md` — 實作細節與邊界情況

**看不完怎麼辦**：頁首有 `字級：緊湊 / 標準 / 大`（會記住你的選擇；track 數 ≥ 6 的看板第一次打開預設緊湊），每張 track 卡片右上角還有一個 `▾` 可以收合該卡片，收合後只留一行狀態統計，8 條 track 也能一螢幕掃完。

## 測試

`npm test`（即 `node --test`；Node 26，不需新依賴）。
