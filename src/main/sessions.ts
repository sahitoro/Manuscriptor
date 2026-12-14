// 過去の会話を探す。会話の記録（JSONL）の中に、原稿のパスが出てくるものを「この文書を扱った会話」とみなす。
// MAGI（T3 Code）から動かした会話も、同じ場所に記録されるので一緒に見つかる。
//
// - Claude Code: ~/.claude/projects/<フォルダ>/<会話 id>.jsonl（CLAUDE_CONFIG_DIR があればその下）
// - Codex:       ~/.codex/sessions/<年>/<月>/<日>/rollout-…-<会話 id>.jsonl（CODEX_HOME があればその下）

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AgentId, SessionInfo } from '../shared/types'

/** 新しいものから、これだけ見る */
const MAX_FILES = 400
/** これより大きい記録は読まない */
const MAX_BYTES = 64 * 1024 * 1024

const claudeProjects = (): string =>
  path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude'), 'projects')
const codexSessions = (): string =>
  path.join(process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'), 'sessions')

interface Candidate {
  agent: AgentId
  file: string
  mtime: number
  size: number
}

async function claudeFiles(): Promise<Candidate[]> {
  const out: Candidate[] = []
  const root = claudeProjects()
  const dirs = await fsp.readdir(root, { withFileTypes: true }).catch(() => [])
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    const dir = path.join(root, d.name)
    for (const f of await fsp.readdir(dir).catch(() => [] as string[])) {
      if (!f.endsWith('.jsonl')) continue
      const file = path.join(dir, f)
      const st = await fsp.stat(file).catch(() => null)
      if (st?.isFile()) out.push({ agent: 'claude', file, mtime: st.mtimeMs, size: st.size })
    }
  }
  return out
}

async function codexFiles(): Promise<Candidate[]> {
  const out: Candidate[] = []
  // 年/月/日 のフォルダを新しい順にたどり、MAX_FILES 集まったらやめる
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (out.length >= MAX_FILES) return
    const names = (await fsp.readdir(dir).catch(() => [] as string[])).sort().reverse()
    for (const n of names) {
      if (out.length >= MAX_FILES) return
      const p = path.join(dir, n)
      if (depth < 3) await walk(p, depth + 1)
      else if (n.endsWith('.jsonl')) {
        const st = await fsp.stat(p).catch(() => null)
        if (st?.isFile()) out.push({ agent: 'codex', file: p, mtime: st.mtimeMs, size: st.size })
      }
    }
  }
  await walk(codexSessions(), 0)
  return out
}

/** パスの書き方のゆれ（exFAT の NFD、Windows の \ と /、JSON の \/ など）をまとめて探す */
function needles(text: string): string[] {
  const forms = new Set([text, text.normalize('NFC'), text.normalize('NFD')])
  if (text.includes('\\')) forms.add(text.replace(/\\/g, '/'))
  for (const f of [...forms]) forms.add(JSON.stringify(f).slice(1, -1)) // JSON の中の書き方（\" や \\u など）
  return [...forms]
}

async function scan(agents: AgentId[], text: string, limit: number): Promise<SessionInfo[]> {
  const files: Candidate[] = []
  if (agents.includes('claude')) files.push(...(await claudeFiles()))
  if (agents.includes('codex')) files.push(...(await codexFiles()))
  files.sort((a, b) => b.mtime - a.mtime)
  const keys = needles(text)
  const found: SessionInfo[] = []
  for (const c of files.slice(0, MAX_FILES)) {
    if (found.length >= limit) break
    if (c.size > MAX_BYTES) continue
    const raw = await fsp.readFile(c.file, 'utf8').catch(() => '')
    if (!keys.some((k) => raw.includes(k))) continue
    const info = c.agent === 'claude' ? claudeInfo(c, raw) : codexInfo(c, raw)
    if (info) found.push(info)
  }
  return found
}

/** このファイルを扱った会話（新しい順） */
export function findSessions(file: string, agents: AgentId[]): Promise<SessionInfo[]> {
  return scan(agents, file, 30)
}

/** 依頼の id などが出てくる会話を 1 つ探す（訳した会話を後から突き止めるとき） */
export async function findSessionByText(agent: AgentId, text: string): Promise<SessionInfo | null> {
  return (await scan([agent], text, 1))[0] ?? null
}

/** 会話の記録がまだあるか。あれば SessionInfo を返す */
export async function locateSession(agent: AgentId, id: string): Promise<SessionInfo | null> {
  if (agent === 'claude') {
    const root = claudeProjects()
    for (const d of await fsp.readdir(root).catch(() => [] as string[])) {
      const file = path.join(root, d, `${id}.jsonl`)
      if (!fs.existsSync(file)) continue
      const st = fs.statSync(file)
      return claudeInfo({ agent, file, mtime: st.mtimeMs, size: st.size }, fs.readFileSync(file, 'utf8'))
    }
    return null
  }
  if (agent === 'codex') {
    const hit = (await codexFiles()).find((c) => c.file.endsWith(`${id}.jsonl`))
    return hit ? codexInfo(hit, await fsp.readFile(hit.file, 'utf8')) : null
  }
  return null
}

// ---- 記録から、フォルダと題を取り出す ----

function lines(raw: string): unknown[] {
  const out: unknown[] = []
  for (const l of raw.split('\n')) {
    if (!l) continue
    try {
      out.push(JSON.parse(l))
    } catch {
      // 書きかけの行は飛ばす
    }
  }
  return out
}

function shorten(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > 80 ? one.slice(0, 80) + '…' : one
}

const TASK_TITLE: Record<string, string> = {
  translate: '英訳',
  polish: '推敲',
  ask: '質問',
  alternatives: 'ほかの候補'
}

/** Manuscriptor の依頼で始まった会話の見出し（/manuscriptor:translate や「…skills/translate/SKILL.md を読み…」） */
function taskTitle(text: string): string | null {
  const m = /^\/?manuscriptor:(\w+)/.exec(text) ?? (text.startsWith('Manuscriptor からの依頼') ? /skills[\\/](\w+)[\\/]SKILL\.md/.exec(text) : null)
  if (!m) return null
  return `${TASK_TITLE[m[1]] ?? m[1]}（Manuscriptor の依頼から）`
}

interface ClaudeLine {
  type?: string
  cwd?: string
  customTitle?: string
  isSidechain?: boolean
  message?: { content?: unknown }
}

function claudeInfo(c: Candidate, raw: string): SessionInfo | null {
  const ls = lines(raw) as ClaudeLine[]
  const cwd = ls.find((l) => typeof l.cwd === 'string')?.cwd
  if (!cwd) return null
  let title = [...ls].reverse().find((l) => l.type === 'custom-title' && l.customTitle)?.customTitle ?? ''
  if (!title) {
    let command = ''
    for (const l of ls) {
      if (l.type !== 'user' || l.isSidechain) continue
      const content = l.message?.content
      const text = typeof content === 'string' ? content : ''
      if (text && !text.startsWith('<')) {
        title = taskTitle(text) ?? text
        break
      }
      // スラッシュコマンドで始めた会話（Manuscriptor の依頼など）は、コマンドを見出しにする
      const m = /<command-name>([^<]+)<\/command-name>/.exec(text)
      if (m && !command) command = taskTitle(m[1]) ?? m[1]
    }
    title ||= command
  }
  return {
    agent: 'claude',
    id: path.basename(c.file, '.jsonl'),
    cwd,
    title: shorten(title || '（題なし）'),
    updated: c.mtime,
    transcript: c.file
  }
}

interface CodexLine {
  type?: string
  payload?: { type?: string; id?: string; cwd?: string; role?: string; content?: { type?: string; text?: string }[] }
}

function codexInfo(c: Candidate, raw: string): SessionInfo | null {
  const ls = lines(raw) as CodexLine[]
  const meta = ls.find((l) => l.type === 'session_meta')?.payload
  if (!meta?.id || !meta.cwd) return null
  let title = ''
  for (const l of ls) {
    if (l.type !== 'response_item' || l.payload?.type !== 'message' || l.payload.role !== 'user') continue
    const text = (l.payload.content ?? []).map((p) => p.text ?? '').join(' ').trim()
    if (text && !text.startsWith('<')) {
      title = taskTitle(text) ?? text
      break
    }
  }
  return { agent: 'codex', id: meta.id, cwd: meta.cwd, title: shorten(title || '（題なし）'), updated: c.mtime, transcript: c.file }
}
