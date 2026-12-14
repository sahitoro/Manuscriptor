// Word (.docx) を Markdown (.md) に変換して原稿フォルダへ取り込む。
// - Pandoc で本文・見出し・表・数式（OMML → LaTeX）・脚注・画像を変換する
// - Pandoc が落としやすい Word のテキストボックス（w:txbxContent）やコメント（word/comments.xml）を
//   .docx（ZIP）から直接抽出して、落ちた分を引用ブロック・コメントとして確実に残す

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { DocxImportResult } from '../shared/types'
import { withPath } from './agents'
import { findTools, lastLines, PANDOC_MISSING } from './export'

const IMPORT_TIMEOUT_MS = 120000

// ---- 最小限の ZIP エントリ読み取り（外部ライブラリ不要） ----

function readZipEntry(buf: Buffer, targetName: string): Buffer | null {
  // End of Central Directory (EOCD) を末尾から探す
  const minPos = Math.max(0, buf.length - 65557)
  let eocd = -1
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null
  const cdCount = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  let pos = cdOffset
  for (let idx = 0; idx < cdCount && pos + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOffset = buf.readUInt32LE(pos + 42)
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen
    if (name !== targetName) continue
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) return null
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lNameLen + lExtraLen
    const slice = buf.subarray(dataStart, dataStart + compSize)
    if (method === 0) return Buffer.from(slice)
    if (method === 8) {
      try {
        return zlib.inflateRawSync(slice)
      } catch {
        return null
      }
    }
    return null
  }
  return null
}

function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
}

function xmlParagraphsToLines(xml: string): string[] {
  const lines: string[] = []
  for (const pm of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const pXml = pm[1]
    const parts: string[] = []
    for (const tm of pXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g)) {
      if (tm[0].startsWith('<w:tab')) parts.push('\t')
      else if (tm[0].startsWith('<w:br')) parts.push('\n')
      else parts.push(decodeXml(tm[1]))
    }
    const line = parts.join('').replace(/[ \t]+/g, ' ').trim()
    if (line) lines.push(line)
  }
  return lines
}

/** .docx の word/document.xml からテキストボックス（w:txbxContent）の中身を抽出する */
export function extractDocxTextBoxes(docxBuf: Buffer): string[][] {
  const docXml = readZipEntry(docxBuf, 'word/document.xml')?.toString('utf8')
  if (!docXml) return []
  const boxes: string[][] = []
  const seen = new Set<string>()
  // Word は互換のため mc:AlternateContent 内に DrawingML と VML の両方で同じテキストボックスを二重に持つことがあるため重複排除する
  for (const m of docXml.matchAll(/<w:txbxContent\b[^>]*>([\s\S]*?)<\/w:txbxContent>/g)) {
    const lines = xmlParagraphsToLines(m[1])
    if (lines.length === 0) continue
    const sig = lines.join('\n').replace(/\s+/g, ' ').trim()
    if (!sig || seen.has(sig)) continue
    seen.add(sig)
    boxes.push(lines)
  }
  return boxes
}

/** .docx の word/comments.xml からレビューコメントを抽出する */
export function extractDocxComments(docxBuf: Buffer): { author: string; text: string }[] {
  const xml = readZipEntry(docxBuf, 'word/comments.xml')?.toString('utf8')
  if (!xml) return []
  const out: { author: string; text: string }[] = []
  for (const m of xml.matchAll(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g)) {
    const attrs = m[1]
    const author = decodeXml(/w:author="([^"]*)"/.exec(attrs)?.[1] ?? '').trim()
    const lines = xmlParagraphsToLines(m[2])
    const text = lines.join(' ').trim()
    if (text) out.push({ author, text })
  }
  return out
}

function normSnippet(s: string): string {
  return s.replace(/[*_`\\#>\[\]()~]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Pandoc 出力の Markdown に、取りこぼしたテキストボックスとコメントを補完し、画像パスを相対化する */
export function postprocessDocxMarkdown(
  md: string,
  opts: {
    mediaDirAbs: string
    mdDirAbs: string
    textBoxes: string[][]
    comments: { author: string; text: string }[]
  }
): { markdown: string; appendedBoxes: number; appendedComments: number } {
  let out = md.replace(/\r\n/g, '\n')

  // 画像の絶対パスを Markdown からの相対パス（/ 区切り）に整える
  const mediaRel = path.relative(opts.mdDirAbs, opts.mediaDirAbs).split(path.sep).join('/')
  const absPosix = opts.mediaDirAbs.split(path.sep).join('/')
  const absWin = opts.mediaDirAbs.replace(/\\/g, '\\\\')
  for (const prefix of [opts.mediaDirAbs, absPosix, absWin]) {
    if (prefix) out = out.split(prefix).join(mediaRel)
  }
  // Windows のバックスラッシュを含む相対画像パスを / にそろえる
  out = out.replace(/(!\[[^\]]*\]\()([^)]+)(\))/g, (_m, a: string, p: string, b: string) => `${a}${p.replace(/\\/g, '/')}${b}`)

  // Pandoc の docx 変換で落ちたテキストボックスを引用ブロックとして残す
  const mdNorm = normSnippet(out)
  const missingBoxes: string[][] = []
  for (const lines of opts.textBoxes) {
    const keyLine = lines.find((l) => normSnippet(l).length >= 6) ?? lines[0]
    if (!keyLine) continue
    const probe = normSnippet(keyLine).slice(0, 60)
    if (probe && !mdNorm.includes(probe)) missingBoxes.push(lines)
  }
  if (missingBoxes.length > 0) {
    const blocks = missingBoxes.map((lines, idx) => {
      const head = `> **[Text Box ${idx + 1}]**`
      const body = lines.map((l) => `> ${l}`).join('\n')
      return `${head}\n>\n${body}`
    })
    out = out.trimEnd() + '\n\n' + blocks.join('\n\n') + '\n'
  }

  // Word コメントが本文に含まれていなければ末尾に HTML コメントとして残す
  const missingComments = opts.comments.filter((c) => {
    const probe = normSnippet(c.text).slice(0, 50)
    return probe && !mdNorm.includes(probe)
  })
  if (missingComments.length > 0) {
    const cLines = missingComments.map((c) => `<!-- Word Comment${c.author ? ` (${c.author})` : ''}: ${c.text.replace(/-->/g, '—>')} -->`)
    out = out.trimEnd() + '\n\n' + cLines.join('\n') + '\n'
  }

  return {
    markdown: out,
    appendedBoxes: missingBoxes.length,
    appendedComments: missingComments.length
  }
}

function runPandoc(pandocPath: string, args: string[], cwd: string, pathVar: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      pandocPath,
      args,
      { timeout: IMPORT_TIMEOUT_MS, cwd, env: withPath(process.env, pathVar), maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve(String(stdout))
        const e = err as NodeJS.ErrnoException
        reject(new Error(lastLines(String(stderr) || String(stdout) || e.message, 8)))
      }
    )
  })
}

function uniqueMdPath(dir: string, stem: string): string {
  const base = stem.replace(/[<>:"/\\|?*]/g, '_').trim() || 'imported'
  let cand = path.join(dir, `${base}.md`)
  if (!fs.existsSync(cand)) return cand
  for (let i = 2; i < 1000; i++) {
    cand = path.join(dir, `${base}-${i}.md`)
    if (!fs.existsSync(cand)) return cand
  }
  return path.join(dir, `${base}-${Date.now().toString(36)}.md`)
}

/** Word (.docx) ファイルを Markdown (.md) に変換し、原稿フォルダ内に保存する */
export async function importDocxToMarkdown(docxPath: string, targetDir: string): Promise<DocxImportResult> {
  if (!fs.existsSync(docxPath)) return { ok: false, error: `ファイルが見つかりません: ${docxPath}` }
  if (!/\.docx$/i.test(docxPath)) return { ok: false, error: 'Word ファイル（.docx）を選んでください。' }

  const tools = await findTools()
  if (!tools.pandoc) return { ok: false, error: PANDOC_MISSING }

  const stem = path.basename(docxPath, path.extname(docxPath))
  const outFile = uniqueMdPath(targetDir, stem)
  const outStem = path.basename(outFile, '.md')
  const mediaDir = path.join(targetDir, `${outStem}_media`)

  let docxBuf: Buffer
  try {
    docxBuf = await fsp.readFile(docxPath)
  } catch (e) {
    return { ok: false, error: `Word ファイルを読めませんでした: ${(e as Error).message}` }
  }

  const textBoxes = extractDocxTextBoxes(docxBuf)
  const comments = extractDocxComments(docxBuf)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscriptor-docx-import-'))
  const tmpOut = path.join(tmpDir, 'converted.md')
  try {
    const args = [
      '--from',
      'docx',
      '--to',
      'markdown+tex_math_dollars+pipe_tables+footnotes-raw_html',
      '--wrap=none',
      '--track-changes=accept',
      `--extract-media=${mediaDir}`,
      '--output',
      tmpOut,
      docxPath
    ]
    await runPandoc(tools.pandoc.path, args, targetDir, tools.pathVar)
    const rawMd = await fsp.readFile(tmpOut, 'utf8')
    const { markdown, appendedBoxes, appendedComments } = postprocessDocxMarkdown(rawMd, {
      mediaDirAbs: mediaDir,
      mdDirAbs: targetDir,
      textBoxes,
      comments
    })

    // 画像が 1 枚も抽出されなかった空の mediaDir は残さない
    try {
      const ents = await fsp.readdir(mediaDir)
      if (ents.length === 0) await fsp.rm(mediaDir, { recursive: true, force: true })
    } catch {
      // そもそも作られていない
    }

    await fsp.mkdir(targetDir, { recursive: true })
    await fsp.writeFile(outFile, markdown, 'utf8')
    return {
      ok: true,
      file: outFile,
      textBoxes: appendedBoxes,
      comments: appendedComments
    }
  } catch (e) {
    return { ok: false, error: `Word の変換に失敗しました: ${(e as Error).message}` }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}
