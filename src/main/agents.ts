// 右のパネルで動かせるエージェント CLI と、それぞれの起こし方・頼み方。
//
// スキルの渡し方:
// - Claude Code: 同梱のプラグイン（--plugin-dir）。/manuscriptor:<task> で呼ぶ
// - それ以外: スキルの SKILL.md のパスを渡し、「読んでその手順に従って」と頼む（どの CLI でもファイルは読めるので）
// ユーザーのスキル（MAGI が ~/.claude/skills・~/.codex/skills などにリンクしたもの）は、各 CLI がいつもどおり読む。

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentId, AgentInfo, AgentModelOption, AgentTask } from '../shared/types'
import type { Effort } from '../shared/effort'

export interface McpServer {
  command: string
  args: string[]
  env: Record<string, string>
}

export interface LaunchContext {
  /** 同梱の Claude Code プラグイン（plugin/） */
  pluginDir: string
  /** 依頼と結果を置くフォルダ */
  handoffDir: string
  /** 原稿フォルダ */
  workspace: string
  /** エージェントを動かすフォルダ（ふつうは原稿フォルダ。過去の会話を開くときは、その会話のフォルダ） */
  cwd: string
  resume?: { id: string; fork: boolean }
  /** MAGI から渡す MCP（無ければ null） */
  mcp: Record<string, McpServer> | null
  customCommand: string
  model?: string
  effort: Effort
}

export type ScreenDetectResult =
  | { kind: 'ready' }
  | { kind: 'blocking'; reason: string }

export interface AgentProfile {
  id: AgentId
  label: string
  /** 起動の合図（SessionStart のフック）を受け取れるか */
  hooks: boolean
  /** 過去の会話を探して開けるか（sessions.ts） */
  history: boolean
  command(ctx: Pick<LaunchContext, 'customCommand'>): string
  /** シェルに渡す起動の 1 行 */
  launch(ctx: LaunchContext): string
  /** 依頼ファイルを渡すときに打ち込む文字（enter が false なら送らずに待つ） */
  invoke(task: AgentTask, reqFile: string, ctx: LaunchContext): { text: string; enter: boolean }
  /** 裏で 1 回だけ聞く（候補を出すとき。sessionId が null なら単発実行）。無ければ、できない */
  headless?(ctx: LaunchContext, sessionId: string | null, reqFile: string, resultFile: string): string
  /** PTY 出力（ANSI 除去後の表示テキスト）から入力準備やブロッキング確認画面を判定する */
  detectScreen?(screenText: string): ScreenDetectResult | null
  /** PTY 出力（ANSI 除去後の表示テキスト）から実行中のモデル名・推論強度を読み取る */
  parseRuntimeInfo?(screenText: string): { model?: string; effort?: Effort } | null
}

const isWin = process.platform === 'win32'

/** シェルの単一引用符で囲む（macOS/Linux は POSIX、Windows は PowerShell） */
export function q(s: string): string {
  if (isWin) {
    // PowerShell 5.1 は外部コマンドに渡す引数内の " をそのまま消すため、\" に逃がす
    const escaped = s.replaceAll('"', '\\"').replaceAll("'", "''")
    return `'${escaped}'`
  }
  return `'${s.replaceAll("'", `'\\''`)}'`
}

/** Windows の Path/PATH 大文字小文字ゆれによる重複を避けて PATH を上書きする */
export function withPath(env: Record<string, string | undefined>, pathVar: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && !/^path$/i.test(k)) out[k] = v
  }
  out.PATH = pathVar
  return out
}

function skillName(task: AgentTask): string {
  return task === 'audit' ? 'manuscript-argument-audit' : task
}

function skillPath(ctx: LaunchContext, task: AgentTask): string {
  return path.join(ctx.pluginDir, 'skills', skillName(task), 'SKILL.md')
}

/** Claude Code 以外に頼むときの文（スキルの SKILL.md を読ませる） */
function plainInvoke(task: AgentTask, reqFile: string, ctx: LaunchContext): { text: string; enter: boolean } {
  if (task === 'ask') return { text: `依頼ファイル ${reqFile} の範囲について質問です: `, enter: false }
  return {
    text: `Manuscriptor からの依頼です。${skillPath(ctx, task)} を読み、その手順に従って、依頼ファイル ${reqFile} を処理してください。`,
    enter: true
  }
}

function modelArgs(id: AgentId, { model }: LaunchContext): string[] {
  const m = model?.trim()
  if (!m || id === 'custom') return []
  return id === 'codex' ? ['-m', q(m)] : ['--model', q(m)]
}

function effortArgs(id: AgentId, { effort }: LaunchContext): string[] {
  if (effort === 'default' || id === 'custom') return []
  return id === 'codex' ? ['-c', q(`model_reasoning_effort=${effort}`)] : ['--effort', q(effort)]
}

function parseCodexStatus(screenText: string): { model?: string; effort?: Effort } | null {
  const lines = screenText.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*(?:\s+[A-Za-z0-9._-]+){0,2})\s+(default|low|medium|high|xhigh|max|ultra|persistent)\s+·\s+/.exec(
      lines[i]
    )
    if (m) {
      const model = m[1].trim()
      const rawEffort = m[2].toLowerCase()
      const effort: Effort = rawEffort === 'default' || ALLOWED_EFFORTS.codex.includes(rawEffort as Effort)
        ? (rawEffort as Effort)
        : 'default'
      return { model, effort }
    }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /Model changed to\s+([A-Za-z0-9._-]+)(?:\s+(default|low|medium|high|xhigh|max|ultra|persistent))?/i.exec(
      lines[i]
    )
    if (m) {
      const rawEffort = m[2]?.toLowerCase()
      const effort =
        rawEffort && (rawEffort === 'default' || ALLOWED_EFFORTS.codex.includes(rawEffort as Effort))
          ? (rawEffort as Effort)
          : undefined
      return { model: m[1].trim(), ...(effort ? { effort } : {}) }
    }
  }
  return null
}

function detectCodexScreen(screenText: string): ScreenDetectResult | null {
  if (/Update available!/i.test(screenText)) {
    return { kind: 'blocking', reason: 'Codex の更新確認が表示されています' }
  }
  if (/Trust this folder\?|Trust and continue|Folder access/i.test(screenText)) {
    return { kind: 'blocking', reason: 'フォルダの信頼確認が表示されています' }
  }
  if (/Choose how you want to use Codex|Sign in with ChatGPT|Sign in with Device Code|Sign in another way/i.test(screenText)) {
    return { kind: 'blocking', reason: 'Codex のログイン確認が必要です' }
  }
  if (/Press enter to continue/i.test(screenText)) {
    return { kind: 'blocking', reason: '確認画面が表示されています（Enter で続行）' }
  }
  if (/OpenAI Codex[^\n]*\bloading\b/i.test(screenText)) {
    return null
  }
  const hasPrompt = /Ask Codex to do anything/.test(screenText)
  const hasFooter = parseCodexStatus(screenText) !== null || /←\s*for agents/i.test(screenText)
  if (hasPrompt && hasFooter) return { kind: 'ready' }
  return null
}

function parseClaudeRuntime(screenText: string): { model?: string; effort?: Effort } | null {
  const lines = screenText.split(/\r?\n/)
  let model: string | undefined
  let effort: Effort | undefined
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!model) {
      const setM = /(?:Set|Kept) model to\s+([^\r\n]+)/i.exec(line)
      if (setM) {
        model = setM[1].trim().replace(/\s*\([^)]*\)\s*$/, '').trim()
      } else {
        const bannerM = /\b((?:Claude\s+)?(?:Opus|Sonnet|Haiku)\s+\d+(?:\.\d+)?|claude-(?:opus|sonnet|haiku|fable|\d)[a-z0-9.-]*)\b/i.exec(line)
        if (bannerM) model = bannerM[1].trim()
      }
    }
    if (!effort) {
      const effM =
        /(?:Set effort(?: level)? to|Effort set to)\s+(low|medium|high|xhigh|max)\b/i.exec(line) ??
        /(?:with\s+|effort[:\s]+)(low|medium|high|xhigh|max)\b/i.exec(line) ??
        /\b(low|medium|high|xhigh|max)\s+effort\b/i.exec(line)
      if (effM) {
        const level = effM[1].toLowerCase()
        if (ALLOWED_EFFORTS.claude.includes(level as Effort)) effort = level as Effort
      }
    }
    if (model && effort) break
  }
  if (!model && !effort) return null
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
}

const claude: AgentProfile = {
  id: 'claude',
  label: 'Claude Code',
  hooks: true,
  history: true,
  command: () => 'claude',
  launch(ctx) {
    const h = ctx.handoffDir
    const args = [
      'claude',
      ...modelArgs('claude', ctx),
      ...effortArgs('claude', ctx),
      '--plugin-dir', q(ctx.pluginDir),
      '--add-dir', q(h),
      '--settings', q(path.join(h, 'settings.json')),
      '--append-system-prompt-file', q(path.join(h, 'system-prompt.md'))
    ]
    if (ctx.cwd !== ctx.workspace) args.push('--add-dir', q(ctx.workspace))
    if (ctx.mcp) args.push('--mcp-config', q(path.join(h, 'mcp.json')))
    if (ctx.resume) {
      args.push('--resume', q(ctx.resume.id))
      if (ctx.resume.fork) args.push('--fork-session')
    }
    return args.join(' ')
  },
  invoke(task, reqFile) {
    if (task === 'ask') return { text: `@${reqFile} `, enter: false }
    return { text: `/manuscriptor:${skillName(task)} ${reqFile}`, enter: true }
  },
  headless(ctx, sessionId, reqFile) {
    const h = ctx.handoffDir
    // 元の会話は変えない（--fork-session）。単発・分岐どちらも履歴に残さない（--no-session-persistence）
    return [
      'claude', '-p',
      ...modelArgs('claude', ctx),
      ...effortArgs('claude', ctx),
      ...(sessionId ? ['--resume', q(sessionId), '--fork-session'] : []),
      '--no-session-persistence',
      '--plugin-dir', q(ctx.pluginDir),
      '--add-dir', q(h), '--add-dir', q(ctx.workspace),
      '--settings', q(path.join(h, 'settings.json')),
      q(`/manuscriptor:alternatives ${reqFile}`)
    ].join(' ')
  },
  parseRuntimeInfo: parseClaudeRuntime
}

const codex: AgentProfile = {
  id: 'codex',
  label: 'Codex',
  hooks: false,
  history: true,
  command: () => 'codex',
  launch(ctx) {
    const args = ['codex']
    if (ctx.resume) args.push(ctx.resume.fork ? 'fork' : 'resume', q(ctx.resume.id))
    // Manuscriptor 経由の起動時は更新確認プロンプトを抑止する（~/.codex/config.toml は書き換えない）
    args.push('-c', q('check_for_update_on_startup=false'))
    // --add-dir で依頼・結果フォルダへ書き込むため workspace-write を明示する（read-only 既定だと起動エラーになる）
    args.push('-s', 'workspace-write')
    args.push(...modelArgs('codex', ctx), ...effortArgs('codex', ctx))
    args.push('-C', q(ctx.cwd), '--add-dir', q(ctx.handoffDir))
    if (ctx.cwd !== ctx.workspace) args.push('--add-dir', q(ctx.workspace))
    for (const [name, s] of Object.entries(ctx.mcp ?? {})) {
      args.push('-c', q(`mcp_servers.${name}.command=${JSON.stringify(s.command)}`))
      args.push('-c', q(`mcp_servers.${name}.args=${JSON.stringify(s.args)}`))
    }
    return args.join(' ')
  },
  invoke: plainInvoke,
  headless(ctx, sessionId, reqFile, resultFile) {
    // Git 管理外の原稿フォルダでも実行できるよう --skip-git-repo-check を付け、--ephemeral で会話履歴を残さない。
    // 最後の返答を -o で結果ファイルに書かせる。
    const prompt =
      `Manuscriptor からの依頼です。${skillPath(ctx, 'alternatives')} を読み、その手順に従って、依頼ファイル ${reqFile} の候補を考えてください。` +
      'このときは result のファイルには書かず、最後の返答を JSON だけにしてください。'
    if (sessionId) {
      return [
        'codex', 'exec', 'resume',
        '--skip-git-repo-check', '--ephemeral',
        '-c', q('check_for_update_on_startup=false'),
        q(sessionId),
        ...modelArgs('codex', ctx), ...effortArgs('codex', ctx),
        '-o', q(resultFile),
        q(prompt)
      ].join(' ')
    }
    return [
      'codex', 'exec',
      '--skip-git-repo-check', '--ephemeral',
      '-c', q('check_for_update_on_startup=false'),
      '-s', 'read-only',
      '-C', q(ctx.cwd),
      ...modelArgs('codex', ctx), ...effortArgs('codex', ctx),
      '-o', q(resultFile),
      q(prompt)
    ].join(' ')
  },
  detectScreen: detectCodexScreen,
  parseRuntimeInfo: parseCodexStatus
}

const antigravity: AgentProfile = {
  id: 'antigravity',
  label: 'Antigravity',
  hooks: false,
  // 会話の保存場所が分からないので、過去の会話は探さない（agy --conversation で開くことはできる）
  history: false,
  command: () => 'agy',
  launch(ctx) {
    const args = ['agy', '--add-dir', q(ctx.handoffDir)]
    args.push(...modelArgs('antigravity', ctx), ...effortArgs('antigravity', ctx))
    if (ctx.cwd !== ctx.workspace) args.push('--add-dir', q(ctx.workspace))
    if (ctx.resume) args.push('--conversation', q(ctx.resume.id))
    return args.join(' ')
  },
  invoke: plainInvoke
}

const custom: AgentProfile = {
  id: 'custom',
  label: 'カスタム',
  hooks: false,
  history: false,
  command: (ctx) => ctx.customCommand.trim().split(/\s+/)[0] || '',
  launch: (ctx) => ctx.customCommand.trim(),
  invoke: plainInvoke
}

export const PROFILES: Record<AgentId, AgentProfile> = { claude, codex, antigravity, custom }

// ---- コマンドが入っているか（Finder から起こしても分かるように、ログインシェルの PATH で探す）----

let loginPathCache: Promise<string> | null = null

/** ログインシェルの PATH（Finder から起こした Electron の PATH は短いので） */
export function loginPath(): Promise<string> {
  if (isWin) return Promise.resolve(process.env.PATH || process.env.Path || '')
  loginPathCache ??= new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh'
    execFile(shell, ['-l', '-i', '-c', 'printf "__PATH__%s" "$PATH"'], { timeout: 8000 }, (_err, stdout) => {
      const m = /__PATH__(.*)$/s.exec(String(stdout ?? ''))
      resolve(m?.[1]?.trim() || process.env.PATH || '/usr/bin:/bin')
    })
  })
  return loginPathCache
}

function onPath(cmd: string, pathVar: string): boolean {
  if (!cmd) return false
  if (isWin) {
    const exts = (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    const hasExt = /\.[a-z0-9]+$/i.test(cmd)
    const check = (base: string): boolean => {
      if (hasExt) return isFile(base)
      return isFile(base) || exts.some((e) => isFile(base + e))
    }
    if (cmd.includes('\\') || cmd.includes('/')) return check(cmd)
    return pathVar.split(path.delimiter).some((dir) => dir && check(path.join(dir, cmd)))
  }
  if (cmd.includes('/')) return isExec(cmd.replace(/^~(?=\/)/, os.homedir()))
  return pathVar.split(':').some((dir) => dir && isExec(path.join(dir, cmd)))
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function isExec(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

interface CodexCacheModel {
  slug: string
  display_name?: string
  visibility?: string
  default_reasoning_level?: string
  supported_reasoning_levels?: { effort: string }[]
}

const ALLOWED_EFFORTS: Record<'claude' | 'codex', readonly Effort[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
}

function validEfforts(id: 'claude' | 'codex', raw?: string[]): Effort[] {
  if (!raw?.length) return []
  return raw.filter((level): level is Effort => (ALLOWED_EFFORTS[id] as readonly string[]).includes(level))
}

/** Codex の既定モデルと手元のモデル一覧を読む。 */
export function codexCatalog(
  home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
): { model?: AgentInfo['model']; models?: AgentModelOption[] } {
  let configuredName: string | undefined
  let configuredEffort: string | undefined
  try {
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8').split(/^\s*\[/m, 1)[0]
    configuredName = config.match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1]
    configuredEffort = config.match(/^\s*model_reasoning_effort\s*=\s*["']([a-z]+)["']/m)?.[1]
  } catch {
    // config.toml 未作成
  }

  let catalogModels: CodexCacheModel[] = []
  try {
    const catalog = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8')) as {
      models?: CodexCacheModel[]
    }
    if (Array.isArray(catalog.models)) catalogModels = catalog.models
  } catch {
    // キャッシュ未作成・破損
  }

  const listed = catalogModels
    .filter((m) => m.slug && (m.visibility === 'list' || m.slug === configuredName))
    .map((m): AgentModelOption => {
      const efforts = validEfforts('codex', m.supported_reasoning_levels?.map((l) => l.effort))
      return {
        id: m.slug,
        label: m.display_name || m.slug,
        ...(efforts.length ? { efforts } : {}),
        ...(m.default_reasoning_level ? { defaultEffort: m.default_reasoning_level } : {})
      }
    })

  let model: AgentInfo['model']
  if (configuredName) {
    const matched = catalogModels.find((m) => m.slug === configuredName)
    const efforts = validEfforts('codex', matched?.supported_reasoning_levels?.map((l) => l.effort))
    if (efforts.length) {
      model = {
        name: configuredName,
        ...(matched?.display_name ? { label: matched.display_name } : {}),
        efforts,
        ...(configuredEffort && efforts.includes(configuredEffort as Effort) ? { configuredEffort } : {})
      }
    }
  }

  return {
    ...(model ? { model } : {}),
    ...(listed.length ? { models: listed } : {})
  }
}

/** Codex の既定モデルが分かるときだけ、手元のカタログで候補を絞る。 */
export function codexModel(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')): AgentInfo['model'] {
  return codexCatalog(home).model
}

const CLAUDE_MODEL_ALIASES: AgentModelOption[] = [
  { id: 'opus', label: 'Claude Opus (opus)' },
  { id: 'sonnet', label: 'Claude Sonnet (sonnet)' },
  { id: 'haiku', label: 'Claude Haiku (haiku)' }
]

/** Claude Code の既定モデルと代表的なエイリアス候補を返す。 */
export function claudeCatalog(
  home = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
): { model?: AgentInfo['model']; models: AgentModelOption[] } {
  let configuredName: string | undefined
  try {
    const json = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')) as { model?: string }
    if (typeof json.model === 'string' && json.model.trim()) configuredName = json.model.trim()
  } catch {
    // settings.json 未作成
  }
  const models = [...CLAUDE_MODEL_ALIASES]
  if (configuredName && !models.some((m) => m.id === configuredName)) {
    models.unshift({ id: configuredName, label: configuredName })
  }
  const model = configuredName
    ? { name: configuredName, label: models.find((m) => m.id === configuredName)?.label ?? configuredName, efforts: [...ALLOWED_EFFORTS.claude] }
    : undefined
  return { ...(model ? { model } : {}), models }
}

export async function listAgents(customCommand: string): Promise<AgentInfo[]> {
  const p = await loginPath()
  return Object.values(PROFILES).map((prof) => {
    const command = prof.command({ customCommand })
    const catalog = prof.id === 'codex' ? codexCatalog() : prof.id === 'claude' ? claudeCatalog() : {}
    return {
      id: prof.id,
      label: prof.label,
      command,
      available: onPath(command, p),
      history: prof.history,
      hooks: prof.hooks,
      autoDetect: prof.hooks || Boolean(prof.detectScreen),
      ...catalog
    }
  })
}

// ---- MAGI の MCP ----

/** MAGI（T3 Code）の設定。先に見つかったものを使う */
function magiSettingsFiles(): string[] {
  const home = os.homedir()
  return [
    process.env.MANUSCRIPTOR_MAGI_SETTINGS,
    path.join(home, 'MAGI', '.hermes-magi', 'userdata', 'settings.json'),
    path.join(home, '.t3', 'userdata', 'settings.json')
  ].filter((f): f is string => !!f)
}

interface MagiTransport {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string> | { name: string; value: string }[]
}

/** MAGI がエージェントに渡している MCP（stdio で、有効なものだけ）。無ければ null */
export function readMagiMcp(): Record<string, McpServer> | null {
  for (const file of magiSettingsFiles()) {
    let json: { mcpServers?: Record<string, { enabled?: boolean; transport?: MagiTransport }> }
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    const out: Record<string, McpServer> = {}
    for (const [name, s] of Object.entries(json.mcpServers ?? {})) {
      const t = s.transport
      if (s.enabled === false || !t || (t.type && t.type !== 'stdio') || !t.command) continue
      const env: Record<string, string> = {}
      if (Array.isArray(t.env)) for (const e of t.env) env[e.name] = e.value
      else Object.assign(env, t.env ?? {})
      out[name] = { command: t.command, args: t.args ?? [], env }
    }
    return Object.keys(out).length > 0 ? out : null
  }
  return null
}
