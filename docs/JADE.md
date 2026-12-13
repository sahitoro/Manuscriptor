# Jade から取り込んだもの

[Jade](https://github.com/s-orita-dev/jade-md)（[jade-md.app](https://jade-md.app/)）は、ローカルの Markdown フォルダをそのままメモとして使う Windows 向けのメモアプリです（MIT）。はじめ Electron + CodeMirror 6 で作られ（1.x）、いまは Rust + GPUI に移っています（2.x）。

- 取り込んでいる版: `0908fdc`（Jade 2.11.0、2026-12-09）。`scripts/setup-jade.mjs` の `PINNED`。
- ソースの写し: `reference/jade-md/`（`npm run setup:jade` が取ってくる。追跡しない。読むだけで、書き換えない）。

## 方針

Jade の 2.x（GPUI）は Windows 専用で、端末を埋め込む部品もありません。そこで Manuscriptor は、Jade の **1.x と同じ Electron + CodeMirror 6** で画面を作り、Jade の **UI に依存しない部分（jade-core）をそのまま使い**、Jade の **考え方** を写します。

## そのまま使うもの（コード）

| Jade | Manuscriptor での使い方 |
|---|---|
| `crates/jade-core`（Vault の読み込み・タグ・`[[リンク]]`・バックリンク・検索） | `crates/jade-napi`（N-API）をビルドして `native/jade_napi.node` に置き、main から読む（`src/main/jade.ts`）。一覧と全文検索に使う |
| `crates/jade-napi/index.d.ts` | 使う所だけ `src/main/jade.ts` に写した |

- jade-core は Windows 専用のコードを持たず、macOS（Apple Silicon、Rust 1.100）でそのままビルドでき、Node 26 と Electron 45 で読めました（2026-12-12）。
- N-API なので、同じ `.node` を Node と Electron の両方で読めます（Jade の README のとおり）。

## 写した考え方

| Jade | Manuscriptor |
|---|---|
| 1 ファイル 1 メモ。独自のデータベースを持たない | 原稿フォルダの `.md` をそのまま開く。アプリのデータは原稿フォルダに置かない（エージェントとのやり取りは OS の一時フォルダ） |
| メモのフォルダにはアプリのデータを置かない | 原稿フォルダに置くのは、人が書く「原稿の決まり」（`.manuscriptor/glossary.md`・`style.md`）だけ |
| ほかのアプリでの変更を 0.4 秒ごとに読み直す | 同じ間隔で見張る（`fs.watchFile`）。エージェントや Git が書き換えても追いつく |
| 記号はカーソルのある行だけに出すライブプレビュー | `editor/livePreview.ts`（見出し・強調・打ち消し・インラインコード） |
| 日本語の折り返しの禁則（jade-linebreak） | CSS の `line-break: strict` に任せる |
| frontmatter（`meta['#raw']`） | エディタは YAML frontmatter として読む |
| 報告の前に確かめる・推測と実測を分ける（CLAUDE.md） | Manuscriptor の CLAUDE.md にも同じ決まりを置いた |

## まだ取り込んでいないもの

[ROADMAP.md](ROADMAP.md) に書いています。主なもの: バックリンク・アウトラインの情報パネル、`[[リンク]]` の補完、タブと分割表示、Quick Open（⌘P）とコマンドパレット、表の入力支援、数式（KaTeX）と Mermaid、HTML・PDF への出力、履歴（jade-core の `history`）。

## 版を上げるとき

1. `JADE_REV=<コミット> npm run setup:jade` でビルドし、アプリで一覧と検索を確かめる。
2. `index.d.ts` が変わっていれば、`src/main/jade.ts` の型を合わせる。
3. `PINNED` と、このファイルの「取り込んでいる版」を直す。
