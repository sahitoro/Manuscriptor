import { dialog } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'

const exe = process.env.RESHIKI_EXE || (process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA!, 'Programs', 'ReShiki', 'reshiki.exe')
  : process.platform === 'darwin' ? '/Applications/ReShiki.app/Contents/MacOS/reshiki' : 'reshiki')
const formats = new Map(Object.entries({
  rsk: 'reshiki', reshiki: 'reshiki', moruno: 'reshiki', smi: 'smiles', smiles: 'smiles',
  cdxml: 'cdxml', cdx: 'cdx', mol: 'mol', rxn: 'rxn', rsmi: 'rsmi', inchi: 'inchi'
}))
let preview: { file: string; token: string; data: Buffer; png: Buffer; ext: string } | undefined

export async function chemistry(file: string, action: string, input = '') {
  const dir = path.dirname(file)
  if (action === 'insert') {
    const item = preview
    if (!item || item.file !== file || item.token !== input) throw Error('プレビューを更新してください')
    const name = 'reshiki-' + randomUUID() + '.' + item.ext
    const dest = path.join(dir, name)
    await fs.writeFile(dest, item.data, { flag: 'wx' })
    try { await fs.writeFile(dest + '.png', item.png, { flag: 'wx' }) }
    catch (e) { await fs.unlink(dest); throw e }
    return { link: '![構造式](' + name + '.png)' }
  }

  let source = ''
  if (action === 'refresh' || (action === 'launch' && input)) {
    if (!/^reshiki-[0-9a-f-]{36}\.[a-z]+$/.test(input) || !formats.has(path.extname(input).slice(1))) {
      throw Error('構造式の元ファイル名が不正です')
    }
    source = path.join(dir, input)
    if (!(await fs.lstat(source)).isFile()) throw Error('元ファイルを確認してください')
  }
  if (action === 'launch') {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe, source ? [source] : [], { detached: true, stdio: 'ignore' })
      child.once('error', reject)
      child.once('spawn', () => { child.unref(); resolve() })
    })
    return {}
  }
  if (action === 'load') {
    const result = await dialog.showOpenDialog({ filters: [{ name: '構造式', extensions: [...formats.keys()] }] })
    if (result.canceled) return {}
    source = result.filePaths[0]
  }
  if (!source && action !== 'smiles') throw Error('構造式を選んでください')
  const ext = source ? path.extname(source).slice(1).toLowerCase() : 'smi'
  const format = formats.get(ext)
  if (!format) throw Error('未対応の形式です')
  if (source && (await fs.stat(source)).size > 20 * 1024 * 1024) throw Error('20 MB 以下のファイルを選んでください')
  const data = source ? await fs.readFile(source) : Buffer.from(input.trim())
  const png = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(exe, ['--cli', 'convert', '-', '--from', format, '--to', 'png'],
      { windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer' },
      (err, out, stderr) => {
        if (err || out.toString('ascii', 1, 4) !== 'PNG') reject(Error(stderr.toString().slice(0, 400) || err?.message || '変換失敗'))
        else resolve(out)
      })
    child.stdin?.on('error', reject).end(data)
  })
  const token = randomUUID()
  preview = { file, token, data, png, ext }
  return { token, png: 'data:image/png;base64,' + png.toString('base64'),
    smiles: format === 'smiles' ? data.toString().trim() : '' }
}
