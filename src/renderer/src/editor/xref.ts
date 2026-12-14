// 図表・式（Fig / Table / Scheme / Eq、SI の S1/S2 含む）のリアルタイム番号バッジ・補完・未定義チェック。

import { type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, hoverTooltip, WidgetType } from '@codemirror/view'
import type { XrefEntry } from '../../../shared/xref'

export const setXrefs = StateEffect.define<XrefEntry[]>()

interface XrefState {
  entries: XrefEntry[]
  byId: Map<string, XrefEntry>
}

const xrefField = StateField.define<XrefState>({
  create: () => ({ entries: [], byId: new Map() }),
  update(v, tr) {
    for (const e of tr.effects) {
      if (e.is(setXrefs)) {
        const byId = new Map<string, XrefEntry>()
        for (const item of e.value) byId.set(item.id, item)
        return { entries: e.value, byId }
      }
    }
    return v
  }
})

class XrefBadge extends WidgetType {
  constructor(
    private label: string,
    private si: boolean,
    private isDef: boolean
  ) {
    super()
  }
  eq(other: XrefBadge): boolean {
    return this.label === other.label && this.si === other.si && this.isDef === other.isDef
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = `cm-xref-badge${this.si ? ' si' : ''}${this.isDef ? ' def' : ''}`
    span.textContent = this.isDef ? this.label : `→ ${this.label}`
    return span
  }
  ignoreEvent(): boolean {
    return false
  }
}

function skipNode(state: EditorState, pos: number): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, 1) as { name: string; parent: unknown } | null; n; ) {
    if (/Code|Comment|HTML|Frontmatter|Yaml/.test(n.name)) return true
    n = n.parent as typeof n
  }
  return false
}

const missingMark = Decoration.mark({ class: 'cm-xref-missing' })

function buildDecorations(state: EditorState): DecorationSet {
  const { byId } = state.field(xrefField)
  const doc = state.doc.toString()
  const items: { from: number; to: number; deco: Decoration }[] = []

  // 1. 定義 {#fig-xxx} / {#tbl-xxx} / {#sch-xxx} / {#eq-xxx} の直後に番号バッジを表示
  const defRe = /\{[^}]*#((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)\b[^}]*\}/gi
  for (const m of doc.matchAll(defRe)) {
    const start = m.index ?? -1
    if (start < 0 || skipNode(state, start)) continue
    const e = byId.get(m[1])
    if (!e) continue
    const end = start + m[0].length
    items.push({ from: end, to: end, deco: Decoration.widget({ widget: new XrefBadge(e.label, e.si, true), side: 1 }) })
  }

  // 2. 参照 @fig-xxx / @tbl-xxx / @sch-xxx / @eq-xxx
  const refRe = /(?<![\w@])@((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)/gi
  for (const m of doc.matchAll(refRe)) {
    const start = m.index ?? -1
    if (start < 0 || skipNode(state, start)) continue
    const end = start + m[0].length
    const e = byId.get(m[1])
    if (e) {
      items.push({ from: end, to: end, deco: Decoration.widget({ widget: new XrefBadge(e.label, e.si, false), side: 1 }) })
    } else if (byId.size > 0) {
      items.push({ from: start, to: end, deco: missingMark })
    }
  }

  items.sort((a, b) => a.from - b.from || a.to - b.to)
  const builder = new RangeSetBuilder<Decoration>()
  for (const it of items) builder.add(it.from, it.to, it.deco)
  return builder.finish()
}

const xrefDecoField = StateField.define<DecorationSet>({
  create: (state) => buildDecorations(state),
  update(deco, tr) {
    if (tr.docChanged || tr.effects.some((e) => e.is(setXrefs))) return buildDecorations(tr.state)
    return deco
  },
  provide: (f) => EditorView.decorations.from(f)
})

const xrefHover = hoverTooltip((view, pos) => {
  const { byId } = view.state.field(xrefField)
  const line = view.state.doc.lineAt(pos)
  const offset = pos - line.from
  for (const m of line.text.matchAll(/(?<![\w@])@((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)/gi)) {
    const start = m.index ?? -1
    const end = start + m[0].length
    if (offset < start || offset > end) continue
    const e = byId.get(m[1])
    return {
      pos: line.from + start,
      end: line.from + end,
      above: true,
      create() {
        const dom = document.createElement('div')
        dom.className = 'cm-cite-tip'
        dom.textContent = e
          ? `${e.label}${e.caption ? ` — ${e.caption}` : ''} (${e.file}:${e.line})`
          : `図表ラベル {#${m[1]}} が見つかりません`
        return { dom }
      }
    }
  }
  return null
})

export function xrefCompletion(ctx: CompletionContext): CompletionResult | null {
  const m = ctx.matchBefore(/@(?:(?:fig|tbl|sch|eq)(?:-[A-Za-z0-9_-]*)?)?$/i)
  if (!m) return null
  if (m.from > 0 && /\w/.test(ctx.state.sliceDoc(m.from - 1, m.from))) return null
  const { entries } = ctx.state.field(xrefField)
  if (entries.length === 0) return null
  const q = m.text.slice(1).toLowerCase()
  const matched = entries.filter(
    (e) =>
      !q ||
      e.id.toLowerCase().includes(q) ||
      e.label.toLowerCase().includes(q) ||
      e.caption.toLowerCase().includes(q)
  )
  if (matched.length === 0) return null
  const options: Completion[] = matched.map((e) => ({
    label: `@${e.id}`,
    detail: e.label,
    info: [e.caption, `${e.file}:${e.line}`].filter(Boolean).join(' — '),
    apply: `@${e.id}`
  }))
  return { from: m.from, options, validFor: /^@[A-Za-z0-9_-]*$/ }
}

const xrefTheme = EditorView.baseTheme({
  '.cm-xref-badge': {
    display: 'inline-block',
    marginLeft: '4px',
    padding: '0 5px',
    borderRadius: '4px',
    fontSize: '0.72em',
    fontFamily: 'var(--ui)',
    fontWeight: '600',
    lineHeight: '1.5',
    verticalAlign: 'baseline',
    color: 'var(--accent)',
    background: 'var(--pending)',
    border: '1px solid var(--border)'
  },
  '.cm-xref-badge.si': {
    color: '#9a5b13',
    background: 'rgba(217, 140, 43, 0.14)',
    borderColor: 'rgba(217, 140, 43, 0.35)'
  },
  '.cm-xref-missing': {
    textDecoration: 'underline wavy #b23a2e',
    textUnderlineOffset: '3px'
  }
})

export const xref: Extension = [
  xrefField,
  xrefDecoField,
  xrefHover,
  xrefTheme
]
