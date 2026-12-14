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
import { mod, modShift } from '../platform'
import { effectiveEffortLabel, modelLabel } from './AgentSettings'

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
  onSendMessage: (text: string) => Promise<void>
  onSettings: (id: AgentId) => void
  onQuickTask: (task: 'translate' | 'materials-ja-en' | 'polish' | 'audit') => void
  onClose: () => void
  onResize: (width: number) => void
  onError: (message: string) => void
}

const STATUS_LABEL: Record<AgentStatus, string> = {
  stopped: '停止中',
  starting: '起動中…',
  setup: '入力確認',
  ready: '準備完了',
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
  { open, root, file, state, settings, agents, width, chatLog, onSendMessage, onSettings, onQuickTask, onClose, onResize, onError },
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

  const openCli = (): void => {
    setViewMode('cli')
    setTimeout(() => termRef.current?.focus(), 30)
  }

  const newChat = (): void => {
    setHistoryOpen(false)
    void api.agent.newChat(...size()).catch((e: Error) => onError(e.message))
    if (viewMode === 'cli') termRef.current?.focus()
  }

  const resume = (s: SessionInfo, fork: boolean): void => {
    setHistoryOpen(false)
    void api.agent.resume(s, fork, ...size()).catch((e: Error) => onError(`会話を開けませんでした: ${e.message}`))
    openCli()
  }

  useImperativeHandle(ref, () => ({
    focus: openCli,
    newChat,
    showHistory: loadHistory
  }))

  const restart = (): void => {
    void api.agent.restart(...size())
    openCli()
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
  const isLive = ['starting', 'setup', 'ready'].includes(state.status)
  const savedModel = settings?.models[current] ?? ''
  const activeModel = isLive ? state.model ?? '' : savedModel
  const savedEffort = settings?.efforts[current] ?? 'default'
  const activeEffort = isLive ? state.effort ?? 'default' : savedEffort
  const activeModelText = modelLabel(info, activeModel)
  const activeEffortText = effectiveEffortLabel(info, activeModel, activeEffort)
  const savedModelText = modelLabel(info, savedModel)
  const savedEffortText = effectiveEffortLabel(info, savedModel, savedEffort)
  const summaryText = activeModelText ? `${activeModelText} · ${activeEffortText}` : `推論 ${activeEffortText}`
  const summaryTitle = [
    `モデル: ${activeModelText || 'CLI 既定'}${activeModel ? '' : '（CLI 既定）'}`,
    `推論: ${activeEffortText}${activeEffort === 'default' ? '（CLI 既定）' : ''}`,
    'クリックで変更'
  ].join(' / ')
  const launchedModel = state.configuredModel ?? state.model ?? ''
  const launchedEffort = state.configuredEffort ?? state.effort ?? 'default'
  const pendingNext = isLive && (launchedModel !== savedModel || launchedEffort !== savedEffort)
  const sendButtonLabel = state.queued ? `確認して送る（${state.queued}件）` : '入力準備完了'
  const statusText =
    state.status === 'setup' && (state.queued ?? 0) > 0
      ? `送信待ち (${state.queued})`
      : STATUS_LABEL[state.status]

  const [sending, setSending] = useState(false)
  const submitDraft = async (): Promise<void> => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    try {
      await onSendMessage(text)
      setDraft('')
      openCli()
    } catch (e) {
      onError(String(e))
    } finally {
      setSending(false)
    }
  }

  return (
    <aside className={viewMode === 'chat' ? 'agent agent-chat-mode' : 'agent'} style={{ width, display: open ? 'flex' : 'none' }}>
      <div className="agent-grip" onPointerDown={startDrag} />
      <header className="agent-head">
        <select
          className="agent-select"
          value={current}
          aria-label="エージェントを切り替える"
          onChange={(e) => onSettings(e.target.value as AgentId)}
          title={info ? `${info.command}${info.available ? '' : '（見つかりません）'}` : ''}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id} disabled={!a.available && a.id !== 'custom'}>
              {a.label}
              {!a.available && a.id !== 'custom' ? '（入っていません）' : ''}
            </option>
          ))}
        </select>
        {current !== 'custom' && (
          <button className="effort-button" title={summaryTitle} onClick={() => onSettings(current)}>
            {summaryText}
          </button>
        )}
        <span className="spacer" />
        <button className="ghost" onClick={() => onSettings(current)}>設定</button>
        <button className="ghost icon" onClick={onClose} title={`閉じる（${mod('J')}）`}>×</button>
      </header>
      <div className="agent-head">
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
            onClick={openCli}
            title="エージェントの CLI 端末を表示"
          >
            CLI
          </button>
        </div>
        <span className={`chip chip-${state.status}`} title={state.sessionId ? `会話 ${state.sessionId}` : ''}>
          {statusText}
        </span>
        <span className="spacer" />
        <button className="ghost" onClick={newChat} title={`新しい会話（${modShift('N')}）`}>
          新しい会話
        </button>
        <button
          className={historyOpen ? 'ghost on' : 'ghost'}
          onClick={() => (historyOpen ? setHistoryOpen(false) : loadHistory())}
          title={`この文書を扱った過去の会話（${modShift('H')}）`}
        >
          履歴
        </button>
        <button className="ghost icon" onClick={restart} title="今のエージェントを起こし直す">
          ↻
        </button>
        {state.canResend && state.status !== 'starting' && state.status !== 'setup' && (
          <button
            className="ghost"
            onClick={() => void api.agent.resend()}
            title={state.queued ? `未送信の依頼（${state.queued}件）を再送` : '直近の依頼を再送'}
          >
            再送
          </button>
        )}
      </div>
      {pendingNext && (
        <div className="agent-note effort-pending">
          <span>
            次の会話から「{savedModelText ? `${savedModelText} · ${savedEffortText}` : `推論 ${savedEffortText}`}」に変更します。
          </span>
          <button onClick={() => onSettings(current)}>変更</button>
        </div>
      )}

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

      {info && !info.available && current !== 'custom' ? (
        <div className="agent-note">
          <span>{info.label} が見つかりません。使用するエージェントを選んでください。</span>
          <button onClick={() => onSettings(current)}>設定を開く</button>
        </div>
      ) : state.status === 'setup' ? (
        <div className="agent-note">
          {viewMode === 'chat' ? (
            <>
              <span>
                {state.setupReason
                  ? `${state.setupReason} CLI を開いて確認してください。`
                  : info?.autoDetect
                    ? '通常は自動で準備が完了します。確認画面が出ている場合は CLI を開いて操作してください。'
                    : 'CLI を開き、入力欄が表示されたことを確認してください。'}
              </span>
              <button onClick={openCli}>CLI を開く</button>
            </>
          ) : (
            <>
              <span>
                {state.setupReason
                  ? `${state.setupReason} 画面を確認し、入力欄が表示されたら「${sendButtonLabel}」を押してください。`
                  : info?.autoDetect
                    ? `通常は自動で準備が完了します。手動で進める場合は、入力欄が表示されたら「${sendButtonLabel}」を押してください。`
                    : `エージェントの入力欄が表示されたら「${sendButtonLabel}」を押してください。`}
              </span>
              <button onClick={() => api.agent.flush()}>{sendButtonLabel}</button>
            </>
          )}
        </div>
      ) : (state.sendError || ((state.status === 'exited' || state.status === 'shell') && (state.queued ?? 0) > 0)) && (
        <div className="agent-note">
          <span>
            {state.queued
              ? `未送信の依頼が ${state.queued} 件残っています。「再送」で送信できます。`
              : '直前の送信が完了しませんでした。「再送」でやり直せます。'}
          </span>
          <button onClick={() => void api.agent.resend()}>再送</button>
        </div>
      )}

      {viewMode === 'chat' && (
        <div className="agent-chat">
          <div className="chat-feed">
            {chatLog.length === 0 ? (
              <div className="chat-empty">
                <p>本文の範囲を選んで「英訳」「推敲」を実行すると、やり取りがここに表示されます。</p>
                <p className="muted">推論の強さは上の「設定」から変更できます。自由入力への回答は CLI に表示されます。</p>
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
              disabled={sending}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  submitDraft()
                }
              }}
              placeholder={`エージェントにメッセージを送る（${mod('Enter')} で送信）`}
            />
            <div className="chat-input-bar">
              <button className="ghost" onClick={() => onQuickTask('materials-ja-en')} title={`materials-ja-en（${modShift('M')}）`}>
                材料英訳
              </button>
              <button className="ghost" onClick={() => onQuickTask('audit')} title={`manuscript-argument-audit（${modShift('A')}）`}>
                論理監査
              </button>
              <button className="ghost" onClick={() => onQuickTask('translate')} title={`選択範囲を英訳（${modShift('E')}）`}>
                英訳
              </button>
              <button className="ghost" onClick={() => onQuickTask('polish')} title={`選択範囲を推敲（${modShift('R')}）`}>
                推敲
              </button>
              <span className="spacer" />
              <button className="primary" onClick={submitDraft} disabled={sending || !draft.trim()}>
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
