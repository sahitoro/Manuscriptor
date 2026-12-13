// ライブプレビュー（Jade の「記号はカーソルのある行だけに出す」の考え方）。
// カーソルのない行では、見出しの #・強調の * _・打ち消しの ~~・インラインコードの ` を隠す。

import { syntaxTree } from '@codemirror/language'
import { RangeSetBuilder } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

const hide = Decoration.replace({})

function build(view: EditorView): DecorationSet {
  const { state } = view
  const doc = state.doc
  const active = new Set<number>()
  for (const r of state.selection.ranges) {
    const a = doc.lineAt(r.from).number
    const b = doc.lineAt(r.to).number
    for (let i = a; i <= b; i++) active.add(i)
  }
  const builder = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name
        const parent = node.node.parent?.name ?? ''
        let end = node.to
        if (name === 'HeaderMark') {
          if (!parent.startsWith('ATXHeading')) return
          if (doc.sliceString(end, end + 1) === ' ') end++ // 「# 」の空白も隠す
        } else if (name === 'CodeMark') {
          if (parent !== 'InlineCode') return // コードブロックの ``` は残す
        } else if (name !== 'EmphasisMark' && name !== 'StrikethroughMark') {
          return
        }
        if (active.has(doc.lineAt(node.from).number)) return
        if (end > node.from) builder.add(node.from, end, hide)
      }
    })
  }
  return builder.finish()
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = build(view)
    }
    update(u: ViewUpdate): void {
      if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = build(u.view)
      }
    }
  },
  { decorations: (v) => v.decorations }
)
