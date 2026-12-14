// 投稿用ファイル（Word・PDF・LaTeX）の書き出し。Pandoc を使う。
// 原稿のファイルは書き換えない。前処理（\ce の置き換え）は OS の一時フォルダの写しで行い、終わったら消す。

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExportCheck, ExportFormat, ExportResult } from '../shared/types'
import { collectCrossRefs, resolveCrossRefsForExport, type XrefFileInput } from '../shared/xref'
import { loginPath, withPath } from './agents'

const isWin = process.platform === 'win32'

// ---- Pandoc と LaTeX を探す ----

/** ログインシェルの PATH に加えて、GUI から起こしても見えるように、よくある場所も見る */
const EXTRA_DIRS = isWin
  ? [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Pandoc'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Pandoc'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'MiKTeX', 'miktex', 'bin', 'x64'),
      'C:\\texlive\\2025\\bin\\windows',
      'C:\\texlive\\2024\\bin\\windows',
      path.join(os.homedir(), '.cargo', 'bin'),
      path.join(os.homedir(), '.local', 'bin')
    ].filter((d): d is string => !!d)
  : [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/Library/TeX/texbin',
      '/usr/local/texlive/2025/bin/universal-darwin',
      '/usr/local/texlive/2024/bin/universal-darwin',
      path.join(os.homedir(), '.cargo', 'bin'),
      path.join(os.homedir(), '.local', 'bin')
    ]

async function searchDirs(): Promise<string[]> {
  const p = await loginPath()
  const dirs = [...p.split(path.delimiter), ...EXTRA_DIRS].filter(Boolean)
  return [...new Set(dirs)]
}

function isExec(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function which(cmd: string, dirs: string[]): string | null {
  const names = isWin ? [`${cmd}.exe`, `${cmd}.cmd`, cmd] : [cmd]
  for (const d of dirs) for (const n of names) if (isExec(path.join(d, n))) return path.join(d, n)
  return null
}

/** PDF に使う LaTeX の処理系。日本語が通りやすい順 */
const LATEX_ENGINES = ['xelatex', 'lualatex', 'tectonic', 'pdflatex']

export interface Tools {
  pandoc: { path: string; version: string } | null
  /** 見つかった LaTeX の処理系の絶対パス（名前つき） */
  latex: { name: string; path: string } | null
  /** 子プロセスに渡す PATH（Pandoc が LaTeX を呼べるように） */
  pathVar: string
}

export async function findTools(): Promise<Tools> {
  const dirs = await searchDirs()
  const pathVar = dirs.join(path.delimiter)
  const pandocPath = which('pandoc', dirs)
  let pandoc: Tools['pandoc'] = null
  if (pandocPath) {
    const out = await run(pandocPath, ['--version'], { timeout: 10000, env: withPath(process.env, pathVar) }).catch(() => '')
    const m = /pandoc(?:\.exe)?\s+(\S+)/i.exec(out)
    pandoc = { path: pandocPath, version: m?.[1] ?? '' }
  }
  let latex: Tools['latex'] = null
  for (const name of LATEX_ENGINES) {
    const p = which(name, dirs)
    if (p) {
      latex = { name, path: p }
      break
    }
  }
  return { pandoc, latex, pathVar }
}

function run(cmd: string, args: string[], opt: { timeout: number; cwd?: string; env?: NodeJS.ProcessEnv }): Promise<string> {
  return new Promise((resolve, reject) => {
    // シェルを通さない（execFile）。引数にスペースや記号があっても、そのまま渡る
    execFile(
      cmd,
      args,
      { timeout: opt.timeout, cwd: opt.cwd, env: opt.env, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve(String(stdout))
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string }
        const wrapped = new Error(lastLines(String(stderr) || String(stdout) || e.message, 8)) as Error & { timedOut?: boolean }
        if (e.killed || e.signal === 'SIGTERM') wrapped.timedOut = true
        reject(wrapped)
      }
    )
  })
}

/** 末尾の数行（空行は除く） */
export function lastLines(text: string, n: number): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .slice(-n)
    .join('\n')
}

// ---- 入れ方の案内（Pandoc・LaTeX が無いとき）----

export const PANDOC_MISSING = isWin
  ? 'Pandoc が見つかりません。`winget install JohnMacFarlane.Pandoc`（または https://pandoc.org/installing.html）で入れてください。'
  : 'Pandoc が見つかりません。`brew install pandoc`（または https://pandoc.org/installing.html）で入れてください。'
export const LATEX_MISSING = isWin
  ? 'PDF には LaTeX も要ります（例: `winget install MiKTeX.MiKTeX` か TeX Live / Tectonic）。入れたあと、アプリを起こし直してください。'
  : 'PDF には LaTeX も要ります（例: `brew install --cask mactex-no-gui` か `brew install tectonic`）。入れたあと、アプリを起こし直してください。'

/** 書き出せない理由（書き出せるなら null） */
export function missingMessage(format: ExportFormat, hasPandoc: boolean, hasLatex: boolean): string | null {
  const parts: string[] = []
  if (!hasPandoc) parts.push(PANDOC_MISSING)
  if (format === 'pdf' && !hasLatex) parts.push(LATEX_MISSING)
  return parts.length ? parts.join('\n') : null
}

// ---- 原稿の先頭（YAML）と文献 ----

/** 原稿の先頭の YAML（--- … ---）。無ければ空 */
export function frontmatterOf(md: string): string {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(md)
  return m ? m[1] : ''
}

/** 先頭の YAML に、bibliography・csl が書いてあるか（Pandoc が自分で読む） */
export function frontmatterRefs(md: string): { bibliography: boolean; csl: boolean } {
  const y = frontmatterOf(md)
  return {
    bibliography: /^bibliography[ \t]*:/m.test(y),
    csl: /^csl[ \t]*:/m.test(y)
  }
}

/** 原稿フォルダで文献に使えるファイル名（.bib と、references.json のような CSL JSON）を選ぶ */
export function pickBibFiles(names: string[]): string[] {
  const bib = names.filter((n) => /\.bib$/i.test(n) && !n.startsWith('.') && !n.startsWith('._')).sort()
  const json = names.filter((n) => /^(references|bibliography|refs|library)\.json$/i.test(n)).sort()
  return [...bib, ...json]
}

/** 原稿のあるフォルダ → 原稿フォルダ（root）の順に探して、最初に見つかった所の文献ファイル（絶対パス） */
export function findBibliography(file: string, root: string | null): string[] {
  const dirs = [path.dirname(file)]
  if (root && path.resolve(root) !== path.resolve(dirs[0])) dirs.push(root)
  for (const dir of dirs) {
    let names: string[] = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      continue
    }
    const found = pickBibFiles(names)
    if (found.length) return found.map((n) => path.join(dir, n))
  }
  return []
}

export interface Citations {
  citeproc: boolean
  /** 画面側で決めて渡す文献（原稿の YAML に書いてあれば空） */
  bibliography: string[]
  csl: string | null
}

/**
 * 引用の扱いを決める。原稿の YAML に bibliography・csl があれば、それを優先する
 * （Pandoc が読むので、こちらから重ねて渡さない）。
 */
export function decideCitations(md: string, bibFiles: string[], csl: string | null): Citations {
  const fm = frontmatterRefs(md)
  const bibliography = fm.bibliography ? [] : bibFiles
  return {
    citeproc: fm.bibliography || bibFiles.length > 0,
    bibliography,
    csl: fm.csl ? null : csl
  }
}

// ---- Pandoc の引数 ----

export const INPUT_FORMAT = 'markdown+tex_math_dollars+citations+yaml_metadata_block+pipe_tables+footnotes'
export const EXT: Record<ExportFormat, string> = { docx: 'docx', pdf: 'pdf', latex: 'tex' }

export interface PandocArgsInput {
  /** 入力（Markdown）の絶対パス */
  input: string
  format: ExportFormat
  output: string
  /** 原稿のあるフォルダ。図の相対パスを探す */
  resourcePath: string
  citations?: Citations
  /** docx の見た目の元にする .docx */
  referenceDoc?: string | null
  /** LaTeX・PDF のヘッダに入れる .tex（mhchem など） */
  headerFile?: string | null
  /** PDF の処理系（xelatex など。絶対パスでもよい） */
  pdfEngine?: string | null
}

export function buildPandocArgs(o: PandocArgsInput): string[] {
  // PDF は --to を付けず、出力の拡張子（.pdf）で決める
  const a: string[] = ['--from', INPUT_FORMAT, ...(o.format === 'pdf' ? [] : ['--to', o.format]), '--output', o.output, '--resource-path', o.resourcePath]
  if (o.format === 'latex') a.push('--standalone')
  if (o.format === 'pdf' && o.pdfEngine) {
    a.push(`--pdf-engine=${o.pdfEngine}`)
    // 日本語の字体を指定する。指定しないと、tectonic などは日本語を黙って落とす（2026-12-13 に確かめた）。
    // tectonic は xetex と同じ系統なので xeCJK、lualatex は luatexja で、どちらも CJKmainfont で効く
    if (/(^|[\\/])(xelatex|lualatex|tectonic)(\.exe)?$/i.test(o.pdfEngine)) {
      if (process.platform === 'darwin') a.push('-V', 'CJKmainfont=Hiragino Mincho ProN')
      else if (process.platform === 'win32') a.push('-V', 'CJKmainfont=Yu Mincho')
    }
  }
  if ((o.format === 'latex' || o.format === 'pdf') && o.headerFile) a.push('--include-in-header', o.headerFile)
  if (o.format === 'docx' && o.referenceDoc) a.push(`--reference-doc=${o.referenceDoc}`)
  const c = o.citations
  if (c?.citeproc) {
    a.push('--citeproc')
    for (const b of c.bibliography) a.push('--bibliography', b)
    if (c.csl) a.push('--csl', c.csl)
  }
  a.push(o.input)
  return a
}

/** LaTeX・PDF のヘッダ（化学式の \ce を TeX に任せる） */
export const LATEX_HEADER = '\\usepackage[version=4]{mhchem}\n'

// ---- mhchem の \ce を、Word 向けに直す ----

type CeTok = { t: 'text' | 'sub' | 'sup' | 'arrow'; v: string }

const SUP: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '−': '⁻'
}
const SUB: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋'
}
const ARROWS: [string, string, string][] = [
  // [書き方, 文字, TeX]
  ['<=>', '⇌', '\\rightleftharpoons'],
  ['<->', '⇄', '\\leftrightarrows'],
  ['->', '→', '\\rightarrow'],
  ['<-', '←', '\\leftarrow'],
  ['-->', '⟶', '\\longrightarrow']
]

/** \ce の中身を、やさしい範囲だけ読む。読めないもの（{} のまとまり・\ のコマンドなど）は null */
export function parseCe(src: string): CeTok[] | null {
  const toks: CeTok[] = []
  let text = ''
  const flush = (): void => {
    if (text) toks.push({ t: 'text', v: text })
    text = ''
  }
  let i = 0
  let prev = '' // 直前の文字（添え字・係数の見分けに使う）
  while (i < src.length) {
    const ch = src[i]
    // 矢印（長いものから）
    const arrow = [...ARROWS].sort((x, y) => y[0].length - x[0].length).find(([w]) => src.startsWith(w, i))
    if (arrow) {
      flush()
      toks.push({ t: 'arrow', v: arrow[0] })
      i += arrow[0].length
      prev = ''
      continue
    }
    if (ch === '^' || ch === '_') {
      let body = ''
      i++
      if (src[i] === '{') {
        const end = src.indexOf('}', i)
        if (end < 0) return null
        body = src.slice(i + 1, end)
        i = end + 1
      } else {
        const m = (ch === '^' ? /^\d*[+\-−]*/ : /^\d+/).exec(src.slice(i))
        body = m?.[0] ?? ''
        if (!body) return null
        i += body.length
      }
      if (!body || /[^0-9+\-−]/.test(body)) return null
      flush()
      toks.push({ t: ch === '^' ? 'sup' : 'sub', v: body })
      prev = ')'
      continue
    }
    if (/\d/.test(ch) && /[A-Za-z)\]]/.test(prev)) {
      // 元素や括弧の直後の数字は添え字（H2O・Ca(OH)2）
      let j = i
      while (j < src.length && /\d/.test(src[j])) j++
      flush()
      toks.push({ t: 'sub', v: src.slice(i, j) })
      i = j
      prev = ')'
      continue
    }
    if (ch === '*') {
      text += '·'
    } else if (/[A-Za-z0-9()[\] +\-=.,'’:;/]/.test(ch)) {
      text += ch
    } else {
      return null // { } \ $ など。読めない
    }
    prev = ch
    i++
  }
  flush()
  return toks
}

const mapAll = (s: string, table: Record<string, string>): string | null => {
  let out = ''
  for (const c of s) {
    if (!table[c]) return null
    out += table[c]
  }
  return out
}

/** 文字だけ（Unicode の下付き・上付き）に直す。直せなければ null */
export function ceToUnicode(src: string): string | null {
  const toks = parseCe(src)
  if (!toks) return null
  let out = ''
  for (const t of toks) {
    if (t.t === 'text') out += t.v
    else if (t.t === 'arrow') {
      const a = ARROWS.find(([w]) => w === t.v)!
      // 前後に空白が無ければ付ける（A->B → A → B）
      out += (/\s$/.test(out) || out === '' ? '' : ' ') + a[1] + ' '
    } else {
      const m = mapAll(t.v.replace(/^\s+|\s+$/g, ''), t.t === 'sup' ? SUP : SUB)
      if (m === null) return null
      out += m
    }
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim()
}

/** 数式の中に置く TeX（\mathrm{…}）に直す。直せなければ null */
export function ceToTex(src: string): string | null {
  const toks = parseCe(src)
  if (!toks) return null
  let out = ''
  for (const t of toks) {
    if (t.t === 'text') out += t.v.replace(/ /g, '\\ ').replace(/·/g, '\\cdot ').replace(/%/g, '\\%')
    else if (t.t === 'arrow') out += `\\ ${ARROWS.find(([w]) => w === t.v)![2]}\\ `
    else out += `${t.t === 'sup' ? '^' : '_'}{${t.v.replace(/−/g, '-')}}`
  }
  return `\\mathrm{${out.replace(/(\\ ){2,}/g, '\\ ')}}`
}

/** `\ce{` の位置から、対応する `}` までを取り出す。{ start: \ce の頭, inner, end: } の次 } */
function findCe(s: string, from: number): { start: number; inner: string; end: number } | null {
  const start = s.indexOf('\\ce{', from)
  if (start < 0) return null
  let depth = 0
  for (let i = start + 3; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}') {
      depth--
      if (depth === 0) return { start, inner: s.slice(start + 4, i), end: i + 1 }
    }
  }
  return null
}

/** Markdown の記号として読まれないように逃がす */
function escapeMd(s: string): string {
  return s.replace(/([\\`*_[\]<>#|~])/g, '\\$1')
}

// コード（そのまま）か、数式（$…$・$$…$$）。Pandoc の tex_math_dollars に合わせて、$ の内側の端は空白でない
const CODE_OR_MATH =
  /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)|(\$\$[\s\S]+?\$\$)|(?<![\\$])\$([^\s$](?:[^$\n]*?[^\s\\$])?)\$(?!\d)/g

/**
 * 原稿の \ce{…} を Word 向けに直す（書き出す直前の写しにだけ使う）。
 * - `$\ce{H2O}$`（数式が \ce 1 つだけ）→ 文字の H₂O
 * - ほかの数式の中の \ce → `\mathrm{…}` の TeX（Word の数式になる）
 * - 読めないものは、そのまま残す。コードの中は触らない
 */
export function convertCeForDocx(md: string): string {
  if (!md.includes('\\ce{')) return md
  return md.replace(CODE_OR_MATH, (whole, code, display, inline) => {
    if (code) return whole
    if (display !== undefined) {
      const body = (display as string).slice(2, -2)
      const r = replaceCeInMath(body)
      return r === body ? whole : `$$${r}$$`
    }
    const body = inline as string
    const only = findCe(body, 0)
    if (only && only.start === 0 && only.end === body.length) {
      const u = ceToUnicode(only.inner)
      if (u !== null) return escapeMd(u)
    }
    const r = replaceCeInMath(body)
    return r === body ? whole : `$${r}$`
  })
}

function replaceCeInMath(body: string): string {
  let out = ''
  let pos = 0
  for (;;) {
    const f = findCe(body, pos)
    if (!f) break
    out += body.slice(pos, f.start)
    const tex = ceToTex(f.inner)
    out += tex ?? body.slice(f.start, f.end)
    pos = f.end
  }
  return out + body.slice(pos)
}

// ---- 書き出し ----

export function check(file: string | null, root: string | null, tools: Tools): Pick<ExportCheck, 'pandoc' | 'latex' | 'bibliography' | 'frontmatter'> {
  let frontmatter = { bibliography: false, csl: false }
  let bibliography: string[] = []
  if (file) {
    try {
      frontmatter = frontmatterRefs(fs.readFileSync(file, 'utf8'))
    } catch {
      // 読めなければ、無いものとして扱う
    }
    const base = root ?? path.dirname(file)
    bibliography = findBibliography(file, root).map((f) => path.relative(base, f) || path.basename(f))
  }
  return { pandoc: tools.pandoc, latex: tools.latex?.name ?? null, bibliography, frontmatter }
}

export interface RunExportInput {
  file: string
  root: string | null
  format: ExportFormat
  output: string
  csl: string | null
  referenceDoc: string | null
  /** ワークスペース内の全 .md（本文＋SI の図表自動採番用） */
  workspaceFiles?: XrefFileInput[]
}

/** 書き出す。原稿は読むだけで、書き換えない */
export async function runExport(inp: RunExportInput, tools: Tools): Promise<ExportResult> {
  const missing = missingMessage(inp.format, !!tools.pandoc, !!tools.latex)
  if (missing || !tools.pandoc) return { ok: false, error: missing ?? PANDOC_MISSING }
  if (path.resolve(inp.output) === path.resolve(inp.file)) {
    return { ok: false, error: '原稿と同じ場所には書き出せません。別の名前にしてください。' }
  }
  let md: string
  try {
    md = fs.readFileSync(inp.file, 'utf8')
  } catch (e) {
    return { ok: false, error: `原稿を読めませんでした: ${(e as Error).message}` }
  }
  const csl = inp.csl && isFileSync(inp.csl) ? inp.csl : null
  const ref = inp.referenceDoc && isFileSync(inp.referenceDoc) ? inp.referenceDoc : null
  const citations = decideCitations(md, findBibliography(inp.file, inp.root), csl)
  const dir = path.dirname(inp.file)
  const activeRel = inp.root ? path.relative(inp.root, inp.file).split(path.sep).join('/') : path.basename(inp.file)
  const xrefSources = inp.workspaceFiles?.length ? inp.workspaceFiles : [{ rel: activeRel, text: md }]
  const { byId } = collectCrossRefs(xrefSources, activeRel)
  const resolvedMd = byId.size > 0 ? resolveCrossRefsForExport(md, byId, inp.format) : md

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscriptor-export-'))
  try {
    let input = inp.file
    let headerFile: string | null = null
    if (inp.format === 'docx') {
      // 前処理は一時フォルダの写しで行う（図などの相対パスは --resource-path で原稿のフォルダから探す）
      input = path.join(tmp, 'manuscript.md')
      fs.writeFileSync(input, convertCeForDocx(resolvedMd), 'utf8')
    } else {
      if (resolvedMd !== md) {
        input = path.join(tmp, 'manuscript.md')
        fs.writeFileSync(input, resolvedMd, 'utf8')
      }
      headerFile = path.join(tmp, 'header.tex')
      fs.writeFileSync(headerFile, LATEX_HEADER, 'utf8')
    }
    const args = buildPandocArgs({
      input,
      format: inp.format,
      output: inp.output,
      resourcePath: dir,
      citations,
      referenceDoc: ref,
      headerFile,
      pdfEngine: tools.latex?.path ?? null
    })
    try {
      await run(tools.pandoc.path, args, {
        timeout: inp.format === 'pdf' ? 180000 : 60000,
        cwd: dir,
        env: withPath(process.env, tools.pathVar)
      })
    } catch (e) {
      const err = e as Error & { timedOut?: boolean }
      const msg = err.timedOut ? '時間がかかりすぎたので止めました。' : err.message || 'Pandoc が失敗しました。'
      return { ok: false, error: msg }
    }
    return { ok: true, output: inp.output }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function isFileSync(p: string): boolean {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}
