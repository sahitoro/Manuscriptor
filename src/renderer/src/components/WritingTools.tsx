import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { EditorView } from '@codemirror/view'
import type { CiteEntry } from '../../../shared/types'
import type { XrefEntry } from '../../../shared/xref'
import { findMath } from '../editor/math'
import EquationEditor from './EquationEditor'
import DocumentDialog from './DocumentDialog'
import ManuscriptToolbar, { type ManuscriptAction } from './ManuscriptToolbar'

interface Props {
  save: () => Promise<boolean>
  file: string
  getView: () => EditorView | null | undefined
  cites: CiteEntry[]
  refs: XrefEntry[]
  flash: (message: string) => void
}

export default function WritingTools({ file, getView, cites, refs, flash, save }: Props) {
  const [tool, setTool] = useState<{mode: 'history' | 'chemistry'; source: string} | null>(null)
  useEffect(() => window.manuscriptor.file.onHistoryError(flash), [flash])
  const [equation, setEquation] = useState<{tex: string; display: boolean} | null>(null)
  const [picker, setPicker] = useState<'reference' | 'xref' | null>(null)
  const [query, setQuery] = useState('')
  const image = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const target = useRef<{doc: EditorView['state']['doc']; from: number; to: number} | null>(null)
  const enabled = /\.md$/i.test(file)

  function close() {
    dialog.current?.close()
    setEquation(null)
    setTool(null)
    setPicker(null)
    getView()?.focus()
  }

  function insert(text: string, start = text.length, length = 0) {
    const view = getView()
    const range = target.current
    close()
    if (!view || !range || view.state.doc !== range.doc) {
      flash('原稿が変更されました。挿入位置を選び直してください。')
      return
    }
    const { from, to } = range
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + start, head: from + start + length },
      scrollIntoView: true, userEvent: 'input'
    })
    view.focus()
  }

  function run(action: ManuscriptAction, pos?: number) {
    const view = getView()
    if ((!enabled && action !== 'history') || !view) return
    const { doc, selection } = view.state
    const { from, to } = selection.main
    target.current = { doc, from, to }
    const selected = doc.sliceString(from, to)
    if (action === 'history') {
      target.current = { doc, from: 0, to: doc.length }
      void save().then(ok => {
        if (ok) setTool({ mode: 'history', source: '' })
        else flash('現在の変更を保存してから履歴を開いてください')
      })
    } else if (action === 'chemistry') {
      const line = doc.lineAt(from)
      const match = [...line.text.matchAll(/!\[構造式\]\((reshiki-[0-9a-f-]{36}\.[a-z]+)\.png\)/g)]
        .find(m => line.from + m.index! <= from && to <= line.from + m.index! + m[0].length)
      if (match) {
        const start = line.from + match.index!
        target.current = { doc, from: start, to: start + match[0].length }
      }
      setTool({ mode: 'chemistry', source: match?.[1] ?? '' })
    } else if (action === 'equation') {
      const spans = findMath(doc.toString())
      const span = spans.find(s => pos !== undefined
        ? s.from === pos
        : (s.from <= from && to <= s.to && (from !== to || (from > s.from && to < s.to))) ||
          (s.from >= from && s.to <= to && selected.trim() === doc.sliceString(s.from, s.to)))
      if (pos !== undefined && !span) return
      if (!span && spans.some(s => from < s.to && to > s.from)) {
        flash('編集する数式を1つだけ選択してください。')
        return
      }
      if (span) target.current = { doc, from: span.from, to: span.to }
      setEquation(span ?? { tex: selected, display: selected.includes('\n') })
    } else if (action === 'reference' || action === 'xref') {
      setQuery('')
      setPicker(action)
    } else if (action === 'image') {
      image.current?.click()
    } else if (action === 'bold' || action === 'italic') {
      const mark = action === 'bold' ? '**' : '*'
      insert(mark + selected + mark, mark.length, selected.length)
    } else {
      const fig = action === 'figure'
      const prefix = fig ? 'fig-' : 'tbl-'
      const ids = new Set(refs.map(r => r.id))
      const source = doc.toString()
      let n = 1
      while (ids.has(prefix + n) || source.includes('#' + prefix + n + '}')) n++
      const lead = (doc.lineAt(from).from < from ? '\n\n' : '') +
        (fig ? 'Figure ' : 'Table ') + '{#' + prefix + n + '}. '
      const caption = selected || (fig ? '図の説明' : '表の説明')
      insert(lead + caption + (doc.lineAt(to).to > to ? '\n\n' : ''), lead.length, caption.length)
    }
  }

  useEffect(() => {
    const edit = (e: Event) => run('equation', (e as CustomEvent<number>).detail)
    document.addEventListener('edit-equation', edit)
    return () => document.removeEventListener('edit-equation', edit)
  })
  useEffect(() => {
    if (picker) dialog.current?.showModal()
  }, [picker])

  const choices = !picker ? [] : (picker === 'reference'
    ? cites.map(c => ({ value: '[@' + c.key + ']', label: c.title || c.key, info: [c.authors.join(', '), c.year, c.key].join(' · ') }))
    : refs.map(r => ({ value: '@' + r.id, label: r.label + '　' + r.caption, info: r.file + ' · @' + r.id }))
  ).filter(c => (c.label + ' ' + c.info).toLowerCase().includes(query.trim().toLowerCase()))

  return <>
    <ManuscriptToolbar disabled={!enabled} hasFile={!!file} onAction={run} />
    {tool && createPortal(<DocumentDialog {...tool} file={file} close={close}
      apply={s => insert(s, tool.mode === 'history' ? 0 : s.length)} />, document.body)}
    <input hidden type="file" accept="image/*" ref={image} onChange={e => {
      const item = e.target.files?.[0]
      e.target.value = ''
      if (!item) return
      const path = window.manuscriptor.file.pathForFile(item).replace(/\\/g, '/')
      const base = file.replace(/\\/g, '/').replace(/[^/]+$/, '')
      if (!path) return flash('画像の保存場所を取得できませんでした。')
      const local = /^[A-Za-z]:|^\/\//.test(base)
        ? path.toLowerCase().startsWith(base.toLowerCase()) : path.startsWith(base)
      const src = local ? path.slice(base.length) : path
      const alt = item.name.replace(/\.[^.]+$/, '').replace(/[[\]]/g, '')
      insert('![' + alt + '](<' + src + '>)', 2, alt.length)
    }} />
    {equation && createPortal(<EquationEditor initialTex={equation.tex} initialDisplay={equation.display}
      onClose={close} onApply={(tex, display) => {
        if (!display) return insert('$' + tex.trim().replace(/\s*\n\s*/g, ' ') + '$')
        const { doc, from, to } = target.current!
        const after = doc.sliceString(to, doc.lineAt(to).to)
        const lead = doc.lineAt(from).from < from ? '\n\n' : ''
        const tail = after.trim() && !/^\s*\{#eq-/.test(after) ? '\n\n' : ''
        insert(lead + '$$' + tex.trim() + '$$' + tail)
      }} />, document.body)}
    {picker && createPortal(<dialog className="insert-picker" ref={dialog} onCancel={close} aria-label="挿入先の候補"
      onClick={e => {
        const r = e.currentTarget.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close()
      }} onKeyDown={e => {
        if (e.nativeEvent.isComposing || !['ArrowDown', 'ArrowUp'].includes(e.key)) return
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input, section button'))
        const next = items.indexOf(e.target as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)
        e.preventDefault()
        items[next]?.focus()
      }}>
      <header><strong>{picker === 'reference' ? '文献を引用' : '図・表・数式を参照'}</strong>
        <button onClick={close} aria-label="閉じる">×</button></header>
      <input autoFocus value={query} placeholder={picker === 'reference' ? '著者・年・タイトル・引用キーで検索' : '番号・説明・ファイル名で検索'}
        onChange={e => setQuery(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && choices[0]) insert(choices[0].value)
        }} />
      <section>
        {choices.map((c, i) => <button key={i} onClick={() => insert(c.value)}>{c.label}<small>{c.info}</small></button>)}
        {!choices.length && <p>{query ? '一致する候補がありません。' : picker === 'reference'
          ? '左下の文献リストに PDF や URL を追加してください。' : '上の「図」「表」から番号付きの説明を追加できます。'}</p>}
      </section>
    </dialog>, document.body)}
  </>
}
