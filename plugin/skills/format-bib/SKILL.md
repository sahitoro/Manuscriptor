---
name: format-bib
description: 仮登録された PDF や URL、あるいは不完全な BibTeX エントリから正確な書誌情報を調べ、学術論文用の整形済み BibTeX エントリ 1 件を生成する。Manuscriptor エディタが文献の「AI で書誌情報を整形」を依頼ファイル（frontmatter に manuscriptor: 1 と task: format-bib を持つ .md）で頼んできたときに使う。
argument-hint: <依頼ファイルのパス>
---

# 引用文献の BibTeX を正確な形式に整える

引数: $ARGUMENTS

（Claude Code 以外のエージェントがこのファイルを読んでいるときは、頼まれた文の中にある依頼ファイルのパスが引数です。）

## 1. 依頼を読む

引数の依頼ファイル（frontmatter に `manuscriptor: 1` と `task: format-bib`）を読む。

- `key` — 現在の引用キー。
- `bib_file` — 登録されている `.bib` ファイルのパス（確認用。**直接書き換えないこと**）。
- `source_file` — 元の PDF ファイルのパス（ある場合）。
- `source_url` — 元の URL または DOI（ある場合）。
- `workspace` — 原稿フォルダ。`result` — 整形結果を書くファイル。
- 本文 — 現在の BibTeX エントリ（仮登録や不完全な情報）。

## 2. 書誌情報を調べる

可能な範囲で一次情報から正確な書誌情報を取得する。

1. `source_file`（PDF）がある場合は、PDF の先頭ページやメタデータからタイトル・著者全員・出版年・掲載誌（または会議名・出版社）・巻・号・ページ・DOI・arXiv ID を読み取る（必要なら Python やコマンドでテキスト抽出してよい）。
2. `source_url` や見つけた DOI / タイトルから、利用可能な手段で書誌情報を補完・照合する。
3. 確認できない項目を推測で捏造しない。本当に不明なフィールドは省略する。
4. 原稿フォルダの `.manuscriptor/style.md` があれば、引用形式の決まりを確認する。

## 3. BibTeX を整える

- 適切なエントリ種別を選ぶ（`@article`, `@inproceedings`, `@book`, `@incollection`, `@misc` など）。
- 著者名は `Family, Given and Family2, Given2` の標準 BibTeX 形式にそろえる。
- タイトル中の大文字を保つべき略語・固有名詞・化学式は `{...}` で保護する。
- `note = {Manuscriptor: 要整形}` のような仮登録メモは削除する。
- 元の `file` フィールドや `url` フィールドは有用なら残してよい（DOI がある論文なら `doi` を必ず入れる）。
- 引用キーは、現在の `key` が明らかに仮のキー（`pdf2026`, `ref2026`, ホスト名由来など）で、より適切な `第一著者姓（英字小文字）+ 年`（例: `smith2024`）が分かる場合は新しいキーにしてよい。すでに適切な著者+年キーなら元の `key` を保つ。

## 4. 結果を返す

`result` のファイルに、**整形済みの BibTeX エントリ 1 件だけ**を書く（コードフェンスや説明文は入れない）。

```bibtex
@article{smith2024,
  author = {Smith, Alice and Tanaka, Ken},
  title = {{Urban} Heat Island Mitigation via {Landsat} Analysis},
  journal = {Journal of Climate},
  year = {2024},
  volume = {37},
  number = {4},
  pages = {120--135},
  doi = {10.1000/example}
}
```

チャットへの返答では、何を確認してどう整えたか（キーを変更した場合は旧キー → 新キー）と、確認できなかった項目があればその旨を日本語で簡潔に伝える。

**`bib_file` や原稿ファイル自体は直接書き換えない。** エディタが `result` を読んで安全に反映する。
