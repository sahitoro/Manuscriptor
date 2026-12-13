# Third-party notices

## Jade

Manuscriptor は、Jade（https://github.com/s-orita-dev/jade-md）の jade-core / jade-napi をビルドして使い（`native/jade_napi.node`）、型定義の一部を写しています（`src/main/jade.ts`）。取り込んでいる版は `scripts/setup-jade.mjs` の `PINNED` です。

```
MIT License

Copyright (c) 2026 s-orita

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

jade-core が使う crate（icu_collator、rayon、regex、sha1_smol など）と、Manuscriptor が使う npm パッケージ（Electron、React、CodeMirror、xterm.js、node-pty など）は、それぞれのライセンスに従います。配布物を作るときは、それらの表記もまとめて同梱します（[ROADMAP.md](docs/ROADMAP.md) の「配布」）。

## KaTeX

数式・化学式のプレビューに、KaTeX（https://github.com/KaTeX/KaTeX、MIT License、Copyright (c) 2013-2020 Khan Academy and other contributors）と、その mhchem 拡張（`katex/contrib/mhchem`。KaTeX 側のコードは MIT、中の mhchem のパーサは Apache License 2.0、Copyright (c) 2011-2015 The MathJax Consortium, Copyright (c) 2015-2018 Martin Hensel）を使い、CSS とフォントを同梱します。ライセンスの全文は `node_modules/katex/LICENSE` にあります。配布の前に、ほかの npm パッケージと合わせて表記をまとめます（ROADMAP の「配布」）。
