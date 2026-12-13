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
import type { AgentId, AgentResult, AgentSessionState, AgentStatus, AgentTask } from '../shared/types'
import { type AgentProfile, type LaunchContext, type McpServer, loginPath, q } from './agents'

const isWin = process.platform === 'win32'

/**
 * SessionStart のフックがこの時間来なければ「設定待ち」にする。
 * 時間で決め打ちして打ち込むと、初回の設定・ログイン・フォルダの信頼の画面に Enter が入ってしまう（2026-12-12 に起きた）。
 * なので打ち込むのはフックが来てからだけ。来ないときと、フックの無いエージェントは、人が「送る」を押す。
 */
const SETUP_HINT_MS = 15000
/** フックの後、画面の書き出しが止まってから打ち込むまでの時間 */
const QUIET_MS = 350
/** 裏で動かす claude -p などを待つ上限 */
const HEADLESS_TIMEOUT_MS = 180000

// ---- 依頼と結果の置き場所（アプリが動いている間ずっと同じ）----

export class Handoff {
  readonly dir: string
  private watcher: fs.FSWatcher | null = null
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(private onResult: (r: AgentResult) => void) {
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
    const startHook = isWin
      ? `node -e "if(process.env.MANUSCRIPTOR_SESSION===${JSON.stringify(nonce)}){const fs=require('fs');fs.writeFileSync(${JSON.stringify(ready)},fs.readFileSync(0,'utf8'))}"`
      : `[ "$MANUSCRIPTOR_SESSION" = "${nonce}" ] && cat > ${q(ready)} || true`
    const endHook = isWin
      ? `node -e "if(process.env.MANUSCRIPTOR_SESSION===${JSON.stringify(nonce)}){require('fs').rmSync(${JSON.stringify(ready)},{force:true})}"`
      : `[ "$MANUSCRIPTOR_SESSION" = "${nonce}" ] && rm -f ${q(ready)} || true`
    const settings = {
      permissions: {
        // 依頼ファイルを読み、結果を書くのは、確認なしでよい（Edit のルールは Write にも効く。// で始まると絶対パス）
        allow: [`Read(/${hPosix}/**)`, `Edit(/${hPosix}/**)`]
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
    return { id, reqFile, resultFile }
  }

  hasResult(id: string): boolean {
    return fs.existsSync(path.join(this.dir, 'results', `${id}.md`))
  }

  dispose(): void {
    this.watcher?.close()
    for (const t of this.timers.values()) clearTimeout(t)
  }

  private watchResults(): void {
    const dir = path.join(this.dir, 'results')
    this.watcher = fs.watch(dir, (_e, name) => {
      if (!name || !name.endsWith('.md')) return
      const id = name.slice(0, -3)
      // 書き込みが続くことがある（Write の後に Edit など）。落ち着いてから読む
      const prev = this.timers.get(id)
      if (prev) clearTimeout(prev)
      this.timers.set(
        id,
        setTimeout(() => {
          this.timers.delete(id)
          const text = readResult(path.join(dir, name))
          // 空（作っただけ・書いている途中・frontmatter だけ）は、まだ届いていないとみなす。
          // 空を渡すと、選んだ範囲が消えて保存される（2026-12-13 の確かめで起きた）
          if (text !== null && text.trim() !== '') this.onResult({ id, text })
        }, 250)
      )
    })
  }
}

// ---- 右のパネルの PTY ----

export interface AgentOptions {
  profile: AgentProfile
  ctx: LaunchContext
  handoff: Handoff
  onData: (data: string) => void
  onState: (s: AgentSessionState) => void
}

export class AgentSession {
  status: AgentStatus = 'stopped'
  /** 今の会話の id（Claude はフックの入力で分かる） */
  sessionId: string | null = null
  private term: pty.IPty | null = null
  private queue: { text: string; enter: boolean }[] = []
  private watcher: fs.FSWatcher | null = null
  private quietTimer: NodeJS.Timeout | null = null
  private setupTimer: NodeJS.Timeout | null = null
  private sessionStarted = false
  /** この PTY の合言葉 */
  private readonly nonce = Math.random().toString(36).slice(2, 12)

  constructor(private opts: AgentOptions) {}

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
    return { agent: this.agent, status: this.status, sessionId: this.sessionId, queued: this.queue.length }
  }

  start(cols: number, rows: number): void {
    if (this.term) return
    const { handoff, ctx, profile } = this.opts
    handoff.writeAgentFiles(this.nonce, ctx.mcp)
    fs.rmSync(handoff.readyFile(this.nonce), { force: true })
    const shell = isWin ? 'powershell.exe' : process.env.SHELL || '/bin/zsh'
    const launchCmd = profile.launch(ctx)
    const shellArgs = isWin ? ['-NoLogo', '-NoExit', '-Command', launchCmd] : ['-l', '-i', '-c', `${launchCmd}; exec ${q(shell)} -l -i`]
    const term = pty.spawn(shell, shellArgs, {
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
      if (this.sessionStarted && (this.status === 'starting' || this.status === 'setup')) this.armQuiet()
    })
    term.onExit(() => {
      if (this.term !== term) return
      this.term = null
      this.setStatus('exited')
    })
    this.watchReady()
    this.beginStarting()
  }

  write(data: string): void {
    this.term?.write(data)
  }

  resize(cols: number, rows: number): void {
    if (cols > 0 && rows > 0) this.term?.resize(cols, rows)
  }

  /** 依頼ファイルを渡す（準備ができていなければ、できるまで待つ） */
  invoke(task: AgentTask, reqFile: string): void {
    const { text, enter } = this.opts.profile.invoke(task, reqFile, this.opts.ctx)
    this.send(text, enter)
  }

  /** 合図を待たずに、待っている依頼を送る（人が押したときだけ） */
  forceReady(): void {
    if (this.term && (this.status === 'starting' || this.status === 'setup')) this.becomeReady()
  }

  kill(): void {
    const term = this.term
    this.term = null
    term?.kill()
    this.watcher?.close()
    this.watcher = null
    this.clearTimers()
    this.queue = []
    fs.rmSync(this.opts.handoff.readyFile(this.nonce), { force: true })
    this.setStatus('stopped')
  }

  private send(text: string, enter: boolean): void {
    if (this.status === 'shell' && this.term) {
      // エージェントが終わっている。もう一度起こしてから送る（新しい会話になる）
      this.term.write(this.opts.profile.launch({ ...this.opts.ctx, resume: undefined }) + '\r')
      this.beginStarting()
    }
    this.queue.push({ text, enter })
    if (this.status === 'ready') this.flush()
    else this.opts.onState(this.state)
  }

  private flush(): void {
    const term = this.term
    if (!term) return
    const items = this.queue.splice(0)
    if (items.length > 0) this.opts.onState(this.state)
    let delay = 0
    for (const item of items) {
      // 文字と Enter を同じかたまりで送ると、貼り付けとして扱われて送信されないことがあるので分ける
      setTimeout(() => term.write(item.text), delay)
      delay += 150
      if (item.enter) {
        setTimeout(() => term.write('\r'), delay)
        delay += 400
      }
    }
  }

  private beginStarting(): void {
    this.sessionStarted = false
    this.clearTimers()
    if (!this.opts.profile.hooks) {
      // 合図を受け取れないエージェント: 最初の依頼は人が「送る」を押す
      this.setStatus('setup')
      return
    }
    this.setStatus('starting')
    this.setupTimer = setTimeout(() => {
      if (this.status === 'starting') this.setStatus('setup')
    }, SETUP_HINT_MS)
  }

  private armQuiet(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => this.becomeReady(), QUIET_MS)
  }

  private becomeReady(): void {
    this.clearTimers()
    this.readSessionId()
    this.setStatus('ready', true)
    this.flush()
  }

  private clearTimers(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    if (this.setupTimer) clearTimeout(this.setupTimer)
    this.quietTimer = this.setupTimer = null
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
    ? spawn('powershell.exe', ['-NoProfile', '-Command', line], {
        cwd: fs.existsSync(cwd) ? cwd : os.homedir(),
        env: { ...agentEnv(), PATH },
        stdio: ['ignore', 'pipe', 'pipe']
      })
    : spawn('/bin/sh', ['-c', line], {
        cwd: fs.existsSync(cwd) ? cwd : os.homedir(),
        env: { ...agentEnv(), PATH },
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
