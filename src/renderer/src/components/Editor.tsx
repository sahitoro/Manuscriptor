import { syntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, type StateEffect, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react'
import type { AgentRequestInput, ContextMenuItem, ResultMode } from '../../../shared/types'
import type { XrefEntry } from '../../../shared/xref'
import { setXrefs } from '../editor/xref'
import { modShift } from '../platform'
import { addPending, findPending, removePending } from '../editor/pending'
import { wrapChem } from '../editor/math'
import { editorExtensions } from '../editor/setup'
import {
  addTranslated,
  listTranslated,
  overlapping,
  removeTranslated,
  translatedAt,
  type TranslatedRange
} from '../editor/translated'

const api = window.manuscriptor

export type ApplyMode = 'replace' | 'replace-keep' | 'below'
type Task = AgentRequestInput['task']

export interface SelectionInfo {
  from: number
  to: number
  text: string
  lineFrom: number
  lineTo: number
}

/** クリックした英単語（「ほかの候補」を頼むときに渡す） */
export interface WordInfo {
  word: string
  from: number
  to: number
  /** 語の入っている段落（訳文の範囲の中なら、その中だけ） */
  passage: string
  /** 訳文の範囲の中なら、その依頼の id */
  provenanceId: string | null
  /** 語の下の位置（エディタの枠から） */
  left: number
  top: number
}

export interface EditorStats {
  /** 日本語文字数（ひらがな・カタカナ・漢字・全角記号） */
  jaChars: number
  /** 英単語数 */
  enWords: number
  /** 選択中の文字数（選択なしなら 0） */
  selChars: number
  /** 選択中の英単語数 */
  selEnWords: number
}

export interface EditorViewState {
  head: number
  scrollTop: number
}

export interface EditorHandle {
  getView(): EditorView | null
  /** 本文を入れ替える（keepCursor ならカーソルの位置をなるべく残す。履歴は消える） */
  setDoc(text: string, restore?: boolean | EditorViewState): void
  getViewState(): EditorViewState
  getText(): string
  selection(): SelectionInfo | null
  markPending(id: string, from: number, to: number): void
  clearPending(id: string): void
  /** 頼んだ範囲の現在のテキストと位置（翻訳中の原文変更を検知・再翻訳するため） */
  pendingRange(id: string): SelectionInfo | null
  /**
   * 頼んだ範囲に結果を入れる。タブ切替等で目印が消えていても fallbackOriginal が本文にあればそこへ入れる。
   * 範囲が残っていなければ null。
   * track なら、入れた訳文を訳文の範囲として覚える（ほかの候補を聞けるように）。入れた範囲を返す
   */
  apply(id: string, text: string, mode: ApplyMode, track: boolean, fallbackOriginal?: string): { from: number; to: number } | null
  /** カーソル位置にテキストを挿入する（引用キー挿入など） */
  insertText(text: string): void
  /** 訳文の範囲を付ける（開いたとき） */
  setTranslations(ranges: TranslatedRange[]): void
  /** 今の訳文の範囲と文字（保存のときに記録へ合わせる） */
  translations(): { id: string; text: string }[]
  /** 候補を出している語の目印。key で後から探す */
  markWord(key: string, from: number, to: number): void
  clearWord(key: string): void
  /** 目印の語（または target が同じ行にあればそこ）を text に置き換える。できなければ false */
  replaceWord(key: string, target: string | undefined, text: string): boolean
  /** 目印の語の下の位置 */
  wordAnchor(key: string): { left: number; top: number } | null
  focus(): void
  /** line 行目（1 から）へカーソルを移して、画面の中ほどに出す（整合チェックから飛ぶとき） */
  scrollToLine(line: number): void
  /** 選んだ文字を $\ce{…}$ で包む（選んでいなければ空の式を入れて中にカーソル） */
  wrapChem(): void
  /** 本文の中で text が見つかる場所（最初の 1 つ）。無ければ null（変更履歴で使う） */
  find(text: string): { from: number; to: number } | null
  /** from〜to を text に置き換える（通常の編集なので ⌘Z で戻せる）。範囲が今の本文に合わなければ false */
  replaceText(from: number, to: number, text: string): boolean
  /** from〜to を選んで、画面の中ほどに出す */
  reveal(from: number, to: number): void
  /** 本文中の @oldKey を @newKey に一括更新する（置換件数を返す） */
  replaceCiteKey(oldKey: string, newKey: string): number
  /** 図表・式の自動採番一覧をエディタへ反映する */
  setXrefs(entries: XrefEntry[]): void
}

interface Props {
  onEdit: () => void
  onAction: (task: Task, mode?: ResultMode) => void
  onCandidates: (w: WordInfo) => void
  onFormatCite?: (key: string) => void
  onImportAndFormatUrl?: (url: string) => void
  onStats?: (s: EditorStats) => void
  /** スクロールなどで、上に重ねたもの（候補の窓）の位置を合わせ直すとき */
  onLayout?: () => void
  /** エディタの上に重ねて出すもの（候補の窓） */
  overlay?: ReactNode
}

interface MenuPos {
  left: number
  top: number
}

/** 英単語とみなす形（数字や記号だけのものは除く） */
const ENGLISH_WORD = /^[A-Za-z][A-Za-z'’-]*[A-Za-z]$/
/** 候補を出さない所（コード・コメント・URL・数式・frontmatter） */
const SKIP_NODES = /Code|Comment|HTML|URL|Frontmatter|Math|Yaml|Link(Mark|Label)/

/** 日本語文字・英単語のカウント */
function countStats(state: EditorState): EditorStats {
  const doc = state.doc.toString()
  // HTML コメントと YAML frontmatter を除いて数える
  const clean = doc.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/<!--[\s\S]*?-->/g, '')
  const jaChars = (clean.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff01-\uff60]/g) ?? []).length
  const enWords = (clean.match(/\b[A-Za-z][A-Za-z'’-]*\b/g) ?? []).length
  const sel = state.selection.main
  if (sel.empty) return { jaChars, enWords, selChars: 0, selEnWords: 0 }
  const selText = state.sliceDoc(sel.from, sel.to)
  const selChars = selText.replace(/\s/g, '').length
  const selEnWords = (selText.match(/\b[A-Za-z][A-Za-z'’-]*\b/g) ?? []).length
  return { jaChars, enWords, selChars, selEnWords }
}

export const Editor = forwardRef<EditorHandle, Props>(function Editor(
  { onEdit, onAction, onCandidates, onFormatCite, onImportAndFormatUrl, onStats, onLayout, overlay },
  ref
) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const cb = useRef({ onEdit, onAction, onCandidates, onFormatCite, onImportAndFormatUrl, onStats, onLayout })
  cb.current = { onEdit, onAction, onCandidates, onFormatCite, onImportAndFormatUrl, onStats, onLayout }
  const [menu, setMenu] = useState<MenuPos | null>(null)
  /** クリックした英単語の下に出す「ほかの候補」 */
  const [wordChip, setWordChip] = useState<WordInfo | null>(null)
  const wordTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 本文の入れ替え（setDoc）は編集として数えない */
  const loading = useRef(false)

  const relCoords = (view: EditorView, pos: number): { left: number; top: number } | null => {
    const c = view.coordsAtPos(pos)
    const wrap = wrapRef.current
    if (!c || !wrap) return null
    const box = wrap.getBoundingClientRect()
    return { left: c.left - box.left, top: c.bottom - box.top }
  }

  /** pos にある英単語（コードやコメントの中は除く） */
  const englishWordAt = (view: EditorView, pos: number): WordInfo | null => {
    const state = view.state
    const range = state.wordAt(pos)
    if (!range) return null
    const word = state.sliceDoc(range.from, range.to)
    if (!ENGLISH_WORD.test(word)) return null
    for (let n: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
      if (SKIP_NODES.test(n.name)) return null
    }
    const tr = translatedAt(state, range.from)
    // 段落（空行で区切る）。訳文の範囲の中なら、その中に収める
    const doc = state.doc
    let first = doc.lineAt(range.from).number
    let last = first
    while (first > 1 && doc.line(first - 1).text.trim()) first--
    while (last < doc.lines && doc.line(last + 1).text.trim()) last++
    let pFrom = doc.line(first).from
    let pTo = doc.line(last).to
    if (tr) {
      pFrom = Math.max(pFrom, tr.from)
      pTo = Math.min(pTo, tr.to)
    }
    const at = relCoords(view, range.from)
    if (!at) return null
    return {
      word,
      from: range.from,
      to: range.to,
      passage: doc.sliceString(pFrom, pTo).slice(0, 2000),
      provenanceId: tr?.id ?? null,
      left: at.left,
      top: at.top
    }
  }

  const extensions = (): ReturnType<typeof editorExtensions> =>
    editorExtensions([
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !loading.current) cb.current.onEdit()
        if (u.docChanged || u.selectionSet) cb.current.onStats?.(countStats(u.state))
        if (u.selectionSet || u.docChanged || u.focusChanged || u.geometryChanged) placeMenu(u.view)
        if (u.docChanged || u.geometryChanged) cb.current.onLayout?.()
        if (u.docChanged || u.selectionSet) {
          // カーソルが語から出たら、「ほかの候補」を引っ込める
          setWordChip((w) => {
            if (!w) return w
            const sel = u.state.selection.main
            return !u.docChanged && sel.empty && sel.head >= w.from && sel.head <= w.to ? w : null
          })
        }
      }),
      EditorView.domEventHandlers({
        click(e, view) {
          if (wordTimer.current) clearTimeout(wordTimer.current)
          if (e.detail !== 1 || e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) {
            setWordChip(null)
            return false
          }
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
          // ダブルクリック（語を選ぶ）と見分けるために、少し待ってから出す
          wordTimer.current = setTimeout(() => {
            if (pos === null || !view.state.selection.main.empty) return setWordChip(null)
            setWordChip(englishWordAt(view, pos))
          }, 260)
          return false
        },
        contextmenu(e, view) {
          e.preventDefault()
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
          // 右クリックで語が選ばれることがあるので、選択が落ち着いてから読む
          setTimeout(() => void openContextMenu(view, pos), 0)
          return true
        },
        keydown(e) {
          if (e.key === 'Escape') setWordChip(null)
          return false
        }
      })
    ])

  /** クリック位置にある引用キー（[@key] / @key）を返す */
  const citeKeyAt = (view: EditorView, pos: number): string | null => {
    const line = view.state.doc.lineAt(pos)
    const offset = pos - line.from
    for (const m of line.text.matchAll(/(?<![\w@])@([A-Za-z0-9_][\w:.#$%&+?<>~/-]*)/g)) {
      const start = m.index ?? -1
      const end = start + m[0].length
      if (offset >= start && offset <= end) return m[1]
    }
    return null
  }

  const openContextMenu = async (view: EditorView, pos: number | null): Promise<void> => {
    setWordChip(null)
    const sel = view.state.selection.main
    const word = pos !== null ? englishWordAt(view, pos) : null
    const citeKey = pos !== null ? citeKeyAt(view, pos) : null
    const selText = sel.empty ? '' : view.state.sliceDoc(sel.from, sel.to)
    const selTrim = selText.trim()
    const isUrlOrDoi =
      /^https?:\/\/\S+$/i.test(selTrim) || /^(?:doi:\s*)?10\.\d{4,9}\/\S+$/i.test(selTrim) || /^arXiv:\s*\d{4}\.\d{4,5}/i.test(selTrim)
    const items: ContextMenuItem[] = []
    if (!sel.empty) {
      items.push(
        { id: 'materials-ja-en:auto-replace', label: '材料化学英訳して反映（materials-ja-en）' },
        { id: 'materials-ja-en:card', label: '材料化学英訳してカードで確かめる' },
        { type: 'separator' },
        { id: 'translate:auto-replace', label: '英訳して反映' },
        { id: 'translate:auto-replace-keep', label: '英訳して反映（原文を <!-- --> に残す）' },
        { id: 'translate:card', label: '英訳してカードで確かめる' },
        { type: 'separator' },
        { id: 'polish', label: '推敲して反映' },
        { id: 'polish:card', label: '推敲してカードで確かめる' },
        { id: 'audit:card', label: '選んだ範囲を論理監査（manuscript-argument-audit）' },
        { id: 'ask', label: 'この範囲について質問' },
        { type: 'separator' }
      )
      if (isUrlOrDoi) {
        items.push({ id: 'import-format-url', label: '選んだ URL / DOI を文献登録して AI で整形' }, { type: 'separator' })
      }
    } else {
      items.push({ id: 'audit:card', label: 'この原稿全体を論理監査（manuscript-argument-audit）' }, { type: 'separator' })
    }
    if (citeKey) {
      items.push({ id: 'format-cite', label: `AI で [@${citeKey}] の書誌情報を整形` }, { type: 'separator' })
    }
    if (word && !citeKey && (sel.empty || selText === word.word)) {
      items.push({ id: 'word', label: `「${word.word}」のほかの候補…` }, { type: 'separator' })
    }
    items.push({ role: 'cut', label: '切り取り' }, { role: 'copy', label: 'コピー' }, { role: 'paste', label: '貼り付け' })
    const chosen = await api.ui.contextMenu(items)
    if (!chosen) return
    if (chosen === 'format-cite' && citeKey) {
      cb.current.onFormatCite?.(citeKey)
      return
    }
    if (chosen === 'import-format-url' && isUrlOrDoi) {
      cb.current.onImportAndFormatUrl?.(selTrim)
      return
    }
    if (chosen === 'word' && word) {
      cb.current.onCandidates(word)
      return
    }
    const [task, mode] = chosen.split(':') as [Task, ResultMode | undefined]
    cb.current.onAction(task, mode)
  }

  /** 選んでいる範囲の終わりの下に、頼むボタンを出す */
  const placeMenu = (view: EditorView): void => {
    const sel = view.state.selection.main
    const wrap = wrapRef.current
    if (sel.empty || !view.hasFocus || !wrap) {
      setMenu(null)
      return
    }
    view.requestMeasure({
      read: () => view.coordsAtPos(sel.to),
      write: (c) => {
        if (!c) return setMenu(null)
        const box = wrap.getBoundingClientRect()
        const left = Math.min(Math.max(c.left - box.left - 40, 8), box.width - 300)
        setMenu({ left, top: c.bottom - box.top + 8 })
      }
    })
  }

  useEffect(() => {
    const view = new EditorView({
      parent: wrapRef.current!,
      state: EditorState.create({ doc: '', extensions: extensions() })
    })
    viewRef.current = view
    const onScroll = (): void => {
      placeMenu(view)
      setWordChip(null)
      cb.current.onLayout?.()
    }
    view.scrollDOM.addEventListener('scroll', onScroll)
    return () => {
      view.scrollDOM.removeEventListener('scroll', onScroll)
      view.destroy()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useImperativeHandle(ref, () => ({
    getView: () => viewRef.current,
    setDoc(text, restore = false) {
      const view = viewRef.current
      if (!view) return
      let head = 0
      let top = 0
      if (restore === true) {
        head = Math.min(view.state.selection.main.head, text.length)
        top = view.scrollDOM.scrollTop
      } else if (restore && typeof restore === 'object') {
        head = Math.min(restore.head, text.length)
        top = restore.scrollTop
      }
      loading.current = true
      const st = EditorState.create({ doc: text, selection: EditorSelection.cursor(head), extensions: extensions() })
      view.setState(st)
      loading.current = false
      if (restore) view.scrollDOM.scrollTop = top
      else view.scrollDOM.scrollTop = 0
      setMenu(null)
      setWordChip(null)
      cb.current.onStats?.(countStats(st))
    },
    getViewState() {
      const view = viewRef.current
      if (!view) return { head: 0, scrollTop: 0 }
      return { head: view.state.selection.main.head, scrollTop: view.scrollDOM.scrollTop }
    },
    getText() {
      return viewRef.current?.state.doc.toString() ?? ''
    },
    selection() {
      const view = viewRef.current
      if (!view) return null
      const sel = view.state.selection.main
      if (sel.empty) return null
      const doc = view.state.doc
      return {
        from: sel.from,
        to: sel.to,
        text: doc.sliceString(sel.from, sel.to),
        lineFrom: doc.lineAt(sel.from).number,
        lineTo: doc.lineAt(sel.to).number
      }
    },
    markPending(id, from, to) {
      viewRef.current?.dispatch({ effects: addPending.of({ id, from, to }) })
      setMenu(null)
    },
    clearPending(id) {
      viewRef.current?.dispatch({ effects: removePending.of(id) })
    },
    pendingRange(id) {
      const view = viewRef.current
      if (!view) return null
      const range = findPending(view.state, id)
      if (!range) return null
      const doc = view.state.doc
      return {
        from: range.from,
        to: range.to,
        text: doc.sliceString(range.from, range.to),
        lineFrom: doc.lineAt(range.from).number,
        lineTo: doc.lineAt(range.to).number
      }
    },
    apply(id, text, mode, track, fallbackOriginal) {
      const view = viewRef.current
      if (!view) return null
      const doc = view.state.doc
      let range = findPending(view.state, id)
      if (!range && fallbackOriginal) {
        const idx = doc.toString().indexOf(fallbackOriginal)
        if (idx >= 0) range = { from: idx, to: idx + fallbackOriginal.length }
      }
      if (!range) return null
      const original = doc.sliceString(range.from, range.to)
      const wholeLines = doc.lineAt(range.from).from === range.from && doc.lineAt(range.to).to === range.to
      let insert: string
      let from = range.from
      let to = range.to
      let at: number // 入れた訳文の頭
      if (mode === 'replace') {
        insert = text
        at = from
      } else if (mode === 'replace-keep') {
        // 原文は HTML コメントに残す（表示には出ない）
        const comment = wholeLines || original.includes('\n') ? `<!--\n${original}\n-->\n` : `<!-- ${original} -->`
        insert = comment + text
        at = from + comment.length
      } else {
        const sep = wholeLines ? '\n\n' : ' '
        from = to
        insert = sep + text
        at = to + sep.length
      }
      const effects: StateEffect<unknown>[] = [removePending.of(id)]
      if (track) {
        // 置き換える範囲にあった前の訳文の範囲（訳し直し・訳文の推敲）は、新しいものに替える
        for (const t of overlapping(view.state, range.from, range.to)) effects.push(removeTranslated.of(t))
        effects.push(addTranslated.of([{ id, from: at, to: at + text.length }]))
      }
      view.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(at + text.length),
        effects,
        userEvent: 'input.agent',
        scrollIntoView: true
      })
      return { from: at, to: at + text.length }
    },
    setTranslations(ranges) {
      const view = viewRef.current
      if (!view || ranges.length === 0) return
      const len = view.state.doc.length
      // 開いたときに付け直すのは、取り消しの対象にしない
      view.dispatch({
        effects: addTranslated.of(ranges.filter((r) => r.to <= len)),
        annotations: Transaction.addToHistory.of(false)
      })
    },
    translations() {
      const view = viewRef.current
      return view ? listTranslated(view.state) : []
    },
    markWord(key, from, to) {
      viewRef.current?.dispatch({ effects: addPending.of({ id: key, from, to }) })
      setWordChip(null)
    },
    clearWord(key) {
      viewRef.current?.dispatch({ effects: removePending.of(key) })
    },
    replaceWord(key, target, text) {
      const view = viewRef.current
      if (!view) return false
      const range = findPending(view.state, key)
      if (!range) return false
      let from = range.from
      let to = range.to
      if (target && target !== view.state.sliceDoc(from, to)) {
        // 句ごと置き換える候補: 同じ段落の中で、語に重なる（無ければ近い）所を探す
        const line = view.state.doc.lineAt(from)
        const hay = line.text
        let best: number | null = null
        let bestD = Infinity
        for (let i = hay.indexOf(target); i >= 0; i = hay.indexOf(target, i + 1)) {
          const s = line.from + i
          const d = s <= range.from && s + target.length >= range.to ? -1 : Math.abs(s - range.from)
          if (d < bestD) {
            best = s
            bestD = d
          }
        }
        if (best === null) return false
        from = best
        to = best + target.length
      }
      // 訳文の範囲の端を置き換えても、範囲から外れないようにする
      const tr = translatedAt(view.state, from)
      const effects: StateEffect<unknown>[] = [removePending.of(key)]
      if (tr) {
        const delta = text.length - (to - from)
        effects.push(addTranslated.of([{ id: tr.id, from: Math.min(tr.from, from), to: Math.max(tr.to, to) + delta }]))
      }
      view.dispatch({
        changes: { from, to, insert: text },
        selection: EditorSelection.cursor(from + text.length),
        effects,
        userEvent: 'input.agent'
      })
      view.focus()
      return true
    },
    wordAnchor(key) {
      const view = viewRef.current
      if (!view) return null
      const range = findPending(view.state, key)
      return range ? relCoords(view, range.from) : null
    },
    focus() {
      viewRef.current?.focus()
    },
    scrollToLine(line) {
      const view = viewRef.current
      if (!view) return
      const l = view.state.doc.line(Math.min(Math.max(1, Math.floor(line)), view.state.doc.lines))
      view.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: 'center' }) })
      view.focus()
    },
    wrapChem() {
      const view = viewRef.current
      if (view) wrapChem(view)
    },
    find(text) {
      const view = viewRef.current
      if (!view || !text) return null
      const i = view.state.doc.toString().indexOf(text)
      return i < 0 ? null : { from: i, to: i + text.length }
    },
    replaceText(from, to, text) {
      const view = viewRef.current
      if (!view || from < 0 || to < from || to > view.state.doc.length) return false
      // 置き換える範囲にある訳文の印は外す（原文に戻したものは、もう訳文ではない）
      const effects: StateEffect<unknown>[] = overlapping(view.state, from, to).map((t) => removeTranslated.of(t))
      view.dispatch({
        changes: { from, to, insert: text },
        selection: EditorSelection.range(from, from + text.length),
        effects,
        userEvent: 'input.revert',
        scrollIntoView: true
      })
      return true
    },
    reveal(from, to) {
      const view = viewRef.current
      if (!view) return
      const len = view.state.doc.length
      view.dispatch({
        selection: EditorSelection.range(Math.min(from, len), Math.min(to, len)),
        effects: EditorView.scrollIntoView(Math.min(from, len), { y: 'center' })
      })
      view.focus()
    },
    insertText(text) {
      const view = viewRef.current
      if (!view) return
      const sel = view.state.selection.main
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: EditorSelection.cursor(sel.from + text.length),
        scrollIntoView: true
      })
      view.focus()
    },
    replaceCiteKey(oldKey, newKey) {
      const view = viewRef.current
      if (!view || !oldKey || !newKey || oldKey === newKey) return 0
      const text = view.state.doc.toString()
      const esc = oldKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const re = new RegExp(`(?<![\\w@])@${esc}(?![\\w:.#$%&+?<>~/-])`, 'g')
      const changes: { from: number; to: number; insert: string }[] = []
      for (const m of text.matchAll(re)) {
        const from = m.index ?? -1
        if (from >= 0) changes.push({ from, to: from + m[0].length, insert: `@${newKey}` })
      }
      if (changes.length > 0) view.dispatch({ changes, userEvent: 'input.agent' })
      return changes.length
    },
    setXrefs(entries) {
      const view = viewRef.current
      if (!view) return
      view.dispatch({ effects: setXrefs.of(entries), annotations: Transaction.addToHistory.of(false) })
    }
  }))

  return (
    <div className="editor-wrap" ref={wrapRef}>
      {menu && (
        <div className="sel-menu" style={{ left: menu.left, top: menu.top }} onMouseDown={(e) => e.preventDefault()}>
          <button onClick={() => cb.current.onAction('materials-ja-en')} title={`materials-ja-en（${modShift('M')}）`}>
            材料英訳
          </button>
          <button onClick={() => cb.current.onAction('translate')} title={`${modShift('E')}（右クリックで、反映のしかたを選べます）`}>
            英訳
          </button>
          <button onClick={() => cb.current.onAction('polish')} title={modShift('R')}>
            推敲
          </button>
          <button onClick={() => cb.current.onAction('audit', 'card')} title={`manuscript-argument-audit（${modShift('A')}）`}>
            論理監査
          </button>
          <button onClick={() => cb.current.onAction('ask')} title={modShift('K')}>
            質問
          </button>
        </div>
      )}
      {wordChip && !menu && (
        <div
          className="word-chip"
          style={{ left: Math.max(wordChip.left - 8, 8), top: wordChip.top + 6 }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            onClick={() => {
              cb.current.onCandidates(wordChip)
              setWordChip(null)
            }}
            title={wordChip.provenanceId ? '訳したときの会話に、ほかの訳語を聞きます' : '新しい会話で、ほかの訳語を聞きます'}
          >
            ほかの候補
            {wordChip.provenanceId && <span className="dot" />}
          </button>
        </div>
      )}
      {overlay}
    </div>
  )
})
