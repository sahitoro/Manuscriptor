// 本文と SI の整合チェックの結果（中央の下に出す）
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConsistencyIssue, ConsistencyResult, ConsistencySeverity } from '../../../shared/types'

const api = window.manuscriptor

const SEVERITY_LABEL: Record<ConsistencySeverity, string> = { error: '食い違い', warn: '要確認', info: '参考' }

interface Props {
  /** 開くたび・メニューをもう一度選ぶたびに変わる値（変わったら調べ直す） */
  refreshKey: number
  /** 調べる前の保存（書き途中の内容も調べるため）。false なら調べない */
  beforeCheck: () => Promise<boolean>
  /** 場所（相対パスと行）を押したとき */
  onJump: (rel: string, line: number) => void
  onClose: () => void
}

export function ConsistencyPanel({ refreshKey, beforeCheck, onJump, onClose }: Props) {
  const [result, setResult] = useState<ConsistencyResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const seq = useRef(0)

  const run = useCallback(async () => {
    const mine = ++seq.current
    setBusy(true)
    setFailed(null)
    try {
      if (!(await beforeCheck())) {
        if (mine === seq.current) setFailed('保存できていないので、調べていません')
        return
      }
      const r = await api.consistency.check()
      if (mine === seq.current) setResult(r)
    } catch (e) {
      if (mine === seq.current) setFailed((e as Error).message)
    } finally {
      if (mine === seq.current) setBusy(false)
    }
  }, [beforeCheck])

  useEffect(() => {
    void run()
    // run は beforeCheck が変わるたびに作り直されるので、依存に入れず refreshKey だけで調べ直す
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  const count = (s: ConsistencySeverity): number => result?.issues.filter((i) => i.severity === s).length ?? 0

  return (
    <div className="consistency-panel">
      <div className="consistency-head">
        <span className="consistency-title">本文と SI の整合チェック</span>
        {result && (
          <span className="consistency-sum">
            {result.fileCount} ファイル ／ 食い違い {count('error')} ・ 要確認 {count('warn')} ・ 参考 {count('info')}
          </span>
        )}
        <span className="spacer" />
        <button onClick={() => void run()} disabled={busy}>
          {busy ? '調べています…' : 'もう一度調べる'}
        </button>
        <button onClick={onClose}>閉じる</button>
      </div>
      <div className="consistency-body">
        {failed && <p className="consistency-empty">{failed}</p>}
        {!failed && result && result.issues.length === 0 && (
          <p className="consistency-empty">食い違いも書き漏れも見つかりませんでした（見つけられる形のものだけを調べています）。</p>
        )}
        {result?.errors.map((e) => (
          <p key={e} className="consistency-empty">
            読めませんでした: {e}
          </p>
        ))}
        {result?.issues.map((it, n) => (
          <IssueRow key={n} issue={it} onJump={onJump} />
        ))}
      </div>
    </div>
  )
}

function IssueRow({ issue, onJump }: { issue: ConsistencyIssue; onJump: (rel: string, line: number) => void }) {
  return (
    <div className={`consistency-issue sev-${issue.severity}`}>
      <span className="consistency-badge">{SEVERITY_LABEL[issue.severity]}</span>
      <div className="consistency-main">
        <div className="consistency-msg">{issue.message}</div>
        <div className="consistency-refs">
          {issue.refs.map((r, i) => (
            <button key={i} className="consistency-ref" onClick={() => onJump(r.rel, r.line)} title={r.excerpt}>
              <span className="consistency-where">
                {r.rel}:{r.line}
              </span>
              <span className="consistency-excerpt">{r.excerpt}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
