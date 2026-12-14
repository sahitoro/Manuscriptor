# Manuscriptor

日本語で書いて、選んだところを右のエージェント（Claude Code）に学術英語へ訳してもらう、論文のための Markdown エディタです。

![英訳の結果カード。左に日本語の原稿、下に訳文と「置き換える」ボタン、右に Claude Code の端末](docs/screenshots/translate-card.png)

## できること

- **原稿フォルダの .md をそのまま開く** — 独自のデータベースは持ちません。Git・VS Code・同期ツールからも普通のファイルです（[Jade](docs/JADE.md) と同じ考え方）。
- **VS Code のようなエクスプローラー** — フォルダの木（開け閉め・字下げの線・種類ごとのアイコン）、右クリックで新しいファイル・フォルダ・名前を変える・ゴミ箱・Finder で表示・パスをコピー。F2・⌘⌫・矢印キーも使えます。.md 以外（画像・PDF など）はほかのアプリで開きます。
- **日本語で書く** — 書いたそばから見出し・強調が整って見えます（記号はカーソルのある行だけに出ます）。打ち終えると自動で保存します。
- **右クリックで英訳して、そのまま反映** — 選んで右クリック →「英訳して反映」。右のエージェントが訳し終えると、選んだ所がそのまま英文に置き換わります（⌘Z で戻せます）。「原文を `<!-- -->` に残す」「カードで確かめてから入れる」も選べます。既定の入れ方はメニューの「エージェント → 結果の入れ方」で変えられます。
- **英単語の「ほかの候補」** — 訳文の英単語をクリックすると「ほかの候補」が出ます。訳したときの会話が見つかれば、その会話の続き（分岐。元の会話は変えません）で 3 つの候補と使い分けを出し、押すと置き換わります。見つからなければ「新しい会話を始めて候補を出す」を選べます。
- **エージェントを選べる** — 上部の「エージェント設定」で Claude Code・Codex・Antigravity・任意のコマンド（カスタム）を選べます。推論の強さもエージェントごとに記憶します。
- **同じ文書を扱った過去の会話** — パネルの「履歴」で、開いているファイルを扱った Claude Code・Codex の会話（MAGI のスレッドを含む）を探し、「続ける」か「分岐」で開けます。「新しい会話」でいつでも始め直せます。
- **MAGI と同じスキル・MCP** — スキルは各 CLI がいつもの場所（`~/.claude/skills` など。MAGI がリンクしたもの）から読みます。MAGI が渡している MCP（magi-library など）も、メニューの切り替えで同じように渡します。
- **原稿の決まりを守らせる** — 原稿フォルダの `.manuscriptor/glossary.md`（用語の対訳）と `style.md`（文体・投稿先の規定）を、スキルが毎回読みます。
- **端末はそのまま使える** — 右のパネルは本物の端末です。エージェントに続けて頼んだり、終えてシェルを使ったりできます。

![訳文の英単語「differ」をクリックして出した「ほかの候補」。訳したときの会話の続きで、3 つの候補と使い分けが出ている](docs/screenshots/candidates.png)

## 使い方

1. 「フォルダを開く」（⌘O）で、原稿の .md があるフォルダを開きます。試すだけなら「サンプル原稿を開く」。
2. 日本語で書きます。
3. 訳したい所を選んで右クリック →「英訳して反映」（または ⌘⇧E）。推敲は ⌘⇧R、質問は ⌘⇧K、パネルの開け閉めは ⌘J、新しい会話は ⌘⇧N、過去の会話は ⌘⇧H です。
4. 訳文の英単語をクリック →「ほかの候補」。

**推論の強さを変える** — 上部の「エージェント設定」か右パネルの「推論」から「推論の強さ（effort）」を選びます。短い修正なら low、普段の推敲なら medium、論理の検討なら high が目安です。「既定」は CLI の設定に従います。カスタムの場合は起動コマンドに直接指定します。

会話中は「次の会話から」で今の会話を続けられます。「保存して新しい会話」は今の会話を終了し、変更した強さですぐに始めます。

**初めて使うとき** — 右パネル（Windows は Ctrl+J、Mac は ⌘J）の「CLI」でログインやフォルダの信頼確認を済ませます。Claude Code は準備が整うと自動で依頼を送ります。ほかの CLI では入力できる画面になったら「入力準備OK」を押します。すでに依頼が待っている場合は「確認して○件送信」を押してください。

## 動かす

必要なもの:

- macOS（いま確かめているのは macOS だけです）
- Node.js 24 以上（確かめた版は 26）
- [Claude Code](https://code.claude.com/) の `claude` コマンド（ログイン済み）。Codex・Antigravity は任意
- Rust（任意。Jade の検索エンジン jade-core を使うときだけ。確かめた版は 1.100）

```bash
npm install
npm run setup:jade   # 任意: Jade の jade-core をビルドして native/ に置く（一覧と全文検索が速くなる）
npm run dev          # 開発用に起動（変更がすぐ反映される）
```

- npm 11 は、依存のインストールスクリプトを許可制にしています。`node-pty` は macOS 用のビルド済みバイナリを同梱しているので、スクリプトは不要です（`npm install-scripts deny` 済み）。
- Electron 本体は、初めて起動したときにダウンロードされます。
- 使うエージェントは、パネルの左上かメニューの「エージェント → 使うエージェント」で選びます。Codex（`codex`）・Antigravity（`agy`）は、入っていれば選べます。

ほかのコマンド:

| コマンド | すること |
|---|---|
| `npm run typecheck` | 型の確かめ（main・preload と renderer） |
| `npm run build` | `out/` に本番用をビルド |
| `npm run start` | ビルドして起動 |
| `npm run check:plugin` | 同梱の Claude Code プラグインを `claude plugin validate` で確かめる |
| `npm run clean:appledouble` | exFAT などで macOS が作る `._*` を消す（下の注意を参照） |

## 構成

```
src/main/        Electron の main。原稿フォルダ（workspace.ts）、エージェントの端末と依頼（agent.ts）、
                 エージェントごとの起こし方（agents.ts）、過去の会話（sessions.ts）、訳の出どころ（provenance.ts）、Jade（jade.ts）
src/preload/     renderer に渡す API（window.manuscriptor）
src/renderer/    画面（React + CodeMirror 6 + xterm.js）
src/shared/      main と renderer で共有する型
plugin/          同梱の Claude Code プラグイン（skills/translate・polish・alternatives。ほかのエージェントも SKILL.md を読む）
samples/         サンプル原稿（.manuscriptor/ の書き方の見本つき）
scripts/         Jade のセットアップ、AppleDouble の掃除、画面の確かめ用の CDP ドライバ
native/          jade_napi.node の置き場（ビルド物。追跡しない）
reference/       Jade のソースの写し（setup:jade が取ってくる。追跡しない）
docs/            設計（ARCHITECTURE.md）、Jade から取り込んだもの（JADE.md）、これから（ROADMAP.md）
```

仕組みは [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) にあります。

## 外付けドライブ（exFAT）で開発するときの注意

このリポジトリは exFAT のドライブ上で作りました。macOS は exFAT に拡張属性を書けないため、ファイルごとに `._名前`（AppleDouble）を作ります。

- `.gitignore` で無視しているので、Git の差分には出ません。
- ただし `.git` の中にもでき、git が `non-monotonic index …/._pack-….idx` と言うことがあります。そのときは `npm run clean:appledouble` を実行します。
- 濁点のあるかな（「データ.md」など）の `._` ファイルは、`rm` で消せないことがあります（名前の Unicode 正規化の違い）。`clean:appledouble` はこれも消せます。
- 気になるなら、内蔵ディスク（APFS）に置くのがいちばん確実です。

## ライセンス

まだ決めていません。Jade（MIT）由来の部分については [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を見てください。
