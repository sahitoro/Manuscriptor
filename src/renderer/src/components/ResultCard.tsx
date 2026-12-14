import { useMemo, useState } from 'react'
import { diffText } from '../editor/diff'
import type { AgentRequestInput, AgentStatus, FidelityReport, ResultMode } from '../../../shared/types'
import type { ApplyMode } from './Editor'

export interface Job {
  id: string
  task: AgentRequestInput['task']
  /** 結果の入れ方（届いたらすぐ置き換えるか、このカードで確かめるか） */
  mode: ResultMode
  /** 頼んだファイル（絶対パス） */
  file: string
  original: string
  /** 翻訳中に原文が書き換えられていた場合、到着時点の現在の原文 */
  conflictOriginal?: string
  /** エージェントの結果。まだなら null */
  result: string | null
  /** 原文と照らし合わせた結果（英訳・推敲） */
  check?: FidelityReport
}

const TASK_LABEL: Record<AgentRequestInput['task'], string> = {
  translate: '英訳',
  'materials-ja-en': '材料英訳',
  polish: '推敲',
  audit: '論理監査',
  ask: '質問'
}

interface Props {
  job: Job
  /** 頼んだファイルを今開いているか（開いていなければ、入れられるのはコピーだけ） */
  here: boolean
  agentStatus: AgentStatus
  setupReason?: string
  onApply: (mode: ApplyMode) => void
  onRetranslate: () => void
  onCopy: () => void
  onDiscard: () => void
}

/** 照らし合わせの結果。食い違いの候補を並べる */
function CheckView({ check }: { check: FidelityReport }) {
  if (check.status === 'clear') {
    return (
      <div className="card-check clear" title="機械の照合で、数値・化学式・番号の食い違いは見つかりませんでした。意味の正しさの保証ではありません">
        照合: 数値・化学式・番号の食い違いなし（{check.engines.join(' + ')}）
        {check.note && <span className="muted">　{check.note}</span>}
      </div>
    )
  }
  return (
    <div className={`card-check ${check.status}`}>
      <div className="card-check-head">
        原文と訳文の食い違いの候補（{check.engines.join(' + ')}）— 原文に照らして確かめてください
      </div>
      <ul>
        {check.findings.map((f, i) => (
          <li key={i} className={f.severity === 'error' ? 'err' : 'warn'}>
            <span className="sev">{f.severity === 'error' ? '要修正' : '確認'}</span>
            {f.message}
          </li>
        ))}
      </ul>
      {check.note && <div className="muted">{check.note}</div>}
    </div>
  )
}

/** 推敲の差分: 消えた語は赤い取り消し線、増えた語は緑の下線 */
function DiffView({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffText(before, after), [before, after])
  return (
    <div className="card-body diff-inline">
      {parts.map((p, i) =>
        p.kind === 'eq' ? (
          <span key={i}>{p.text}</span>
        ) : p.kind === 'del' ? (
          <del key={i} className="diff-del">
            {p.text}
          </del>
        ) : (
          <ins key={i} className="diff-add">
            {p.text}
          </ins>
        )
      )}
    </div>
  )
}

export function ResultCard({ job, here, agentStatus, setupReason, onApply, onRetranslate, onCopy, onDiscard }: Props) {
  const waiting = job.result === null
  const conflict = !waiting && job.conflictOriginal !== undefined
  /** 推敲は語の差分で見る（「そのまま」で結果だけに戻せる）。英訳は原文と訳文を並べて見る */
  const polish = job.task === 'polish'
  const diffable = job.task === 'translate' || job.task === 'materials-ja-en' || polish
  const [view, setView] = useState<'auto' | 'plain' | 'side'>('auto')
  const showDiff = polish && view !== 'plain' && view !== 'side'
  const showSide = diffable && view === 'side'

  const waitingMessage = (): string => {
    if (agentStatus === 'setup') {
      return setupReason
        ? `右のパネルで送信待ちです（${setupReason}）。確認後「確認して送る」を押してください。`
        : '右のパネルで送信待ちです。確認後「確認して送る」を押してください。'
    }
    if (agentStatus === 'starting') return 'エージェントを起動しています（準備ができしだい自動で送信します）…'
    if (agentStatus === 'stopped' || agentStatus === 'exited') return 'エージェントが停止しています。右のパネルで確認してください。'
    const base = 'エージェントが作業中です。右のパネルで進み具合が見えます。'
    return job.mode !== 'card' && here ? `${base}終わったら、そのまま本文に入れます。` : base
  }

  return (
    <div className={conflict ? 'card conflict' : waiting ? 'card waiting' : 'card'}>
      <div className="card-head">
        <span className={conflict ? 'card-task warn' : 'card-task'}>
          {conflict ? '翻訳中に原文が変更されました' : TASK_LABEL[job.task]}
        </span>
        {!conflict && (
          <span className="card-orig" title={job.original}>
            {job.original.replace(/\s+/g, ' ').slice(0, 60)}
            {job.original.length > 60 ? '…' : ''}
          </span>
        )}
        <button className="ghost" onClick={onDiscard} title="破棄">
          ×
        </button>
      </div>
      {waiting ? (
        <div className="card-body muted">{waitingMessage()}</div>
      ) : conflict ? (
        <>
          <div className="card-diff">
            <div className="diff-row">
              <span className="diff-label">依頼時</span>
              <span className="diff-text">{job.original}</span>
            </div>
            <div className="diff-row current">
              <span className="diff-label">現在</span>
              <span className="diff-text">{job.conflictOriginal}</span>
            </div>
            <div className="diff-row result">
              <span className="diff-label">訳文</span>
              <span className="diff-text">{job.result}</span>
            </div>
          </div>
          {job.check && <CheckView check={job.check} />}
          <div className="card-actions">
            {here && (
              <>
                <button className="primary" onClick={onRetranslate}>
                  現在の原文で再翻訳
                </button>
                <button onClick={() => onApply('replace')}>訳文を採用</button>
                <button onClick={() => onApply('replace-keep')} title="現在の原文を <!-- --> に残して採用">
                  原文を残して採用
                </button>
              </>
            )}
            <button onClick={onCopy}>コピー</button>
            <button className="ghost" onClick={onDiscard}>
              破棄
            </button>
          </div>
        </>
      ) : (
        <>
          {job.check && <CheckView check={job.check} />}
          {showSide && (
            <div className="card-diff">
              <div className="diff-row">
                <span className="diff-label">原文</span>
                <span className="diff-text">{job.original}</span>
              </div>
              <div className="diff-row result">
                <span className="diff-label">{polish ? '推敲後' : '訳文'}</span>
                <span className="diff-text">{job.result}</span>
              </div>
            </div>
          )}
          {showDiff && job.result !== null ? (
            <DiffView before={job.original} after={job.result} />
          ) : (
            !showSide && <div className="card-body">{job.result}</div>
          )}
          <div className="card-actions">
            {here && job.task !== 'audit' && (
              <>
                <button className="primary" onClick={() => onApply('replace')}>
                  置き換える
                </button>
                <button onClick={() => onApply('replace-keep')} title="原文を <!-- --> に残して置き換える">
                  原文を残して置き換える
                </button>
                <button onClick={() => onApply('below')}>後ろに足す</button>
              </>
            )}
            <button onClick={onCopy}>コピー</button>
            {diffable && (
              <>
                {polish && (
                  <button
                    className={showDiff ? 'toggle on' : 'toggle'}
                    onClick={() => setView(showDiff ? 'plain' : 'auto')}
                    title="消えた語（赤）と増えた語（緑）を本文の形で見る"
                  >
                    差分
                  </button>
                )}
                <button
                  className={showSide ? 'toggle on' : 'toggle'}
                  onClick={() => setView(showSide ? (polish ? 'auto' : 'plain') : 'side')}
                  title="原文と結果を上下に並べて見る"
                >
                  並べて見る
                </button>
              </>
            )}
            {job.task === 'audit' && (
              <button className="ghost" onClick={onDiscard}>
                閉じる
              </button>
            )}
            {!here && job.task !== 'audit' && <span className="muted">別のファイルへの依頼です</span>}
          </div>
        </>
      )}
    </div>
  )
}
