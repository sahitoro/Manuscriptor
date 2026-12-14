import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  session,
  shell,
  type MenuItemConstructorOptions
} from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AgentId,
  AgentRequestInput,
  AgentSessionState,
  AgentTask,
  AppSettings,
  AppState,
  CandidatesInput,
  CandidatesStart,
  CiteImportInput,
  ConsistencyInput,
  ConsistencyResult,
  ContextMenuItem,
  DocxImportResult,
  ExportCheck,
  ExportFormat,
  ExportInput,
  ExportPickKind,
  ExportResult,
  MenuCommand,
  Provenance,
  ResultMode,
  SessionInfo
} from '../shared/types'
import { AgentSession, Handoff, runHeadless } from './agent'
import { normalizeEfforts, normalizeModels } from '../shared/effort'
import { checkFidelity } from './fidelity'
import { check as checkExport, EXT as EXPORT_EXT, findTools, missingMessage, runExport } from './export'
import { importDocxToMarkdown } from './docx-import'
import type { XrefFileInput } from '../shared/xref'
import { type LaunchContext, listAgents, PROFILES, readMagiMcp } from './agents'
import { ProvenanceStore } from './provenance'
import { findSessionByText, findSessions, locateSession } from './sessions'
import { extractBibtexBlock, findRawBibEntry, importCitation, listCitations, replaceBibEntry } from './bib'
import { checkConsistency } from './consistency'
import { Workspace } from './workspace'
import { History } from './history'
import { chemistry } from './chemistry'

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL

app.setName('Manuscriptor')
// 確かめるときに、本物の設定（最後に開いたフォルダなど）を汚さないための逃げ道
if (process.env.MANUSCRIPTOR_USER_DATA) app.setPath('userData', process.env.MANUSCRIPTOR_USER_DATA)

/** 同梱の物（plugin/・samples/・native/）の場所。開発中はリポジトリの直下 */
function resource(...p: string[]): string {
  return app.isPackaged ? path.join(process.resourcesPath, ...p) : path.join(app.getAppPath(), ...p)
}

let win: BrowserWindow | null = null
let allowClose = false
let closing = false
let quitting = false
let agent: AgentSession | null = null
let handoff: Handoff | null = null
let provenance: ProvenanceStore | null = null
/** 端末の大きさ（パネルが開く前に依頼が来たときにも、この大きさで起こす） */
let termSize = { cols: 80, rows: 24 }

/** 依頼の id → 誰が・どの会話で扱ったか（訳の出どころを記録するため） */
const requests = new Map<
  string,
  {
    agent: AgentId
    session: AgentSession
    sessionId: string | null
    cwd: string
    task?: AgentTask
    source?: string
    citeFormat?: { oldKey: string; bibFile: string; relBib: string }
  }
>()
/** 結果を本文に入れる前に、原文と照らし合わせるタスク */
const CHECKED_TASKS = new Set<AgentTask>(['translate', 'materials-ja-en', 'polish'])

const workspace = new Workspace(
  app.isPackaged ? process.resourcesPath : app.getAppPath(),
  (file, text) => win?.webContents.send('file:changed', file, text),
  () => win?.webContents.send('workspace:changed')
)

// ---- 状態と設定 ----

const stateFile = (): string => path.join(app.getPath('userData'), 'state.json')

function loadState(): AppState {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as AppState
  } catch {
    return {}
  }
}

function saveState(patch: Partial<AppState>): void {
  const next = { ...loadState(), ...patch }
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true })
  fs.writeFileSync(stateFile(), JSON.stringify(next, null, 2))
}

function settings(): AppSettings {
  const st = loadState()
  const magiFound = readMagiMcp() !== null
  return {
    agent: st.agent ?? 'claude',
    models: normalizeModels(st.models),
    efforts: normalizeEfforts(st.efforts),
    customCommand: st.customCommand ?? '',
    resultMode: st.resultMode ?? 'auto-replace',
    magi: magiFound && (st.magi ?? true),
    magiFound
  }
}

function setSettings(patch: Partial<AppSettings>): AppSettings {
  const before = settings()
  // 渡されたキーだけを書く（undefined を書くと JSON から消え、ほかの設定が初期値に戻る）
  const keys = ['agent', 'customCommand', 'resultMode', 'magi'] as const
  const picked: Partial<AppState> = {}
  for (const k of keys) if (patch[k] !== undefined) Object.assign(picked, { [k]: patch[k] })
  if (patch.models) picked.models = normalizeModels(patch.models)
  if (patch.efforts) picked.efforts = normalizeEfforts(patch.efforts)
  if ((picked.agent ?? before.agent) === 'custom' && !(picked.customCommand ?? before.customCommand).trim()) {
    throw new Error('起動コマンドを入力してください')
  }
  saveState(picked)
  const after = settings()
  // エージェントの種類・起動コマンド・MCP が変わったら、起こし直す（動いていなければ、次に使うときに起こす）
  if (agent && (before.agent !== after.agent || (after.agent === 'custom' && before.customCommand !== after.customCommand) || before.magi !== after.magi)) {
    if (agent.status === 'stopped' || agent.status === 'exited') {
      stopAgent()
      sendState({ agent: after.agent, status: 'stopped', sessionId: null })
    } else {
      started(newSession(after.agent, workspace.root ?? app.getPath('home')))
    }
  }
  buildMenu()
  win?.webContents.send('settings:changed', after)
  return after
}

// ---- エージェント ----

function sendState(s: AgentSessionState): void {
  win?.webContents.send('agent:state', s)
}

function launchContext(agentId: AgentId, cwd: string, resume?: LaunchContext['resume']): LaunchContext {
  const s = settings()
  return {
    pluginDir: resource('plugin'),
    handoffDir: handoff!.dir,
    workspace: workspace.root ?? app.getPath('home'),
    cwd,
    resume,
    model: s.models[agentId],
    effort: s.efforts[agentId],
    mcp: s.magi ? readMagiMcp() : null,
    customCommand: s.customCommand
  }
}

const closingTerminals = new Set<Promise<void>>()
const history = new History(path.join(app.getPath('userData'), 'history'), message => {
  if (win && !win.isDestroyed()) win.webContents.send('history:error', message)
})
workspace.onSaved = history.record.bind(history)

function stopAgent(): void {
  if (!agent) return
  const closed = agent.kill()
  agent = null
  if (process.platform === 'win32') {
    closingTerminals.add(closed)
    void closed.then(() => closingTerminals.delete(closed))
  }
}

function newSession(agentId: AgentId, cwd: string, resume?: LaunchContext['resume']): AgentSession {
  stopAgent()
  // 前の会話の画面を消す（ESC c: 端末を初期化）
  win?.webContents.send('agent:data', '\x1bc')
  agent = new AgentSession({
    profile: PROFILES[agentId],
    ctx: launchContext(agentId, cwd, resume),
    handoff: handoff!,
    onData: (d) => win?.webContents.send('agent:data', d),
    onState: sendState
  })
  return agent
}

/** 今の設定のエージェントを、原稿フォルダで起こす（起きていればそのまま） */
function ensureAgent(): AgentSession {
  const cwd = workspace.root ?? app.getPath('home')
  const s = settings()
  const want = s.agent
  // 進行中の会話はモデル・強さの変更で中断しない。終了後の再起動には最新の設定を使う。
  if (
    agent &&
    ['stopped', 'exited', 'shell'].includes(agent.status) &&
    ((agent.state.configuredModel ?? agent.state.model ?? '') !== s.models[want] ||
      (agent.state.configuredEffort ?? agent.state.effort ?? 'default') !== s.efforts[want])
  ) {
    return newSession(want, cwd)
  }
  // 原稿フォルダやエージェントが変わったら、起こし直す（過去の会話を開いている間は、そのフォルダのまま）
  if (agent && agent.agent === want && (agent.cwd === cwd || agent.status !== 'stopped')) return agent
  return newSession(want, cwd)
}

function started(a: AgentSession): AgentSessionState {
  a.start(termSize.cols, termSize.rows)
  return a.state
}

/** 依頼ファイルを書いて、右のパネルのエージェントに渡す */
function requestInPanel(task: AgentTask, fields: Record<string, string>, body: string, a: AgentSession): string {
  const { id, reqFile } = handoff!.writeRequest(task, { ...fields, workspace: workspace.root ?? '' }, body)
  started(a)
  a.invoke(task, reqFile)
  requests.set(id, { agent: a.agent, session: a, sessionId: a.sessionId, cwd: a.cwd, task, source: body })
  return id
}

function candidatesBody(input: CandidatesInput, source: string | null): string {
  return ['## 訳文', '', input.passage, '', '## 原文', '', source ?? '（記録がありません）', ''].join('\n')
}

async function startCandidates(input: CandidatesInput): Promise<CandidatesStart> {
  const prov = input.provenanceId ? provenance!.get(input.file, input.provenanceId) : null
  let session: SessionInfo | null = null
  if (prov) {
    let sessionId = prov.sessionId
    if (!sessionId && PROFILES[prov.agent].history) {
      // 訳したときに会話の id が分からなかった（Codex など）。依頼の id が出てくる会話を探す
      const found = await findSessionByText(prov.agent, prov.id)
      if (found) {
        sessionId = found.id
        provenance!.put({ ...prov, sessionId: found.id, cwd: found.cwd })
      }
    }
    if (sessionId) session = await locateSession(prov.agent, sessionId)
  }

  // 訳したときの会話が見つかり、そのエージェントが裏実行に対応していれば続きから候補を出す
  if (prov && session) {
    const profile = PROFILES[prov.agent]
    if (profile.headless) {
      const { id, reqFile, resultFile } = handoff!.writeRequest(
        'alternatives',
        { source: input.file, workspace: workspace.root ?? '', word: input.word },
        candidatesBody(input, prov.source)
      )
      const ctx = launchContext(prov.agent, session.cwd)
      void runHeadless(profile.headless(ctx, session.id, reqFile, resultFile), session.cwd, id, handoff!, (message) =>
        win?.webContents.send('agent:error', { id, message })
      )
      return { via: 'history', id, session }
    }
  }

  // 訳したときの会話が無い場合でも、現在のエージェントが裏実行に対応していれば自動で候補を出す
  const curAgent = settings().agent
  const curProfile = PROFILES[curAgent]
  if (!curProfile.headless) {
    return { via: 'none', reason: `${curProfile.label} では、裏で候補を作れません` }
  }
  const cwd = workspace.root ?? path.dirname(input.file)
  const { id, reqFile, resultFile } = handoff!.writeRequest(
    'alternatives',
    { source: input.file, workspace: workspace.root ?? '', word: input.word },
    candidatesBody(input, prov?.source ?? null)
  )
  const ctx = launchContext(curAgent, cwd)
  void runHeadless(curProfile.headless(ctx, null, reqFile, resultFile), cwd, id, handoff!, (message) =>
    win?.webContents.send('agent:error', { id, message })
  )
  return { via: 'direct', id }
}

// ---- 窓とメニュー ----

function sendMenu(cmd: MenuCommand): void {
  win?.webContents.send('menu', cmd)
}

function buildMenu(): void {
  const s = settings()
  const agentItems: MenuItemConstructorOptions[] = Object.values(PROFILES).map((p) => ({
    label: p.label,
    type: 'radio',
    checked: s.agent === p.id,
    click: () => {
      // メニューからでも、送信待ちの依頼や会話の終了を設定画面で確認する。
      buildMenu()
      sendMenu({ settingsAgent: p.id })
    }
  }))
  const modes: [ResultMode, string][] = [
    ['auto-replace', '届いたらすぐ置き換える'],
    ['auto-replace-keep', '届いたらすぐ置き換える（原文を <!-- --> に残す）'],
    ['card', 'カードで確かめてから入れる']
  ]
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'ファイル',
      submenu: [
        { label: '新しいファイル', accelerator: 'CmdOrCtrl+N', click: () => sendMenu('new-file') },
        { label: 'フォルダを開く…', accelerator: 'CmdOrCtrl+O', click: () => sendMenu('open-folder') },
        { label: 'サンプル原稿を開く', click: () => sendMenu('open-sample') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: 'Word（.docx）を読み込む…', accelerator: 'CmdOrCtrl+Shift+I', click: () => sendMenu('import-docx') },
        { label: '書き出す…（Word・PDF・LaTeX）', accelerator: 'CmdOrCtrl+Shift+X', click: () => sendMenu('export') },
        ...(!isMac ? [{ type: 'separator' as const }, { role: 'quit' as const, label: '終了' }] : [])
      ]
    },
    { role: 'editMenu', label: '編集' },
    {
      label: 'エージェント',
      submenu: [
        { label: 'パネルを開く／閉じる', accelerator: 'CmdOrCtrl+J', click: () => sendMenu('toggle-agent') },
        { label: 'エージェント設定（モデル・推論の強さ）…', click: () => sendMenu({ settingsAgent: s.agent }) },
        { label: '新しい会話', accelerator: 'CmdOrCtrl+Shift+N', click: () => sendMenu('new-chat') },
        { label: 'この文書の過去の会話…', accelerator: 'CmdOrCtrl+Shift+H', click: () => sendMenu('history') },
        { label: '変更履歴（訳文を原文に戻す）', accelerator: 'CmdOrCtrl+Shift+Y', click: () => sendMenu('history-panel') },
        { type: 'separator' },
        { label: '選んだところを英訳', accelerator: 'CmdOrCtrl+Shift+E', click: () => sendMenu('translate') },
        { label: '材料化学英訳（materials-ja-en）', accelerator: 'CmdOrCtrl+Shift+M', click: () => sendMenu('materials-ja-en') },
        { label: '選んだところを推敲', accelerator: 'CmdOrCtrl+Shift+R', click: () => sendMenu('polish') },
        { label: '論理・構造監査（manuscript-argument-audit）', accelerator: 'CmdOrCtrl+Shift+A', click: () => sendMenu('audit') },
        { label: '選んだところについて質問', accelerator: 'CmdOrCtrl+Shift+K', click: () => sendMenu('ask') },
        { label: '本文と SI の整合チェック', accelerator: 'CmdOrCtrl+Shift+L', click: () => sendMenu('consistency') },
        { type: 'separator' },
        { label: '化学式にする（$\\ce{…}$）', accelerator: 'CmdOrCtrl+Shift+C', click: () => sendMenu('chem') },
        { type: 'separator' },
        { label: '使うエージェント', submenu: agentItems },
        {
          label: '結果の入れ方',
          submenu: modes.map(([m, label]) => ({
            label,
            type: 'radio',
            checked: s.resultMode === m,
            click: () => setSettings({ resultMode: m })
          }))
        },
        {
          label: s.magiFound ? 'MAGI の MCP（magi-library など）を渡す' : 'MAGI の MCP を渡す（MAGI の設定が見つかりません）',
          type: 'checkbox',
          checked: s.magi,
          enabled: s.magiFound,
          click: (item) => setSettings({ magi: item.checked })
        }
      ]
    },
    { role: 'viewMenu', label: '表示' },
    { role: 'windowMenu', label: 'ウィンドウ' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    show: false,
    title: 'Manuscriptor',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#1c1b1a',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.on('ready-to-show', () => win?.show())
  // 閉じる前（⌘Q を含む）に、未保存の変更を書き出してから閉じる
  win.on('close', (e) => {
    if (allowClose || !win || win.webContents.isDestroyed()) return
    e.preventDefault()
    if (closing) return
    closing = true
    const target = win
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      closing = false
      if (ok) {
        allowClose = true
        if (quitting) app.quit()
        else if (!target.isDestroyed()) target.close()
        return
      }
      if (target.isDestroyed()) return
      void dialog
        .showMessageBox(target, {
          type: 'warning',
          buttons: ['閉じるのをやめる', '保存せずに閉じる'],
          defaultId: 0,
          cancelId: 0,
          message: '未保存の変更を保存できませんでした',
          detail: 'このまま閉じると、保存できていない編集が失われます。'
        })
        .then((r) => {
          if (r.response === 1) {
            allowClose = true
            if (quitting) app.quit()
            else if (!target.isDestroyed()) target.close()
          } else {
            quitting = false
          }
        })
    }
    const timer = setTimeout(() => finish(false), 4000)
    ipcMain.once('app:close-ready', (_ev, ok: boolean) => finish(ok))
    target.webContents.send('app:before-close')
  })
  win.on('closed', () => {
    win = null
    allowClose = false
    closing = false
  })
  // 窓に戻ったら、フォルダの木を読み直す（見張れないドライブのため）
  win.on('focus', () => win?.webContents.send('workspace:changed'))
  // リンクはアプリの中で開かない
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (isDev) void win.loadURL(process.env.ELECTRON_RENDERER_URL!)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

function setCsp(): void {
  // 開発中は Vite の HMR のために inline と ws を許す
  const csp = isDev
    ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: file:; font-src 'self' data:; connect-src 'self' ws:"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: file:; font-src 'self' data:"
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } })
  })
}

// ---- IPC ----

function registerIpc(): void {
  ipcMain.handle('state:get', () => loadState())
  ipcMain.handle('settings:get', () => settings())
  ipcMain.handle('settings:set', (_e, patch: Partial<AppSettings>) => setSettings(patch))

  // ---- 投稿用ファイルの書き出し ----
  let lastExport: string | null = null
  const EXPORT_FORMATS: ExportFormat[] = ['docx', 'pdf', 'latex']
  ipcMain.handle('export:check', async (_e, file: string | null): Promise<ExportCheck> => {
    const st = loadState()
    const abs = file ? workspace.inside(file) : null
    const tools = await findTools()
    return {
      ...checkExport(abs, workspace.root, tools),
      csl: st.exportCsl && fs.existsSync(st.exportCsl) ? st.exportCsl : null,
      referenceDoc: st.exportReferenceDoc && fs.existsSync(st.exportReferenceDoc) ? st.exportReferenceDoc : null,
      format: st.exportFormat ?? 'docx'
    }
  })
  ipcMain.handle('export:pick', async (_e, kind: ExportPickKind): Promise<string | null> => {
    const isCsl = kind === 'csl'
    const opts = {
      title: isCsl ? '引用の書き方（CSL）を選ぶ' : 'Word の参照テンプレート（.docx）を選ぶ',
      properties: ['openFile' as const],
      filters: isCsl ? [{ name: 'CSL', extensions: ['csl'] }] : [{ name: 'Word', extensions: ['docx'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    saveState(isCsl ? { exportCsl: r.filePaths[0] } : { exportReferenceDoc: r.filePaths[0] })
    return r.filePaths[0]
  })
  ipcMain.handle('export:clear', (_e, kind: ExportPickKind) => {
    const st = loadState()
    if (kind === 'csl') delete st.exportCsl
    else delete st.exportReferenceDoc
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true })
    fs.writeFileSync(stateFile(), JSON.stringify(st, null, 2))
  })
  ipcMain.handle('export:run', async (_e, input: ExportInput): Promise<ExportResult> => {
    if (!EXPORT_FORMATS.includes(input.format)) return { ok: false, error: '書き出せない形式です。' }
    const file = workspace.inside(input.file)
    const tools = await findTools()
    // 出力先を聞く前に、書き出せるかを確かめる（無いなら入れ方を出す）
    const missing = missingMessage(input.format, !!tools.pandoc, !!tools.latex)
    if (missing) return { ok: false, error: missing }
    saveState({
      exportFormat: input.format,
      ...(input.csl ? { exportCsl: input.csl } : {}),
      ...(input.referenceDoc ? { exportReferenceDoc: input.referenceDoc } : {})
    })
    const ext = EXPORT_EXT[input.format]
    const defaultPath = path.join(path.dirname(file), path.basename(file, path.extname(file)) + '.' + ext)
    const saveOpts = {
      title: '書き出す',
      defaultPath,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
    }
    const picked = win ? await dialog.showSaveDialog(win, saveOpts) : await dialog.showSaveDialog(saveOpts)
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }
    const output = picked.filePath.toLowerCase().endsWith('.' + ext) ? picked.filePath : picked.filePath + '.' + ext
    const workspaceFiles = await readWorkspaceMarkdowns()
    const r = await runExport(
      { file, root: workspace.root, format: input.format, output, csl: input.csl, referenceDoc: input.referenceDoc, workspaceFiles },
      tools
    )
    if (r.ok) lastExport = output
    return r
  })
  ipcMain.on('export:reveal', (_e, output: string) => {
    if (output && output === lastExport) shell.showItemInFolder(output)
  })

  // ---- Word (.docx) → Markdown 取り込み ----
  ipcMain.handle('docx:importDialog', async (): Promise<DocxImportResult> => {
    if (!workspace.root) return { ok: false, error: '先に原稿フォルダを開いてください。' }
    const opts = {
      title: 'Markdown に変換する Word ファイル（.docx）を選ぶ',
      properties: ['openFile' as const],
      filters: [{ name: 'Word', extensions: ['docx'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }
    const res = await importDocxToMarkdown(r.filePaths[0], workspace.root)
    if (res.ok) win?.webContents.send('workspace:changed')
    return res
  })
  ipcMain.handle('docx:importFile', async (_e, docxPath: string): Promise<DocxImportResult> => {
    if (!workspace.root) return { ok: false, error: '先に原稿フォルダを開いてください。' }
    const res = await importDocxToMarkdown(docxPath, workspace.root)
    if (res.ok) win?.webContents.send('workspace:changed')
    return res
  })

  // ---- 図表の自動採番（本文＋SI） ----
  async function readWorkspaceMarkdowns(): Promise<XrefFileInput[]> {
    if (!workspace.root) return []
    const info = await workspace.refresh()
    const out: XrefFileInput[] = []
    for (const f of info.files) {
      if (!/\.md$/i.test(f.rel)) continue
      try {
        out.push({ rel: f.rel.replace(/\\/g, '/'), text: await fs.promises.readFile(workspace.inside(f.path), 'utf8') })
      } catch {
        // 読めないファイルは飛ばす
      }
    }
    return out
  }
  ipcMain.handle('xref:files', () => readWorkspaceMarkdowns())

  ipcMain.handle('workspace:openDialog', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: '原稿フォルダを開く',
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return null
    const info = await workspace.open(r.filePaths[0])
    provenance?.setWorkspace(info.root)
    saveState({ lastRoot: info.root, lastFile: undefined })
    return info
  })

  ipcMain.handle('workspace:open', async (_e, root: string) => {
    const info = await workspace.open(root)
    provenance?.setWorkspace(info.root)
    saveState({ lastRoot: info.root })
    return info
  })

  ipcMain.handle('workspace:openSample', async () => {
    // 同梱のサンプルは書き換えず、書類フォルダに写してから開く
    const dest = path.join(app.getPath('documents'), 'Manuscriptor', 'sample-paper')
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.cpSync(resource('samples', 'paper-ja'), dest, {
        recursive: true,
        filter: (src) => !path.basename(src).startsWith('._')
      })
    }
    const info = await workspace.open(dest)
    provenance?.setWorkspace(info.root)
    saveState({ lastRoot: info.root, lastFile: path.join(dest, 'paper.md') })
    return info
  })

  ipcMain.handle('workspace:refresh', () => (workspace.root ? workspace.refresh() : null))
  ipcMain.handle('workspace:search', (_e, q: string) => workspace.search(q))
  ipcMain.handle('workspace:create', (_e, dir: string, name: string, kind: 'file' | 'dir') => workspace.create(dir, name, kind))
  ipcMain.handle('workspace:rename', async (_e, file: string, name: string) => {
    const from = workspace.inside(file)
    const to = await workspace.rename(from, name)
    provenance!.move(from, to)
    return to
  })
  ipcMain.handle('workspace:trash', (_e, file: string) => workspace.trash(file))
  ipcMain.on('workspace:reveal', (_e, file: string) => shell.showItemInFolder(workspace.inside(file)))
  ipcMain.on('workspace:openExternal', (_e, file: string) => void shell.openPath(workspace.inside(file)))

  ipcMain.handle('file:read', (_e, file: string) => workspace.read(file))
  ipcMain.handle('history:list', (_, file) => history.list(workspace.root!, workspace.inside(file)))
  ipcMain.handle('history:read', (_, file, id) => history.read(workspace.root!, workspace.inside(file), id))
  ipcMain.handle('file:chemistry', (_, file, action, input) => chemistry(workspace.inside(file), action, input))
  ipcMain.handle('file:write', (_e, file: string, text: string, base: string | null) => workspace.write(file, text, base))
  ipcMain.on('file:writeSync', (e, file: string, text: string, base: string | null) => {
    try {
      e.returnValue = workspace.writeSync(file, text, base).ok
    } catch {
      e.returnValue = false
    }
  })
  ipcMain.on('file:watch', (_e, file: string) => {
    workspace.watch(file)
    saveState({ lastFile: file })
  })

  ipcMain.handle('agents:list', () => listAgents(settings().customCommand))

  ipcMain.handle('agent:start', (_e, cols: number, rows: number) => {
    termSize = { cols, rows }
    return started(ensureAgent())
  })
  ipcMain.on('agent:write', (_e, data: string) => agent?.write(data))
  ipcMain.handle('agent:message', (_e, text: string) => {
    const a = ensureAgent()
    started(a)
    a.send(text, true)
  })
  ipcMain.on('agent:flush', () => agent?.forceReady())
  ipcMain.handle('agent:resend', () => {
    if (!agent) return false
    if (agent.resend()) return true
    const items = agent.takeResendItems()
    if (items.length === 0) return false
    const next = newSession(settings().agent, agent.cwd)
    started(next)
    for (const item of items) next.send(item.text, item.enter)
    return true
  })
  ipcMain.on('agent:resize', (_e, cols: number, rows: number) => {
    termSize = { cols, rows }
    agent?.resize(cols, rows)
  })
  const fresh = (cols: number, rows: number): AgentSessionState => {
    termSize = { cols, rows }
    return started(newSession(settings().agent, workspace.root ?? app.getPath('home')))
  }
  ipcMain.handle('agent:restart', (_e, cols: number, rows: number) => fresh(cols, rows))
  ipcMain.handle('agent:newChat', (_e, cols: number, rows: number) => fresh(cols, rows))
  ipcMain.handle('agent:resume', (_e, s: SessionInfo, fork: boolean, cols: number, rows: number) => {
    termSize = { cols, rows }
    // その会話のエージェントに切り替え、その会話のフォルダで開く
    if (settings().agent !== s.agent) saveState({ agent: s.agent })
    buildMenu()
    win?.webContents.send('settings:changed', settings())
    const cwd = fs.existsSync(s.cwd) ? s.cwd : (workspace.root ?? app.getPath('home'))
    return started(newSession(s.agent, cwd, { id: s.id, fork }))
  })
  ipcMain.handle('agent:request', (_e, input: AgentRequestInput) => {
    workspace.inside(input.file) // 原稿フォルダの外のファイルは頼まない
    return requestInPanel(
      input.task,
      { source: input.file, lines: `${input.lineFrom}-${input.lineTo}` },
      input.text,
      ensureAgent()
    )
  })
  ipcMain.handle('agent:sessions', (_e, file: string) => {
    workspace.inside(file)
    const agents = Object.values(PROFILES).filter((p) => p.history).map((p) => p.id)
    return findSessions(file, agents)
  })
  ipcMain.handle('agent:candidates', (_e, input: CandidatesInput) => {
    workspace.inside(input.file)
    return startCandidates(input)
  })
  ipcMain.handle('agent:candidatesInNewChat', (_e, input: CandidatesInput) => {
    workspace.inside(input.file)
    const prov = input.provenanceId ? provenance!.get(input.file, input.provenanceId) : null
    const a = newSession(settings().agent, workspace.root ?? app.getPath('home'))
    return requestInPanel('alternatives', { source: input.file, word: input.word }, candidatesBody(input, prov?.source ?? null), a)
  })

  ipcMain.handle('provenance:list', (_e, file: string) => provenance!.list(file))
  ipcMain.handle('provenance:add', async (_e, entry: { id: string; file: string; source: string; text: string; task?: Provenance['task'] }) => {
    const r = requests.get(entry.id)
    const agentId = r?.agent ?? settings().agent
    let sessionId = r?.sessionId ?? null
    let cwd = r?.cwd ?? null
    provenance!.put({ ...entry, agent: agentId, sessionId, cwd, createdAt: Date.now() })
    if (!sessionId && PROFILES[agentId].history) {
      // 会話の id が分からないエージェント（Codex など）: 依頼の id が出てくる会話を後から探す
      const found = await findSessionByText(agentId, entry.id)
      if (found) {
        sessionId = found.id
        cwd = found.cwd
        const cur = provenance!.get(entry.file, entry.id)
        if (cur) provenance!.put({ ...cur, sessionId, cwd })
      }
    }
  })
  ipcMain.handle('provenance:sync', (_e, file: string, texts: { id: string; text: string }[]) => provenance!.sync(file, texts))

  ipcMain.handle('consistency:check', async (): Promise<ConsistencyResult> => {
    if (!workspace.root) return { issues: [], fileCount: 0, errors: [] }
    const info = await workspace.refresh()
    const inputs: ConsistencyInput[] = []
    const errors: string[] = []
    for (const f of info.files) {
      if (!/\.md$/i.test(f.rel)) continue
      try {
        inputs.push({ rel: f.rel.replace(/\\/g, '/'), text: await fs.promises.readFile(workspace.inside(f.path), 'utf8') })
      } catch (e) {
        errors.push(`${f.rel}: ${(e as Error).message}`)
      }
    }
    return { issues: checkConsistency(inputs), fileCount: inputs.length, errors }
  })
  ipcMain.handle('cite:list', () => (workspace.root ? listCitations(workspace.root) : { files: 0, entries: [] }))
  ipcMain.handle('cite:import', (_e, input: CiteImportInput) =>
    workspace.root ? importCitation(workspace.root, input) : { ok: false, error: '原稿フォルダが開かれていません' }
  )
  ipcMain.handle('cite:format', async (_e, key: string) => {
    if (!workspace.root) throw new Error('原稿フォルダが開かれていません')
    const found = await findRawBibEntry(workspace.root, key)
    if (!found) throw new Error(`文献 @${key} が .bib ファイルに見つかりません`)
    const fields: Record<string, string> = {
      key,
      bib_file: found.bibFile,
      ...(found.entry.sourceFile ? { source_file: found.entry.sourceFile } : {}),
      ...(found.entry.url || found.entry.doi ? { source_url: found.entry.url || `https://doi.org/${found.entry.doi}` } : {})
    }
    const id = requestInPanel('format-bib', fields, found.raw, ensureAgent())
    const rec = requests.get(id)
    if (rec) rec.citeFormat = { oldKey: key, bibFile: found.bibFile, relBib: found.relBib }
    return id
  })
  ipcMain.on('cite:openExternal', (_e, doiOrUrl: string) => {
    const s = doiOrUrl.trim()
    if (!s) return
    const url = /^https?:\/\//i.test(s) ? s : `https://doi.org/${s.replace(/^doi:\s*/i, '')}`
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })
  ipcMain.on('cite:openSourceFile', (_e, filePath: string) => {
    if (filePath && fs.existsSync(filePath)) void shell.openPath(filePath)
  })
  ipcMain.handle('glossary:add', (_e, ja: string, en: string, note?: string) => workspace.addGlossary(ja, en, note))

  ipcMain.handle('ui:contextMenu', (e, items: ContextMenuItem[]) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    return new Promise<string | null>((resolve) => {
      let chosen: string | null = null
      const menu = Menu.buildFromTemplate(
        items.map((it) =>
          it.type === 'separator'
            ? { type: 'separator' }
            : it.role
              ? { role: it.role, label: it.label }
              : { label: it.label, enabled: it.enabled ?? true, accelerator: it.accelerator, click: () => (chosen = it.id ?? null) }
        )
      )
      menu.popup({ window: w ?? undefined, callback: () => resolve(chosen) })
    })
  })
}

// ---- 起動 ----

void app.whenReady().then(() => {
  handoff = new Handoff((r) => {
    // 結果が届いたときの会話を、その依頼の会話とする（依頼したときは、まだ起動中で分からないことがある）
    const req = requests.get(r.id)
    if (req?.session.sessionId) req.sessionId = req.session.sessionId
    if (req?.citeFormat) {
      const { oldKey, bibFile, relBib } = req.citeFormat
      const parsed = extractBibtexBlock(r.text)
      if (!parsed) {
        win?.webContents.send('agent:error', { id: r.id, message: '整形結果から BibTeX エントリを読み取れませんでした' })
        return
      }
      void replaceBibEntry(bibFile, oldKey, parsed.block)
        .then(() => {
          win?.webContents.send('cite:formatted', {
            oldKey,
            newKey: parsed.entry.key,
            entry: { ...parsed.entry, file: relBib },
            bibFile: relBib
          })
          win?.webContents.send('workspace:changed')
        })
        .catch((e: Error) => {
          win?.webContents.send('agent:error', { id: r.id, message: `BibTeX を保存できませんでした: ${e.message}` })
        })
      return
    }
    // 英訳・推敲は、本文に入れる前に、数値・化学式・番号などが変わっていないかを照らし合わせる
    const src = req?.task && CHECKED_TASKS.has(req.task) ? req.source : null
    if (src === null || src === undefined) {
      win?.webContents.send('agent:result', r)
      return
    }
    void checkFidelity(resource('plugin'), src, r.text)
      .catch(() => undefined)
      .then((check) => win?.webContents.send('agent:result', { ...r, check }))
  })
  provenance = new ProvenanceStore(path.join(app.getPath('userData'), 'provenance.json'))
  setCsp()
  buildMenu()
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  stopAgent()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  quitting = true
})

app.on('will-quit', (event) => {
  stopAgent()
  // 切り替え直後の古い端末も含め、ネイティブ側からの終了通知を受け取ってから Electron を終了する。
  if (closingTerminals.size || history.pending) {
    event.preventDefault()
    void Promise.all([...closingTerminals, history.queue]).then(() => app.quit())
    return
  }
  handoff?.dispose()
  workspace.unwatch()
})
