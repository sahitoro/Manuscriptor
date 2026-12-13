import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react'
import type { AgentId, AgentInfo, AgentSessionState, AgentStatus, AppSettings, SessionInfo } from '../../../shared/types'

const api = window.manuscriptor

export interface AgentPanelHandle {
  focus(): void
  newChat(): void
  showHistory(): void
}

export interface ChatItem {
  id: string
  role: 'user' | 'agent'
  label: string
  text: string
  pending?: boolean
  createdAt: number
}

interface Props {
  open: boolean
  /** 原稿フォルダ。変わったら、そのフォルダでエージェントを起こし直す */
  root: string | null
  /** 開いているファイル（過去の会話を探すとき） */
  file: string | null
  state: AgentSessionState
  settings: AppSettings | null
  agents: AgentInfo[]
  width: number
  chatLog: ChatItem[]
  onSendMessage: (text: string) => void
  onQuickTask: (task: 'translate' | 'materials-ja-en' | 'polish' | 'audit') => void
  onClose: () => void
  onResize: (width: number) => void
  onError: (message: string) => void
}

const STATUS_LABEL: Record<AgentStatus, string> = {
  stopped: '停止中',
  starting: '起動中…',
  setup: '設定待ち',
  ready: '待機中',
  shell: 'シェル',
  exited: '終了'
}

const AGENT_SHORT: Record<AgentId, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', custom: 'カスタム' }

/**
 * 端末の色。エディタの暗い色に合わせる。
 * エージェントの画面（Claude Code など）は暗い背景を前提に色を付けるので、明るいテーマでも端末は暗いままにする。
 */
const TERM_THEME: ITheme = {
  background: '#1c1b1a',
  foreground: '#e8e4dc',
  cursor: '#6fc2a6',
  cursorAccent: '#1c1b1a',
  selectionBackground: '#3b5a50',
  black: '#2c2a27',
  red: '#e07a6f',
  green: '#6fc2a6',
  yellow: '#e0c27a',
  blue: '#7aa7e0',
  magenta: '#c49ad8',
  cyan: '#74c4c9',
  white: '#d8d2c8',
  brightBlack: '#6c665e',
  brightRed: '#f0948a',
  brightGreen: '#8fd8bd',
  brightYellow: '#f0d898',
  brightBlue: '#9cc0ee',
  brightMagenta: '#d8b4e8',
  brightCyan: '#98dade',
  brightWhite: '#f4f0e8'
}

function ago(ms: number): string {
  const s = (Date.now() - ms) / 1000
  if (s < 60) return 'たった今'
  if (s < 3600) return `${Math.floor(s / 60)} 分前`
  if (s < 86400) return `${Math.floor(s / 3600)} 時間前`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} 日前`
  return new Date(ms).toLocaleDateString('ja-JP')
}

function base(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

export const AgentPanel = forwardRef<AgentPanelHandle, Props>(function AgentPanel(
  { open, root, file, state, settings, agents, width, chatLog, onSendMessage, onQuickTask, onClose, onResize, onError },
  ref
) {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)
  /** 端末を作る前に届いた出力 */
  const pending = useRef<string[]>([])
  const startedRoot = useRef<string | null>(null)
  const [history, setHistory] = useState<SessionInfo[] | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [viewMode, setViewMode] = useState<'chat' | 'cli'>('chat')
  const [draft, setDraft] = useState('')

  const size = (): [number, number] => [termRef.current?.cols ?? 80, termRef.current?.rows ?? 24]

  // 出力は、パネルを閉じている間も受け取っておく
  useEffect(() => {
    return api.agent.onData((d) => {
      if (termRef.current) termRef.current.write(d)
      else pending.current.push(d)
    })
  }, [])

  // 初めて開いたときに端末を作り、エージェントを起こす
  useEffect(() => {
    if (!open || termRef.current || !hostRef.current) return
    const term = new Terminal({
      fontFamily: '"SF Mono", Menlo, "Hiragino Sans", monospace',
      fontSize: 13,
      lineHeight: 1.15,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
      theme: TERM_THEME
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon((_e, url) => window.open(url)))
    term.open(hostRef.current)
    fit.fit()
    term.onData((d) => api.agent.write(d))
    termRef.current = term
    fitRef.current = fit
    for (const d of pending.current.splice(0)) term.write(d)
    startedRoot.current = root
    // 依頼が先に来て 80×24 で起きていることがあるので、起こした後に大きさを合わせる
    void api.agent.start(term.cols, term.rows).then(() => api.agent.resize(term.cols, term.rows))
    term.focus()
  }, [open, root])

  // 原稿フォルダが変わったら起こし直す
  useEffect(() => {
    const term = termRef.current
    if (!term || startedRoot.current === root) return
    startedRoot.current = root
    void api.agent.restart(term.cols, term.rows)
  }, [root])

  // 大きさに合わせる（CLI 表示に切り替えたときも再計算）
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const syncFit = (): void => {
      const term = termRef.current
      if (!term || !open || viewMode !== 'cli' || host.clientWidth === 0) return
      fitRef.current?.fit()
      api.agent.resize(term.cols, term.rows)
    }
    syncFit()
    const ro = new ResizeObserver(syncFit)
    ro.observe(host)
    return () => ro.disconnect()
  }, [open, viewMode])

  useEffect(() => {
    if (viewMode === 'chat') chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [chatLog.length, viewMode])

  const loadHistory = (): void => {
    setHistoryOpen(true)
    setHistory(null)
    if (!file) {
      setHistory([])
      return
    }
    api.agent.sessions(file).then(setHistory, (e: Error) => {
      setHistory([])
      onError(`過去の会話を探せませんでした: ${e.message}`)
    })
  }

  const newChat = (): void => {
    setHistoryOpen(false)
    void api.agent.newChat(...size())
    termRef.current?.focus()
  }

  const resume = (s: SessionInfo, fork: boolean): void => {
    setHistoryOpen(false)
    void api.agent.resume(s, fork, ...size()).catch((e: Error) => onError(`会話を開けませんでした: ${e.message}`))
    termRef.current?.focus()
  }

  useImperativeHandle(ref, () => ({
    focus: () => termRef.current?.focus(),
    newChat,
    showHistory: loadHistory
  }))

  const restart = (): void => {
    void api.agent.restart(...size())
    termRef.current?.focus()
  }

  const chooseAgent = (id: AgentId): void => {
    if (id === 'custom' && !settings?.customCommand) {
      const cmd = window.prompt('右のパネルで動かすコマンド（例: qwen、aider --model …）', '')
      if (!cmd?.trim()) return
      void api.settings.set({ agent: id, customCommand: cmd.trim() })
      return
    }
    void api.settings.set({ agent: id })
  }

  /** 左の縁をつかんで幅を変える */
  const startDrag = (e: ReactPointerEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = width
    const move = (ev: PointerEvent): void => onResize(Math.min(Math.max(startW + startX - ev.clientX, 320), 1100))
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const current = settings?.agent ?? state.agent
  const info = agents.find((a) => a.id === current)
  const statusText =
    state.status === 'setup' && (state.queued ?? 0) > 0
      ? `送信待ち (${state.queued})`
      : STATUS_LABEL[state.status]

  const submitDraft = (): void => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    onSendMessage(text)
  }

  return (
    <aside className={viewMode === 'chat' ? 'agent agent-chat-mode' : 'agent'} style={{ width, display: open ? 'flex' : 'none' }}>
      <div className="agent-grip" onPointerDown={startDrag} />
      <header className="agent-head">
        <select
          className="agent-select"
          value={current}
          onChange={(e) => chooseAgent(e.target.value as AgentId)}
          title={info ? `${info.command}${info.available ? '' : '（見つかりません）'}` : ''}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id} disabled={!a.available && a.id !== 'custom'}>
              {a.label}
              {!a.available && a.id !== 'custom' ? '（入っていません）' : ''}
            </option>
          ))}
        </select>
        <span className={`chip chip-${state.status}`} title={state.sessionId ? `会話 ${state.sessionId}` : ''}>
          {statusText}
        </span>
        <span className="spacer" />
        <div className="mode-switch" role="tablist" aria-label="表示切替">
          <button
            className={viewMode === 'chat' ? 'on' : ''}
            onClick={() => setViewMode('chat')}
            title="アプリと一体化したチャット表示"
          >
            チャット
          </button>
          <button
            className={viewMode === 'cli' ? 'on' : ''}
            onClick={() => {
              setViewMode('cli')
              setTimeout(() => termRef.current?.focus(), 30)
            }}
            title="エージェントの CLI 端末を表示"
          >
            CLI
          </button>
        </div>
        <button className="ghost" onClick={newChat} title="新しい会話（⌘⇧N）">
          新しい会話
        </button>
        <button
          className={historyOpen ? 'ghost on' : 'ghost'}
          onClick={() => (historyOpen ? setHistoryOpen(false) : loadHistory())}
          title="この文書を扱った過去の会話（⌘⇧H）"
        >
          履歴
        </button>
        <button className="ghost icon" onClick={restart} title="今のエージェントを起こし直す">
          ↻
        </button>
        <button className="ghost icon" onClick={onClose} title="閉じる（⌘J）">
          ×
        </button>
      </header>

      {historyOpen && (
        <div className="history">
          <div className="history-head">
            <span>{file ? `「${base(file)}」を扱った会話` : 'ファイルを開くと、そのファイルを扱った会話を探します'}</span>
            <span className="spacer" />
            <button className="ghost icon" onClick={() => setHistoryOpen(false)}>
              ×
            </button>
          </div>
          {history === null && <div className="history-empty">会話の記録を探しています…</div>}
          {history?.length === 0 && file && (
            <div className="history-empty">見つかりません（Claude Code と Codex の記録を探しています）</div>
          )}
          <ul>
            {history?.map((s) => (
              <li key={`${s.agent}:${s.id}`} className={s.id === state.sessionId ? 'here' : ''}>
                <div className="history-main">
                  <span className="history-title">{s.title || '（見出しなし）'}</span>
                  <span className="history-meta">
                    <span className={`tag tag-${s.agent}`}>{AGENT_SHORT[s.agent]}</span>
                    {ago(s.updated)} · {base(s.cwd)}
                  </span>
                </div>
                <div className="history-actions">
                  <button onClick={() => resume(s, false)} title="この会話の続きから">
                    続ける
                  </button>
                  <button onClick={() => resume(s, true)} title="元の会話は残して、分岐した新しい会話で開く">
                    分岐
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {state.status === 'setup' && (
        <div className="agent-note">
          <span>
            {info?.hooks
              ? `${info.label} の初回の設定・ログイン・フォルダの信頼を済ませると、待っている依頼を送ります。`
              : `${info?.label ?? 'エージェント'} が入力を待つ画面になったら「送る」を押してください（起動の合図を受け取れないため）。`}
          </span>
          {viewMode === 'chat' && (
            <button onClick={() => setViewMode('cli')}>CLI を開く</button>
          )}
          <button onClick={() => api.agent.flush()}>{info?.hooks ? '今すぐ送る' : '送る'}</button>
        </div>
      )}

      {viewMode === 'chat' && (
        <div className="agent-chat">
          <div className="chat-feed">
            {chatLog.length === 0 ? (
              <div className="chat-empty">
                <p>本文の範囲を選んで「英訳」「推敲」を実行すると、やり取りがここに表示されます。</p>
                <p className="muted">CLI の詳細出力や初回セットアップは右上の「CLI」から切り替えられます。</p>
                <div className="chat-quick">
                  <button onClick={() => onQuickTask('materials-ja-en')}>材料英訳</button>
                  <button onClick={() => onQuickTask('audit')}>論理監査</button>
                  <button onClick={() => onQuickTask('translate')}>英訳</button>
                  <button onClick={() => onQuickTask('polish')}>推敲</button>
                </div>
              </div>
            ) : (
              chatLog.map((m) => (
                <div key={m.id} className={`chat-msg chat-${m.role}${m.pending ? ' pending' : ''}`}>
                  <div className="chat-meta">{m.label}</div>
                  <div className="chat-body">{m.text}</div>
                </div>
              ))
            )}
            <div ref={chatEndRef} />
          </div>
          <div className="chat-input">
            <textarea
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  submitDraft()
                }
              }}
              placeholder="エージェントにメッセージを送る（⌘Enter で送信）"
            />
            <div className="chat-input-bar">
              <button className="ghost" onClick={() => onQuickTask('materials-ja-en')} title="materials-ja-en（⌘⇧M）">
                材料英訳
              </button>
              <button className="ghost" onClick={() => onQuickTask('audit')} title="manuscript-argument-audit（⌘⇧A）">
                論理監査
              </button>
              <button className="ghost" onClick={() => onQuickTask('translate')} title="選択範囲を英訳（⌘⇧E）">
                英訳
              </button>
              <button className="ghost" onClick={() => onQuickTask('polish')} title="選択範囲を推敲（⌘⇧R）">
                推敲
              </button>
              <span className="spacer" />
              <button className="primary" onClick={submitDraft} disabled={!draft.trim()}>
                送信
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="agent-term" ref={hostRef} style={{ display: viewMode === 'cli' ? 'block' : 'none' }} />
    </aside>
  )
})
