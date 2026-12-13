// 本文に入れた訳文の範囲（どの依頼で入れたか）。英単語の「ほかの候補」を、訳したときの会話に聞くために使う。
// 範囲は編集に合わせて動かす。開いたときは、記録（main の provenance）の訳文を本文から探して付け直す。

import { invertedEffects } from '@codemirror/commands'
import { type EditorState, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'

export interface TranslatedRange {
  id: string
  from: number
  to: number
}

export const addTranslated = StateEffect.define<TranslatedRange[]>({
  // 取り消しの履歴に残った効果を、その後の編集に合わせて動かす
  map: (v, m) =>
    v.map((r) => ({ id: r.id, from: m.mapPos(r.from, 1), to: m.mapPos(r.to, -1) })).filter((r) => r.to > r.from)
})
export const removeTranslated = StateEffect.define<string>()

const mark = (id: string): Decoration => Decoration.mark({ class: 'cm-translated', id, inclusiveStart: false, inclusiveEnd: false })

export const translatedField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes)
    for (const e of tr.effects) {
      if (e.is(removeTranslated)) {
        deco = deco.update({ filter: (_f, _t, v) => v.spec.id !== e.value })
      } else if (e.is(addTranslated)) {
        const ids = new Set(e.value.map((r) => r.id))
        deco = deco.update({
          filter: (_f, _t, v) => !ids.has(v.spec.id),
          add: e.value.filter((r) => r.to > r.from).map((r) => mark(r.id).range(r.from, r.to)),
          sort: true
        })
      }
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f)
})

function rangeOf(state: EditorState, id: string): TranslatedRange | null {
  let found: TranslatedRange | null = null
  state.field(translatedField).between(0, state.doc.length, (from, to, v) => {
    if (v.spec.id === id) {
      found = { id, from, to }
      return false
    }
    return undefined
  })
  return found
}

/**
 * 訳文の範囲を、取り消し・やり直しに合わせる。
 * これが無いと、訳を入れたのを ⌘Z で戻したとき、範囲が戻った原文（日本語）に付いたままになる。
 */
export const translatedHistory = invertedEffects.of((tr) => {
  const out: StateEffect<unknown>[] = []
  for (const e of tr.effects) {
    if (e.is(addTranslated)) {
      for (const r of e.value) {
        const before = rangeOf(tr.startState, r.id)
        out.push(before ? addTranslated.of([before]) : removeTranslated.of(r.id))
      }
    } else if (e.is(removeTranslated)) {
      const before = rangeOf(tr.startState, e.value)
      if (before) out.push(addTranslated.of([before]))
    }
  }
  return out
})

/** pos を含む訳文の範囲 */
export function translatedAt(state: EditorState, pos: number): TranslatedRange | null {
  let found: TranslatedRange | null = null
  state.field(translatedField).between(pos, pos, (from, to, v) => {
    if (from <= pos && pos <= to) {
      found = { id: v.spec.id as string, from, to }
      return false
    }
    return undefined
  })
  return found
}

/** from〜to に重なる訳文の範囲の id */
export function overlapping(state: EditorState, from: number, to: number): string[] {
  const ids: string[] = []
  state.field(translatedField).between(from, to, (f, t, v) => {
    if (f < to && t > from) ids.push(v.spec.id as string)
  })
  return ids
}

/** 今の訳文の範囲と、その文字 */
export function listTranslated(state: EditorState): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = []
  state.field(translatedField).between(0, state.doc.length, (from, to, v) => {
    out.push({ id: v.spec.id as string, text: state.doc.sliceString(from, to) })
  })
  return out
}

/** 記録の訳文を本文から探す（同じ文が何度もあれば、近い順にまだ使っていない所） */
export function locateTranslations(doc: string, entries: { id: string; text: string }[]): TranslatedRange[] {
  const used: [number, number][] = []
  const out: TranslatedRange[] = []
  for (const e of entries) {
    if (!e.text.trim()) continue
    let at = doc.indexOf(e.text)
    while (at >= 0 && used.some(([f, t]) => at < t && at + e.text.length > f)) at = doc.indexOf(e.text, at + 1)
    if (at < 0) continue
    used.push([at, at + e.text.length])
    out.push({ id: e.id, from: at, to: at + e.text.length })
  }
  return out
}
