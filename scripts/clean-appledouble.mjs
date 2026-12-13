// exFAT などの外付けドライブでは、macOS が拡張属性の代わりに `._名前` のファイル（AppleDouble）を作る。
// .git の中にもでき、git が `non-monotonic index .git/objects/pack/._pack-….idx` などと言い出す。
// 中身の頭が AppleDouble の印（00 05 16 07）のものだけを消す。node_modules は見ない。
//
//   npm run clean:appledouble          # リポジトリ全体（.git と reference/ を含む）
//   node scripts/clean-appledouble.mjs <dir>…

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MAGIC = Buffer.from([0x00, 0x05, 0x16, 0x07])
const SKIP = new Set(['node_modules'])

function isAppleDouble(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const head = Buffer.alloc(4)
    return fs.readSync(fd, head, 0, 4, 0) === 4 && head.equals(MAGIC)
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * 消す。macOS の exFAT（fskit）では、readdir が NFD で返す名前（濁点のあるかななど）を
 * unlink は受け付けず、NFC にすると消せる（2026-12-12 に確かめた）。両方を試す。
 */
function unlink(dir, name) {
  for (const n of new Set([name, name.normalize('NFC')])) {
    try {
      fs.unlinkSync(path.join(dir, n))
      return true
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  return false
}

/** dir の下の AppleDouble を消し、消した数を返す */
export function cleanAppleDouble(dir) {
  let removed = 0
  const visit = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, ent.name)
      if (ent.isDirectory()) {
        if (!SKIP.has(ent.name)) visit(abs)
      } else if (ent.isFile() && ent.name.startsWith('._') && isAppleDouble(abs)) {
        if (unlink(d, ent.name)) removed++
      }
    }
  }
  if (fs.existsSync(dir)) visit(dir)
  return removed
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const dirs = process.argv.length > 2 ? process.argv.slice(2) : [root]
  const removed = dirs.reduce((n, d) => n + cleanAppleDouble(path.resolve(d)), 0)
  console.log(`AppleDouble を ${removed} 個消しました`)
}
