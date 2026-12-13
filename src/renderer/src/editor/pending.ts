// エージェントに頼んでいる範囲。頼んだ後も書き続けられるように、編集に合わせて位置を動かす。

import { type EditorState, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'

export const addPending = StateEffect.define<{ id: string; from: number; to: number }>()
export const removePending = StateEffect.define<string>()

export const pendingField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes)
    for (const e of tr.effects) {
      if (e.is(addPending)) {
        const mark = Decoration.mark({ class: 'cm-pending', id: e.value.id, inclusiveStart: false, inclusiveEnd: false })
        deco = deco.update({ add: [mark.range(e.value.from, e.value.to)], sort: true })
      } else if (e.is(removePending)) {
        deco = deco.update({ filter: (_f, _t, v) => v.spec.id !== e.value })
      }
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f)
})

/** 頼んだ範囲の今の位置。範囲ごと消されていれば null */
export function findPending(state: EditorState, id: string): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null
  state.field(pendingField).between(0, state.doc.length, (from, to, v) => {
    if (v.spec.id === id) {
      found = { from, to }
      return false
    }
    return undefined
  })
  return found
}
