import type { AgentId } from './types'

const levels = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export const EFFORTS = {
  claude: levels,
  codex: [...levels, 'ultra', 'persistent'],
  antigravity: ['none', ...levels],
  custom: []
} as const satisfies Record<AgentId, readonly string[]>

export type Effort = 'default' | (typeof EFFORTS)[AgentId][number]
export type AgentEfforts = Record<AgentId, Effort>
export type AgentModels = Record<AgentId, string>

/** 古い設定・不正な値は CLI 既定に戻す。任意の文字列を起動コマンドに入れない。 */
export function normalizeEfforts(raw?: Partial<AgentEfforts>): AgentEfforts {
  const read = (id: AgentId): Effort => {
    const value = raw?.[id]
    return EFFORTS[id].find((level) => level === value) ?? 'default'
  }
  return { claude: read('claude'), codex: read('codex'), antigravity: read('antigravity'), custom: 'default' }
}

/** モデル名を正規化する。空文字は CLI 既定。制御文字や空白だけの値は既定に戻す。 */
export function normalizeModels(raw?: Partial<AgentModels>): AgentModels {
  const read = (id: AgentId): string => {
    if (id === 'custom') return ''
    const value = raw?.[id]
    if (typeof value !== 'string') return ''
    const trimmed = value.trim()
    return /[\r\n\0]/.test(trimmed) ? '' : trimmed
  }
  return { claude: read('claude'), codex: read('codex'), antigravity: read('antigravity'), custom: '' }
}
