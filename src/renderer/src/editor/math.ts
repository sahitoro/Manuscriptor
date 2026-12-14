// 数式・化学式のプレビュー。カーソルのない所の $…$ と $$…$$ を KaTeX（mhchem 入り）で描く。
// カーソルが式に入ったら、元の文字に戻す。描けない式は、そのまま文字で残す（画面を壊さない）。
// 複数行にまたがる $$…$$ を置き換えるので、ViewPlugin ではなく StateField で持つ。

import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import { EditorSelection, type EditorState, type Extension, RangeSetBuilder, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import katex from 'katex'
import 'katex/contrib/mhchem'

/** 描いた結果の覚え（同じ式を何度も描かない）。壊れた式は null */
const cache = new Map<string, string | null>()

function render(tex: string, display: boolean): string | null {
  const key = (display ? 'D' : 'I') + tex
  if (cache.has(key)) return cache.get(key)!
  let html: string | null = null
  try {
    html = katex.renderToString(tex, { displayMode: display, throwOnError: true, output: 'html', trust: false })
  } catch {
    html = null
  }
  if (cache.size > 500) cache.clear()
  cache.set(key, html)
  return html
}

class MathWidget extends WidgetType {
  readonly tex: string
  readonly display: boolean
  readonly html: string
  constructor(tex: string, display: boolean, html: string) {
    super()
    this.tex = tex
    this.display = display
    this.html = html
  }
  eq(o: MathWidget): boolean {
    return o.tex === this.tex && o.display === this.display
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.display ? 'div' : 'span')
    el.className = this.display ? 'cm-math cm-math-block' : 'cm-math'
    el.title = 'ダブルクリックで数式を編集'
    el.style.cursor = 'pointer'
    el.onmousedown = (event) => {
      if (event.button !== 0) return
      const pos = view.posAtDOM(el)
      const doc = view.state.doc
      // The first click may reveal the source and remove this widget.
      const edit = (next: MouseEvent) => {
        if (next.detail !== 2 || next.button !== 0 || view.state.doc !== doc ||
          Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) > 6) return
        next.preventDefault()
        next.stopPropagation()
        view.dom.dispatchEvent(new CustomEvent('edit-equation', { bubbles: true, detail: pos }))
      }
      if (event.detail === 2) return edit(event)
      view.dom.addEventListener('mousedown', edit, { capture: true, once: true })
      setTimeout(() => view.dom.removeEventListener('mousedown', edit, true), 800)
    }
    el.innerHTML = this.html // KaTeX の出力（trust: false）
    return el
  }
  ignoreEvent(): boolean {
    return false
  }
}

/** 式の見つけ方: \$ は飛ばす。$$…$$（行をまたいでよい）と、$…$（同じ行・前後に空白なし・閉じの後ろが数字でない） */
const MATH_RE = /\\[\s\S]|\$\$([\s\S]+?)\$\$|\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<![\s\\])\$(?!\d)/g

export interface MathSpan {
  from: number
  to: number
  tex: string
  display: boolean
}

export function findMath(text: string): MathSpan[] {
  const out: MathSpan[] = []
  MATH_RE.lastIndex = 0
  for (let m = MATH_RE.exec(text); m; m = MATH_RE.exec(text)) {
    const display = m[1] !== undefined
    const tex = (display ? m[1] : m[2])?.trim()
    if (tex) out.push({ from: m.index, to: m.index + m[0].length, tex, display })
  }
  return out
}

function inCode(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (/Code|Comment|HTML|Frontmatter|Yaml/.test(n.name)) return true
  }
  return false
}

function build(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  const doc = state.doc.toString()
  for (const s of findMath(doc)) {
    if (state.selection.ranges.some((r) => r.from <= s.to && r.to >= s.from)) continue
    if (inCode(state, s.from)) continue
    const html = render(s.tex, s.display)
    if (html === null) continue
    builder.add(s.from, s.to, Decoration.replace({ widget: new MathWidget(s.tex, s.display, html) }))
  }
  return builder.finish()
}

const mathField = StateField.define<DecorationSet>({
  create: (state) => build(state),
  update(deco, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return build(tr.state)
    return deco
  },
  provide: (f) => EditorView.decorations.from(f)
})

const mathTheme = EditorView.baseTheme({
  '.cm-math': { display: 'inline-block', lineHeight: '1.3', textIndent: '0' },
  '.cm-math-block': { display: 'block', textAlign: 'center', margin: '0.4em 0' },
  '.cm-math .katex': { fontSize: '1.05em' },
  '.cm-math .katex-display': { margin: '0' }
})

export const mathPreview: Extension = [mathField, mathTheme]

/** 選んだ文字を $\ce{…}$ で包む。選んでいなければ $\ce{}$ を入れて、波かっこの中にカーソルを置く */
export function wrapChem(view: EditorView): void {
  const sel = view.state.selection.main
  const text = view.state.sliceDoc(sel.from, sel.to)
  const insert = `$\\ce{${text}}$`
  const cursor = text ? sel.from + insert.length : sel.from + '$\\ce{'.length
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: EditorSelection.cursor(cursor),
    userEvent: 'input'
  })
  view.focus()
}
