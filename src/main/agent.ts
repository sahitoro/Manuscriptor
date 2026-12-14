// 右のパネルのエージェント CLI。PTY でログインシェルを起こし、その中でエージェント（Claude Code・Codex など）を動かす。
//
// エディタとエージェントのやり取りは、ファイルで行う（端末の出力は読まない）:
//   1. エディタが「依頼ファイル」 <handoff>/requests/<id>.md を書く（frontmatter に結果の置き場所）
//   2. 端末に依頼を打ち込む（Claude は /manuscriptor:<task> <依頼ファイル>、ほかは「SKILL.md を読んで…」）
//   3. スキルが結果を <handoff>/results/<id>.md に書く。それを見張って renderer に渡す
// 原稿のファイルはエージェントに直接書き換えさせない。置き換えはエディタがする（取り消せるように）。

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as pty from 'node-pty'
import type { Effort } from '../shared/effort'
import type { AgentId, AgentResult, AgentSessionState, AgentStatus, AgentTask } from '../shared/types'
import { type AgentProfile, type LaunchContext, type McpServer, loginPath, q, withPath } from './agents'
import { TerminalScreen } from './terminal-screen'

const isWin = process.platform === 'win32'

/**
 * SessionStart のフックがこの時間来なければ「設定待ち」にする。
 * 時間で決め打ちして打ち込むと、初回の設定・ログイン・フォルダの信頼の画面に Enter が入ってしまう（2026-12-12 に起きた）。
 * なので打ち込むのはフックが来てからだけ。来ないときと、フックの無いエージェントは、人が「送る」を押す。
 */
const SETUP_HINT_MS = 15000
/** フックまたは準備サインの後、画面の書き出しが止まってから打ち込むまでの時間 */
const QUIET_MS = 350
/** 文字入力と Enter を分ける間隔（Windows ConPTY + Codex の paste_burst 確定を待つため長めに取る） */
const SEND_STEP_MS = isWin ? 650 : 200
/** 出力が続き続ける場合でも Enter 送信を打ち切る上限 */
const SEND_ENTER_MAX_WAIT_MS = 2500
/** 連続送信時の次アイテムまでの間隔 */
const SEND_NEXT_MS = 400
/** 裏で動かす claude -p などを待つ上限 */
const HEADLESS_TIMEOUT_MS = 180000

// ---- 依頼と結果の置き場所（アプリが動いている間ずっと同じ）----

export class Handoff {
  readonly dir: string
  private onResult: (r: AgentResult) => void
  private watcher: fs.FSWatcher | null = null
  private timers = new Map<string, NodeJS.Timeout>()
  private pendingIds = new Set<string>()
  private delivered = new Set<string>()
  private pollTimer: NodeJS.Timeout | null = null

  constructor(onResult: (r: AgentResult) => void) {
    this.onResult = onResult
    // 一時フォルダは実体のパスにしておく（/var → /private/var。許可のルールと食い違わないように）
    const base = fs.realpathSync(os.tmpdir())
    this.dir = path.join(base, 'manuscriptor', `${process.pid}-${Date.now().toString(36)}`)
    fs.mkdirSync(path.join(this.dir, 'requests'), { recursive: true })
    fs.mkdirSync(path.join(this.dir, 'results'), { recursive: true })
    this.writeAgentFiles('-', null)
    this.watchResults()
  }

  readyFile(nonce: string): string {
    return path.join(this.dir, `ready-${nonce}`)
  }

  /**
   * Claude Code に渡す設定（許可・フック）、追加のシステムプロンプト、MCP を書く。
   * フックは、その PTY だけが持つ合言葉（MANUSCRIPTOR_SESSION）を確かめてから、
   * フックの入力（session_id を含む JSON）を ready-<合言葉> に書く。別の claude（claude -p など）では書かない。
   */
  writeAgentFiles(nonce: string, mcp: Record<string, McpServer> | null): void {
    const h = this.dir
    const hPosix = h.split(path.sep).join('/')
    const ready = this.readyFile(nonce)
    let startHook: string
    let endHook: string
    if (isWin) {
      // Windows ではフック実行シェルが cmd / Git Bash / PowerShell と揺れるため、小さな .cjs に逃がして引用符崩れを防ぐ
      const hookScript = path.join(h, 'hook.cjs')
      const hookPosix = hookScript.split(path.sep).join('/')
      fs.writeFileSync(
        hookScript,
        [
          "const fs = require('fs');",
          `if (process.env.MANUSCRIPTOR_SESSION !== ${JSON.stringify(nonce)}) process.exit(0);`,
          `const ready = ${JSON.stringify(ready)};`,
          "if (process.argv[2] === 'start') { fs.writeFileSync(ready, fs.readFileSync(0, 'utf8')); }",
          "else if (process.argv[2] === 'end') { fs.rmSync(ready, { force: true }); }"
        ].join('\n'),
        'utf8'
      )
      startHook = `node "${hookPosix}" start`
      endHook = `node "${hookPosix}" end`
    } else {
      startHook = `[ "$MANUSCRIPTOR_SESSION" = "${nonce}" ] && cat > ${q(ready)} || true`
      endHook = `[ "$MANUSCRIPTOR_SESSION" = "${nonce}" ] && rm -f ${q(ready)} || true`
    }
    const allow = isWin
      ? [`Read(/${hPosix}/**)`, `Edit(/${hPosix}/**)`, `Read(//${hPosix}/**)`, `Edit(//${hPosix}/**)`, `Read(${hPosix}/**)`, `Edit(${hPosix}/**)`]
      : [`Read(/${hPosix}/**)`, `Edit(/${hPosix}/**)`]
    const settings = {
      permissions: {
        // 依頼ファイルを読み、結果を書くのは、確認なしでよい（Edit のルールは Write にも効く。// で始まると絶対パス）
        allow
      },
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: startHook }] }],
        SessionEnd: [{ hooks: [{ type: 'command', command: endHook }] }]
      }
    }
    fs.writeFileSync(path.join(h, 'settings.json'), JSON.stringify(settings, null, 2))
    fs.writeFileSync(
      path.join(h, 'system-prompt.md'),
      [
        'You are running inside Manuscriptor, a Markdown editor for writing academic papers.',
        'The author drafts in Japanese and asks you to turn selected passages into publication-quality English.',
        `Requests from the editor arrive as "/manuscriptor:<skill> <request file>". Request files live in ${h}/requests.`,
        'For those requests, never edit the manuscript file itself: write only to the result path given in the request file.',
        'The editor shows the result and lets the author replace the selection, so keep the result file to the final text only.',
        'Verification reports, checklists, questions and notes (for example the report materials-ja-en asks for) go in your chat reply, never in the result file.',
        'When a skill says to run `python`, use `python3` if `python` is not on PATH.',
        'Reply to the author in Japanese unless they write to you in another language.'
      ].join('\n')
    )
    const mcpFile = path.join(h, 'mcp.json')
    if (mcp) {
      const servers = Object.fromEntries(
        Object.entries(mcp).map(([name, s]) => [name, { type: 'stdio', command: s.command, args: s.args, env: s.env }])
      )
      fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: servers }, null, 2))
    } else {
      fs.rmSync(mcpFile, { force: true })
    }
  }

  /** 依頼ファイルを書く。fields は frontmatter に JSON の文字列として入れる */
  writeRequest(
    task: AgentTask,
    fields: Record<string, string>,
    body: string
  ): { id: string; reqFile: string; resultFile: string } {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const reqFile = path.join(this.dir, 'requests', `${id}.md`)
    const resultFile = path.join(this.dir, 'results', `${id}.md`)
    const front = [
      '---',
      'manuscriptor: 1',
      `id: ${id}`,
      `task: ${task}`,
      ...Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`),
      `result: ${JSON.stringify(resultFile)}`,
      '---',
      ''
    ].join('\n')
    fs.writeFileSync(reqFile, front + body + (body.endsWith('\n') ? '' : '\n'), 'utf8')
    this.pendingIds.add(id)
    this.ensurePolling()
    return { id, reqFile, resultFile }
  }

  hasResult(id: string): boolean {
    return fs.existsSync(path.join(this.dir, 'results', `${id}.md`))
  }

  dispose(): void {
    this.watcher?.close()
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    for (const t of this.timers.values()) clearTimeout(t)
  }

  private scheduleRead(id: string): void {
    if (this.delivered.has(id)) return
    const prev = this.timers.get(id)
    if (prev) clearTimeout(prev)
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id)
        if (this.delivered.has(id)) return
        const text = readResult(path.join(this.dir, 'results', `${id}.md`))
        // 空（作っただけ・書いている途中・frontmatter だけ）は、まだ届いていないとみなす。
        // 空を渡すと、選んだ範囲が消えて保存される（2026-12-13 の確かめで起きた）
        if (text !== null && text.trim() !== '') {
          this.delivered.add(id)
          this.pendingIds.delete(id)
          if (this.pendingIds.size === 0 && this.pollTimer) {
            clearInterval(this.pollTimer)
            this.pollTimer = null
          }
          this.onResult({ id, text })
        }
      }, 250)
    )
  }

  /** Windows の fs.watch が結果ファイル作成を取りこぼした場合の保険として、未到着の依頼だけ軽く確認する */
  private ensurePolling(): void {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => {
      if (this.pendingIds.size === 0) {
        if (this.pollTimer) clearInterval(this.pollTimer)
        this.pollTimer = null
        return
      }
      for (const id of [...this.pendingIds]) {
        if (this.hasResult(id)) this.scheduleRead(id)
      }
    }, 700)
  }

  private watchResults(): void {
    const dir = path.join(this.dir, 'results')
    this.watcher = fs.watch(dir, (_e, name) => {
      if (!name || !name.endsWith('.md')) return
      const id = name.slice(0, -3)
      // 書き込みが続くことがある（Write の後に Edit など）。落ち着いてから読む
      this.scheduleRead(id)
    })
  }
}

// ---- 右のパネルの PTY ----

export interface QueuedMessage {
  text: string
  enter: boolean
}

export interface PtyHandle {
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
  onData(cb: (data: string) => void): void
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): void
}

export type PtySpawnFn = (
  file: string,
  args: string[] | string,
  options: pty.IPtyForkOptions | pty.IWindowsPtyForkOptions
) => PtyHandle

export interface AgentOptions {
  profile: AgentProfile
  ctx: LaunchContext
  handoff: Handoff
  onData: (data: string) => void
  onState: (s: AgentSessionState) => void
  /** テスト用の差し替え口 */
  spawn?: PtySpawnFn
  setupHintMs?: number
  quietMs?: number
  sendStepMs?: number
  sendNextMs?: number
}

export class AgentSession {
  status: AgentStatus = 'stopped'
  /** 今の会話の id（Claude はフックの入力で分かる） */
  sessionId: string | null = null
  private opts: AgentOptions
  private term: PtyHandle | null = null
  private queue: QueuedMessage[] = []
  private lastSent: QueuedMessage | null = null
  private flushing = false
  private sendError = false
  private watcher: fs.FSWatcher | null = null
  private quietTimer: NodeJS.Timeout | null = null
  private setupTimer: NodeJS.Timeout | null = null
  private flushTimer: NodeJS.Timeout | null = null
  private enterMaxTimer: NodeJS.Timeout | null = null
  private pendingEnter: (() => void) | null = null
  private pendingEnterStepMs = SEND_STEP_MS
  private sessionStarted = false
  private screen = new TerminalScreen()
  private runtimeModel: string | undefined
  private runtimeEffort: Effort | undefined
  private setupReason: string | undefined
  /** この PTY の合言葉 */
  private readonly nonce = Math.random().toString(36).slice(2, 12)

  constructor(opts: AgentOptions) {
    this.opts = opts
  }

  get agent(): AgentId {
    return this.opts.profile.id
  }

  get cwd(): string {
    return this.opts.ctx.cwd
  }

  get profile(): AgentProfile {
    return this.opts.profile
  }

  get state(): AgentSessionState {
    return {
      agent: this.agent,
      model: this.runtimeModel ?? this.opts.ctx.model ?? '',
      effort: this.runtimeEffort ?? this.opts.ctx.effort,
      configuredModel: this.opts.ctx.model ?? '',
      configuredEffort: this.opts.ctx.effort,
      status: this.status,
      ...(this.setupReason ? { setupReason: this.setupReason } : {}),
      sessionId: this.sessionId,
      queued: this.queue.length,
      ...(this.sendError ? { sendError: true } : {}),
      canResend: this.queue.length > 0 || this.lastSent !== null
    }
  }

  start(cols: number, rows: number): void {
    if (this.term) return
    const { handoff, ctx, profile } = this.opts
    handoff.writeAgentFiles(this.nonce, ctx.mcp)
    fs.rmSync(handoff.readyFile(this.nonce), { force: true })
    this.screen = new TerminalScreen(cols, rows)
    const shell = isWin ? 'powershell.exe' : process.env.SHELL || '/bin/zsh'
    const launchCmd = profile.launch(ctx)
    const winCmd = `[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${launchCmd}`
    const shellArgs = isWin ? ['-NoLogo', '-NoProfile', '-Command', winCmd] : ['-l', '-i', '-c', `${launchCmd}; exec ${q(shell)} -l -i`]
    const spawnFn: PtySpawnFn = this.opts.spawn ?? pty.spawn
    const term = spawnFn(shell, shellArgs, {
      // 同梱の ConPTY を使い、会話を切り替える際の AttachConsole と端末終了の競合を避ける。
      useConptyDll: isWin,
      name: 'xterm-256color',
      cols,
      rows,
      cwd: ctx.cwd,
      env: { ...agentEnv(), TERM_PROGRAM: 'Manuscriptor', COLORTERM: 'truecolor', MANUSCRIPTOR_SESSION: this.nonce }
    })
    this.term = term
    // kill() の後に届く出力と終了は無視する（新しい会話の画面と状態を、前の PTY が上書きしないように）
    term.onData((d) => {
      if (this.term !== term) return
      this.opts.onData(d)
      this.screen.feed(d)
      if (this.pendingEnter) this.armPendingEnter()
      const screenText = this.screen.text()
      this.updateRuntimeInfo(screenText)
      if (this.opts.profile.hooks) {
        if (this.sessionStarted && (this.status === 'starting' || this.status === 'setup')) this.armQuiet()
      } else if (this.opts.profile.detectScreen && (this.status === 'starting' || this.status === 'setup')) {
        this.handleScreenDetect(screenText)
      }
    })
    term.onExit(() => {
      if (this.term !== term) return
      this.term = null
      this.clearTimers()
      this.watcher?.close()
      this.watcher = null
      if (this.queue.length > 0) this.sendError = true
      this.setStatus('exited')
    })
    if (this.opts.profile.hooks) this.watchReady()
    this.beginStarting()
  }

  write(data: string): void {
    this.term?.write(data)
  }

  resize(cols: number, rows: number): void {
    if (cols > 0 && rows > 0) {
      this.screen.resize(cols, rows)
      this.term?.resize(cols, rows)
    }
  }

  /** 依頼ファイルを渡す（準備ができていなければ、できるまで待つ） */
  invoke(task: AgentTask, reqFile: string): void {
    const { text, enter } = this.opts.profile.invoke(task, reqFile, this.opts.ctx)
    this.send(text, enter)
  }

  /** 合図を待たずに、待っている依頼を送る（人が押したとき・再送時） */
  forceReady(): void {
    if (!this.term) return
    if (this.status === 'starting' || this.status === 'setup') {
      this.setupReason = undefined
      this.becomeReady()
    } else if (this.status === 'ready' && this.queue.length > 0) {
      this.flush()
    }
  }

  /** 未送信キュー、または直近送信済みの依頼を再送する */
  resend(): boolean {
    if (this.queue.length > 0) {
      this.sendError = false
      if (this.status === 'ready' && this.term) {
        this.flush()
        return true
      }
      if ((this.status === 'starting' || this.status === 'setup') && this.term) {
        this.forceReady()
        return true
      }
      if (this.status === 'shell' && this.term) {
        this.relaunchFromShell()
        return true
      }
      return false
    }
    if (this.lastSent && this.term && this.status !== 'exited' && this.status !== 'stopped') {
      this.send(this.lastSent.text, this.lastSent.enter)
      return true
    }
    return false
  }

  /** セッション終了後に別のセッションへ引き継いで再送するための未送信・直近送信項目を取り出す */
  takeResendItems(): QueuedMessage[] {
    if (this.queue.length > 0) {
      this.sendError = false
      return this.queue.splice(0)
    }
    if (this.lastSent) return [this.lastSent]
    return []
  }

  kill(): Promise<void> {
    const term = this.term
    this.term = null
    // Windows の ConPTY は kill 後も非同期で終了通知を送る。通知が来ない場合も終了を妨げない。
    const closed = term && isWin ? new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500)
      term.onExit(() => {
        clearTimeout(timer)
        resolve()
      })
    }) : Promise.resolve()
    term?.kill()
    this.watcher?.close()
    this.watcher = null
    this.clearTimers()
    this.queue = []
    this.lastSent = null
    this.sendError = false
    this.setupReason = undefined
    this.runtimeModel = undefined
    this.runtimeEffort = undefined
    fs.rmSync(this.opts.handoff.readyFile(this.nonce), { force: true })
    this.setStatus('stopped')
    return closed
  }

  send(text: string, enter: boolean): void {
    if (this.status === 'shell' && this.term) {
      // エージェントが終わっている。もう一度起こしてから送る（新しい会話になる）
      this.relaunchFromShell()
    }
    this.sendError = false
    this.queue.push({ text, enter })
    if (this.status === 'ready') this.flush()
    else this.opts.onState(this.state)
  }

  private relaunchFromShell(): void {
    if (!this.term) return
    this.term.write(this.opts.profile.launch({ ...this.opts.ctx, resume: undefined }) + '\r')
    this.beginStarting()
  }

  private flush(): void {
    if (this.flushing || !this.term || this.status !== 'ready' || this.queue.length === 0) return
    this.flushing = true
    if (this.sendError) {
      this.sendError = false
      this.opts.onState(this.state)
    }
    this.flushNext(this.term)
  }

  private flushNext(term: PtyHandle): void {
    if (this.term !== term || this.status !== 'ready' || this.queue.length === 0) {
      this.flushing = false
      if (this.queue.length > 0) this.sendError = true
      this.opts.onState(this.state)
      return
    }
    const item = this.queue[0]
    try {
      term.write(item.text)
    } catch {
      this.flushing = false
      this.sendError = true
      this.opts.onState(this.state)
      return
    }
    const stepMs = this.opts.sendStepMs ?? SEND_STEP_MS
    if (!item.enter) {
      if (this.queue[0] === item) this.queue.shift()
      this.lastSent = item
      this.opts.onState(this.state)
      if (this.queue.length === 0) {
        this.flushing = false
        return
      }
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        this.flushNext(term)
      }, stepMs)
      return
    }
    // 文字と Enter を同じかたまりで送ると、貼り付けとして扱われて送信されないことがあるので分ける。
    // Windows ConPTY + Codex では paste_burst 確定後の画面描画（onData）まで待ってから Enter を送る。
    const fireEnter = (): void => {
      if (this.pendingEnter !== fireEnter) return
      this.clearPendingEnter()
      if (this.term !== term || this.status !== 'ready' || this.queue[0] !== item) {
        this.flushing = false
        if (this.queue.length > 0) this.sendError = true
        this.opts.onState(this.state)
        return
      }
      try {
        term.write('\r')
      } catch {
        this.flushing = false
        this.sendError = true
        this.opts.onState(this.state)
        return
      }
      if (this.queue[0] === item) this.queue.shift()
      this.lastSent = item
      this.opts.onState(this.state)
      if (this.queue.length === 0) {
        this.flushing = false
        return
      }
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        this.flushNext(term)
      }, this.opts.sendNextMs ?? SEND_NEXT_MS)
    }
    this.pendingEnter = fireEnter
    this.pendingEnterStepMs = stepMs
    this.armPendingEnter()
    this.enterMaxTimer = setTimeout(fireEnter, Math.max(stepMs * 4, SEND_ENTER_MAX_WAIT_MS))
  }

  private armPendingEnter(): void {
    if (!this.pendingEnter) return
    if (this.flushTimer) clearTimeout(this.flushTimer)
    const cb = this.pendingEnter
    this.flushTimer = setTimeout(cb, this.pendingEnterStepMs)
  }

  private clearPendingEnter(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.enterMaxTimer) clearTimeout(this.enterMaxTimer)
    this.flushTimer = null
    this.enterMaxTimer = null
    this.pendingEnter = null
  }

  private beginStarting(): void {
    this.sessionStarted = false
    this.setupReason = undefined
    this.runtimeModel = undefined
    this.runtimeEffort = undefined
    this.sendError = false
    this.clearTimers()
    this.screen.clear()
    const autoDetect = this.opts.profile.hooks || Boolean(this.opts.profile.detectScreen)
    if (!autoDetect) {
      // 合図を受け取れないエージェントでは、入力準備を人が確認してから送信する。
      this.setStatus('setup')
      return
    }
    this.setStatus('starting')
    this.setupTimer = setTimeout(() => {
      if (this.status === 'starting') this.setStatus('setup')
    }, this.opts.setupHintMs ?? SETUP_HINT_MS)
  }

  private handleScreenDetect(screenText: string): void {
    const res = this.opts.profile.detectScreen?.(screenText) ?? null
    if (res?.kind === 'blocking') {
      if (this.quietTimer) {
        clearTimeout(this.quietTimer)
        this.quietTimer = null
      }
      if (this.setupTimer) {
        clearTimeout(this.setupTimer)
        this.setupTimer = null
      }
      const changed = this.setupReason !== res.reason
      this.setupReason = res.reason
      this.setStatus('setup', changed)
      return
    }
    if (res?.kind === 'ready') {
      if (this.setupReason) {
        this.setupReason = undefined
        this.opts.onState(this.state)
      }
      this.armQuiet()
      return
    }
    if (this.quietTimer) {
      clearTimeout(this.quietTimer)
      this.quietTimer = null
    }
  }

  private updateRuntimeInfo(screenText: string): void {
    const info = this.opts.profile.parseRuntimeInfo?.(screenText)
    if (!info) return
    const nextModel = info.model ?? this.runtimeModel
    const nextEffort = info.effort ?? this.runtimeEffort
    if (nextModel === this.runtimeModel && nextEffort === this.runtimeEffort) return
    this.runtimeModel = nextModel
    this.runtimeEffort = nextEffort
    this.opts.onState(this.state)
  }

  private armQuiet(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null
      if (!this.term) return
      if (!this.opts.profile.hooks && this.opts.profile.detectScreen) {
        const res = this.opts.profile.detectScreen(this.screen.text())
        if (res?.kind === 'blocking') {
          const changed = this.setupReason !== res.reason
          this.setupReason = res.reason
          this.setStatus('setup', changed)
          return
        }
        if (res?.kind !== 'ready') return
      }
      this.becomeReady()
    }, this.opts.quietMs ?? QUIET_MS)
  }

  private becomeReady(): void {
    if (!this.term) return
    this.clearTimers()
    this.setupReason = undefined
    this.readSessionId()
    this.setStatus('ready', true)
    this.flush()
  }

  private clearTimers(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    if (this.setupTimer) clearTimeout(this.setupTimer)
    this.clearPendingEnter()
    this.quietTimer = this.setupTimer = null
    this.flushing = false
  }

  private setStatus(s: AgentStatus, force = false): void {
    if (this.status === s && !force) return
    this.status = s
    this.opts.onState(this.state)
  }

  /** フックの入力（JSON）から会話の id を読む */
  private readSessionId(): void {
    try {
      const raw = fs.readFileSync(this.opts.handoff.readyFile(this.nonce), 'utf8')
      const id = (JSON.parse(raw) as { session_id?: string }).session_id
      if (id) this.sessionId = id
    } catch {
      // フックが無い・書きかけ: 分からないまま
    }
  }

  /** フックの印（ready-<合言葉>）を見張る */
  private watchReady(): void {
    const file = this.opts.handoff.readyFile(this.nonce)
    const name = path.basename(file)
    this.watcher = fs.watch(this.opts.handoff.dir, (_event, changed) => {
      if (changed !== name) return
      if (fs.existsSync(file)) {
        // SessionStart（起動・再開・/clear）: 入力欄が出るまで、書き出しが止まるのを待つ
        this.sessionStarted = true
        if (this.status === 'starting' || this.status === 'setup') this.armQuiet()
        else if (this.status === 'ready') {
          // /clear などで会話が替わった。書き終わるのを少し待ってから読む
          setTimeout(() => {
            if (!this.term || this.status !== 'ready') return
            this.readSessionId()
            this.setStatus('ready', true)
          }, 100)
        }
      } else if (this.term && this.status === 'ready') {
        // SessionEnd: シェルに戻った
        this.sessionId = null
        this.setStatus('shell')
      }
    })
  }
}

// ---- 裏で 1 回だけ聞く（候補を出すとき）----

/**
 * 裏でエージェントを 1 回動かす（PTY は使わない）。
 * 結果は Handoff の results を見張って届く。結果が書かれずに終わったら onFail を呼ぶ。
 */
export async function runHeadless(
  line: string,
  cwd: string,
  id: string,
  handoff: Handoff,
  onFail: (message: string) => void
): Promise<void> {
  const PATH = await loginPath()
  const child = isWin
    ? spawn('powershell.exe', ['-NoProfile', '-Command', `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${line}`], {
        cwd: fs.existsSync(cwd) ? cwd : os.homedir(),
        env: withPath(agentEnv(), PATH),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
    : spawn('/bin/sh', ['-c', line], {
        cwd: fs.existsSync(cwd) ? cwd : os.homedir(),
        env: withPath(agentEnv(), PATH),
        stdio: ['ignore', 'pipe', 'pipe']
      })
  let tail = ''
  const keep = (b: Buffer): void => {
    tail = (tail + b.toString()).slice(-600)
  }
  child.stdout.on('data', keep)
  child.stderr.on('data', keep)
  let failed = false
  const fail = (m: string): void => {
    if (failed || handoff.hasResult(id)) return
    failed = true
    onFail(m)
  }
  const timer = setTimeout(() => {
    child.kill()
    fail('時間内に終わりませんでした')
  }, HEADLESS_TIMEOUT_MS)
  child.on('error', (e) => {
    clearTimeout(timer)
    fail(e.message)
  })
  child.on('exit', (code) => {
    clearTimeout(timer)
    // 結果のファイルは見張りで届く。少し待っても無ければ失敗として知らせる
    setTimeout(
      () => fail(code === 0 ? '結果が書かれませんでした' : `終了コード ${code}: ${tail.trim().split('\n').slice(-3).join(' / ')}`),
      1500
    )
  })
}

/**
 * エージェントに渡す環境変数。Manuscriptor を Claude Code の中から起こしたときに、
 * そのセッションの変数（CLAUDECODE など）が渡ると、入れ子のセッションとして扱われるので除く。
 */
export function agentEnv(): Record<string, string> {
  const SESSION_VARS =
    /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_|CLAUDE_CODE_(ENTRYPOINT|SESSION|CHILD|MESSAGING|EXECPATH|STARTER)|MANUSCRIPTOR_SESSION)/
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !SESSION_VARS.test(k)) env[k] = v
  }
  return env
}

/** 結果のファイルから、frontmatter を除いた本文を取り出す */
function readResult(file: string): string | null {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(raw)
  const body = m ? raw.slice(m[0].length) : raw
  return body.replace(/\s+$/, '')
}
