// 左のエクスプローラー。VS Code のファイルの木に寄せる:
// 開け閉めの矢印・字下げの線・アイコン・開いているファイルを見せる・右クリックのメニュー・その場で名前を打つ・キーボードで動く。

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from 'react'
import type { ContextMenuItem, TreeNode, WorkspaceInfo } from '../../../shared/types'
import { isMac, mod, revealLabel } from '../platform'

const api = window.manuscriptor

export interface ExplorerHandle {
  newFile(): void
  newFolder(): void
}

interface Props {
  ws: WorkspaceInfo
  current: string | null
  onOpenFile: (path: string) => void
  onOpenFolder: () => void
  onRefresh: () => Promise<void>
  onCreated: (path: string, kind: 'file' | 'dir') => void
  onRenamed: (from: string, to: string) => void
  onTrashed: (path: string) => void
  onImportDocx?: (path: string) => void
  onError: (message: string) => void
  footer?: ReactNode
}

type Editing =
  | { mode: 'file' | 'dir'; dir: string; dirRel: string; error?: string }
  | { mode: 'rename'; node: TreeNode; error?: string }

interface Row {
  node: TreeNode
  depth: number
}

const INDENT = 12

function parentOf(p: string): string {
  return p.slice(0, p.lastIndexOf('/'))
}

function loadExpanded(root: string): Set<string> {
  try {
    const raw = localStorage.getItem(`explorer:${root}`)
    return new Set(raw ? (JSON.parse(raw) as string[]) : [])
  } catch {
    return new Set()
  }
}

export const Explorer = forwardRef<ExplorerHandle, Props>(function Explorer(
  { ws, current, onOpenFile, onOpenFolder, onRefresh, onCreated, onRenamed, onTrashed, onImportDocx, onError, footer },
  ref
) {
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(ws.root))
  const [focused, setFocused] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<string[] | null>(null)
  const [searchErrors, setSearchErrors] = useState<string[]>([])
  const treeRef = useRef<HTMLDivElement>(null)

  // フォルダが変わったら、そのフォルダの開け閉めを読み直す
  const rootRef = useRef(ws.root)
  useEffect(() => {
    if (rootRef.current === ws.root) return
    rootRef.current = ws.root
    setExpanded(loadExpanded(ws.root))
    setFocused(null)
    setEditing(null)
    setQuery('')
  }, [ws.root])

  const saveExpanded = useCallback(
    (next: Set<string>) => {
      setExpanded(next)
      try {
        localStorage.setItem(`explorer:${ws.root}`, JSON.stringify([...next]))
      } catch {
        // 覚えられなくても動く
      }
    },
    [ws.root]
  )

  const toggle = (rel: string, open?: boolean): void => {
    const next = new Set(expanded)
    if (open ?? !next.has(rel)) next.add(rel)
    else next.delete(rel)
    saveExpanded(next)
  }

  // 開いているファイルが見えるように、上のフォルダを開く
  const currentRel = current && current.startsWith(ws.root + '/') ? current.slice(ws.root.length + 1) : null
  useEffect(() => {
    if (!currentRel) return
    const segs = currentRel.split('/')
    const need = segs.slice(0, -1).map((_, i) => segs.slice(0, i + 1).join('/'))
    if (need.some((r) => !expanded.has(r))) saveExpanded(new Set([...expanded, ...need]))
    setFocused(currentRel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentRel])

  useEffect(() => {
    if (!currentRel) return
    const el = treeRef.current?.querySelector(`[data-rel="${CSS.escape(currentRel)}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [currentRel, expanded])

  // 検索（jade-core があれば Jade と同じ書き方: tag: title: 正規表現など）
  useEffect(() => {
    if (!query.trim()) {
      setHits(null)
      setSearchErrors([])
      return
    }
    let live = true
    const t = setTimeout(() => {
      void api.workspace.search(query).then((r) => {
        if (!live) return
        setHits(r.files)
        setSearchErrors(r.errors)
      })
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query, ws])

  /** 見えている行（開いているフォルダの中だけ） */
  const rows = useMemo(() => {
    const out: Row[] = []
    const walk = (nodes: TreeNode[], depth: number): void => {
      for (const n of nodes) {
        out.push({ node: n, depth })
        if (n.kind === 'dir' && expanded.has(n.rel)) walk(n.children ?? [], depth + 1)
      }
    }
    walk(ws.tree, 0)
    return out
  }, [ws.tree, expanded])

  const byRel = useMemo(() => new Map(rows.map((r) => [r.node.rel, r.node])), [rows])

  // ---- 作る・名前を変える・捨てる ----

  /** 押している所（フォルダならその中、ファイルならその隣）に作る */
  const startCreate = (mode: 'file' | 'dir', at?: TreeNode | null): void => {
    const base = at === undefined ? (focused ? byRel.get(focused) : null) : at
    let dir = ws.root
    let dirRel = ''
    if (base) {
      if (base.kind === 'dir') {
        dir = base.path
        dirRel = base.rel
      } else if (base.rel.includes('/')) {
        dir = parentOf(base.path)
        dirRel = parentOf(base.rel)
      }
    }
    if (dirRel) toggle(dirRel, true)
    setQuery('')
    setEditing({ mode, dir, dirRel })
  }

  useImperativeHandle(ref, () => ({
    newFile: () => startCreate('file'),
    newFolder: () => startCreate('dir')
  }))

  const commit = async (value: string): Promise<void> => {
    const ed = editing
    if (!ed) return
    const name = value.trim()
    if (!name || (ed.mode === 'rename' && name === ed.node.name)) {
      setEditing(null)
      return
    }
    try {
      if (ed.mode === 'rename') {
        const to = await api.workspace.rename(ed.node.path, name)
        setEditing(null)
        await onRefresh()
        onRenamed(ed.node.path, to)
        setFocused(to.slice(ws.root.length + 1))
      } else {
        const made = await api.workspace.create(ed.dir, name, ed.mode)
        setEditing(null)
        await onRefresh()
        setFocused(made.slice(ws.root.length + 1))
        onCreated(made, ed.mode)
      }
    } catch (e) {
      // VS Code と同じく、打った所の下に理由を出して、打ち直せるようにする
      setEditing({ ...ed, error: cleanError(e) })
    }
  }

  const trash = async (node: TreeNode): Promise<void> => {
    const what = node.kind === 'dir' ? `フォルダ「${node.name}」とその中身` : `「${node.name}」`
    if (!window.confirm(`${what}をゴミ箱に入れますか？`)) return
    try {
      await api.workspace.trash(node.path)
      await onRefresh()
      onTrashed(node.path)
    } catch (e) {
      onError(`ゴミ箱に入れられませんでした: ${cleanError(e)}`)
    }
  }

  const open = (node: TreeNode): void => {
    setFocused(node.rel)
    if (node.kind === 'dir') toggle(node.rel)
    else if (node.editable) onOpenFile(node.path)
    else api.workspace.openExternal(node.path)
  }

  // ---- 右クリック ----

  const contextMenu = async (node: TreeNode | null): Promise<void> => {
    if (node) setFocused(node.rel)
    const items: ContextMenuItem[] = [
      { id: 'new-file', label: '新しいファイル…' },
      { id: 'new-dir', label: '新しいフォルダ…' }
    ]
    if (node) {
      const isDocx = node.kind === 'file' && /\.docx$/i.test(node.name)
      items.push(
        { type: 'separator' },
        ...(isDocx && onImportDocx ? [{ id: 'import-docx', label: 'Markdown に変換して開く（.docx → .md）' }] : []),
        ...(node.kind === 'file' && !node.editable ? [{ id: 'open-ext', label: 'ほかのアプリで開く' }] : []),
        { id: 'reveal', label: revealLabel },
        { type: 'separator' },
        { id: 'copy-path', label: 'パスをコピー' },
        { id: 'copy-rel', label: '相対パスをコピー' },
        { type: 'separator' },
        { id: 'rename', label: '名前を変える…', accelerator: 'F2' },
        { id: 'trash', label: 'ゴミ箱に入れる', accelerator: 'CmdOrCtrl+Backspace' }
      )
    } else {
      items.push({ type: 'separator' }, { id: 'refresh', label: '読み直す' }, { id: 'reveal-root', label: revealLabel })
    }
    const id = await api.ui.contextMenu(items)
    if (id === 'new-file') startCreate('file', node)
    else if (id === 'new-dir') startCreate('dir', node)
    else if (id === 'refresh') void onRefresh()
    else if (id === 'reveal-root') api.workspace.reveal(ws.root)
    else if (node && id === 'import-docx') onImportDocx?.(node.path)
    else if (node && id === 'open-ext') api.workspace.openExternal(node.path)
    else if (node && id === 'reveal') api.workspace.reveal(node.path)
    else if (node && id === 'copy-path') void navigator.clipboard.writeText(node.path)
    else if (node && id === 'copy-rel') void navigator.clipboard.writeText(node.rel)
    else if (node && id === 'rename') setEditing({ mode: 'rename', node })
    else if (node && id === 'trash') void trash(node)
  }

  // ---- キーボード ----

  const onKey = (e: ReactKeyboardEvent): void => {
    if (editing || (e.target as HTMLElement).tagName === 'INPUT') return
    const i = rows.findIndex((r) => r.node.rel === focused)
    const node = i >= 0 ? rows[i].node : null
    const move = (j: number): void => {
      const r = rows[Math.min(Math.max(j, 0), rows.length - 1)]
      if (r) setFocused(r.node.rel)
    }
    if (e.key === 'ArrowDown') move(i + 1)
    else if (e.key === 'ArrowUp') move(i < 0 ? rows.length - 1 : i - 1)
    else if (e.key === 'ArrowRight' && node?.kind === 'dir') {
      if (!expanded.has(node.rel)) toggle(node.rel, true)
      else move(i + 1)
    } else if (e.key === 'ArrowLeft' && node) {
      if (node.kind === 'dir' && expanded.has(node.rel)) toggle(node.rel, false)
      else if (node.rel.includes('/')) setFocused(parentOf(node.rel))
    } else if (e.key === 'Enter' && node) open(node)
    else if (e.key === 'F2' && node) setEditing({ mode: 'rename', node })
    else if ((isMac ? e.key === 'Backspace' && e.metaKey : e.key === 'Delete' || (e.key === 'Backspace' && e.ctrlKey)) && node) void trash(node)
    else return
    e.preventDefault()
  }

  useEffect(() => {
    if (!focused) return
    treeRef.current?.querySelector(`[data-rel="${CSS.escape(focused)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [focused])

  // ---- 描く ----

  const inputRow = (depth: number, mode: 'file' | 'dir'): ReactNode => (
    <div className="row editing" style={{ paddingLeft: 8 + depth * INDENT }}>
      <Guides depth={depth} />
      <span className="chev" />
      <Icon kind={mode} name="" open={false} />
      <NameInput
        initial=""
        placeholder={mode === 'file' ? '名前（.md は省けます）' : 'フォルダの名前'}
        error={editing?.error}
        onCommit={(v) => void commit(v)}
        onCancel={() => setEditing(null)}
      />
    </div>
  )

  const renderRows = (): ReactNode[] => {
    const out: ReactNode[] = []
    const creating = editing && editing.mode !== 'rename' ? editing : null
    if (creating && creating.dirRel === '') out.push(<div key="__new">{inputRow(0, creating.mode)}</div>)
    for (const { node, depth } of rows) {
      const isRenaming = editing?.mode === 'rename' && editing.node.rel === node.rel
      const isOpen = node.kind === 'dir' && expanded.has(node.rel)
      out.push(
        <div
          key={node.rel}
          data-rel={node.rel}
          className={[
            'row',
            node.path === current ? 'active' : '',
            node.rel === focused ? 'focused' : '',
            node.kind === 'file' && !node.editable ? 'external' : ''
          ].join(' ')}
          style={{ paddingLeft: 8 + depth * INDENT }}
          title={node.kind === 'file' && !node.editable ? `${node.rel}（ほかのアプリで開きます）` : node.rel}
          onClick={() => !isRenaming && open(node)}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void contextMenu(node)
          }}
        >
          <Guides depth={depth} />
          <span className={isOpen ? 'chev open' : 'chev'}>{node.kind === 'dir' && <Chevron />}</span>
          <Icon kind={node.kind} name={node.name} open={isOpen} />
          {isRenaming ? (
            <NameInput
              initial={node.name}
              error={editing.error}
              onCommit={(v) => void commit(v)}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <span className="name">{node.name}</span>
          )}
        </div>
      )
      if (creating && isOpen && creating.dirRel === node.rel) {
        out.push(<div key={`__new:${node.rel}`}>{inputRow(depth + 1, creating.mode)}</div>)
      }
    }
    return out
  }

  const hitFiles = hits ? ws.files.filter((f) => hits.includes(f.rel)) : null

  return (
    <nav className="explorer">
      <div className="ex-title">
        <span>エクスプローラー</span>
      </div>
      <div className="ex-root">
        <button className="ex-root-name" onClick={onOpenFolder} title={`${ws.root}\nクリックで別のフォルダを開く`}>
          {ws.name}
        </button>
        <span className="ex-actions">
          <IconButton title={`新しいファイル（${mod('N')}）`} onClick={() => startCreate('file')} d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5L9.5 1.5ZM9.5 1.5V5H13M8 7.5v5M5.5 10h5" />
          <IconButton title="新しいフォルダ" onClick={() => startCreate('dir')} d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.5 1.5h5.9a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9ZM8 7v4.5M5.75 9.25h4.5" />
          <IconButton title="読み直す" onClick={() => void onRefresh()} d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2v3h-3" />
          <IconButton title="すべて閉じる" onClick={() => saveExpanded(new Set())} d="M3 4.5h10M3 8h10M3 11.5h10" />
        </span>
      </div>
      <input
        className="search"
        placeholder="検索（tag: title: も使えます）"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
      />
      {searchErrors.length > 0 && <div className="side-error">{searchErrors.join(' / ')}</div>}

      {hitFiles ? (
        <div className="tree">
          {hitFiles.map((f) => (
            <div
              key={f.rel}
              className={f.path === current ? 'row hit active' : 'row hit'}
              style={{ paddingLeft: 12 }}
              onClick={() => onOpenFile(f.path)}
              title={f.rel}
            >
              <Icon kind="file" name={f.rel} open={false} />
              <span className="name">{f.title}</span>
              {f.rel.includes('/') && <span className="hit-dir">{parentOf(f.rel)}</span>}
            </div>
          ))}
          {hitFiles.length === 0 && <div className="tree-empty">見つかりません</div>}
        </div>
      ) : (
        <div
          className="tree"
          ref={treeRef}
          tabIndex={0}
          onKeyDown={onKey}
          onContextMenu={(e) => {
            e.preventDefault()
            void contextMenu(null)
          }}
        >
          {renderRows()}
          {ws.tree.length === 0 && !editing && <div className="tree-empty">空のフォルダです。右クリックで作れます</div>}
          {ws.errors.length > 0 && <div className="side-error">読めなかったもの: {ws.errors.slice(0, 3).join(' / ')}</div>}
        </div>
      )}
      {footer}
    </nav>
  )
})

function cleanError(e: unknown): string {
  // IPC の「Error invoking remote method '…': Error: 」を除く
  return String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function Guides({ depth }: { depth: number }) {
  return (
    <>
      {Array.from({ length: depth }, (_, i) => (
        <span key={i} className="guide" style={{ left: 8 + i * INDENT + 7 }} />
      ))}
    </>
  )
}

function Chevron() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 種類ごとの色（VS Code のアイコンのように、拡張子で見分けられるようにする） */
function fileTone(name: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  if (ext === 'md' || ext === 'markdown') return 'md'
  if (ext === 'bib' || ext === 'tex') return 'tex'
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'pdf', 'tif', 'tiff', 'webp'].includes(ext)) return 'img'
  if (['csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'xlsx'].includes(ext)) return 'data'
  return 'other'
}

function Icon({ kind, name, open }: { kind: 'file' | 'dir'; name: string; open: boolean }) {
  if (kind === 'dir') {
    return (
      <svg className="ico ico-dir" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
        {open ? (
          <path d="M1.5 4a1 1 0 0 1 1-1h3.3l1.4 1.4h5.8a1 1 0 0 1 1 1V6H4.2L2.4 12.5H1.5V4Zm2.7 2h10.3l-1.8 6.5H2.4L4.2 6Z" fill="currentColor" opacity=".9" />
        ) : (
          <path d="M1.5 4a1 1 0 0 1 1-1h3.3l1.4 1.4h6.3a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4Z" fill="currentColor" opacity=".85" />
        )}
      </svg>
    )
  }
  const tone = fileTone(name)
  return (
    <svg className={`ico ico-${tone}`} viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path d="M4 1.5h5.5L13 5v9a.5.5 0 0 1-.5.5h-8.5a.5.5 0 0 1-.5-.5v-12a.5.5 0 0 1 .5-.5Z" fill="none" stroke="currentColor" strokeWidth="1.1" />
      {tone === 'md' && <path d="M5.5 11.5v-3l1.25 1.5L8 8.5v3M9.75 8.5v3m-1-1 1 1 1-1" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />}
      {tone !== 'md' && <path d="M6 8.5h4.5M6 10.5h4.5M6 12.5h3" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />}
    </svg>
  )
}

function IconButton({ title, onClick, d }: { title: string; onClick: () => void; d: string }) {
  return (
    <button className="ex-btn" title={title} onClick={onClick}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
        <path d={d} fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  )
}

/** その場で名前を打つ欄（Enter・外を押すと決める、Esc でやめる） */
function NameInput({
  initial,
  placeholder,
  error,
  onCommit,
  onCancel
}: {
  initial: string
  placeholder?: string
  error?: string
  onCommit: (v: string) => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    // 拡張子の前までを選ぶ（VS Code と同じ）
    const dot = initial.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial])
  useEffect(() => {
    done.current = false
  }, [error])
  return (
    <span className="name-edit">
      <input
        ref={ref}
        defaultValue={initial}
        placeholder={placeholder}
        className={error ? 'bad' : ''}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') {
            done.current = true
            onCommit(e.currentTarget.value)
          } else if (e.key === 'Escape') {
            done.current = true
            onCancel()
          }
        }}
        onBlur={(e) => {
          if (done.current) return
          if (e.currentTarget.value.trim()) onCommit(e.currentTarget.value)
          else onCancel()
        }}
      />
      {error && <span className="name-error">{error}</span>}
    </span>
  )
}
