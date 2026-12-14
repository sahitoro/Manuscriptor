// 左メニュー下部の文献リストパネル。
// ワークスペースの .bib / CSL JSON を一覧表示し、クリックで [@key] を挿入できる。
// PDF・.bib・URL・DOI のドラッグ＆ドロップ、または URL/DOI 入力で references.bib に自動追記できる。

import { useCallback, useMemo, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from 'react'
import type { CiteEntry, CiteImportInput, CiteList, ContextMenuItem } from '../../../shared/types'
import type { XrefEntry } from '../../../shared/xref'
import { filterEntries, shortAuthors } from '../editor/cite'

const api = window.manuscriptor

const OPEN_KEY = 'manuscriptor:bibOpen'

/** ドラッグ中の DataTransfer から取り込める入力（PDF / .bib / URL / DOI）があるか判定 */
export function hasCiteDrop(dt: DataTransfer | null): boolean {
  if (!dt) return false
  const types = [...dt.types]
  if (types.includes('Files')) return true
  if (types.includes('text/uri-list')) return true
  return false
}

/** Drop イベントの DataTransfer から取り込み入力の配列を作る */
export function extractDropInputs(dt: DataTransfer): CiteImportInput[] {
  const inputs: CiteImportInput[] = []
  if (dt.files && dt.files.length > 0) {
    for (const f of [...dt.files]) {
      const p = api.file.pathForFile(f)
      if (p && /\.(pdf|bib)$/i.test(p)) {
        inputs.push({ kind: 'file', path: p })
      }
    }
    if (inputs.length > 0) return inputs
  }
  const uriList = dt.getData('text/uri-list')
  if (uriList) {
    for (const line of uriList.split(/\r?\n/)) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      if (/^https?:\/\//i.test(t) || /^(?:doi:\s*)?10\.\d{4,9}\//i.test(t)) {
        inputs.push({ kind: 'url', url: t })
      }
    }
    if (inputs.length > 0) return inputs
  }
  const plain = dt.getData('text/plain')?.trim()
  if (plain) {
    for (const line of plain.split(/\r?\n/)) {
      const t = line.trim()
      if (/^https?:\/\/\S+$/i.test(t) || /^(?:doi:\s*)?10\.\d{4,9}\/\S+$/i.test(t) || /^arXiv:\s*\d{4}\.\d{4,5}/i.test(t)) {
        inputs.push({ kind: 'url', url: t })
      }
    }
  }
  return inputs
}

/** Drop イベントから .docx ファイルパス一覧を取り出す */
export function extractDocxDrops(dt: DataTransfer): string[] {
  const out: string[] = []
  if (dt.files && dt.files.length > 0) {
    for (const f of [...dt.files]) {
      const p = api.file.pathForFile(f)
      if (p && /\.docx$/i.test(p)) out.push(p)
    }
  }
  return out
}

interface Props {
  list: CiteList
  xrefs: XrefEntry[]
  busy: boolean
  recentKey: string | null
  formattingKey: string | null
  onRefresh: () => void
  onImport: (inputs: CiteImportInput[], insertIntoEditor: boolean) => Promise<void>
  onFormat: (entry: CiteEntry) => void
  onInsert: (entry: CiteEntry) => void
  onCopyKey: (entry: CiteEntry) => void
  onInsertXref: (entry: XrefEntry) => void
  onJumpXref: (entry: XrefEntry) => void
}

export function BibPanel({
  list,
  xrefs,
  busy,
  recentKey,
  formattingKey,
  onRefresh,
  onImport,
  onFormat,
  onInsert,
  onCopyKey,
  onInsertXref,
  onJumpXref
}: Props) {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(OPEN_KEY)
      return saved === null ? true : saved === '1'
    } catch {
      return true
    }
  })
  const [tab, setTab] = useState<'bib' | 'xref'>('bib')
  const [query, setQuery] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [urlInput, setUrlInput] = useState('')
  const [dragOver, setDragOver] = useState(false)

  const toggleOpen = useCallback(() => {
    setOpen((prev) => {
      const next = !prev
      try {
        localStorage.setItem(OPEN_KEY, next ? '1' : '0')
      } catch {
        // 無視
      }
      return next
    })
  }, [])

  const filtered = useMemo(() => filterEntries(list.entries, query), [list.entries, query])

  const submitUrl = async (): Promise<void> => {
    const v = urlInput.trim()
    if (!v || busy) return
    setUrlInput('')
    await onImport([{ kind: 'url', url: v }], false)
    setAddOpen(false)
  }

  const onDragOver = (e: ReactDragEvent): void => {
    if (!hasCiteDrop(e.dataTransfer) && !e.dataTransfer.types.includes('text/plain')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    if (!dragOver) setDragOver(true)
  }

  const onDragLeave = (e: ReactDragEvent): void => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragOver(false)
  }

  const onDrop = (e: ReactDragEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    setDragOver(false)
    const inputs = extractDropInputs(e.dataTransfer)
    if (inputs.length > 0) {
      if (!open) setOpen(true)
      void onImport(inputs, false)
    }
  }

  const openItemMenu = async (e: ReactMouseEvent, entry: CiteEntry): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    const link = entry.doi || entry.url
    const items: ContextMenuItem[] = [
      { id: 'insert', label: `本文に [@${entry.key}] を挿入` },
      { id: 'format', label: 'AI で書誌情報を整形（BibTeX を整える）' },
      { type: 'separator' },
      ...(entry.sourceFile ? [{ id: 'open-pdf', label: '元の PDF を開く' }] : []),
      ...(link ? [{ id: 'open-link', label: 'ブラウザで論文を開く' }] : []),
      { id: 'copy', label: `[@${entry.key}] をコピー` }
    ]
    const chosen = await api.ui.contextMenu(items)
    if (chosen === 'insert') onInsert(entry)
    else if (chosen === 'format') onFormat(entry)
    else if (chosen === 'open-pdf' && entry.sourceFile) api.cite.openSourceFile(entry.sourceFile)
    else if (chosen === 'open-link' && link) api.cite.openExternal(link)
    else if (chosen === 'copy') onCopyKey(entry)
  }

  return (
    <section
      className={`bib-panel${open ? ' open' : ''}${dragOver ? ' drag-over' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="bib-head">
        <button className="bib-toggle-chev" onClick={toggleOpen} title={open ? 'パネルを閉じる' : 'パネルを開く'}>
          <span className="bib-chev">{open ? '▾' : '▸'}</span>
        </button>
        <div className="bib-tabs" role="tablist">
          <button
            className={tab === 'bib' ? 'bib-tab active' : 'bib-tab'}
            onClick={() => {
              setTab('bib')
              if (!open) setOpen(true)
            }}
          >
            文献 <span className="bib-count">{list.entries.length}</span>
          </button>
          <button
            className={tab === 'xref' ? 'bib-tab active' : 'bib-tab'}
            onClick={() => {
              setTab('xref')
              if (!open) setOpen(true)
            }}
            title="本文と SI の Fig / Table / Scheme / Eq の自動採番一覧"
          >
            図表 <span className="bib-count">{xrefs.length}</span>
          </button>
        </div>
        <span className="spacer" />
        <span className="bib-head-actions">
          {tab === 'bib' && (
            <button
              className="ex-btn"
              title="URL・DOI を貼り付けて追加"
              onClick={() => {
                if (!open) setOpen(true)
                setAddOpen((v) => !v)
              }}
            >
              +
            </button>
          )}
          <button className="ex-btn" title="読み直す" onClick={onRefresh}>
            ↻
          </button>
        </span>
      </div>

      {open && tab === 'xref' && (
        <div className="bib-body">
          <div className="bib-list">
            {xrefs.map((x) => (
              <div
                key={x.id}
                className="bib-item"
                onClick={() => onInsertXref(x)}
                title={`クリックで @${x.id} を挿入\n${x.label}${x.caption ? `: ${x.caption}` : ''} (${x.file}:${x.line})`}
              >
                <div className="bib-item-top">
                  <span className={`xref-pill${x.si ? ' si' : ''}`}>{x.label}</span>
                  <span className="bib-key">@{x.id}</span>
                  <span className="spacer" />
                  <span className="bib-item-actions" onClick={(ev) => ev.stopPropagation()}>
                    <button className="ex-btn" title={`${x.file}:${x.line} へ移動`} onClick={() => onJumpXref(x)}>
                      ↗
                    </button>
                  </span>
                </div>
                {x.caption && <div className="bib-item-title">{x.caption}</div>}
                <div className="bib-item-meta">
                  {x.file}:{x.line}
                </div>
              </div>
            ))}
            {xrefs.length === 0 && (
              <div className="bib-empty">
                <div className="bib-empty-title">図表ラベルがありません</div>
                <div className="bib-empty-sub">
                  <code>![説明](fig.png){'{#fig-a}'}</code> や <code>: 表の説明 {'{#tbl-a}'}</code> で自動採番（SI は S1, S2…）
                </div>
              </div>
            )}
          </div>
          {xrefs.length > 0 && <div className="bib-drop-hint">クリックで @ラベル挿入 / ↗ で定義行へ移動</div>}
        </div>
      )}

      {open && tab === 'bib' && (
        <div className="bib-body">
          {addOpen && (
            <div className="bib-add">
              <input
                autoFocus
                className="bib-input"
                placeholder="URL または DOI を貼り付けて Enter"
                value={urlInput}
                disabled={busy}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitUrl()
                  else if (e.key === 'Escape') setAddOpen(false)
                }}
              />
              <button className="bib-add-btn" disabled={busy || !urlInput.trim()} onClick={() => void submitUrl()}>
                追加
              </button>
            </div>
          )}

          {list.entries.length > 0 && (
            <input
              className="bib-search"
              placeholder="文献を絞り込む（著者・年・題）"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
            />
          )}

          {busy && <div className="bib-status">文献情報を取得しています…</div>}

          <div className="bib-list">
            {filtered.map((e) => {
              const authors = shortAuthors(e.authors)
              const meta = [authors, e.year, e.journal].filter(Boolean).join(' · ')
              const link = e.doi || e.url
              const isFormatting = formattingKey === e.key
              return (
                <div
                  key={e.key}
                  className={recentKey === e.key ? 'bib-item recent' : 'bib-item'}
                  onClick={() => onInsert(e)}
                  onContextMenu={(ev) => void openItemMenu(ev, e)}
                  title={`クリックで [@${e.key}] を挿入 / 右クリックで AI 整形\n${e.title || e.key}${e.doi ? `\nDOI: ${e.doi}` : ''}`}
                >
                  <div className="bib-item-top">
                    <span className="bib-key">@{e.key}</span>
                    {isFormatting ? (
                      <span className="bib-badge-busy">整形中</span>
                    ) : e.needsFormat ? (
                      <span className="bib-badge-draft" title="右クリックまたは ✦ から AI で書誌情報を整えられます">
                        仮
                      </span>
                    ) : (
                      e.year && <span className="bib-year">{e.year}</span>
                    )}
                    <span className="spacer" />
                    <span className="bib-item-actions" onClick={(ev) => ev.stopPropagation()}>
                      <button
                        className="ex-btn"
                        title="AI で書誌情報を整形（BibTeX を整える）"
                        onClick={() => onFormat(e)}
                      >
                        ✦
                      </button>
                      {link && (
                        <button
                          className="ex-btn"
                          title="ブラウザで論文を開く"
                          onClick={() => api.cite.openExternal(link)}
                        >
                          ↗
                        </button>
                      )}
                      <button
                        className="ex-btn"
                        title={`[@${e.key}] をコピー`}
                        onClick={() => onCopyKey(e)}
                      >
                        ⎘
                      </button>
                    </span>
                  </div>
                  {e.title && <div className="bib-item-title">{e.title}</div>}
                  {meta && <div className="bib-item-meta">{meta}</div>}
                </div>
              )
            })}
            {list.entries.length === 0 && !busy && (
              <div className="bib-empty">
                <div className="bib-empty-title">PDF・URL・DOI をここにドロップ</div>
                <div className="bib-empty-sub">references.bib に自動登録されます</div>
              </div>
            )}
            {list.entries.length > 0 && filtered.length === 0 && (
              <div className="bib-empty-sub" style={{ padding: '10px 12px' }}>一致する文献がありません</div>
            )}
          </div>

          {list.entries.length > 0 && (
            <div className="bib-drop-hint">PDF・URL・DOI をドロップで追加 / クリックで挿入</div>
          )}

          {dragOver && (
            <div className="bib-drop-overlay">
              <span>ドロップして文献に追加</span>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
