# Manuscriptor

日本語で書いて、選んだところを右のエージェント CLI（Claude Code・Codex など）に学術英語へ訳してもらい、そのまま本文に入れる、論文のための Markdown エディタです。Electron + React + CodeMirror 6 + xterm.js + node-pty。Jade（MIT）の jade-core を検索に使い、考え方を写しています。

- 仕組み: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Jade から取り込んだもの: [docs/JADE.md](docs/JADE.md)
- これから: [docs/ROADMAP.md](docs/ROADMAP.md)

## 守ること

- **報告の前に確かめる。** 「直した」「できた」と言う前に、自分で動かして確かめます。確かめていないことは「確かめていない」と書きます。推測と実測を分けます。
- **原稿のファイルを、エージェントに直接書き換えさせない。** 依頼ファイル → 結果ファイル → エディタで入れる、の流れを崩しません（取り消しと、頼んだ後の書き進めのため）。
- **端末に、時間の決め打ちで打ち込まない。** 打ち込むのは SessionStart のフックが来てからだけです。決め打ちで打つと、Claude Code の初回設定やフォルダの信頼の画面に Enter が入ります（2026-12-12 に起きました）。
- **原稿フォルダにアプリのデータを置かない。** 置いてよいのは、人が書く `.manuscriptor/glossary.md`・`style.md` だけです。
- **エージェントの元の会話を、確かめや候補出しで書き換えない。** 過去の会話に聞くときは分岐（`--fork-session`）にします。Codex の `exec resume` だけは分岐できないので、そう書いてあります。
- **確かめに、本物の設定や原稿を使わない。** `MANUSCRIPTOR_USER_DATA` に一時フォルダを渡し、サンプルの写しで確かめます。右のパネルの claude を確かめで進めると、ユーザーの Claude Code の設定（初回設定・テーマ・フォルダの信頼）が変わるので、進めるのはユーザーが頼んだときだけです。スキルは `claude -p` で確かめます（ARCHITECTURE.md の「確かめ方」）。
- `reference/` は読むだけです。Jade のコードを写すときは、コメントに出典（`jade-md: crates/…`）を書き、THIRD_PARTY_NOTICES.md を保ちます。
- コミット・プッシュは、ユーザーが頼んだときだけ行います。

## コマンド

| コマンド | すること |
|---|---|
| `npm run dev` | 開発用に起動 |
| `npm run typecheck` | 型の確かめ（コミットの前に必ず） |
| `npm run build` | `out/` にビルド |
| `npm run check:plugin` | `plugin/` を `claude plugin validate` で確かめる（スキルを変えたら必ず） |
| `npm run setup:jade` | Jade を `reference/` に取ってきて、`native/jade_napi.node` を作る |
| `npm run clean:appledouble` | `._*` を消す（git が `non-monotonic index` と言ったら） |
| `node scripts/cdp.mjs …` | 動いているアプリを外から操作・撮影する |

## 書き方

- コメント、文書、UI の文言は日本語で書きます。スキル（`plugin/skills/*/SKILL.md`）も日本語です。
- IPC で受け渡す型は `src/shared/types.ts`、renderer に見せる API の形は `src/shared/api.ts` に書きます。preload はその形を実装するだけです。
- renderer から来るパスは、main で `workspace.inside()` を通します。
- 保存しないと困るもの（設定・訳の出どころなど）は main の `userData` に、見た目の好み（パネルの幅・木の開け閉めなど）だけを renderer の `localStorage` に置きます。
- エージェントごとの違いは `src/main/agents.ts` の `PROFILES` に閉じ込めます。ほかの所で `if (agent === 'codex')` と分けません。

## このドライブ（exFAT）の注意

- macOS がファイルごとに `._名前`（AppleDouble）を作ります。`.gitignore` 済みですが、`.git` の中にもでき、git が読み違えます。`npm run clean:appledouble` で消します。
- 濁点のあるかなの名前は、readdir が NFD で返し、unlink は NFC でないと通りません。rename はどちらでも通ります（2026-12-12 に確かめた）。
- tsconfig は `**/._*` を除いています。ツールが `._*` を拾ったら、除く設定を足します。
