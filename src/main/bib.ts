// 原稿フォルダの文献ファイル（BibTeX の .bib と、CSL JSON の .json）を読んで、一覧にする。
// 外部のライブラリは使わない。小さなパーサで、@article{key, field = {…} / "…" / 数字} を読む。

import fsp from 'node:fs/promises'
import path from 'node:path'
import type { CiteEntry, CiteList } from '../shared/types'

const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', '__pycache__'])
const MAX_FILES = 200
const MAX_SIZE = 8 * 1024 * 1024

/** LaTeX の飾りを、読める文字にする（{\"u} → ü など、よく出るものだけ） */
const ACCENTS: Record<string, string> = {
  '"': '̈', "'": '́', '`': '̀', '^': '̂', '~': '̃', '=': '̄', '.': '̇'
}
function cleanTex(s: string): string {
  let t = s
    .replace(/\\([`'"^~=.])\s*\{?([A-Za-z])\}?/g, (_m, a: string, c: string) => (c + (ACCENTS[a] ?? '')).normalize('NFC'))
    .replace(/\\&/g, '&')
    .replace(/\\([%_#$])/g, '$1')
    .replace(/\\(?:textit|textbf|emph|textrm|mathrm)\s*\{([^{}]*)\}/g, '$1')
  t = t.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
  return t
}

interface RawEntry {
  type: string
  key: string
  fields: Map<string, string>
}

/** BibTeX を読む。@comment・@string・@preamble は飛ばす。壊れた所は読み飛ばして先へ進む */
export function parseBibtex(src: string): CiteEntry[] {
  const out: RawEntry[] = []
  const strings = new Map<string, string>()
  const n = src.length
  let i = 0

  const skipWs = (): void => {
    while (i < n && /\s/.test(src[i])) i++
  }
  /** 開き括弧の次から、対応する閉じ括弧の手前まで（入れ子の波かっこを数える）。i は閉じ括弧の次に進む */
  const braced = (): string => {
    let depth = 1
    const start = i
    while (i < n) {
      const c = src[i]
      if (c === '\\') i += 2
      else {
        if (c === '{') depth++
        else if (c === '}' && --depth === 0) break
        i++
      }
    }
    const s = src.slice(start, Math.min(i, n))
    i++
    return s
  }
  const quoted = (): string => {
    const start = i
    let depth = 0
    while (i < n) {
      const c = src[i]
      if (c === '\\') i += 2
      else if (c === '{') {
        depth++
        i++
      } else if (c === '}') {
        depth--
        i++
      } else if (c === '"' && depth <= 0) break
      else i++
    }
    const s = src.slice(start, Math.min(i, n))
    i++
    return s
  }
  /** 値: {…} / "…" / 数字 / 名前（@string）を # でつないだもの */
  const value = (): string => {
    let acc = ''
    for (;;) {
      skipWs()
      const c = src[i]
      if (c === '{') {
        i++
        acc += braced()
      } else if (c === '"') {
        i++
        acc += quoted()
      } else {
        const m = /^[^\s,#{}"=()]+/.exec(src.slice(i, i + 200))
        if (!m) break
        i += m[0].length
        acc += strings.get(m[0].toLowerCase()) ?? m[0]
      }
      skipWs()
      if (src[i] === '#') i++
      else break
    }
    return acc
  }

  while (i < n) {
    const at = src.indexOf('@', i)
    if (at < 0) break
    i = at + 1
    const tm = /^[A-Za-z]+/.exec(src.slice(i, i + 40))
    if (!tm) continue
    const type = tm[0].toLowerCase()
    i += tm[0].length
    skipWs()
    const open = src[i]
    if (open !== '{' && open !== '(') continue
    i++
    if (type === 'comment' || type === 'preamble') {
      if (open === '{') braced()
      continue
    }
    if (type === 'string') {
      skipWs()
      const nm = /^[^\s=]+/.exec(src.slice(i, i + 100))
      if (nm) {
        i += nm[0].length
        skipWs()
        if (src[i] === '=') {
          i++
          strings.set(nm[0].toLowerCase(), value())
        }
      }
      while (i < n && src[i] !== '}' && src[i] !== ')') i++
      i++
      continue
    }
    skipWs()
    const km = /^[^\s,{}]+/.exec(src.slice(i, i + 300))
    if (!km) continue
    i += km[0].length
    const entry: RawEntry = { type, key: km[0], fields: new Map() }
    for (;;) {
      skipWs()
      while (src[i] === ',') {
        i++
        skipWs()
      }
      if (i >= n || src[i] === '}' || src[i] === ')') {
        i++
        break
      }
      const fm = /^[A-Za-z][A-Za-z0-9_:\-]*/.exec(src.slice(i, i + 100))
      if (!fm) {
        // 読めない所は次のカンマまで飛ばす
        while (i < n && src[i] !== ',' && src[i] !== '}') i++
        continue
      }
      i += fm[0].length
      skipWs()
      if (src[i] !== '=') continue
      i++
      entry.fields.set(fm[0].toLowerCase(), value())
    }
    out.push(entry)
  }
  return out.map(toCite)
}

function toCite(e: RawEntry): CiteEntry {
  const f = (k: string): string => cleanTex(e.fields.get(k) ?? '')
  const authors = splitAuthors(e.fields.get('author') ?? e.fields.get('editor') ?? '')
  const date = f('date')
  const year = f('year') || /\d{4}/.exec(date)?.[0] || ''
  return {
    key: e.key,
    title: f('title'),
    authors,
    year,
    journal: f('journal') || f('journaltitle') || f('booktitle') || f('publisher'),
    doi: f('doi').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
  }
}

/** "Oke, T. R. and Smith, J." → ["Oke, T. R.", "Smith, J."]（波かっこの中の and は区切りにしない） */
function splitAuthors(raw: string): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  const words = raw.split(/(\s+)/)
  for (const w of words) {
    if (depth === 0 && /^and$/i.test(w)) {
      parts.push(cur)
      cur = ''
      continue
    }
    for (const c of w) {
      if (c === '{') depth++
      else if (c === '}') depth--
    }
    cur += w
  }
  parts.push(cur)
  return parts.map(cleanTex).filter(Boolean)
}

/** CSL JSON（id を持つものの配列）を読む。違う形なら null */
export function parseCslJson(src: string): CiteEntry[] | null {
  let data: unknown
  try {
    data = JSON.parse(src)
  } catch {
    return null
  }
  if (!Array.isArray(data) || data.length === 0) return null
  const items = data.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && 'id' in x)
  if (items.length === 0) return null
  const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
  return items.map((it) => {
    const au = Array.isArray(it.author) ? (it.author as Record<string, unknown>[]) : []
    const authors = au
      .map((a) => str(a.literal) || [str(a.family), str(a.given)].filter(Boolean).join(', '))
      .filter(Boolean)
    const issued = it.issued as { 'date-parts'?: unknown[][]; raw?: unknown } | undefined
    const year = str(issued?.['date-parts']?.[0]?.[0]) || /\d{4}/.exec(str(issued?.raw))?.[0] || ''
    const title = it.title
    const container = it['container-title']
    return {
      key: str(it.id),
      title: str(title).replace(/\s+/g, ' ').trim(),
      authors,
      year,
      journal: str(container) || str(it.publisher),
      doi: str(it.DOI).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    }
  })
}

async function findFiles(root: string): Promise<string[]> {
  const found: string[] = []
  async function visit(dir: string, depth: number): Promise<void> {
    if (depth > 8 || found.length >= MAX_FILES) return
    let ents
    try {
      ents = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name.startsWith('._')) continue
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await visit(abs, depth + 1)
      } else if (e.isFile() && /\.(bib|json)$/i.test(e.name)) {
        found.push(abs)
      }
    }
  }
  await visit(root, 0)
  return found
}

/** 原稿フォルダの文献一覧。files は読めた文献ファイルの数（0 なら、キーの確かめはしない） */
export async function listCitations(root: string): Promise<CiteList> {
  const entries: CiteEntry[] = []
  let files = 0
  const seen = new Set<string>()
  for (const file of await findFiles(root)) {
    try {
      const st = await fsp.stat(file)
      if (st.size > MAX_SIZE) continue
      const text = await fsp.readFile(file, 'utf8')
      const list = /\.bib$/i.test(file) ? parseBibtex(text) : parseCslJson(text)
      if (!list) continue
      files++
      for (const e of list) {
        if (!e.key || seen.has(e.key)) continue
        seen.add(e.key)
        entries.push(e)
      }
    } catch {
      // 読めないファイルは飛ばす
    }
  }
  return { files, entries }
}
