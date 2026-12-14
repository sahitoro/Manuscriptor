# しくみ

Manuscriptor は Electron のアプリです。Jade の最初の版（Electron + CodeMirror 6）と同じ系統で、右にエージェントの端末を足したものです。

```text
┌ renderer（React） ───────────────────────────────────────────────────────┐
│ Explorer          Editor（CodeMirror 6）                AgentPanel（xterm.js） │
│ フォルダの木       ライブプレビュー・右クリック・選択メニュー   エージェントの TUI       │
│ 作る・名前・ゴミ箱  頼んだ範囲（pending）・訳文の範囲（translated）  選ぶ・新しい会話・履歴  │
│                   「ほかの候補」の窓・結果カード                                   │
└──────────────── window.manuscriptor（preload, contextBridge）────────────────┘
                               │ IPC
┌ main ────────────────────────────────────────────────────────────────────┐
│ Workspace（workspace.ts）     原稿フォルダの木・検索・読み書き・作る・見張り        │
│   └ jade-core（jade.ts → native/jade_napi.node。無ければ JS）                 │
│ AgentSession（agent.ts）      PTY（node-pty）でログインシェル → エージェント        │
│ Handoff（agent.ts）           依頼ファイルと結果ファイルの置き場所・見張り           │
│ PROFILES（agents.ts）         Claude Code・Codex・Antigravity・カスタムの起こし方   │
│ sessions.ts                   過去の会話を、記録（~/.claude・~/.codex）から探す    │
│ ProvenanceStore（provenance.ts）本文に入れた訳文と、それを作った会話の記録          │
└──────────────────────────────────────────────────────────────────────────┘
```

## 原稿フォルダ（Workspace）

- 開いたフォルダの中身を木にします（フォルダが先、名前は日本語の読み順と数の順）。`.` で始まるもの・`node_modules`・`out`・`dist`・`__pycache__` は出しません。
- エディタで開けるのは `.md`・`.txt`・`.bib`・`.tex`・`.csv`・`.json`・`.yaml` など。ほかは OS のアプリで開きます。
- `native/jade_napi.node` があれば、Jade の `Vault.search` で全文検索をします（`tag:`・`title:`・正規表現が使えます）。無ければ JS の簡単な実装です。
- 保存は、隣の一時ファイルに書いてから置き換えます。
- 保存のとき、renderer は「最後に読んだ・保存した中身」（base）を渡し、main はディスクの中身が base と違えば書かずに `conflict` を返します（ほかのアプリ・共著者・同期の変更を上書きしないため。予約した自動保存・タブの切り替え・終了のどの道でも効きます）。競合のバーでは「読み直す」「こちらを残して保存」「両方残す」（手元の版を `名前.手元版-日時.md` に保存してから読み直す）を選びます。選ぶまで、ほかのファイルには移れません。
- 全文検索の索引（jade-core）は、保存やほかのアプリでの変更があると古い印を付け、次の検索の前に作り直します。
- 開いているファイルを 0.4 秒ごとに見張り（Jade と同じ間隔）、ほかのアプリが変えたら知らせます。自分で保存した中身は覚えておき、通知しません。
- フォルダの木は `fs.watch(recursive)` で見張ります。保存の置き換え（あるものがあるまま）では読み直しません。見張れないドライブのために、窓に戻ったときにも読み直します。
- 作る・名前を変える・ゴミ箱（`shell.trashItem`）は main がします。名前に `/`・`\`・`:` と頭の `.` は使えません。拡張子の無い新しいファイルには `.md` を付けます。
- renderer から来るパスは、原稿フォルダの外なら断ります（`workspace.inside()`）。

## エージェントとのやり取り

端末の出力は読みません（TUI の画面を読み取るのは壊れやすいため）。やり取りはファイルで行います。置き場所は OS の一時フォルダの下の `manuscriptor/<pid>-<時刻>/`（以下 `<handoff>`）で、原稿フォルダには置きません。

```text
1. 選ぶ → 右クリック「英訳して反映」（⌘⇧E）
2. main が依頼ファイルを書く        <handoff>/requests/<id>.md
     ---
     manuscriptor: 1
     id: <id>
     task: translate
     source: "<原稿の絶対パス>"
     lines: "13-13"
     workspace: "<原稿フォルダ>"
     result: "<handoff>/results/<id>.md"
     ---
     <選んだ文字>
3. 端末に打ち込む                   Claude Code: /manuscriptor:translate <依頼ファイル> ⏎
                                   ほか: 「<plugin>/skills/translate/SKILL.md を読み…依頼ファイル <…> を処理して」⏎
4. スキルが訳文を書く               <handoff>/results/<id>.md（frontmatter に id、本文は訳文だけ）
5. main が results/ を見張り、renderer に渡す
6. 入れ方が「すぐ置き換える」なら、エディタがそのまま入れる（⌘Z で戻せる）。「カード」ならカードで選ぶ
7. 入れた訳文の範囲に印を付け、訳の出どころ（依頼の id・エージェント・会話の id・原文）を記録する
```

- **原稿のファイルはエージェントに書き換えさせません。** スキルとシステムプロンプトの両方で決めています。置き換えはエディタがするので、取り消しが効き、頼んだ後に書き進めても位置がずれません（`editor/pending.ts` が編集に合わせて範囲を動かします）。
- 質問（⌘⇧K）は、依頼ファイルを `@` で添えた文を入力欄に置くだけで、送りません。続きは人が書きます。
- 自動で入れるときは、エディタにカーソルを移しません（パネルで打っているかもしれないため）。

### 入れる前の照合（fidelity.ts）

- 英訳・材料英訳・推敲の結果が届くと、本文に入れる前に、原文と照らし合わせます（main の `fidelity.ts`）。
  - 日→英の訳では、同梱の materials-ja-en スキルの `scripts/verify.py` を python3 で動かします（数値・単位・化学式・電荷・図表番号。スキルと同じ照合）。原文・訳文は OS の一時フォルダに書き、終わったら消します。mhchem（`$\ce{Fe^{3+}}$`）は Fe³⁺ の形に直してから渡します。
  - アプリの照合: 化合物番号（太字の `**1a**`）・引用キー・図表の番号・電荷。python3 が無いときは数値も見ます。
  - Xcode の CLT が無い mac の `/usr/bin/python3` は、入れる画面を出すので使いません。
- 食い違いの候補があれば、入れ方が「自動反映」でも自動では入れず、確認カードに候補を並べます。候補が無くても、意味の正しさの保証ではありません。
- 結果ファイルが空（作っただけ・frontmatter だけ）のときは、まだ届いていないとみなします。

### エージェントごとの起こし方（agents.ts）

| | 起動 | 依頼の渡し方 | 起動の合図 | 過去の会話 | 裏で候補を聞く |
|---|---|---|---|---|---|
| Claude Code | `claude --plugin-dir <plugin> --add-dir <handoff> --settings … --append-system-prompt-file … [--mcp-config …] [--resume <id> [--fork-session]]` | `/manuscriptor:<task>` | SessionStart フック | `~/.claude/projects/*/*.jsonl` | `claude -p --resume <id> --fork-session --no-session-persistence …` |
| Codex | `codex [resume\|fork <id>] -C <cwd> --add-dir <handoff> [-c mcp_servers.…]` | SKILL.md を読ませる | なし（手動で準備を確認） | `~/.codex/sessions/**/rollout-*.jsonl` | `codex exec resume <id> -o <結果> …` |
| Antigravity | `agy --add-dir <handoff> [--conversation <id>]` | SKILL.md を読ませる | なし | 探さない | できない |
| カスタム | 設定したコマンド | SKILL.md を読ませる | なし | 探さない | できない |

- macOS ではログインシェルから起動し、終了後はシェルに戻ります。Windows では ConPTY で PowerShell を起動し、CLI の終了とともに閉じます。
- 推論の強さはエージェントごとに保存し、起動時に Claude Code と Antigravity には `--effort`、Codex には `-c model_reasoning_effort=…` で渡します。既定とカスタムでは追加しません。進行中の会話には起動時の値を表示します。
- エージェントの切り替え・新しい会話・過去の会話を開くと、前の PTY を止めて新しく起こします。止めた PTY から後で届く出力と終了は無視します（新しい画面と状態を上書きしないように）。
- 入っているかは、ログインシェルの `PATH` で確かめます（パネルの選択肢に「入っていません」と出ます）。
- 環境変数から、親の Claude Code のセッションの変数（`CLAUDECODE` など）を除きます。Manuscriptor を Claude Code の中から起こしたときに、入れ子として扱われないためです。

### スキルと MCP（MAGI と同じものを読む）

- 同梱のスキル（translate・polish・alternatives）は、Claude Code にはプラグインとして、ほかには SKILL.md のパスとして渡します。
- ユーザーのスキルは、各 CLI がいつもの場所から読みます（Claude Code は `~/.claude/skills` とプラグイン、Codex は `~/.codex/skills`）。MAGI の `skills sync` はここにリンクするので、MAGI と同じスキルが読めます。
- MAGI がエージェントに渡している MCP（`~/MAGI/.hermes-magi/userdata/settings.json` の `mcpServers` のうち、有効な stdio のもの）を、Claude Code には `--mcp-config`、Codex には `-c mcp_servers.…` で渡します。メニューの「MAGI の MCP を渡す」で切れます。設定の場所は `MANUSCRIPTOR_MAGI_SETTINGS` で変えられます。

### いつ打ち込むか

- 打ち込むのは、SessionStart のフックで `ready-<合言葉>` が置かれ、端末の書き出しが 0.35 秒止まってからだけです。
- 初回の設定・ログイン・フォルダの信頼の画面に Enter が入らないよう、時間だけで送信を開始しません。15 秒たってもフックが来ない場合や、フックのない CLI では「入力準備OK」または「確認して○件送信」で準備完了を知らせます。
- フックは、この PTY だけが持つ合言葉（環境変数 `MANUSCRIPTOR_SESSION`）を確かめてから印を置きます。同じ設定で別の claude（`claude -p` など）を動かしても、取り違えません。
- フックの入力（JSON）を印に書くので、`session_id` から今の会話の id が分かります。`/clear` で会話が替わったときも読み直します。
- 文字と Enter は分けて送ります。同じかたまりで送ると、貼り付けとして扱われて送信されないことがあるためです。

## 過去の会話（sessions.ts）

- 開いているファイルの絶対パス（NFC・NFD・JSON の書き方の違いも含めて）が出てくる会話の記録を、新しい順に探します（Claude Code と Codex。それぞれ新しい 400 件まで、1 件 64 MB まで）。MAGI のスレッドも、中で動いている Claude Code・Codex の記録として見つかります。
- 見出しは、Claude Code は名前を付けていればそれ、無ければ最初の発言。Manuscriptor の依頼で始まった会話は「英訳（Manuscriptor の依頼から）」などにします。
- 「続ける」はその会話を再開し、「分岐」は元の会話を残して分岐します。その会話を始めたフォルダで開きます。

## 英単語の「ほかの候補」

```text
1. 訳文の英単語をクリック → 「ほかの候補」（訳文の範囲の中なら、点が付く）
2. main が訳の出どころ（provenance.json）から、訳したときの会話を探す
     会話の id が分からなかったとき（Codex など）は、依頼の id が出てくる会話を記録から探す
3a. 見つかった: その会話を裏で分岐して（元の会話は変えない）、alternatives スキルに 3 つの候補を JSON で書かせる
3b. 見つからない:「新しい会話を始めて候補を出す」→ 右のパネルで新しい会話を始め、同じスキルに頼む
4. 候補を押すと、その語（または候補が示した句）を置き換える
```

- 訳の出どころは `userData/provenance.json` に置きます（原稿フォルダには置きません）。本文の印は、開いたときに記録の訳文を本文から探して付け直し、保存のたびに今の形に合わせます。
- 印は取り消し・やり直しに付いていきます（`invertedEffects`）。訳を入れたのを ⌘Z で戻すと、印も外れます。
- Codex の `exec resume` は分岐できないので、元の会話に続けて書かれます。

## 画面（renderer）

- `components/Explorer.tsx`: VS Code に寄せたフォルダの木。開け閉めは `localStorage` にフォルダごとに覚えます。
- `components/AgentPanel.tsx`: エージェントの選択・状態・新しい会話・履歴・端末。端末は暗い色のままにします（エージェントの画面は暗い背景を前提に色を付けるため）。枠はアプリの色にそろえます。
- `components/Candidates.tsx`: 「ほかの候補」の窓。数字キーでも選べます。
- `editor/setup.ts`: CodeMirror の拡張一式。YAML frontmatter、GFM、日本語の禁則（CSS の `line-break: strict`）。
- `editor/livePreview.ts`: カーソルのない行で `#`・`*`・`~~`・`` ` `` を隠します（Jade の考え方）。
- `editor/pending.ts`: 頼んだ範囲の印。編集に合わせて動き、範囲ごと消されたら見つからなくなります（そのときはコピーに切り替えます）。
- `editor/translated.ts`: 本文に入れた訳文の範囲の印。
- `editor/math.ts`: カーソルの無い所の `$…$`・`$$…$$` を KaTeX（mhchem 入り）で描きます。描けない式は文字のまま。
- `editor/cite.ts`: `@` で文献の補完（main の `bib.ts` が原稿フォルダの .bib・CSL JSON を読む）。文献に無いキーに波線。
- `editor/diff.ts`: 推敲のカードの差分（語単位。日本語は 1 字ずつ）。
- `components/HistoryPanel.tsx`: 変更履歴（⌘⇧Y）。訳の出どころの記録から、入れた訳文を並べ、原文に戻す。
- `components/ConsistencyPanel.tsx`: 本文と SI の整合チェック（⌘⇧L）。照合は main の `consistency.ts`（electron に触れない純粋な関数）。
- `components/ExportDialog.tsx`: 書き出し（⌘⇧X）。main の `export.ts` が Pandoc をログインシェルの PATH で探し、`execFile` で動かします。CSL・参照 docx は userData の state.json に覚えます。
- 右クリックのメニューは OS のメニュー（main の `Menu.popup`）で出します。
- 打ち終えて 0.8 秒で自動保存します。依頼の前にも保存し、エージェントが前後の文を読めるようにします。

## 安全

- `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。renderer は `window.manuscriptor` だけを使います。
- 本番の CSP は `script-src 'self'`。開発中だけ Vite の HMR のために緩めます。
- 外へのリンクは OS のブラウザで開き、アプリの中では開きません。

## 確かめ方

- 型: `npm run typecheck`。プラグイン: `npm run check:plugin`。
- 画面: 本物の設定を汚さないよう、一時フォルダを `MANUSCRIPTOR_USER_DATA` に渡して `--remote-debugging-port=9333` で起こし、`scripts/cdp.mjs` で操作・撮影します（`click x y [right]`・`key Meta+Shift+z` など）。
- 右のパネルを本物の claude で確かめると、ユーザーの Claude Code の初回設定に触れます。代わりに、`state.json` の `agent` を `custom`、`customCommand` を依頼ファイルに決まった結果を書く小さなスクリプトにして確かめます。
- スキルだけ: 依頼ファイルに対して、同じ `settings.json` などを付けて `claude -p "/manuscriptor:translate <依頼ファイル>"` を原稿フォルダで動かします（端末の初回設定を通らずに済みます）。その会話の id を `provenance.json` に書いておけば、「ほかの候補」の裏の分岐まで確かめられます。
- OS の右クリックのメニューは外から押せないので、main を `--inspect` で起こし、`Menu.prototype.popup` を差し替えて、出した項目と選んだ項目を確かめます。
