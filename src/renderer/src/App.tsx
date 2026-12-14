import WritingTools from './components/WritingTools'
import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import type {
  AgentId,
  AgentInfo,
  AgentRequestInput,
  AgentSessionState,
  AppSettings,
  Candidate,
  CandidatesInput,
  CiteEntry,
  CiteImportInput,
  CiteList,
  DocxImportResult,
  ResultMode,
  WorkspaceInfo
} from '../../shared/types'
import { collectCrossRefs, type XrefEntry, type XrefFileInput } from '../../shared/xref'
import { AgentPanel, type AgentPanelHandle, type ChatItem } from './components/AgentPanel'
import { AgentSettings } from './components/AgentSettings'
import { BibPanel, extractDocxDrops, extractDropInputs, hasCiteDrop } from './components/BibPanel'
import { CandidatesPopover, parseCandidates, type CandState } from './components/Candidates'
import { Editor, type ApplyMode, type EditorHandle, type EditorStats, type EditorViewState, type WordInfo } from './components/Editor'
import { Explorer, type ExplorerHandle } from './components/Explorer'
import { mod, modShift } from './platform'
import { ExportDialog } from './components/ExportDialog'
import { ResultCard, type Job } from './components/ResultCard'
import { HistoryPanel } from './components/HistoryPanel'
import { ConsistencyPanel } from './components/ConsistencyPanel'
import { locateTranslations } from './editor/translated'

const api = window.manuscriptor

/** 打ち終えてから保存するまでの時間 */
const AUTOSAVE_MS = 800

type SaveState = 'saved' | 'dirty' | 'saving' | 'error'
type Task = AgentRequestInput['task']

const TASK_DONE: Record<Task, string> = {
  translate: '英訳',
  'materials-ja-en': '材料英訳',
  polish: '推敲',
  audit: '論理監査',
  ask: '質問'
}
const RESULT_MODE_LABEL: Record<ResultMode, string> = {
  'auto-replace': '自動反映',
  'auto-replace-keep': '原文保持',
  card: '確認カード'
}
const RESULT_MODE_CYCLE: ResultMode[] = ['auto-replace', 'auto-replace-keep', 'card']

function baseName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

function sameOrUnder(target: string, dir: string): boolean {
  return target === dir || target.startsWith(dir + '/') || target.startsWith(dir + '\\')
}

function loadWidth(): number {
  try {
    return Number(localStorage.getItem('agentWidth')) || 560
  } catch {
    return 560
  }
}

export function App() {
  const [ws, setWs] = useState<WorkspaceInfo | null>(null)
  const [tabs, setTabs] = useState<string[]>([])
  const [current, setCurrent] = useState<string | null>(null)
  const [save, setSave] = useState<SaveState>('saved')
  const [stats, setStats] = useState<EditorStats>({ jaChars: 0, enWords: 0, selChars: 0, selEnWords: 0 })
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelWidth, setPanelWidth] = useState(loadWidth)
  const [agentState, setAgentState] = useState<AgentSessionState>({ agent: 'claude', status: 'stopped', sessionId: null })
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [settingsAgent, setSettingsAgent] = useState<AgentId | null>(null)
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [chatLog, setChatLog] = useState<ChatItem[]>([])
  const [external, setExternal] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [cand, setCand] = useState<CandState | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  /** 整合チェック。0 は閉じている。メニューを選ぶたびに増えて、調べ直す */
  const [consistencyKey, setConsistencyKey] = useState(0)
  const [exportOpen, setExportOpen] = useState(false)
  /** 変更履歴を読み直す合図（結果を本文に入れるたびに増やす） */
  const [historyTick, setHistoryTick] = useState(0)
  /** 左メニュー下部の文献リスト */
  const [citeList, setCiteList] = useState<CiteList>({ files: 0, entries: [] })
  const [citeBusy, setCiteBusy] = useState(false)
  const [recentCiteKey, setRecentCiteKey] = useState<string | null>(null)
  const [formattingCiteKey, setFormattingCiteKey] = useState<string | null>(null)
  const [xrefEntries, setXrefEntries] = useState<XrefEntry[]>([])
  const [editorDragOver, setEditorDragOver] = useState(false)
  const xrefFilesRef = useRef<XrefFileInput[]>([])

  const editor = useRef<EditorHandle>(null)
  const agentPanel = useRef<AgentPanelHandle>(null)
  const explorer = useRef<ExplorerHandle>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 開いているファイルの、ディスク上の中身として最後に知っているもの（読んだ・保存した）。保存のときの競合の確かめに使う */
  const diskBase = useRef<string | null>(null)
  const viewStates = useRef(new Map<string, EditorViewState>())
  /** 候補を頼んだときの中身（新しい会話で聞き直すとき） */
  const candInput = useRef<CandidatesInput | null>(null)
  /** 待ち受けより先に届いた結果 */
  const early = useRef(new Map<string, string>())
  // コールバックの中から今の値を見るため
  const now = useRef({ current, save, jobs, cand, settings, ws, external, tabs })
  now.current = { current, save, jobs, cand, settings, ws, external, tabs }

  const flash = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 3200)
  }, [])

  // ---- 設定とエージェントの一覧 ----

  useEffect(() => {
    void api.settings.get().then(setSettings)
    return api.settings.onChanged(setSettings)
  }, [])

  useEffect(() => {
    void api.agents.list().then(setAgents)
  }, [settings?.customCommand, settingsAgent])

  // ---- 保存 ----

  /**
   * 保存する。force でないときは、ディスクが diskBase と違えば（ほかのアプリが変えた）書かずに競合のバーを出す。
   * 'conflict' を返したら、人が「読み直す」「こちらを残して保存」「両方残す」を選ぶまで保存しない。
   */
  const saveNow = useCallback(async (force = false): Promise<'ok' | 'conflict' | 'error'> => {
    const file = now.current.current
    if (!file || !editor.current) return 'ok'
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = null
    if (!force && now.current.external !== null) return 'conflict'
    now.current.save = 'saving'
    setSave('saving')
    try {
      const text = editor.current.getText()
      const r = await api.file.write(file, text, force ? null : diskBase.current)
      if (!r.ok) {
        now.current.save = 'dirty'
        setSave('dirty')
        now.current.external = r.conflict
        setExternal(r.conflict)
        flash('ほかのアプリでこのファイルが変わっていたので、保存を止めました')
        return 'conflict'
      }
      if (now.current.current === file) diskBase.current = text
      if (force) {
        now.current.external = null
        setExternal(null)
      }
      // 訳文の記録を、今の形に合わせる（消された訳は記録からも消す）
      void api.provenance.sync(file, editor.current.translations())
      // 保存している間に打っていれば、dirty のまま
      if (now.current.save === 'saving') now.current.save = 'saved'
      setSave((s) => (s === 'saving' ? 'saved' : s))
      return 'ok'
    } catch (e) {
      now.current.save = 'error'
      setSave('error')
      flash(`保存できませんでした: ${(e as Error).message}`)
      return 'error'
    }
  }, [flash])

  /** 開いているファイルの最新テキストを混ぜて、ワークスペース全体の図表番号を即時再計算する */
  const recomputeXrefs = useCallback((baseFiles?: XrefFileInput[]) => {
    const files = baseFiles ?? xrefFilesRef.current
    const wsCur = now.current.ws
    const curFile = now.current.current
    const curRel =
      wsCur && curFile && sameOrUnder(curFile, wsCur.root) ? curFile.slice(wsCur.root.length + 1).replace(/\\/g, '/') : null
    const liveText = curRel && editor.current ? editor.current.getText() : null
    const merged: XrefFileInput[] = files.map((f) => (curRel && f.rel === curRel && liveText !== null ? { ...f, text: liveText } : f))
    if (curRel && liveText !== null && /\.md$/i.test(curRel) && !merged.some((f) => f.rel === curRel)) {
      merged.push({ rel: curRel, text: liveText })
    }
    const { entries } = collectCrossRefs(merged, curRel)
    setXrefEntries(entries)
    editor.current?.setXrefs(entries)
  }, [])

  const onEdit = useCallback(() => {
    now.current.save = 'dirty'
    setSave('dirty')
    recomputeXrefs()
    if (saveTimer.current) clearTimeout(saveTimer.current)
    // 外部変更バナーが出ている間は、自動で上書き保存しない
    if (now.current.external !== null) return
    saveTimer.current = setTimeout(() => void saveNow(), AUTOSAVE_MS)
  }, [saveNow, recomputeXrefs])

  /** ウィンドウを閉じる前に未保存の変更をフラッシュする */
  useEffect(() => {
    const off = api.ui.onBeforeClose(() => {
      void (async () => {
        if (now.current.current && now.current.save !== 'saved') {
          const r = await saveNow()
          api.ui.replyClose(r === 'ok')
        } else {
          api.ui.replyClose(true)
        }
      })()
    })
    const onUnload = (): void => {
      const file = now.current.current
      if (file && now.current.save !== 'saved' && now.current.external === null && editor.current) {
        api.file.writeSync(file, editor.current.getText(), diskBase.current)
      }
    }
    window.addEventListener('beforeunload', onUnload)
    return () => {
      off()
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [saveNow])

  /** 別のファイルやフォルダに切り替える前の保存保護 */
  const ensureSaved = useCallback(async (): Promise<boolean> => {
    if (!now.current.current) return true
    // 競合を残したまま切り替えると、どちらかの版を失う。先にバーで選んでもらう
    if (now.current.external !== null) {
      flash('先に、上のバーで「読み直す」「こちらを残して保存」「両方残す」のどれかを選んでください')
      return false
    }
    if (now.current.save === 'saved') return true
    const r = await saveNow()
    if (r === 'ok') return true
    if (r === 'conflict') return false
    return window.confirm('保存できていない変更があります。このまま切り替えると変更が失われます。切り替えますか？')
  }, [saveNow])

  // ---- ファイルとフォルダ ----

  /** 記録の訳文を本文から探して、訳文の範囲を付け直す */
  const restoreTranslations = useCallback(async (file: string) => {
    const entries = await api.provenance.list(file)
    if (now.current.current !== file || !editor.current || entries.length === 0) return
    editor.current.setTranslations(locateTranslations(editor.current.getText(), entries))
  }, [])

  /** 競合したとき: 手元の版を「名前.手元版-日時.md」に保存し、ほかのアプリの版を開き直す */
  const keepBoth = useCallback(async () => {
    const file = now.current.current
    const ext = now.current.external
    if (!file || ext === null || !editor.current) return
    const d = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
    const dot = file.lastIndexOf('.')
    const copy = dot > Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
      ? `${file.slice(0, dot)}.手元版-${stamp}${file.slice(dot)}`
      : `${file}.手元版-${stamp}.md`
    try {
      await api.file.write(copy, editor.current.getText(), null)
    } catch (e) {
      flash(`手元の版を保存できませんでした: ${(e as Error).message}`)
      return
    }
    diskBase.current = ext
    editor.current.setDoc(ext, true)
    now.current.external = null
    setExternal(null)
    now.current.save = 'saved'
    setSave('saved')
    void restoreTranslations(file)
    flash(`手元の版を ${baseName(copy)} に保存し、ほかのアプリの版を開きました`)
  }, [flash, restoreTranslations])

  const openFile = useCallback(
    async (file: string) => {
      if (now.current.current === file) {
        editor.current?.focus()
        return
      }
      if (!(await ensureSaved())) return
      if (now.current.current && editor.current) {
        viewStates.current.set(now.current.current, editor.current.getViewState())
      }
      const text = await api.file.read(file)
      diskBase.current = text
      setCand(null)
      const prevView = viewStates.current.get(file)
      editor.current?.setDoc(text, prevView ?? false)
      setCurrent(file)
      now.current.current = file
      setTabs((ts) => (ts.includes(file) ? ts : [...ts, file]))
      setSave('saved')
      now.current.external = null
      setExternal(null)
      api.file.watch(file)
      editor.current?.focus()
      void restoreTranslations(file)
      // タブ切替で消えた進行中ジョブの目印を本文から復元する
      for (const j of now.current.jobs) {
        if (j.file === file && j.task !== 'audit') {
          const loc = editor.current?.find(j.original)
          if (loc) editor.current?.markPending(j.id, loc.from, loc.to)
        }
      }
      recomputeXrefs()
    },
    [ensureSaved, restoreTranslations, recomputeXrefs]
  )

  const closeFile = useCallback(() => {
    editor.current?.setDoc('')
    setCurrent(null)
    now.current.current = null
    diskBase.current = null
    setSave('saved')
    setExternal(null)
    setCand(null)
  }, [])

  const closeTab = useCallback(
    async (file: string) => {
      if (now.current.current === file && !(await ensureSaved())) return
      viewStates.current.delete(file)
      const nextTabs = now.current.tabs.filter((t) => t !== file)
      setTabs(nextTabs)
      if (now.current.current === file) {
        const next = nextTabs[nextTabs.length - 1]
        if (next) await openFile(next)
        else closeFile()
      }
    },
    [ensureSaved, openFile, closeFile]
  )

  const refreshCites = useCallback(async () => {
    try {
      const [list, files] = await Promise.all([api.cite.list(), api.xref.files()])
      setCiteList(list)
      xrefFilesRef.current = files
      recomputeXrefs(files)
      window.dispatchEvent(new Event('manuscriptor:cite-updated'))
    } catch {
      // 読めなくても継続
    }
  }, [recomputeXrefs])

  const showWorkspace = useCallback(
    async (info: WorkspaceInfo | null, preferFile?: string) => {
      if (!info) return
      setWs(info)
      setTabs([])
      viewStates.current.clear()
      setJobs([])
      const target = info.files.find((f) => f.path === preferFile) ?? info.files[0]
      if (target) await openFile(target.path)
      else closeFile()
      void refreshCites()
    },
    [openFile, closeFile, refreshCites]
  )

  const refreshWs = useCallback(async () => {
    const info = await api.workspace.refresh()
    if (info) setWs(info)
    void refreshCites()
  }, [refreshCites])

  const importCitations = useCallback(
    async (inputs: CiteImportInput[], insertIntoEditor: boolean) => {
      if (!now.current.ws || inputs.length === 0) return
      setCiteBusy(true)
      const insertedKeys: string[] = []
      const errors: string[] = []
      let added = 0
      let duplicates = 0
      let provisional = 0
      let lastKey: string | null = null
      let lastBib = 'references.bib'
      try {
        for (const inp of inputs) {
          const r = await api.cite.import(inp)
          if (r.ok) {
            lastKey = r.entry.key
            lastBib = r.bibFile
            insertedKeys.push(r.entry.key)
            if (r.duplicate) duplicates++
            else {
              added += r.addedCount ?? 1
              if (r.provisional) provisional++
            }
          } else {
            errors.push(r.error)
          }
        }
        if (lastKey) {
          setRecentCiteKey(lastKey)
          setTimeout(() => setRecentCiteKey((k) => (k === lastKey ? null : k)), 4000)
          await refreshWs()
          if (insertIntoEditor && now.current.current && editor.current) {
            const citeText = `[${insertedKeys.map((k) => `@${k}`).join('; ')}]`
            editor.current.insertText(citeText)
            flash(
              provisional > 0
                ? `${citeText} を仮登録しました（右クリックから AI で書誌情報を整えられます）`
                : added > 0
                  ? `${lastBib} に文献を登録し、${citeText} を挿入しました`
                  : `登録済みの文献 ${citeText} を挿入しました`
            )
          } else if (provisional > 0) {
            flash(`${lastBib} に仮登録しました（@${lastKey}）— 右クリックから AI で整形できます`)
          } else if (added > 0) {
            flash(`${lastBib} に文献を追加しました（@${lastKey}${added > 1 ? ` ほか ${added - 1} 件` : ''}）`)
          } else if (duplicates > 0) {
            flash(`すでに登録済みの文献です（@${lastKey}）`)
          }
        }
        if (errors.length > 0) flash(`文献を取り込めませんでした: ${errors[0]}`)
      } finally {
        setCiteBusy(false)
      }
    },
    [flash, refreshWs]
  )

  const formatCitation = useCallback(
    async (key: string) => {
      if (!now.current.ws) return
      setPanelOpen(true)
      setFormattingCiteKey(key)
      try {
        const id = await api.cite.format(key)
        setChatLog((log) => [
          ...log,
          { id: `req:${id}`, role: 'user', label: '書誌情報の整形依頼', text: `@${key} の BibTeX を整える`, createdAt: Date.now() },
          { id: `pending:${id}`, role: 'agent', label: '書誌整形', text: 'PDF・URL から書誌情報を確認中…', pending: true, createdAt: Date.now() }
        ])
        flash(`@${key} の書誌情報を AI で整形しています…`)
      } catch (e) {
        setFormattingCiteKey((k) => (k === key ? null : k))
        flash(`書誌情報の整形を始められませんでした: ${(e as Error).message}`)
      }
    },
    [flash]
  )

  const importAndFormatUrl = useCallback(
    async (url: string) => {
      if (!now.current.ws) return
      setCiteBusy(true)
      try {
        const r = await api.cite.import({ kind: 'url', url })
        if (!r.ok) {
          flash(`文献を取り込めませんでした: ${r.error}`)
          return
        }
        if (now.current.current && editor.current) {
          editor.current.insertText(`[@${r.entry.key}]`)
        }
        await refreshWs()
        await formatCitation(r.entry.key)
      } finally {
        setCiteBusy(false)
      }
    },
    [flash, formatCitation, refreshWs]
  )

  useEffect(
    () =>
      api.cite.onFormatted((ev) => {
        setFormattingCiteKey((k) => (k === ev.oldKey ? null : k))
        setRecentCiteKey(ev.newKey)
        setTimeout(() => setRecentCiteKey((k) => (k === ev.newKey ? null : k)), 4000)
        if (ev.oldKey !== ev.newKey && editor.current) {
          editor.current.replaceCiteKey(ev.oldKey, ev.newKey)
        }
        setChatLog((log) => [
          ...log.filter((m) => !(m.pending && m.label === '書誌整形')),
          {
            id: `cite:${Date.now().toString(36)}`,
            role: 'agent',
            label: '書誌整形の結果',
            text: `${ev.bibFile} を更新しました（@${ev.newKey}${ev.entry.title ? `: ${ev.entry.title}` : ''}）`,
            createdAt: Date.now()
          }
        ])
        void refreshWs()
        flash(
          ev.oldKey !== ev.newKey
            ? `書誌情報を整形し、@${ev.oldKey} → @${ev.newKey} に更新しました`
            : `文献 @${ev.newKey} の書誌情報を整形しました`
        )
      }),
    [flash, refreshWs]
  )

  const insertCitation = useCallback(
    (entry: CiteEntry) => {
      const text = `[@${entry.key}]`
      if (now.current.current && editor.current) {
        editor.current.insertText(text)
        flash(`${text} を挿入しました`)
      } else {
        void navigator.clipboard.writeText(text)
        flash(`${text} をコピーしました`)
      }
    },
    [flash]
  )

  const copyCitationKey = useCallback(
    (entry: CiteEntry) => {
      const text = `[@${entry.key}]`
      void navigator.clipboard.writeText(text)
      flash(`${text} をコピーしました`)
    },
    [flash]
  )

  const insertXref = useCallback(
    (entry: XrefEntry) => {
      const text = `@${entry.id}`
      if (now.current.current && editor.current) {
        editor.current.insertText(text)
        flash(`${text}（${entry.label}）を挿入しました`)
      } else {
        void navigator.clipboard.writeText(text)
        flash(`${text} をコピーしました`)
      }
    },
    [flash]
  )

  const jumpToXref = useCallback(
    async (entry: XrefEntry) => {
      const wsCur = now.current.ws
      if (!wsCur) return
      const hit = wsCur.files.find((f) => f.rel === entry.file)
      if (!hit) return
      if (now.current.current !== hit.path) await openFile(hit.path)
      setTimeout(() => editor.current?.scrollToLine(entry.line), 30)
    },
    [openFile]
  )

  const finishDocxImport = useCallback(
    async (r: DocxImportResult) => {
      if (!r.ok) {
        if (!r.canceled && r.error) flash(r.error)
        return
      }
      await refreshWs()
      await openFile(r.file)
      const notes: string[] = []
      if (r.textBoxes > 0) notes.push(`テキストボックス ${r.textBoxes} 件`)
      if (r.comments > 0) notes.push(`コメント ${r.comments} 件`)
      flash(`Word を変換して開きました: ${baseName(r.file)}${notes.length ? `（${notes.join('・')}を保持）` : ''}`)
    },
    [flash, openFile, refreshWs]
  )

  const importDocxDialog = useCallback(async () => {
    if (!now.current.ws) {
      flash('先に原稿フォルダを開いてください')
      return
    }
    flash('Word（.docx）を Markdown に変換しています…')
    await finishDocxImport(await api.docx.importDialog())
  }, [finishDocxImport, flash])

  const importDocxFile = useCallback(
    async (docxPath: string) => {
      if (!now.current.ws) {
        flash('先に原稿フォルダを開いてください')
        return
      }
      flash(`Word（${baseName(docxPath)}）を Markdown に変換しています…`)
      await finishDocxImport(await api.docx.importFile(docxPath))
    },
    [finishDocxImport, flash]
  )

  // Electron で PDF 等をウィンドウ外枠にドロップした際のページ遷移を防ぐ
  useEffect(() => {
    const prevent = (e: DragEvent): void => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  const openFolder = useCallback(async () => {
    if (!(await ensureSaved())) return
    await showWorkspace(await api.workspace.openDialog())
  }, [ensureSaved, showWorkspace])

  const openSample = useCallback(async () => {
    if (!(await ensureSaved())) return
    const info = await api.workspace.openSample()
    await showWorkspace(info, info.files.find((f) => f.rel === 'paper.md')?.path)
  }, [ensureSaved, showWorkspace])

  // 前に開いていたフォルダとファイルに戻す（StrictMode で 2 回呼ばれても 1 回だけ）
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current) return
    restored.current = true
    void (async () => {
      const st = await api.state.get()
      if (!st.lastRoot) return
      try {
        await showWorkspace(await api.workspace.open(st.lastRoot), st.lastFile)
      } catch {
        // フォルダが無くなっていれば、最初の画面のまま
      }
    })()
  }, [showWorkspace])

  // ほかのアプリでの変更
  useEffect(
    () =>
      api.file.onChanged((file, text) => {
        if (file !== now.current.current || !editor.current) return
        if (text === editor.current.getText()) return
        if (now.current.save === 'saved') {
          diskBase.current = text
          editor.current.setDoc(text, true)
          void restoreTranslations(file)
          flash('ほかのアプリでの変更を読み込みました')
        } else {
          // 予約していた自動保存を止める（止めないと、バーが出たまま共著者の変更を上書きした。2026-12-13）
          if (saveTimer.current) clearTimeout(saveTimer.current)
          saveTimer.current = null
          now.current.external = text
          setExternal(text)
        }
      }),
    [flash, restoreTranslations]
  )

  // フォルダの中身が変わった（作る・消す・名前を変える。ほかのアプリを含む）
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const off = api.workspace.onChanged(() => {
      if (!now.current.ws) return
      if (t) clearTimeout(t)
      t = setTimeout(() => void refreshWs(), 150)
    })
    return () => {
      off()
      if (t) clearTimeout(t)
    }
  }, [refreshWs])

  // ---- エージェント ----

  useEffect(() => api.agent.onState(setAgentState), [])

  /** 結果を本文に入れ、訳文として記録する */
  const applyJob = useCallback(
    (job: Job, text: string, mode: ApplyMode, auto: boolean): void => {
      const range = editor.current?.apply(job.id, text, mode, true, job.original)
      if (!range) {
        // 元の範囲が見つからない場合も結果を捨てず、確認カードを残しつつコピーする
        void navigator.clipboard.writeText(text)
        setJobs((js) => js.map((j) => (j.id === job.id ? { ...j, result: text, mode: 'card' } : j)))
        flash('元の範囲が見つからないため、確認カードに表示してコピーしました')
        return
      }
      setJobs((js) => js.filter((j) => j.id !== job.id))
      void api.provenance.add({ id: job.id, file: job.file, source: job.original, text, task: job.task })
      setHistoryTick((n) => n + 1)
      // 自動で入れたときは、右のパネルで打っているかもしれないので、カーソルを奪わない
      if (auto) flash(`${TASK_DONE[job.task]}を反映しました（${mod('Z')} で戻せます）`)
      else editor.current?.focus()
    },
    [flash]
  )

  /** 候補の窓に結果を渡す */
  const deliverCandidates = useCallback((id: string, text: string): boolean => {
    const c = now.current.cand
    if (!c || c.reqId !== id) return false
    setCand({ ...c, phase: 'ready', items: parseCandidates(text) })
    return true
  }, [])

  useEffect(
    () =>
      api.agent.onResult((r) => {
        if (deliverCandidates(r.id, r.text)) return
        const job = now.current.jobs.find((j) => j.id === r.id)
        if (job && !r.text.trim()) {
          // 空の結果で原文を消さない（main でも弾くが、念のため）
          flash(`${TASK_DONE[job.task]}の結果が空でした。原文はそのままです`)
          return
        }
        if (!job) {
          // 候補の依頼の id を受け取る前に届いた結果は、取っておく
          early.current.set(r.id, r.text)
          return
        }
        setChatLog((log) => [
          ...log.filter((m) => m.id !== `pending:${r.id}`),
          { id: `res:${r.id}`, role: 'agent', label: `${TASK_DONE[job.task]}の結果`, text: r.text, createdAt: Date.now() }
        ])
        // 翻訳中に原文が変更されていないか確認する
        const curRange = job.file === now.current.current ? editor.current?.pendingRange(job.id) : null
        if (curRange && curRange.text !== job.original) {
          setJobs((js) =>
            js.map((j) => (j.id === r.id ? { ...j, result: r.text, check: r.check, conflictOriginal: curRange.text } : j))
          )
          flash('翻訳中に原文が変更されたため、確認カードを表示しました')
          return
        }
        // 数値・化学式・番号などに食い違いがあれば、自動では入れずにカードで止める
        const flagged = r.check !== undefined && r.check.status !== 'clear'
        if (job.mode !== 'card' && job.file === now.current.current && !flagged) {
          applyJob(job, r.text, job.mode === 'auto-replace-keep' ? 'replace-keep' : 'replace', true)
        } else {
          setJobs((js) => js.map((j) => (j.id === r.id ? { ...j, result: r.text, check: r.check } : j)))
          if (flagged && job.mode !== 'card') {
            const n = r.check!.findings.length
            flash(`原文と訳文に食い違いの候補が ${n} 件あるので、自動では入れずに確認カードにしました`)
          }
        }
      }),
    [applyJob, deliverCandidates, flash]
  )

  useEffect(
    () =>
      api.agent.onError((e) => {
        const c = now.current.cand
        if (c && c.reqId === e.id) setCand({ ...c, phase: 'error', reason: `候補を作れませんでした: ${e.message}` })
        else flash(`エージェント: ${e.message}`)
      }),
    [flash]
  )

  const runTask = useCallback(
    async (task: Task, mode?: ResultMode) => {
      const file = now.current.current
      const sel = editor.current?.selection()
      if (!file) {
        flash('先にファイルを開いてください')
        return
      }
      // 論理監査は選択なしなら開いている原稿全体を対象にする
      let targetText: string
      let lineFrom: number
      let lineTo: number
      let labelText: string
      if (sel) {
        targetText = sel.text
        lineFrom = sel.lineFrom
        lineTo = sel.lineTo
        labelText = sel.text
      } else if (task === 'audit' && editor.current) {
        targetText = editor.current.getText()
        if (!targetText.trim()) {
          flash('原稿が空です')
          return
        }
        lineFrom = 1
        lineTo = targetText.split(/\r?\n/).length
        labelText = `${baseName(file)}（原稿全体）`
      } else {
        flash('先に範囲を選んでください')
        return
      }
      setPanelOpen(true)
      if (now.current.save !== 'saved') await saveNow() // エージェントが前後を読めるように
      let id: string
      try {
        id = await api.agent.request({ task, file, text: targetText, lineFrom, lineTo })
      } catch (e) {
        flash(`頼めませんでした: ${(e as Error).message}`)
        return
      }
      if (task === 'ask') {
        // 質問は右のパネルで書く
        setTimeout(() => agentPanel.current?.focus(), 50)
        return
      }
      if (task !== 'audit' && sel) editor.current?.markPending(id, sel.from, sel.to)
      const m = task === 'audit' ? 'card' : (mode ?? now.current.settings?.resultMode ?? 'auto-replace')
      setJobs((js) => [...js, { id, task, file, original: labelText, result: null, mode: m }])
      setChatLog((log) => [
        ...log,
        { id: `req:${id}`, role: 'user', label: `${TASK_DONE[task]}の依頼`, text: labelText, createdAt: Date.now() },
        { id: `pending:${id}`, role: 'agent', label: TASK_DONE[task], text: '処理中…', pending: true, createdAt: Date.now() }
      ])
    },
    [flash, saveNow]
  )

  const retranslateJob = useCallback(
    async (job: Job) => {
      const range = editor.current?.pendingRange(job.id)
      if (!range) {
        flash('元の範囲が見つかりません')
        return
      }
      if (now.current.save !== 'saved') await saveNow()
      let id: string
      try {
        id = await api.agent.request({
          task: job.task,
          file: job.file,
          text: range.text,
          lineFrom: range.lineFrom,
          lineTo: range.lineTo
        })
      } catch (e) {
        flash(`再依頼できませんでした: ${(e as Error).message}`)
        return
      }
      editor.current?.clearPending(job.id)
      editor.current?.markPending(id, range.from, range.to)
      setJobs((js) => [...js.filter((j) => j.id !== job.id), { id, task: job.task, file: job.file, original: range.text, result: null, mode: job.mode }])
      setChatLog((log) => [
        ...log,
        { id: `req:${id}`, role: 'user', label: `${TASK_DONE[job.task]}の再依頼`, text: range.text, createdAt: Date.now() },
        { id: `pending:${id}`, role: 'agent', label: TASK_DONE[job.task], text: '処理中…', pending: true, createdAt: Date.now() }
      ])
    },
    [flash, saveNow]
  )

  const sendChatMessage = useCallback(
    async (text: string) => {
      setPanelOpen(true)
      await api.agent.message(text)
      setChatLog((log) => [...log, { id: `msg:${Date.now().toString(36)}`, role: 'user', label: 'メッセージ', text, createdAt: Date.now() }])
    },
    []
  )

  const addToGlossary = useCallback(
    async (en: string) => {
      const ja = window.prompt(`「${en}」に対応する日本語の用語を入力してください`, '')
      if (!ja?.trim()) return
      try {
        await api.glossary.add(ja.trim(), en)
        flash(`用語集に登録しました: ${ja.trim()} → ${en}`)
      } catch (e) {
        flash(`用語集に書けませんでした: ${(e as Error).message}`)
      }
    },
    [flash]
  )

  const discardJob = (job: Job): void => {
    editor.current?.clearPending(job.id)
    setJobs((js) => js.filter((j) => j.id !== job.id))
  }

  // ---- 英単語のほかの候補 ----

  const closeCand = useCallback(() => {
    const c = now.current.cand
    if (c) editor.current?.clearWord(c.key)
    setCand(null)
  }, [])

  /** 候補の依頼の id を受け取った。先に結果が届いていれば、すぐ出す */
  const waitFor = useCallback(
    (key: string, patch: Partial<CandState>, id: string) => {
      setCand((c) => (c && c.key === key ? { ...c, ...patch, reqId: id } : c))
      const done = early.current.get(id)
      if (done !== undefined) {
        early.current.delete(id)
        setCand((c) => (c && c.key === key ? { ...c, phase: 'ready', items: parseCandidates(done) } : c))
      }
    },
    []
  )

  const startCandidates = useCallback(
    async (w: WordInfo) => {
      const file = now.current.current
      if (!file || !editor.current) return
      const prev = now.current.cand
      if (prev) editor.current.clearWord(prev.key)
      const key = `word-${Date.now().toString(36)}`
      editor.current.markWord(key, w.from, w.to)
      const input: CandidatesInput = { file, word: w.word, passage: w.passage, provenanceId: w.provenanceId }
      candInput.current = input
      setCand({
        key,
        word: w.word,
        left: w.left,
        top: w.top,
        phase: 'checking',
        reqId: null,
        session: null,
        reason: null,
        items: [],
        startedAt: Date.now()
      })
      if (now.current.save !== 'saved') await saveNow()
      try {
        const r = await api.agent.candidates(input)
        if (r.via === 'history') waitFor(key, { phase: 'history', session: r.session.title, startedAt: Date.now() }, r.id)
        else if (r.via === 'direct') waitFor(key, { phase: 'direct', session: null, startedAt: Date.now() }, r.id)
        else setCand((c) => (c && c.key === key ? { ...c, phase: 'none', reason: r.reason } : c))
      } catch (e) {
        setCand((c) => (c && c.key === key ? { ...c, phase: 'error', reason: (e as Error).message } : c))
      }
    },
    [saveNow, waitFor]
  )

  const candidatesInNewChat = useCallback(async () => {
    const c = now.current.cand
    const input = candInput.current
    if (!c || !input) return
    setPanelOpen(true)
    setCand({ ...c, phase: 'chat', reqId: null, items: [], reason: null, startedAt: Date.now() })
    try {
      const id = await api.agent.candidatesInNewChat(input)
      waitFor(c.key, {}, id)
    } catch (e) {
      setCand((x) => (x && x.key === c.key ? { ...x, phase: 'error', reason: (e as Error).message } : x))
    }
  }, [waitFor])

  const pickCandidate = useCallback(
    (item: Candidate) => {
      const c = now.current.cand
      if (!c || !editor.current) return
      if (!editor.current.replaceWord(c.key, item.replace, item.text)) {
        void navigator.clipboard.writeText(item.text)
        flash('元の語が見つからないので、コピーしました')
        editor.current.clearWord(c.key)
      }
      setCand(null)
    },
    [flash]
  )

  /** スクロールしたら、候補の窓を語に付いていかせる */
  const onLayout = useCallback(() => {
    const c = now.current.cand
    if (!c || !editor.current) return
    const at = editor.current.wordAnchor(c.key)
    if (at && (at.left !== c.left || at.top !== c.top)) setCand({ ...c, ...at })
  }, [])

  // ---- メニュー ----

  useEffect(
    () =>
      api.onMenu((cmd) => {
        if (cmd === 'open-folder') void openFolder()
        else if (cmd === 'open-sample') void openSample()
        else if (cmd === 'save') void saveNow()
        else if (cmd === 'export') {
          if (now.current.current) setExportOpen(true)
          else flash('先に書き出す原稿を開いてください')
        } else if (cmd === 'import-docx') void importDocxDialog()
        else if (cmd === 'toggle-agent') setPanelOpen((o) => !o)
        else if (typeof cmd === 'object') setSettingsAgent(cmd.settingsAgent)
        else if (cmd === 'history-panel') setHistoryOpen((o) => !o)
        else if (cmd === 'consistency') {
          if (now.current.ws) setConsistencyKey((k) => k + 1)
          else flash('先にフォルダを開いてください')
        }
        else if (cmd === 'chem') editor.current?.wrapChem()
        else if (cmd === 'new-chat') {
          setPanelOpen(true)
          agentPanel.current?.newChat()
        } else if (cmd === 'history') {
          setPanelOpen(true)
          agentPanel.current?.showHistory()
        } else if (cmd === 'new-file') {
          if (now.current.ws) explorer.current?.newFile()
          else flash('先にフォルダを開いてください')
        } else void runTask(cmd)
      }),
    [openFolder, openSample, saveNow, runTask, flash, importDocxDialog]
  )

  const resizePanel = (w: number): void => {
    setPanelWidth(w)
    try {
      localStorage.setItem('agentWidth', String(w))
    } catch {
      // 覚えられなくても動く
    }
  }

  const fileRel =
    ws && current && sameOrUnder(current, ws.root) ? current.slice(ws.root.length + 1).replace(/\\/g, '/') : current
  const SAVE_LABEL: Record<SaveState, string> = { saved: '保存済み', dirty: '未保存', saving: '保存中…', error: '保存失敗' }
  const currentAgentLabel = agents.find((a) => a.id === settings?.agent)?.label ?? 'エージェント'
  const cycleResultMode = (): void => {
    if (!settings) return
    const next = RESULT_MODE_CYCLE[(RESULT_MODE_CYCLE.indexOf(settings.resultMode) + 1) % RESULT_MODE_CYCLE.length]
    void api.settings.set({ resultMode: next })
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Manuscriptor</span>
        {fileRel && <span className="crumb">{fileRel}</span>}
        <WritingTools key={current ?? ''} file={current ?? ''} getView={() => editor.current?.getView()}
          save={() => now.current.save === 'saved' ? Promise.resolve(true) : saveNow().then(r => r === 'ok')}
          cites={citeList.entries} refs={xrefEntries} flash={flash} />
        <span className="spacer" />
        <button className={panelOpen ? 'toggle on' : 'toggle'} onClick={() => setPanelOpen((o) => !o)} title={mod('J')}>
          {currentAgentLabel}
        </button>
        <button className="ghost" onClick={() => setSettingsAgent(settings?.agent ?? 'claude')}>エージェント設定</button>
      </header>

      <div className="main">
        {ws && (
          <Explorer
            ref={explorer}
            ws={ws}
            current={current}
            onOpenFile={(f) => void openFile(f)}
            onOpenFolder={() => void openFolder()}
            onRefresh={refreshWs}
            onCreated={(p, kind) => {
              if (kind === 'file') void openFile(p)
            }}
            onRenamed={(from, to) => {
              setTabs((ts) => ts.map((t) => (sameOrUnder(t, from) ? to + t.slice(from.length) : t)))
              const cur = now.current.current
              if (cur && sameOrUnder(cur, from)) {
                const next = to + cur.slice(from.length)
                setCurrent(next)
                now.current.current = next
                api.file.watch(next)
              }
            }}
            onTrashed={(p) => {
              const nextTabs = now.current.tabs.filter((t) => !sameOrUnder(t, p))
              setTabs(nextTabs)
              const cur = now.current.current
              if (cur && sameOrUnder(cur, p)) {
                const next = nextTabs[nextTabs.length - 1]
                if (next) void openFile(next)
                else closeFile()
              }
            }}
            onImportDocx={(p) => void importDocxFile(p)}
            onError={flash}
            footer={
              <BibPanel
                list={citeList}
                xrefs={xrefEntries}
                busy={citeBusy}
                recentKey={recentCiteKey}
                formattingKey={formattingCiteKey}
                onRefresh={() => void refreshCites()}
                onImport={importCitations}
                onFormat={(e) => void formatCitation(e.key)}
                onInsert={insertCitation}
                onCopyKey={copyCitationKey}
                onInsertXref={insertXref}
                onJumpXref={(x) => void jumpToXref(x)}
              />
            }
          />
        )}

        <section className="center">
          {tabs.length > 0 && (
            <div className="tabs" role="tablist">
              {tabs.map((t) => (
                <div
                  key={t}
                  role="tab"
                  aria-selected={t === current}
                  className={t === current ? 'tab active' : 'tab'}
                  onClick={() => void openFile(t)}
                  title={t}
                >
                  <span className="tab-name">{baseName(t)}</span>
                  {t === current && save !== 'saved' && <span className={`tab-dot save-${save}`} />}
                  <button
                    className="tab-close"
                    onClick={(e) => {
                      e.stopPropagation()
                      void closeTab(t)
                    }}
                    title="タブを閉じる"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          {external !== null && (
            <div className="banner">
              ほかのアプリでこのファイルが変わりました（上書きを防ぐため自動保存を一時停止しています）。
              <button
                onClick={() => {
                  diskBase.current = external
                  editor.current?.setDoc(external, true)
                  now.current.external = null
                  setExternal(null)
                  now.current.save = 'saved'
                  setSave('saved')
                  if (current) void restoreTranslations(current)
                }}
                title="手元の変更を捨てて、ほかのアプリの版を開く"
              >
                読み直す
              </button>
              <button onClick={() => void saveNow(true)} title="ほかのアプリの変更を捨てて、手元の版で上書きする">
                こちらを残して保存
              </button>
              <button onClick={() => void keepBoth()} title="手元の版を別のファイルに保存してから、ほかのアプリの版を開く">
                両方残す
              </button>
            </div>
          )}
          <div
            className={`editor-area${editorDragOver ? ' cite-drag-over' : ''}`}
            style={{ display: current ? 'block' : 'none' }}
            onDragOver={(e: ReactDragEvent) => {
              if (!hasCiteDrop(e.dataTransfer)) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              if (!editorDragOver) setEditorDragOver(true)
            }}
            onDragLeave={(e: ReactDragEvent) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
              setEditorDragOver(false)
            }}
            onDrop={(e: ReactDragEvent) => {
              if (!hasCiteDrop(e.dataTransfer)) return
              const docxFiles = extractDocxDrops(e.dataTransfer)
              if (docxFiles.length > 0) {
                e.preventDefault()
                e.stopPropagation()
                setEditorDragOver(false)
                void importDocxFile(docxFiles[0])
                return
              }
              const inputs = extractDropInputs(e.dataTransfer)
              if (inputs.length === 0) return
              e.preventDefault()
              e.stopPropagation()
              setEditorDragOver(false)
              void importCitations(inputs, true)
            }}
          >
            {editorDragOver && (
              <div className="editor-drop-banner">ドロップで文献登録（PDF・URL・DOI）または Word（.docx）を Markdown 変換</div>
            )}
            <Editor
              ref={editor}
              onEdit={onEdit}
              onAction={(t, m) => void runTask(t, m)}
              onCandidates={(w) => void startCandidates(w)}
              onFormatCite={(k) => void formatCitation(k)}
              onImportAndFormatUrl={(u) => void importAndFormatUrl(u)}
              onStats={setStats}
              onLayout={onLayout}
              overlay={
                cand && (
                  <CandidatesPopover
                    st={cand}
                    onPick={pickCandidate}
                    onNewChat={() => void candidatesInNewChat()}
                    onAddGlossary={(w) => void addToGlossary(w)}
                    onClose={closeCand}
                  />
                )
              }
            />
          </div>
          {!current && (
            <div className="welcome">
              <h1>Manuscriptor</h1>
              <p>日本語で書いて、選んだところを右のエージェントに英訳してもらう、論文のためのエディタです。</p>
              <ol>
                <li>原稿の .md があるフォルダを開く</li>
                <li>日本語で書く（自動で保存されます）</li>
                <li>英訳したい所を選んで右クリック →「英訳して反映」（{modShift('E')}）</li>
                <li>訳された英単語をクリック →「ほかの候補」で、訳したときの会話から 3 つの候補</li>
              </ol>
              <div className="welcome-actions">
                <button className="primary" onClick={() => void openFolder()}>
                  フォルダを開く
                </button>
                <button onClick={() => void openSample()}>サンプル原稿を開く</button>
              </div>
              {ws && ws.files.length === 0 && <p className="muted">このフォルダには .md がありません。左で作れます。</p>}
            </div>
          )}
          {historyOpen && (
            <HistoryPanel
              file={current}
              editor={editor.current}
              version={stats}
              refreshKey={`${current}:${historyTick}`}
              onClose={() => setHistoryOpen(false)}
              onMessage={flash}
            />
          )}
          {consistencyKey > 0 && (
            <ConsistencyPanel
              refreshKey={consistencyKey}
              beforeCheck={ensureSaved}
              onJump={(rel, line) => {
                const root = now.current.ws?.root
                if (!root) return
                void openFile(`${root}/${rel}`).then(() => editor.current?.scrollToLine(line))
              }}
              onClose={() => setConsistencyKey(0)}
            />
          )}
          {jobs.length > 0 && (
            <div className="cards">
              {jobs.map((job) => (
                <ResultCard
                  key={job.id}
                  job={job}
                  here={job.file === current}
                  agentStatus={agentState.status}
                  setupReason={agentState.setupReason}
                  onApply={(mode) => job.result && applyJob(job, job.result, mode, false)}
                  onRetranslate={() => void retranslateJob(job)}
                  onCopy={() => {
                    if (job.result) void navigator.clipboard.writeText(job.result)
                    flash('コピーしました')
                  }}
                  onDiscard={() => discardJob(job)}
                />
              ))}
            </div>
          )}
          {current && (
            <footer className="statusbar">
              <span>日本語 {stats.jaChars.toLocaleString()}字</span>
              <span className="st-sep">｜</span>
              <span>English {stats.enWords.toLocaleString()} words</span>
              {stats.selChars > 0 && (
                <>
                  <span className="st-sep">｜</span>
                  <span className="st-sel">
                    選択 {stats.selEnWords > 0 ? `${stats.selEnWords.toLocaleString()} words / ` : ''}
                    {stats.selChars.toLocaleString()}字
                  </span>
                </>
              )}
              <span className="spacer" />
              <span className={`st-save save-${save}`}>
                <span className="st-dot" />
                {SAVE_LABEL[save]}
              </span>
              {settings && (
                <>
                  <span className="st-sep">｜</span>
                  <button className="st-btn" onClick={cycleResultMode} title="クリックで翻訳結果の入れ方を切り替え">
                    {RESULT_MODE_LABEL[settings.resultMode]}
                  </button>
                </>
              )}
              <span className="st-sep">｜</span>
              <span>{currentAgentLabel}</span>
            </footer>
          )}
          {toast && <div className="toast">{toast}</div>}
          {exportOpen && current && (
            <ExportDialog
              file={current}
              beforeRun={async () => (await saveNow()) === 'ok'}
              onClose={() => setExportOpen(false)}
            />
          )}
        </section>

        <AgentPanel
          ref={agentPanel}
          open={panelOpen}
          root={ws?.root ?? null}
          file={current}
          state={agentState}
          settings={settings}
          agents={agents}
          width={panelWidth}
          chatLog={chatLog}
          onSendMessage={sendChatMessage}
          onSettings={setSettingsAgent}
          onQuickTask={(t) => void runTask(t)}
          onClose={() => setPanelOpen(false)}
          onResize={resizePanel}
          onError={flash}
        />
      </div>
      {settings && settingsAgent && (
        <AgentSettings
          key={settingsAgent}
          initialAgent={settingsAgent}
          settings={settings}
          agents={agents}
          state={agentState}
          onRestart={() => {
            setPanelOpen(true)
            agentPanel.current?.newChat()
          }}
          onClose={() => setSettingsAgent(null)}
        />
      )}
    </div>
  )
}
