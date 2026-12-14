// 引用（[@key]）の補完と、文献に無いキーの波線。
// 文献は main の cite:list（.bib・CSL JSON）から読む。フォルダが変わったとき・窓に戻ったとき・
// エディタに戻ったときに読み直す。文献ファイルが 1 つも無いときは、波線を出さない。

import { type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, hoverTooltip, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { CiteEntry, CiteList } from '../../../shared/types'
import { XREF_ID_RE } from '../../../shared/xref'

const setCite = StateEffect.define<CiteList>()

const citeField = StateField.define<CiteList>({
  create: () => ({ files: 0, entries: [] }),
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setCite)) return e.value
    return v
  }
})

// ---- 絞り込み（単体で確かめられるよう、純粋な関数にしてある） ----

/** 「Oke 1982」「Oke ほか 1982」の形の短い著者名 */
export function shortAuthors(authors: string[]): string {
  if (authors.length === 0) return ''
  const sur = (a: string): string => (a.includes(',') ? a.split(',')[0] : (a.trim().split(/\s+/).pop() ?? a)).trim()
  if (authors.length === 1) return sur(authors[0])
  if (authors.length === 2) return `${sur(authors[0])} & ${sur(authors[1])}`
  return `${sur(authors[0])} et al.`
}

/** 補完の説明: 「著者 年 — 題」 */
export function describeEntry(e: CiteEntry): string {
  const head = [shortAuthors(e.authors), e.year].filter(Boolean).join(' ')
  return [head, e.title].filter(Boolean).join(' — ')
}

/** キー・著者・年・題・雑誌で絞り込む（空白で分けた語が、すべてどこかに含まれるもの。キーの先頭一致を先に） */
export function filterEntries(entries: CiteEntry[], query: string): CiteEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return entries
  const scored: { e: CiteEntry; score: number }[] = []
  for (const e of entries) {
    const key = e.key.toLowerCase()
    const hay = [key, e.authors.join(' '), e.year, e.title, e.journal, e.doi].join(' ').toLowerCase()
    if (!words.every((w) => hay.includes(w))) continue
    scored.push({ e, score: key.startsWith(words[0]) ? 0 : key.includes(words[0]) ? 1 : 2 })
  }
  return scored.sort((a, b) => a.score - b.score).map((s) => s.e)
}

// ---- 補完 ----

export function citeCompletion(ctx: CompletionContext): CompletionResult | null {
  const m = ctx.matchBefore(/@[^\s@[\]();,]*/)
  if (!m) return null
  // メールアドレス（abc@def）は引用にしない
  if (m.from > 0 && /\w/.test(ctx.state.sliceDoc(m.from - 1, m.from))) return null
  const { entries } = ctx.state.field(citeField)
  if (entries.length === 0) return null
  const query = m.text.slice(1)
  const options: Completion[] = filterEntries(entries, query)
    .slice(0, 50)
    .map((e) => ({ label: e.key, detail: describeEntry(e), apply: e.key, type: 'text' }))
  if (options.length === 0) return null
  return { from: m.from + 1, options, filter: false }
}

// ---- 文献に無いキー ----

const KEY_RE = /(?<![\w.])@([A-Za-z0-9_](?:[\w:.#$%&+?<>~/-]*[\w])?)/g

export interface CiteUse {
  key: string
  from: number
  to: number
}

/** 本文の [ … @key … ] の中のキーを探す */
export function findCiteKeys(text: string): CiteUse[] {
  const out: CiteUse[] = []
  const group = /\[[^\][\n]*@[^\][\n]*\]/g
  for (let g = group.exec(text); g; g = group.exec(text)) {
    KEY_RE.lastIndex = 0
    for (let k = KEY_RE.exec(g[0]); k; k = KEY_RE.exec(g[0])) {
      const from = g.index + k.index + 1
      out.push({ key: k[1], from, to: from + k[1].length })
    }
  }
  return out
}

function skip(state: EditorState, pos: number): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, 1) as { name: string; parent: unknown } | null; n; ) {
    if (/Code|Comment|HTML|Frontmatter|Yaml/.test(n.name)) return true
    n = n.parent as typeof n
  }
  return false
}

const missingMark = Decoration.mark({ class: 'cm-cite-missing' })

function build(state: EditorState): DecorationSet {
  const { files, entries } = state.field(citeField)
  const builder = new RangeSetBuilder<Decoration>()
  if (files === 0) return builder.finish()
  const known = new Set(entries.map((e) => e.key))
  for (const u of findCiteKeys(state.doc.toString())) {
    if (known.has(u.key) || XREF_ID_RE.test(u.key) || skip(state, u.from)) continue
    builder.add(u.from, u.to, missingMark)
  }
  return builder.finish()
}

const missingField = StateField.define<DecorationSet>({
  create: (state) => build(state),
  update(deco, tr) {
    if (tr.docChanged || tr.effects.some((e) => e.is(setCite))) return build(tr.state)
    return deco
  },
  provide: (f) => EditorView.decorations.from(f)
})

const missingTip = hoverTooltip((view, pos, side) => {
  const set = view.state.field(missingField)
  let hit: { from: number; to: number } | null = null
  set.between(pos, pos, (from, to) => {
    if (from <= pos && pos <= to) hit = { from, to }
  })
  if (!hit) return null
  const h = hit as { from: number; to: number }
  if (side < 0 && pos === h.to) return null
  return {
    pos: h.from,
    end: h.to,
    above: true,
    create() {
      const dom = document.createElement('div')
      dom.className = 'cm-cite-tip'
      dom.textContent = '文献ファイルに無いキーです'
      return { dom }
    }
  }
})

// ---- 読み込み ----

const loader = ViewPlugin.fromClass(
  class {
    private dead = false
    private last = ''
    private lastAt = 0
    private offs: (() => void)[] = []
    private view: EditorView
    constructor(view: EditorView) {
      this.view = view
      const api = window.manuscriptor
      if (!api?.cite) return
      this.offs.push(api.workspace.onChanged(() => void this.load()))
      const onUpdated = (): void => void this.load()
      window.addEventListener('manuscriptor:cite-updated', onUpdated)
      this.offs.push(() => window.removeEventListener('manuscriptor:cite-updated', onUpdated))
      void this.load()
    }
    async load(): Promise<void> {
      this.lastAt = Date.now()
      try {
        const list = await window.manuscriptor.cite.list()
        const sig = JSON.stringify(list)
        if (this.dead || sig === this.last) return
        this.last = sig
        this.view.dispatch({ effects: setCite.of(list) })
      } catch {
        // 読めなくても、エディタは動く
      }
    }
    update(u: ViewUpdate): void {
      // ファイルを開いて本文がまるごと入れ替わったとき（フォルダを開いた直後など）
      if (u.docChanged) {
        const len = u.startState.doc.length
        let swapped = false
        u.changes.iterChanges((fromA, toA, _fb, _tb, ins) => {
          if (fromA === 0 && toA === len && ins.length > 0) swapped = true
        })
        if (swapped && Date.now() - this.lastAt > 300) void this.load()
      }
      // エディタに戻ったとき（.bib を直して戻ったときなど）。1.5 秒より間を空ける
      if (u.focusChanged && u.view.hasFocus && Date.now() - this.lastAt > 1500) void this.load()
    }
    destroy(): void {
      this.dead = true
      for (const off of this.offs) off()
    }
  }
)

const citeTheme = EditorView.baseTheme({
  '.cm-cite-missing': {
    textDecoration: 'underline wavy #b23a2e',
    textUnderlineOffset: '3px'
  },
  '.cm-cite-tip': { padding: '3px 8px', fontSize: '12px' }
})

export const cite: Extension = [
  citeField,
  missingField,
  missingTip,
  loader,
  citeTheme
]
