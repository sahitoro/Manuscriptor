import { useEffect, useState } from 'react'
import type { ExportCheck, ExportFormat } from '../../../shared/types'
import { revealLabel } from '../platform'

const api = window.manuscriptor

const FORMATS: { id: ExportFormat; label: string; note: string }[] = [
  { id: 'docx', label: 'Word（.docx）', note: '投稿システムに出す・共著者に回す' },
  { id: 'pdf', label: 'PDF', note: 'LaTeX で組む' },
  { id: 'latex', label: 'LaTeX（.tex）', note: 'ジャーナルのテンプレートに流し込む元' }
]

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}

interface Props {
  /** 書き出す原稿（絶対パス） */
  file: string
  /** 書き出す前に、未保存の変更を保存する。進んでよいときだけ true */
  beforeRun: () => Promise<boolean>
  onClose: () => void
}

export function ExportDialog({ file, beforeRun, onClose }: Props) {
  const [info, setInfo] = useState<ExportCheck | null>(null)
  const [format, setFormat] = useState<ExportFormat>('docx')
  const [csl, setCsl] = useState<string | null>(null)
  const [refDoc, setRefDoc] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void api.export.check(file).then((c) => {
      if (!alive) return
      setInfo(c)
      setFormat(c.format)
      setCsl(c.csl)
      setRefDoc(c.referenceDoc)
    })
    return () => {
      alive = false
    }
  }, [file])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const pick = async (kind: 'csl' | 'reference-doc'): Promise<void> => {
    const p = await api.export.pick(kind)
    if (p) (kind === 'csl' ? setCsl : setRefDoc)(p)
  }
  const clear = (kind: 'csl' | 'reference-doc'): void => {
    void api.export.clear(kind)
    ;(kind === 'csl' ? setCsl : setRefDoc)(null)
  }

  const go = async (): Promise<void> => {
    setError(null)
    setDone(null)
    setBusy(true)
    try {
      if (!(await beforeRun())) {
        setError('保存できなかったので、書き出しを止めました。')
        return
      }
      const r = await api.export.run({ file, format, csl, referenceDoc: format === 'docx' ? refDoc : null })
      if (r.ok && r.output) setDone(r.output)
      else if (!r.canceled) setError(r.error ?? '書き出せませんでした。')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const noPandoc = info !== null && info.pandoc === null
  const noLatex = info !== null && format === 'pdf' && info.latex === null
  const fm = info?.frontmatter

  return (
    <div className="exp-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="exp-box" role="dialog" aria-label="書き出す">
        <div className="exp-head">
          <b>書き出す</b>
          <span className="exp-file">{baseName(file)}</span>
          <button className="exp-x" onClick={onClose} disabled={busy} aria-label="閉じる">
            ×
          </button>
        </div>

        {info === null ? (
          <div className="exp-note">確かめています…</div>
        ) : (
          <>
            {noPandoc && (
              <div className="exp-warn">
                Pandoc が見つかりません。<code>brew install pandoc</code>（または{' '}
                <a href="https://pandoc.org/installing.html" target="_blank" rel="noreferrer">
                  https://pandoc.org/installing.html
                </a>
                ）で入れてください。入れたあと、アプリを起こし直してください。
              </div>
            )}
            {!noPandoc && noLatex && (
              <div className="exp-warn">
                PDF には LaTeX も要ります（例: <code>brew install --cask mactex-no-gui</code> か{' '}
                <code>brew install tectonic</code>）。入れたあと、アプリを起こし直してください。
              </div>
            )}

            <div className="exp-row">
              <div className="exp-label">形式</div>
              <div className="exp-formats">
                {FORMATS.map((f) => (
                  <label key={f.id} className={format === f.id ? 'exp-fmt on' : 'exp-fmt'}>
                    <input type="radio" name="exp-format" checked={format === f.id} onChange={() => setFormat(f.id)} />
                    <span>{f.label}</span>
                    <small>{f.note}</small>
                  </label>
                ))}
              </div>
            </div>

            <div className="exp-row">
              <div className="exp-label">引用の書き方（CSL）</div>
              <div className="exp-pick">
                {fm?.csl ? (
                  <span className="exp-note">原稿の先頭に csl の指定があるので、それを使います。</span>
                ) : (
                  <>
                    <span className={csl ? 'exp-path' : 'exp-path none'} title={csl ?? ''}>
                      {csl ? baseName(csl) : '指定なし（Pandoc の標準の書き方）'}
                    </span>
                    <button onClick={() => void pick('csl')}>選ぶ…</button>
                    {csl && <button onClick={() => clear('csl')}>外す</button>}
                  </>
                )}
              </div>
              <div className="exp-hint">
                投稿先の書き方のファイル（例: ACS・RSC）。{' '}
                <a href="https://www.zotero.org/styles" target="_blank" rel="noreferrer">
                  zotero.org/styles
                </a>{' '}
                で見つかります。
              </div>
            </div>

            {format === 'docx' && (
              <div className="exp-row">
                <div className="exp-label">Word の参照テンプレート</div>
                <div className="exp-pick">
                  <span className={refDoc ? 'exp-path' : 'exp-path none'} title={refDoc ?? ''}>
                    {refDoc ? baseName(refDoc) : '指定なし（Pandoc の標準の見た目）'}
                  </span>
                  <button onClick={() => void pick('reference-doc')}>選ぶ…</button>
                  {refDoc && <button onClick={() => clear('reference-doc')}>外す</button>}
                </div>
                <div className="exp-hint">投稿先の .docx のひな形。フォント・見出し・余白をそこから借ります。</div>
              </div>
            )}

            <div className="exp-row">
              <div className="exp-label">文献</div>
              <div className="exp-note">
                {fm?.bibliography
                  ? '原稿の先頭に bibliography の指定があるので、それを使います。'
                  : info.bibliography.length
                    ? `${info.bibliography.join('・')} を使います。`
                    : '.bib は見つかりませんでした（引用は処理しません）。'}
              </div>
            </div>

            {info.pandoc && (
              <div className="exp-hint">
                Pandoc {info.pandoc.version}
                {format === 'pdf' && info.latex ? `・${info.latex}` : ''}。原稿のファイルは書き換えません。
                {format !== 'docx' && ' 化学式の \\ce は LaTeX（mhchem）に任せます。'}
                {format === 'docx' && ' 化学式の \\ce は、書き出す前に H₂O のような文字に直します。'}
              </div>
            )}

            {error && <pre className="exp-error">{error}</pre>}
            {done && (
              <div className="exp-done">
                書き出しました: <span className="exp-path">{baseName(done)}</span>
                <button onClick={() => api.export.reveal(done)}>{revealLabel}</button>
              </div>
            )}

            <div className="exp-foot">
              <button onClick={onClose} disabled={busy}>
                閉じる
              </button>
              <button className="primary" onClick={() => void go()} disabled={busy || noPandoc || noLatex}>
                {busy ? '書き出しています…' : '書き出す'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
