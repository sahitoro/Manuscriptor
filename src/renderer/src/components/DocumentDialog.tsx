import { useEffect, useRef, useState } from 'react'

const api = window.manuscriptor.file
type Props = {
  mode: 'history' | 'chemistry'
  file: string
  source: string
  close: () => void
  apply: (text: string) => void
}

export default function DocumentDialog({ mode, file, source, close, apply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [entries, setEntries] = useState<{id: string; time: number}[]>([])
  const [version, setVersion] = useState<string>()
  const [smiles, setSmiles] = useState('')
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.chemistry>>>({})
  const history = mode === 'history'

  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await task() }
    catch (e) { setError(String(e).includes('ENOENT') && !history
      ? 'ReShiki または元の構造式ファイルが見つかりません。インストール先とファイルを確認してください。' : String(e)) }
    finally { setBusy(false) }
  }
  function chem(action: Parameters<typeof api.chemistry>[1]) {
    void run(async () => {
      const result = await api.chemistry(file, action, action === 'insert' ? preview.token :
        action === 'smiles' ? smiles : source)
      if (result.png) {
        setPreview(result)
        setSmiles(result.smiles || '')
      }
      if (result.link && dialog.current?.open) apply(result.link)
    })
  }

  useEffect(() => {
    dialog.current?.showModal()
    if (history) void run(async () => {
      const result = await api.history(file)
      setEntries(result.entries)
      if (result.error) setError(result.error)
      if (result.entries.length) setVersion(await api.version(file, result.entries[0].id))
    })
    else if (source) chem('refresh')
  }, [])

  return <dialog ref={dialog} className="insert-picker doc-tool" onCancel={close}>
    <header><strong>{history ? '編集履歴' : '構造式 · ReShiki'}</strong>
      <button onClick={close} aria-label="閉じる">×</button></header>
    {history ? <>
      <small>この端末に保存した Git 履歴です。復元すると、選んだ版が新しい編集として保存されます。</small>
      {entries.length ? <>
        <select aria-label="保存日時" disabled={busy} onChange={e => {
          const id = e.target.value
          setVersion(undefined)
          void run(async () => setVersion(await api.version(file, id)))
        }}>
          {entries.map(({id, time}, i) => <option key={id} value={id}>
            {i === 0 ? '最新 · ' : ''}{new Date(time).toLocaleString('ja-JP')} · {id.slice(0, 7)}
          </option>)}
        </select>
        <textarea readOnly aria-label="過去の原稿" value={version ?? ''} />
        <button className="restore" disabled={busy || version === undefined}
          onClick={() => apply(version!)}>この版を復元</button>
      </> : !busy && !error && <p>最初の編集を保存すると、ここに履歴が表示されます。</p>}
    </> : <>
      <small>ReShiki で描いて保存し、ファイルを選択してください。SMILES からも作成できます。</small>
      <div>
        <button disabled={busy} onClick={() => chem('launch')}>{source ? '元ファイルを開く' : 'ReShiki を起動'}</button>
        <button disabled={busy} onClick={() => chem('load')}>ファイルを選択</button>
        {source && <button disabled={busy} onClick={() => chem('refresh')}>再読み込み</button>}
      </div>
      <div><input placeholder="SMILES 例  CCO" value={smiles} disabled={busy} maxLength={20000}
        onChange={e => { setSmiles(e.target.value); setPreview({}) }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && smiles.trim()) chem('smiles') }}/>
        <button className="convert" disabled={busy || !smiles.trim()} onClick={() => chem('smiles')}>プレビュー</button></div>
      {preview.png && <img src={preview.png} alt="構造式のプレビュー" />}
      <small>原稿と同じフォルダに元データと PNG を保存します。</small>
      <button className="add-structure" disabled={busy || !preview.token} onClick={() => chem('insert')}>
        {source ? '構造式を置換' : '構造式を挿入'}</button>
    </>}
    {busy && <small>処理中…</small>}
    {error && <p role="alert">{error}</p>}
  </dialog>
}
