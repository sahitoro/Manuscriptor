import { useEffect, useRef, useState } from 'react'
import type { Candidate } from '../../../shared/types'

/**
 * 英単語の「ほかの候補」の窓の状態。
 * - checking: 訳したときの会話を探している
 * - history: 見つかった会話の続き（分岐）で、候補を作っている
 * - direct: 裏で単発実行して候補を作っている
 * - none: 会話が見つからず、裏実行もできない。新しい会話で聞くかを選ぶ
 * - chat: 新しい会話（右のパネル）で候補を作っている
 * - ready: 候補が届いた
 * - error: うまくいかなかった
 */
export type CandPhase = 'checking' | 'history' | 'direct' | 'none' | 'chat' | 'ready' | 'error'

export interface CandState {
  key: string
  word: string
  left: number
  top: number
  phase: CandPhase
  /** 結果を待っている依頼の id */
  reqId: string | null
  /** 元の会話の見出し */
  session: string | null
  reason: string | null
  items: Candidate[]
  startedAt: number
}

interface Props {
  st: CandState
  onPick: (c: Candidate) => void
  onNewChat: () => void
  onAddGlossary?: (word: string) => void
  onClose: () => void
}

export function CandidatesPopover({ st, onPick, onNewChat, onAddGlossary, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [, tick] = useState(0)

  // 待っている間、経った秒を出す
  useEffect(() => {
    if (st.phase !== 'history' && st.phase !== 'direct' && st.phase !== 'chat' && st.phase !== 'checking') return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [st.phase])

  // 外を押す・Esc で閉じる
  useEffect(() => {
    const down = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      if (st.phase === 'ready' && /^[1-9]$/.test(e.key)) {
        const c = st.items[Number(e.key) - 1]
        if (c) {
          e.preventDefault()
          onPick(c)
        }
      }
    }
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [onClose, onPick, st.phase, st.items])

  const secs = Math.round((Date.now() - st.startedAt) / 1000)

  return (
    <div className="cand" ref={ref} style={{ left: Math.max(st.left - 12, 8), top: st.top + 6 }}>
      <div className="cand-head">
        <span className="cand-word">{st.word}</span>
        <span className="cand-sub">のほかの候補</span>
        <span className="spacer" />
        <button className="ghost" onClick={onClose} title="閉じる（Esc）">
          ×
        </button>
      </div>

      {st.phase === 'checking' && <div className="cand-note">訳したときの会話を探しています…</div>}

      {(st.phase === 'history' || st.phase === 'direct' || st.phase === 'chat') && (
        <div className="cand-note">
          <span className="spinner" />
          {st.phase === 'history' ? (
            <>
              訳したときの会話{st.session ? `「${st.session}」` : ''}の続きで考えています（{secs} 秒）
              <div className="cand-faint">元の会話は変えずに聞いています</div>
            </>
          ) : st.phase === 'direct' ? (
            <>
              ほかの候補を考えています（{secs} 秒）
              <div className="cand-faint">右のパネルの会話は変えずに裏で聞いています</div>
            </>
          ) : (
            <>右のパネルの新しい会話で考えています（{secs} 秒）</>
          )}
        </div>
      )}

      {st.phase === 'ready' && (
        <ul className="cand-list">
          {st.items.map((c, i) => (
            <li key={i}>
              <button onClick={() => onPick(c)}>
                <span className="cand-num">{i + 1}</span>
                <span className="cand-body">
                  <span className="cand-text">
                    {c.replace && c.replace !== st.word ? (
                      <>
                        <s>{c.replace}</s> → {c.text}
                      </>
                    ) : (
                      c.text
                    )}
                  </span>
                  {c.note && <span className="cand-why">{c.note}</span>}
                </span>
              </button>
            </li>
          ))}
          {st.items.length === 0 && <li className="cand-note">候補が読めませんでした</li>}
        </ul>
      )}

      {(st.phase === 'none' || st.phase === 'error') && (
        <div className="cand-note">
          <div className={st.phase === 'error' ? 'cand-error' : ''}>{st.reason}</div>
        </div>
      )}

      {(st.phase === 'none' || st.phase === 'error' || st.phase === 'ready') && (
        <div className="cand-foot">
          <button className={st.phase === 'ready' ? 'ghost' : 'primary'} onClick={onNewChat}>
            新しい会話を始めて候補を出す
          </button>
          {onAddGlossary && (
            <button className="ghost" onClick={() => onAddGlossary(st.word)} title=".manuscriptor/glossary.md に登録">
              用語集に登録
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** alternatives スキルの結果（JSON。```json で囲まれていることもある）から候補を取り出す */
export function parseCandidates(text: string): Candidate[] {
  const start = text.indexOf('{')
  const startArr = text.indexOf('[')
  const candidates: string[] = []
  if (start >= 0) candidates.push(text.slice(start, text.lastIndexOf('}') + 1))
  if (startArr >= 0) candidates.push(text.slice(startArr, text.lastIndexOf(']') + 1))
  for (const raw of candidates) {
    try {
      const json = JSON.parse(raw) as { candidates?: unknown } | unknown[]
      const list = Array.isArray(json) ? json : Array.isArray(json.candidates) ? json.candidates : null
      if (!list) continue
      return list
        .filter((c): c is Candidate => !!c && typeof (c as Candidate).text === 'string')
        .map((c) => ({ replace: typeof c.replace === 'string' && c.replace ? c.replace : undefined, text: c.text, note: String(c.note ?? '') }))
        .slice(0, 5)
    } catch {
      // 次の形を試す
    }
  }
  return []
}
