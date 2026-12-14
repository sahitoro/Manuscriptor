// 変更履歴: 開いているファイルに入れた訳文・推敲の記録を新しい順に並べ、段落ごとに原文へ戻す。
// 戻すのは、本文の中で訳文を探して原文に置き換える通常の編集（⌘Z で取り消せる）。

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Provenance } from '../../../shared/types'
import { mod, modShift } from '../platform'
import type { EditorHandle } from './Editor'

const api = window.manuscriptor

const TASK_LABEL: Record<NonNullable<Provenance['task']>, string> = {
  translate: '英訳',
  'materials-ja-en': '材料英訳',
  polish: '推敲',
  audit: '論理監査',
  ask: '質問'
}

interface Props {
  /** 開いているファイル（絶対パス）。無ければ null */
  file: string | null
  editor: EditorHandle | null
  /** 本文が変わるたびに別の値になるもの（本文に訳文があるかを確かめ直す合図） */
  version: unknown
  /** 記録が増えたかもしれない合図（結果を入れるたびに変わる値） */
  refreshKey: unknown
  onClose: () => void
  onMessage: (msg: string) => void
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

function when(t: number | undefined): string {
  if (!t) return '時刻なし'
  const d = new Date(t)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function HistoryPanel({ file, editor, version, refreshKey, onClose, onMessage }: Props) {
  const [entries, setEntries] = useState<Provenance[]>([])

  useEffect(() => {
    if (!file) {
      setEntries([])
      return
    }
    let alive = true
    // 結果を入れた直後は記録の保存が少し遅れることがあるので、待ってから読む
    const t = setTimeout(() => {
      void api.provenance.list(file).then((l) => alive && setEntries(l))
    }, 300)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [file, refreshKey])

  // 新しい順。時刻の無い古い記録は後ろへ
  const sorted = useMemo(() => [...entries].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)), [entries])

  // 本文にいまある訳文（編集で変わっていれば、記録より今の形を使う）
  const rows = useMemo(() => {
    void version
    const now = new Map((editor?.translations() ?? []).map((t) => [t.id, t.text]))
    return sorted.map((e) => {
      const text = now.get(e.id) ?? e.text
      const loc = editor && text ? editor.find(text) : null
      return { e, text, loc }
    })
  }, [sorted, editor, version])

  const revert = useCallback(
    (e: Provenance, text: string) => {
      if (!editor) return
      // 押した時点の本文で探し直す（表示のあとに書き換えられていることもある）
      const loc = editor.find(text)
      if (!loc) {
        onMessage('本文に訳文が見つかりません（書き換えられたようです）')
        return
      }
      if (editor.replaceText(loc.from, loc.to, e.source)) onMessage(`原文に戻しました（${mod('Z')} で取り消せます）`)
    },
    [editor, onMessage]
  )

  const go = useCallback(
    (text: string) => {
      const loc = editor?.find(text)
      if (loc) editor?.reveal(loc.from, loc.to)
      else onMessage('本文に訳文が見つかりません')
    },
    [editor, onMessage]
  )

  return (
    <div className="history-panel">
      <div className="history-head">
        <span className="history-title">変更履歴</span>
        <span className="muted">{file ? `${rows.length} 件（新しい順）` : 'ファイルを開いてください'}</span>
        <span className="spacer" />
        <button className="ghost" onClick={onClose} title={`閉じる（${modShift('Y')}）`}>
          ×
        </button>
      </div>
      <div className="history-list">
        {file && rows.length === 0 && (
          <div className="muted history-empty">このファイルには、まだ本文に入れた訳文・推敲の記録がありません。</div>
        )}
        {rows.map(({ e, text, loc }) => (
          <div key={e.id} className={loc ? 'history-row' : 'history-row gone'}>
            <div className="history-meta">
              <span className="history-when">{when(e.createdAt)}</span>
              <span className="history-task">{e.task ? TASK_LABEL[e.task] : '訳文'}</span>
            </div>
            <div className="history-text" title={`原文: ${e.source}\n\n訳文: ${text}`}>
              <span className="history-src">{clip(e.source, 60)}</span>
              <span className="history-arrow">→</span>
              <span className="history-dst">{clip(text, 60)}</span>
              {!loc && <span className="history-note">本文に見つかりません（書き換えたか、取り消しました）</span>}
            </div>
            <div className="history-actions">
              <button disabled={!loc} onClick={() => revert(e, text)} title={`本文の訳文を、原文に置き換える（${mod('Z')} で取り消せます）`}>
                原文に戻す
              </button>
              <button disabled={!loc} onClick={() => go(text)} title="本文のその場所へ移動する">
                その場所へ
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
