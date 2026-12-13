# Notice, Provenance, and Licenses

`manuscript-argument-audit` is a unified MAGI skill combining two complementary upstream skills to avoid trigger overlap while preserving their full frameworks and reference documents:

1. **Manuscript Argument Compass (`steer-question-driven-manuscript`)**
   - Upstream repository: https://github.com/chaosbeagle/manuscript-argument-compass
   - Author: Copyright © 2026 Kuan Ting Wu (`chaosbeagle`)
   - License: Creative Commons Attribution 4.0 International (CC BY 4.0) — https://creativecommons.org/licenses/by/4.0/
   - Included files:
     - `references/introduction-argument.md` (verbatim)
     - `references/venue-modes.md` (verbatim)
     - `references/evidence-integrity.md` (verbatim)
     - Core workflow, Level 0 checksum, North-star card, reviewer-first-pass audit, visual argument map, and handoff contract adapted into `SKILL.md` and `agents/openai.yaml`.
   - Upstream acknowledgement: The initial motivation for the Introduction component in Manuscript Argument Compass was influenced by Shih-Hsin Wang, "如何寫出一個有說服力的 Introduction" (2026), https://shihhsinwang0214.github.io/personal_website/zh/notes/writing-compelling-introduction/. The CC BY 4.0 license applies only to original material released by Kuan Ting Wu and does not grant rights in linked third-party works.

2. **Manuscript Structure Auditor (`manuscript-structure-auditor`)**
   - Upstream repository: https://github.com/UCL-ERL/skills (`skills/writing/manuscript-structure-auditor`)
   - Author: Copyright (c) 2026 ERL Lab contributors
   - License: MIT License
   - Included files:
     - `references/structure-checks.md` (verbatim)
     - Depth modes (`quick`/`standard`/`deep`), unit-scoped audit workflow, severity rubric, structural repair actions, repetition map format, rules, and validation criteria adapted into `SKILL.md`.

## Summary of Adaptations

- Merged the overlapping pre-polish manuscript coherence workflows of both upstream skills into a single MAGI skill (`manuscript-argument-audit`) with three explicit modes (`Structure Audit`, `Argument Compass`, and `Full Audit`).
- Added MAGI-specific role boundaries documenting handoffs with `scientific-writing`, `paper-review`, `humanizer_academic`, `materials-ja-en`, `citation-management`, and `literature-review`.
- Kept all four upstream reference documents intact under `references/` for on-demand progressive loading.

## MIT License Text (for UCL-ERL/skills portions)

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
