// 原稿フォルダの文献ファイル（BibTeX の .bib と、CSL JSON の .json）を読んで、一覧にする。
// 外部のライブラリは使わない。小さなパーサで、@article{key, field = {…} / "…" / 数字} を読む。

import fsp from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import type { CiteEntry, CiteImportInput, CiteImportResult, CiteList } from '../shared/types'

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
  const url = f('url')
  const sourceFile = (e.fields.get('file') ?? '').replace(/[{}]/g, '').trim()
  const note = f('note')
  const doi = f('doi').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
  const needsFormat = /要整形|provisional/i.test(note) || (authors.length === 0 && !doi)
  return {
    key: e.key,
    title: f('title'),
    authors,
    year,
    journal: f('journal') || f('journaltitle') || f('booktitle') || f('publisher'),
    doi,
    ...(url ? { url } : {}),
    ...(sourceFile ? { sourceFile } : {}),
    ...(needsFormat ? { needsFormat: true } : {})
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
    const url = str(it.URL)
    return {
      key: str(it.id),
      title: str(title).replace(/\s+/g, ' ').trim(),
      authors,
      year,
      journal: str(container) || str(it.publisher),
      doi: str(it.DOI).replace(/^https?:\/\/(dx\.)?doi\.org\//i, ''),
      ...(url ? { url } : {})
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
      const rel = path.relative(root, file).split(path.sep).join('/')
      for (const e of list) {
        if (!e.key || seen.has(e.key)) continue
        seen.add(e.key)
        entries.push({ ...e, file: rel })
      }
    } catch {
      // 読めないファイルは飛ばす
    }
  }
  return { files, entries }
}

// ---- URL・DOI・PDF・.bib からの文献取り込み ----

const FETCH_TIMEOUT_MS = 12000
const MAX_PDF_SCAN_BYTES = 4 * 1024 * 1024
const UA = 'Manuscriptor/0.1 (Academic Markdown Editor; mailto:noreply@example.com)'

export interface BibDraft {
  type: 'article' | 'inproceedings' | 'incollection' | 'book' | 'misc'
  title: string
  authors: string[]
  year: string
  journal?: string
  volume?: string
  number?: string
  pages?: string
  publisher?: string
  doi?: string
  url?: string
  eprint?: string
  archivePrefix?: string
  urldate?: string
  sourceFile?: string
  provisional?: boolean
}

/** 文字列や URL から正規化した DOI（10.xxxx/...）を取り出す */
export function extractDoi(text: string): string | null {
  const m = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/.exec(text)
  if (!m) return null
  return m[1].replace(/[.,;)\]}>'"`]+$/, '')
}

/** 文字列や URL から arXiv ID を取り出す */
export function extractArxivId(text: string): string | null {
  const m =
    /(?:arxiv\.org\/(?:abs|pdf|html)\/|arXiv:\s*)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)/i.exec(
      text
    )
  return m ? m[1].replace(/\.pdf$/i, '') : null
}

/** PDF バイナリ（先頭 4MB まで）から DOI・arXiv ID・タイトル・著者・年を抽出する */
export function extractPdfHints(buf: Buffer): {
  doi?: string
  arxivId?: string
  title?: string
  author?: string
  year?: string
} {
  const slice = buf.length > MAX_PDF_SCAN_BYTES ? buf.subarray(0, MAX_PDF_SCAN_BYTES) : buf
  const raw = slice.toString('latin1')
  let doi: string | undefined
  let arxivId: string | undefined

  // 1. XMP メタデータ（UTF-8 で埋め込まれていることが多い）
  const xmpMatch = /<x:xmpmeta[\s\S]{0,65536}?<\/x:xmpmeta>/i.exec(raw)
  if (xmpMatch) {
    const xmp = Buffer.from(xmpMatch[0], 'latin1').toString('utf8')
    const xmpDoi =
      /<(?:prism:doi|pdfx:doi|dc:identifier)[^>]*>\s*(?:doi:\s*)?(10\.\d{4,9}\/[^<\s]+)\s*<\//i.exec(xmp)?.[1]
    if (xmpDoi) doi = extractDoi(xmpDoi) ?? undefined
  }

  // 2. 生テキストから直接 DOI / arXiv ID
  if (!doi) doi = extractDoi(raw) ?? undefined
  arxivId = extractArxivId(raw) ?? undefined

  // 3. FlateDecode ストリームを先頭から最大 16 本解凍して本文テキストから探す
  if (!doi || !arxivId) {
    const streamRe = /stream\r?\n([\s\S]*?)endstream/g
    let count = 0
    let m: RegExpExecArray | null
    while ((m = streamRe.exec(raw)) && count < 16) {
      count++
      const body = Buffer.from(m[1], 'latin1')
      let inflated: Buffer | null = null
      try {
        inflated = zlib.inflateSync(body)
      } catch {
        try {
          inflated = zlib.inflateRawSync(body)
        } catch {
          inflated = null
        }
      }
      if (!inflated) continue
      const text = inflated.toString('latin1')
      // PDF テキスト命令の括弧内文字を連結して分断された DOI も拾う
      const joined = [...text.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)]
        .map((x) => x[1].replace(/\\([()\\])/g, '$1'))
        .join('')
      const combined = `${text}\n${joined}`
      if (!doi) doi = extractDoi(combined) ?? undefined
      if (!arxivId) arxivId = extractArxivId(combined) ?? undefined
      if (doi) break
    }
  }

  // 4. Info 辞書の /Title /Author /CreationDate
  const decodePdfStr = (s: string): string => {
    const unesc = s.replace(/\\([()\\])/g, '$1').replace(/\\n/g, ' ').replace(/\\r/g, ' ')
    if (unesc.startsWith('\xfe\xff')) {
      // UTF-16BE BOM
      const b = Buffer.from(unesc.slice(2), 'latin1')
      let out = ''
      for (let i = 0; i + 1 < b.length; i += 2) out += String.fromCharCode((b[i] << 8) | b[i + 1])
      return out.replace(/\s+/g, ' ').trim()
    }
    return Buffer.from(unesc, 'latin1').toString('utf8').replace(/\0/g, '').replace(/\s+/g, ' ').trim()
  }
  const infoField = (name: string): string | undefined => {
    const re = new RegExp(`/${name}\\s*\\(([^()\\\\]*(?:\\\\.[^()\\\\]*)*)\\)`)
    const m = re.exec(raw)
    if (!m) return undefined
    const v = decodePdfStr(m[1])
    return v || undefined
  }
  let title = infoField('Title')
  if (!title && xmpMatch) {
    const xmp = Buffer.from(xmpMatch[0], 'latin1').toString('utf8')
    const t = /<dc:title>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i.exec(xmp)?.[1]
    if (t) title = decodeHtmlEntities(t).replace(/\s+/g, ' ').trim()
  }
  const author = infoField('Author')
  const cdate = infoField('CreationDate')
  const year = /(?:D:|[^\d]|^)((?:19|20)\d{2})/.exec(cdate ?? '')?.[1]

  return {
    ...(doi ? { doi } : {}),
    ...(arxivId ? { arxivId } : {}),
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(year ? { year } : {})
  }
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
}

function crossrefToDraft(msg: Record<string, unknown>, fallbackDoi?: string): BibDraft | null {
  const titles = Array.isArray(msg.title) ? (msg.title as string[]) : []
  const title = decodeHtmlEntities(String(titles[0] ?? '')).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  if (!title) return null

  const rawAuthors = Array.isArray(msg.author) ? (msg.author as Record<string, unknown>[]) : []
  const authors = rawAuthors
    .map((a) => {
      const fam = typeof a.family === 'string' ? a.family.trim() : ''
      const giv = typeof a.given === 'string' ? a.given.trim() : ''
      const name = typeof a.name === 'string' ? a.name.trim() : ''
      if (fam && giv) return `${fam}, ${giv}`
      return fam || name || giv
    })
    .filter(Boolean)

  const pickYear = (field: unknown): string => {
    const dp = (field as { 'date-parts'?: unknown[][] } | undefined)?.['date-parts']?.[0]?.[0]
    return typeof dp === 'number' || typeof dp === 'string' ? String(dp) : ''
  }
  const year =
    pickYear(msg['published-print']) ||
    pickYear(msg['published-online']) ||
    pickYear(msg.issued) ||
    pickYear(msg.created) ||
    ''

  const containers = Array.isArray(msg['container-title']) ? (msg['container-title'] as string[]) : []
  const journal = decodeHtmlEntities(String(containers[0] ?? '')).replace(/\s+/g, ' ').trim()
  const rawType = String(msg.type ?? '')
  const type: BibDraft['type'] =
    rawType === 'journal-article'
      ? 'article'
      : rawType === 'proceedings-article'
        ? 'inproceedings'
        : rawType === 'book-chapter'
          ? 'incollection'
          : rawType === 'book' || rawType === 'monograph'
            ? 'book'
            : 'misc'

  const doi = typeof msg.DOI === 'string' ? msg.DOI : fallbackDoi
  const url = typeof msg.URL === 'string' ? msg.URL : doi ? `https://doi.org/${doi}` : undefined
  return {
    type,
    title,
    authors,
    year,
    ...(journal ? { journal } : {}),
    ...(typeof msg.volume === 'string' && msg.volume ? { volume: msg.volume } : {}),
    ...(typeof msg.issue === 'string' && msg.issue ? { number: msg.issue } : {}),
    ...(typeof msg.page === 'string' && msg.page ? { pages: msg.page } : {}),
    ...(typeof msg.publisher === 'string' && msg.publisher ? { publisher: msg.publisher } : {}),
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {})
  }
}

async function fetchCrossrefByDoi(doi: string): Promise<BibDraft | null> {
  try {
    const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json', 'User-Agent': UA }
    })
    if (!res.ok) return null
    const json = (await res.json()) as { message?: Record<string, unknown> }
    return json.message ? crossrefToDraft(json.message, doi) : null
  } catch {
    return null
  }
}

async function fetchCrossrefByTitle(title: string): Promise<BibDraft | null> {
  const norm = (s: string): string[] =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  const want = norm(title)
  if (want.length < 4) return null
  try {
    const res = await fetch(`https://api.crossref.org/works?query.title=${encodeURIComponent(title)}&rows=1`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json', 'User-Agent': UA }
    })
    if (!res.ok) return null
    const json = (await res.json()) as { message?: { items?: Record<string, unknown>[] } }
    const item = json.message?.items?.[0]
    if (!item) return null
    const draft = crossrefToDraft(item)
    if (!draft) return null
    const wantSet = new Set(want)
    const gotSet = new Set(norm(draft.title))
    let inter = 0
    for (const w of wantSet) if (gotSet.has(w)) inter++
    const union = new Set([...wantSet, ...gotSet]).size
    return union > 0 && inter / union >= 0.75 ? draft : null
  } catch {
    return null
  }
}

async function fetchArxiv(arxivId: string): Promise<BibDraft | null> {
  try {
    const res = await fetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': UA }
    })
    if (!res.ok) return null
    const xml = await res.text()
    const entry = /<entry>([\s\S]*?)<\/entry>/i.exec(xml)?.[1]
    if (!entry) return null
    const doi = /<arxiv:doi[^>]*>([^<]+)<\/arxiv:doi>/i.exec(entry)?.[1]?.trim()
    if (doi) {
      const cr = await fetchCrossrefByDoi(doi)
      if (cr) return cr
    }
    const title = decodeHtmlEntities(/<title>([\s\S]*?)<\/title>/i.exec(entry)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!title) return null
    const authors = [...entry.matchAll(/<author>\s*<name>([^<]+)<\/name>\s*<\/author>/gi)]
      .map((m) => decodeHtmlEntities(m[1]).trim())
      .filter(Boolean)
    const year = /<published>(\d{4})/i.exec(entry)?.[1] ?? ''
    return {
      type: 'misc',
      title,
      authors,
      year,
      journal: 'arXiv',
      eprint: arxivId,
      archivePrefix: 'arXiv',
      url: `https://arxiv.org/abs/${arxivId}`
    }
  } catch {
    return null
  }
}

async function fetchPubmed(pmid: string): Promise<BibDraft | null> {
  try {
    const res = await fetch(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${encodeURIComponent(pmid)}&retmode=json`,
      { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { 'User-Agent': UA } }
    )
    if (!res.ok) return null
    const json = (await res.json()) as { result?: Record<string, Record<string, unknown>> }
    const rec = json.result?.[pmid]
    if (!rec) return null
    const ids = Array.isArray(rec.articleids) ? (rec.articleids as { idtype?: string; value?: string }[]) : []
    const doi = ids.find((x) => x.idtype === 'doi')?.value
    if (doi) {
      const cr = await fetchCrossrefByDoi(doi)
      if (cr) return cr
    }
    const title = String(rec.title ?? '').replace(/\.$/, '').trim()
    if (!title) return null
    const authors = Array.isArray(rec.authors)
      ? (rec.authors as { name?: string }[]).map((a) => String(a.name ?? '').trim()).filter(Boolean)
      : []
    const year = /\b(19|20)\d{2}\b/.exec(String(rec.pubdate ?? ''))?.[0] ?? ''
    const journal = String(rec.fulljournalname ?? rec.source ?? '').trim()
    return {
      type: 'article',
      title,
      authors,
      year,
      ...(journal ? { journal } : {}),
      ...(typeof rec.volume === 'string' && rec.volume ? { volume: rec.volume } : {}),
      ...(typeof rec.issue === 'string' && rec.issue ? { number: rec.issue } : {}),
      ...(typeof rec.pages === 'string' && rec.pages ? { pages: rec.pages } : {}),
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
    }
  } catch {
    return null
  }
}

/** HTML のメタタグ（Google Scholar citation_* / DC / OGP / title）から文献情報を抽出する */
export function parseHtmlMetadata(html: string, pageUrl: string): { doi?: string; draft?: BibDraft } {
  const metas: { key: string; content: string }[] = []
  const metaRe = /<meta\b([^>]+)>/gi
  let m: RegExpExecArray | null
  while ((m = metaRe.exec(html))) {
    const attrs = m[1]
    const name = /(?:name|property)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
    const k = (name?.[1] ?? name?.[2] ?? name?.[3] ?? '').toLowerCase()
    const v = decodeHtmlEntities(content?.[1] ?? content?.[2] ?? '').trim()
    if (k && v) metas.push({ key: k, content: v })
  }
  const get = (...keys: string[]): string => metas.find((x) => keys.includes(x.key))?.content ?? ''
  const getAll = (...keys: string[]): string[] => metas.filter((x) => keys.includes(x.key)).map((x) => x.content)

  const doiRaw = get('citation_doi', 'dc.identifier', 'prism.doi', 'bepress_citation_doi')
  const doi = extractDoi(doiRaw) ?? undefined

  const title =
    get('citation_title', 'dc.title', 'og:title', 'twitter:title') ||
    decodeHtmlEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
  if (!title) return { ...(doi ? { doi } : {}) }

  const authors = getAll('citation_author', 'dc.creator', 'author')
  const dateStr = get('citation_publication_date', 'citation_date', 'dc.date', 'prism.publicationdate')
  const year = /\b(19|20)\d{2}\b/.exec(dateStr)?.[0] ?? ''
  const journal = get('citation_journal_title', 'prism.publicationname', 'citation_conference_title')
  const volume = get('citation_volume', 'prism.volume')
  const number = get('citation_issue', 'prism.number')
  const firstPage = get('citation_firstpage', 'prism.startingpage')
  const lastPage = get('citation_lastpage', 'prism.endingpage')
  const pages = firstPage && lastPage ? `${firstPage}--${lastPage}` : firstPage
  const today = new Date().toISOString().slice(0, 10)

  const isPaper = Boolean(journal || doi || get('citation_title'))
  const draft: BibDraft = {
    type: isPaper ? 'article' : 'misc',
    title,
    authors,
    year,
    ...(journal ? { journal } : {}),
    ...(volume ? { volume } : {}),
    ...(number ? { number } : {}),
    ...(pages ? { pages } : {}),
    ...(doi ? { doi } : {}),
    url: pageUrl,
    ...(!isPaper ? { urldate: today } : {})
  }
  return { ...(doi ? { doi } : {}), draft }
}

async function resolveFromPdfBuffer(buf: Buffer, fallbackName: string, sourceUrl?: string, sourceFile?: string): Promise<BibDraft> {
  const hints = extractPdfHints(buf)
  if (hints.doi) {
    const cr = await fetchCrossrefByDoi(hints.doi)
    if (cr) return { ...cr, ...(sourceFile ? { sourceFile } : {}) }
  }
  if (hints.arxivId) {
    const ax = await fetchArxiv(hints.arxivId)
    if (ax) return { ...ax, ...(sourceFile ? { sourceFile } : {}) }
  }
  if (hints.title) {
    const cr = await fetchCrossrefByTitle(hints.title)
    if (cr) return { ...cr, ...(sourceFile ? { sourceFile } : {}) }
  }
  const stem = path.basename(fallbackName, path.extname(fallbackName)).replace(/[_-]+/g, ' ').trim()
  return {
    type: 'misc',
    title: hints.title || stem || 'Untitled PDF',
    authors: hints.author ? hints.author.split(/\s*[;,]\s*|\s+and\s+/i).filter(Boolean) : [],
    year: hints.year || '',
    ...(hints.doi ? { doi: hints.doi } : {}),
    ...(sourceUrl ? { url: sourceUrl } : {}),
    ...(sourceFile ? { sourceFile } : {}),
    provisional: true
  }
}

function provisionalFromUrl(raw: string, doi?: string | null): BibDraft {
  let title = raw
  try {
    const u = new URL(raw)
    const lastSeg = u.pathname.split('/').filter(Boolean).pop()
    title = lastSeg ? `${u.hostname} / ${decodeURIComponent(lastSeg)}` : u.hostname
  } catch {
    // URL でなければそのまま
  }
  return {
    type: 'misc',
    title,
    authors: [],
    year: String(new Date().getFullYear()),
    ...(doi ? { doi } : {}),
    ...(/^https?:\/\//i.test(raw) ? { url: raw } : {}),
    urldate: new Date().toISOString().slice(0, 10),
    provisional: true
  }
}

async function resolveFromUrlOrDoi(raw: string): Promise<BibDraft | null> {
  const input = raw.trim()
  if (!input) return null

  // 1. arXiv URL / ID
  const arxivId = extractArxivId(input)
  if (arxivId) {
    const ax = await fetchArxiv(arxivId)
    if (ax) return ax
  }

  // 2. PubMed URL
  const pmid = /pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/i.exec(input)?.[1]
  if (pmid) {
    const pm = await fetchPubmed(pmid)
    if (pm) return pm
  }

  // 3. 生 DOI または DOI URL（または URL 中の DOI）
  const doi = extractDoi(input)
  if (doi && (/^(?:doi:\s*)?10\./i.test(input) || /^https?:\/\/(?:dx\.)?doi\.org\//i.test(input))) {
    const cr = await fetchCrossrefByDoi(doi)
    if (cr) return cr
  }

  // 4. 一般 URL
  const url = /^https?:\/\//i.test(input) ? input : doi ? `https://doi.org/${doi}` : null
  if (!url) return null

  if (doi) {
    const cr = await fetchCrossrefByDoi(doi)
    if (cr) return cr
  }

  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/pdf,*/*;q=0.8' }
    })
    if (!res.ok) {
      // 403 / 401 等の出版社ページでも落とさず仮登録し、あとから AI で整えられるようにする
      return provisionalFromUrl(url, doi)
    }

    const ct = (res.headers.get('content-type') ?? '').toLowerCase()
    if (ct.includes('application/pdf') || /\.pdf(?:$|[?#])/i.test(res.url)) {
      const buf = Buffer.from(await res.arrayBuffer())
      return resolveFromPdfBuffer(buf, path.basename(new URL(res.url).pathname) || 'paper.pdf', res.url)
    }

    const html = await res.text()
    const parsed = parseHtmlMetadata(html, res.url)
    if (parsed.doi) {
      const cr = await fetchCrossrefByDoi(parsed.doi)
      if (cr) return cr
    }
    if (parsed.draft) {
      const incomplete = parsed.draft.authors.length === 0 && !parsed.draft.doi
      return { ...parsed.draft, ...(incomplete ? { provisional: true } : {}) }
    }
    return provisionalFromUrl(res.url, doi)
  } catch {
    // タイムアウト・オフラインでも仮登録して書き進められるようにする
    return provisionalFromUrl(url, doi)
  }
}

/** 既存キーと重複しない引用キー（例: smith2024, smith2024a）を生成する */
export function generateCiteKey(draft: BibDraft, existingKeys: Set<string>): string {
  const firstAuthor = draft.authors[0] ?? ''
  // "Family, Given" なら前半、"Given Family" なら末尾を姓とみなす
  const surnameRaw = firstAuthor.includes(',')
    ? firstAuthor.split(',')[0]
    : firstAuthor.trim().split(/\s+/).pop() ?? ''
  const asciiWord = (s: string): string =>
    s
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9]/g, '')
      .toLowerCase()

  let stem = asciiWord(surnameRaw)
  if (!stem) {
    const titleWord = draft.title
      .split(/\s+/)
      .map(asciiWord)
      .find((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'from', 'into'].includes(w))
    stem = titleWord || 'ref'
  }
  const yr = draft.year || String(new Date().getFullYear())
  const base = `${stem.slice(0, 20)}${yr}`
  if (!existingKeys.has(base)) return base
  for (const suffix of 'abcdefghijklmnopqrstuvwxyz') {
    if (!existingKeys.has(base + suffix)) return base + suffix
  }
  return `${base}_${Date.now().toString(36).slice(-4)}`
}

function escapeBibValue(v: string): string {
  return v.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
}

/** BibDraft から整形済み BibTeX エントリ文字列を生成する */
export function formatBibtex(key: string, draft: BibDraft): string {
  const fields: [string, string][] = []
  if (draft.authors.length) fields.push(['author', draft.authors.map(escapeBibValue).join(' and ')])
  fields.push(['title', `{${escapeBibValue(draft.title)}}`])
  if (draft.journal) {
    const fieldName = draft.type === 'inproceedings' || draft.type === 'incollection' ? 'booktitle' : 'journal'
    fields.push([fieldName, escapeBibValue(draft.journal)])
  }
  if (draft.year) fields.push(['year', escapeBibValue(draft.year)])
  if (draft.volume) fields.push(['volume', escapeBibValue(draft.volume)])
  if (draft.number) fields.push(['number', escapeBibValue(draft.number)])
  if (draft.pages) fields.push(['pages', escapeBibValue(draft.pages)])
  if (draft.publisher) fields.push(['publisher', escapeBibValue(draft.publisher)])
  if (draft.eprint) fields.push(['eprint', escapeBibValue(draft.eprint)])
  if (draft.archivePrefix) fields.push(['archivePrefix', escapeBibValue(draft.archivePrefix)])
  if (draft.doi) fields.push(['doi', escapeBibValue(draft.doi)])
  if (draft.url && (!draft.doi || draft.type === 'misc')) fields.push(['url', escapeBibValue(draft.url)])
  if (draft.urldate) fields.push(['urldate', escapeBibValue(draft.urldate)])
  if (draft.sourceFile) fields.push(['file', draft.sourceFile])
  if (draft.provisional) fields.push(['note', 'Manuscriptor: 要整形'])

  const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n')
  return `@${draft.type}{${key},\n${body}\n}\n`
}

async function pickTargetBibFile(root: string): Promise<string> {
  const files = (await findFiles(root)).filter((f) => /\.bib$/i.test(f))
  if (files.length === 0) return path.join(root, 'references.bib')
  // ルート直下の references.bib → ルート直下の .bib → 最初に見つかった .bib
  const rootBibs = files.filter((f) => path.dirname(f) === path.resolve(root))
  const preferred = rootBibs.find((f) => /^references\.bib$/i.test(path.basename(f))) ?? rootBibs[0] ?? files[0]
  return preferred
}

function normTitle(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\u3040-\u9fff]+/g, '')
}

function findDuplicate(existing: CiteEntry[], draft: BibDraft): CiteEntry | undefined {
  const dDoi = draft.doi?.toLowerCase()
  if (dDoi) {
    const hit = existing.find((e) => e.doi && e.doi.toLowerCase() === dDoi)
    if (hit) return hit
  }
  const dTitle = normTitle(draft.title)
  if (dTitle.length >= 8) {
    return existing.find((e) => normTitle(e.title) === dTitle && (!draft.year || !e.year || e.year === draft.year))
  }
  return undefined
}

async function appendBibText(bibFile: string, block: string): Promise<void> {
  let cur = ''
  try {
    cur = await fsp.readFile(bibFile, 'utf8')
  } catch {
    cur = ''
  }
  const sep = !cur ? '' : cur.endsWith('\n\n') ? '' : cur.endsWith('\n') ? '\n' : '\n\n'
  await fsp.mkdir(path.dirname(bibFile), { recursive: true })
  await fsp.writeFile(bibFile, cur + sep + block, 'utf8')
}

/** URL・DOI・PDF・.bib から文献を取り込んで原稿フォルダの .bib に追記する */
export async function importCitation(root: string, input: CiteImportInput): Promise<CiteImportResult> {
  try {
    const existingList = await listCitations(root)
    const existingKeys = new Set(existingList.entries.map((e) => e.key))
    const bibFile = await pickTargetBibFile(root)
    const relBib = path.relative(root, bibFile).split(path.sep).join('/')

    if (input.kind === 'file') {
      const ext = path.extname(input.path).toLowerCase()
      if (ext === '.bib') {
        const raw = await fsp.readFile(input.path, 'utf8')
        const parsed = parseBibtex(raw)
        if (parsed.length === 0) return { ok: false, error: '.bib ファイルから文献を読み取れませんでした' }
        let added = 0
        let first: CiteEntry | null = null
        const blocks: string[] = []
        for (const e of parsed) {
          const dup = findDuplicate(existingList.entries, {
            type: 'misc',
            title: e.title,
            authors: e.authors,
            year: e.year,
            doi: e.doi
          })
          if (dup) {
            first ??= dup
            continue
          }
          const key = existingKeys.has(e.key)
            ? generateCiteKey({ type: 'misc', title: e.title, authors: e.authors, year: e.year }, existingKeys)
            : e.key
          existingKeys.add(key)
          const draft: BibDraft = {
            type: e.journal ? 'article' : 'misc',
            title: e.title,
            authors: e.authors,
            year: e.year,
            ...(e.journal ? { journal: e.journal } : {}),
            ...(e.doi ? { doi: e.doi } : {}),
            ...(e.url ? { url: e.url } : {})
          }
          blocks.push(formatBibtex(key, draft))
          const entry: CiteEntry = { ...e, key, file: relBib }
          existingList.entries.push(entry)
          first ??= entry
          added++
        }
        if (blocks.length > 0) await appendBibText(bibFile, blocks.join('\n'))
        return { ok: true, entry: first!, bibFile: relBib, duplicate: added === 0, addedCount: added }
      }

      if (ext !== '.pdf') {
        return { ok: false, error: `対応しているのは PDF・.bib・URL・DOI です（${ext || '拡張子なし'}）` }
      }
      const buf = await fsp.readFile(input.path)
      const draft = await resolveFromPdfBuffer(buf, path.basename(input.path), undefined, input.path)
      const dup = findDuplicate(existingList.entries, draft)
      if (dup) return { ok: true, entry: dup, bibFile: relBib, duplicate: true }
      const key = generateCiteKey(draft, existingKeys)
      await appendBibText(bibFile, formatBibtex(key, draft))
      const entry: CiteEntry = {
        key,
        title: draft.title,
        authors: draft.authors,
        year: draft.year,
        journal: draft.journal ?? draft.publisher ?? '',
        doi: draft.doi ?? '',
        ...(draft.url ? { url: draft.url } : {}),
        ...(draft.sourceFile ? { sourceFile: draft.sourceFile } : {}),
        ...(draft.provisional ? { needsFormat: true } : {}),
        file: relBib
      }
      return { ok: true, entry, bibFile: relBib, duplicate: false, addedCount: 1, provisional: Boolean(draft.provisional) }
    }

    // URL / DOI
    const draft = await resolveFromUrlOrDoi(input.url)
    if (!draft) return { ok: false, error: 'URL または DOI を認識できませんでした' }
    const dup = findDuplicate(existingList.entries, draft)
    if (dup) return { ok: true, entry: dup, bibFile: relBib, duplicate: true }
    const key = generateCiteKey(draft, existingKeys)
    await appendBibText(bibFile, formatBibtex(key, draft))
    const entry: CiteEntry = {
      key,
      title: draft.title,
      authors: draft.authors,
      year: draft.year,
      journal: draft.journal ?? draft.publisher ?? '',
      doi: draft.doi ?? '',
      ...(draft.url ? { url: draft.url } : {}),
      ...(draft.provisional ? { needsFormat: true } : {}),
      file: relBib
    }
    return { ok: true, entry, bibFile: relBib, duplicate: false, addedCount: 1, provisional: Boolean(draft.provisional) }
  } catch (e) {
    return { ok: false, error: (e as Error).message || '文献を取り込めませんでした' }
  }
}

// ---- AI 整形用のエントリ抽出・安全な差し替え ----

/** .bib テキスト内で指定キーのエントリの開始・終了位置を探す */
function locateBibEntrySpan(src: string, key: string): { start: number; end: number } | null {
  const n = src.length
  let i = 0
  while (i < n) {
    const at = src.indexOf('@', i)
    if (at < 0) break
    let j = at + 1
    const tm = /^[A-Za-z]+/.exec(src.slice(j, j + 40))
    if (!tm) {
      i = at + 1
      continue
    }
    j += tm[0].length
    while (j < n && /\s/.test(src[j])) j++
    const open = src[j]
    if (open !== '{' && open !== '(') {
      i = j + 1
      continue
    }
    const close = open === '{' ? '}' : ')'
    j++
    while (j < n && /\s/.test(src[j])) j++
    const km = /^[^\s,{}()]+/.exec(src.slice(j, j + 300))
    const entryKey = km?.[0] ?? ''
    let depth = 1
    let k = j
    while (k < n && depth > 0) {
      const c = src[k]
      if (c === '\\') {
        k += 2
        continue
      }
      if (c === open) depth++
      else if (c === close) depth--
      k++
    }
    if (entryKey === key && depth === 0) {
      return { start: at, end: k }
    }
    i = k
  }
  return null
}

/** 原稿フォルダの .bib から指定キーの生 BibTeX テキストとメタ情報を探す */
export async function findRawBibEntry(
  root: string,
  key: string
): Promise<{ bibFile: string; relBib: string; raw: string; entry: CiteEntry } | null> {
  const files = (await findFiles(root)).filter((f) => /\.bib$/i.test(f))
  for (const bibFile of files) {
    let text: string
    try {
      text = await fsp.readFile(bibFile, 'utf8')
    } catch {
      continue
    }
    const span = locateBibEntrySpan(text, key)
    if (!span) continue
    const raw = text.slice(span.start, span.end)
    const parsed = parseBibtex(raw)[0]
    if (!parsed) continue
    const relBib = path.relative(root, bibFile).split(path.sep).join('/')
    return { bibFile, relBib, raw, entry: { ...parsed, file: relBib } }
  }
  return null
}

/** AI の返答（コードフェンス付きでも可）から最初の有効な BibTeX ブロックを抽出する */
export function extractBibtexBlock(text: string): { block: string; entry: CiteEntry } | null {
  const cleaned = text.replace(/^```[a-z]*\r?\n?/gim, '').replace(/\r?\n?```$/gim, '').trim()
  const at = cleaned.indexOf('@')
  if (at < 0) return null
  const sub = cleaned.slice(at)
  const tm = /^@[A-Za-z]+\s*([{(])/.exec(sub)
  if (!tm) return null
  const open = tm[1]
  const close = open === '{' ? '}' : ')'
  let depth = 0
  let end = -1
  for (let i = tm[0].length - 1; i < sub.length; i++) {
    const c = sub[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === open) depth++
    else if (c === close && --depth === 0) {
      end = i + 1
      break
    }
  }
  if (end < 0) return null
  const block = sub.slice(0, end).trim()
  const entry = parseBibtex(block)[0]
  if (!entry || !entry.key) return null
  return { block, entry }
}

/** .bib ファイル内の oldKey エントリを newBlock に安全に差し替える（見つからなければ末尾に追記） */
export async function replaceBibEntry(bibFile: string, oldKey: string, newBlock: string): Promise<void> {
  let cur = ''
  try {
    cur = await fsp.readFile(bibFile, 'utf8')
  } catch {
    cur = ''
  }
  const normalized = newBlock.trimEnd() + '\n'
  const span = locateBibEntrySpan(cur, oldKey)
  const next = span
    ? cur.slice(0, span.start) + normalized.trimEnd() + cur.slice(span.end)
    : cur + (!cur ? '' : cur.endsWith('\n\n') ? '' : cur.endsWith('\n') ? '\n' : '\n\n') + normalized
  const tmp = `${bibFile}.manuscriptor-${process.pid}.tmp`
  try {
    await fsp.writeFile(tmp, next, 'utf8')
    await fsp.rename(tmp, bibFile)
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}
