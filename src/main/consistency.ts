// 本文と SI の整合チェック（純粋な照合。electron にも fs にも触れない）
//
// 原稿の文字（相対パスと本文）を受け取り、食い違いと書き漏れを一覧にする。
// 推測で値を埋めたり直したりしない。見つけた事実と場所だけを出す。
// 日本語・英語・混在のどれでも動くよう、文字は NFKC にそろえてから読む（¹H → 1H、CDCl₃ → CDCl3、％ → %）。
import type { ConsistencyInput, ConsistencyIssue, ConsistencyRef, ConsistencySeverity } from '../shared/types'

// ---- 小さな道具 ----

const ID = String.raw`\d{1,3}[a-z]?`
const ID_RE = new RegExp(`^${ID}$`)
/** 化合物番号の並び（1a–1c、1a, 1b and 1c、1a と 1b） */
const LIST = String.raw`${ID}(?:\s*(?:,|、|，|と|および|及び|and|or|&|–|—|-|~|〜|to)\s*(?:${ID}|[a-z]\b))*`
const KEYWORD = String.raw`(?:化合物|生成物|基質|compounds?|cmpds?\.?|cpds?\.?|products?|substrates?|analogues?)`
const BOLD_RE = new RegExp(String.raw`\*\*\s*(${LIST})\s*\*\*`, 'gi')
const KEYWORD_RE = new RegExp(String.raw`${KEYWORD}\s*(?:\*\*)?\s*(${LIST})(?![\w])`, 'gi')

/** 文字をそろえる。¹H・CDCl₃・％ などを普通の文字にし、添字の書き方（<sub>・~ ~・$_3$）も外す */
function clean(line: string): string {
  let s = line.normalize('NFKC')
  s = s.replace(/<sup>\s*(\d+)\s*<\/sup>/gi, '$1').replace(/<\/?su[bp]>/gi, '')
  s = s.replace(/\$\^\{?(\d+)\}?\$/g, '$1').replace(/\^(\d+)\^/g, '$1')
  s = s.replace(/\$?\\delta\$?/g, 'δ')
  s = s.replace(/([A-Za-z)])\s*~(\d+)~/g, '$1$2').replace(/([A-Za-z)])_\{?(\d+)\}?/g, '$1$2')
  s = s.replace(/\$/g, '')
  return s
}

/** 番号の並びを 1 つずつにほどく（1a–1c → 1a, 1b, 1c。範囲は同じ数字で文字だけ違うときだけ広げる） */
function expandList(list: string): string[] {
  const out: string[] = []
  const toks = list.toLowerCase().split(/(\s*(?:,|、|，|と|および|及び|and|or|&|–|—|-|~|〜|to)\s*)/)
  let prev: string | null = null
  let range = false
  for (const t of toks) {
    const tt = t.trim()
    if (!tt) continue
    if (/^(–|—|-|~|〜|to)$/.test(tt)) {
      range = true
      continue
    }
    if (/^(,|、|，|と|および|及び|and|or|&)$/.test(tt)) {
      range = false
      continue
    }
    let id = tt
    if (/^[a-z]$/.test(tt) && prev) id = prev.replace(/[a-z]?$/, '') + tt
    if (!ID_RE.test(id)) continue
    if (range && prev) {
      const pn = prev.replace(/[a-z]$/, '')
      const pl = prev.slice(pn.length)
      const n = id.replace(/[a-z]$/, '')
      const l = id.slice(n.length)
      if (pn === n && pl && l && l > pl && l.charCodeAt(0) - pl.charCodeAt(0) <= 12) {
        for (let c = pl.charCodeAt(0) + 1; c < l.charCodeAt(0); c++) out.push(pn + String.fromCharCode(c))
      }
    }
    out.push(id)
    prev = id
    range = false
  }
  return out
}

interface Mention {
  id: string
  pos: number
  bold: boolean
}

/** 1 行（または 1 文）の中の化合物番号。太字と「化合物 / compound」つき */
function findMentions(text: string): Mention[] {
  const found: Mention[] = []
  for (const re of [BOLD_RE, KEYWORD_RE]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      for (const id of expandList(m[1])) found.push({ id, pos: m.index, bold: re === BOLD_RE })
    }
  }
  // 同じ場所から同じ番号が二重に出ないように
  const seen = new Set<string>()
  return found
    .sort((a, b) => a.pos - b.pos)
    .filter((f) => {
      const k = `${f.pos}:${f.id}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
}

const NOT_COMPOUND_BEFORE = /(?:Figures?|Figs?\.?|Tables?|Schemes?|Entry|Entries|Eq\.?|Equation|Section|Step|図|表|式|スキーム|工程)\s*$/i

/** 見出しから化合物番号を取る（見出しは「3a」「Synthesis of 3a」「…（3a）」の形が多い） */
function headingCompound(title: string): string | null {
  const ms = findMentions(title)
  if (ms.length) return ms[0].id
  const t = title.replace(/\*+/g, '').trim()
  let m = /^(\d{1,3}[a-z]?)$/i.exec(t)
  if (m) return m[1].toLowerCase()
  m = /[(（]\s*(\d{1,3}[a-z]?)\s*[)）]\s*$/i.exec(t)
  if (m && !NOT_COMPOUND_BEFORE.test(t.slice(0, m.index))) return m[1].toLowerCase()
  m = /(?:\bof|\bfor|の合成|の調製|synthesis of)\s+(\d{1,3}[a-z])\s*$/i.exec(t)
  if (m) return m[1].toLowerCase()
  return null
}

function excerptAround(line: string, at = 0): string {
  const s = line.replace(/\s+/g, ' ').trim()
  if (s.length <= 110) return s
  const trimmedStart = line.length - line.trimStart().length
  const from = Math.max(0, Math.min(at - trimmedStart - 30, s.length - 110))
  return (from > 0 ? '…' : '') + s.slice(from, from + 110) + (from + 110 < s.length ? '…' : '')
}

// ---- 原稿を行ごとに読む ----

interface Line {
  rel: string
  no: number
  raw: string
  text: string
  /** この行の化合物（見出し・太字で始まる段落） */
  ctx: string | null
  isHeading: boolean
}

function readLines(file: ConsistencyInput): Line[] {
  const rawLines = file.text.split(/\r?\n/)
  const out: Line[] = []
  let i = 0
  if (rawLines[0]?.trim() === '---') {
    const end = rawLines.findIndex((l, k) => k > 0 && l.trim() === '---')
    if (end > 0) i = end + 1
  }
  let fence: string | null = null
  let inComment = false
  let headCtx: string | null = null
  let paraCtx: string | null = null
  for (; i < rawLines.length; i++) {
    const raw = rawLines[i]
    const fm = /^\s*(```+|~~~+)/.exec(raw)
    if (fm) {
      if (!fence) fence = fm[1][0]
      else if (fm[1][0] === fence) fence = null
      continue
    }
    if (fence) continue
    // <!-- --> の中は読まない（行の数は保つ）
    let t = raw
    let res = ''
    while (t.length) {
      if (inComment) {
        const e = t.indexOf('-->')
        if (e < 0) {
          t = ''
        } else {
          inComment = false
          t = t.slice(e + 3)
          res += ' '
        }
      } else {
        const s = t.indexOf('<!--')
        if (s < 0) {
          res += t
          t = ''
        } else {
          res += t.slice(0, s)
          inComment = true
          t = t.slice(s + 4)
        }
      }
    }
    const text = clean(res)
    if (!text.trim()) {
      paraCtx = null
      continue
    }
    const hm = /^\s{0,3}#{1,6}\s+(.*)$/.exec(text)
    if (hm) {
      headCtx = headingCompound(hm[1])
      paraCtx = null
      out.push({ rel: file.rel, no: i + 1, raw, text, ctx: headCtx, isHeading: true })
      continue
    }
    // 太字や「化合物 3a」で始まる段落は、その化合物の段落
    const body = text.replace(/^\s*(?:[-*+>]\s+|\d+[.)]\s+)*/, '')
    const lead = findMentions(body.slice(0, 40))[0]
    if (lead && lead.pos <= 2) paraCtx = lead.id
    out.push({ rel: file.rel, no: i + 1, raw, text, ctx: paraCtx ?? headCtx, isHeading: false })
  }
  return out
}

// ---- 収率 ----

type YieldKind = 'isolated' | 'nmr' | 'gc' | 'hplc' | 'crude' | 'unspecified'
const KIND_LABEL: Record<YieldKind, string> = {
  isolated: '単離収率',
  nmr: 'NMR 収率',
  gc: 'GC 収率',
  hplc: 'HPLC 収率',
  crude: '粗収率',
  unspecified: '種類の書かれていない収率'
}

interface YieldHit {
  id: string
  kind: YieldKind
  scale: boolean
  value: number
  decimals: number
  ref: ConsistencyRef
}

const YIELD_CUE = /yield|収率|isolated|単離|収量/i
const KIND_CUES: [YieldKind, RegExp][] = [
  [
    'nmr',
    /NMR\s*(?:yield|収率)|(?:determined|estimated|measured|calculated|quantified|analy[sz]ed)\s+(?:by|using|via)\s+(?:quantitative\s+)?(?:\d+H\s*)?q?NMR|(?:by|using)\s+(?:quantitative\s+)?\d*H?\s*qNMR|qNMR|NMR\s*(?:で|により|から)\s*(?:求|決定|算出|定量|見積)|定量\s*NMR|内部?標準|internal\s+standard/gi
  ],
  ['gc', /GC\s*(?:yield|収率)|(?:determined|measured|analy[sz]ed)\s+by\s+GC|GC\s*(?:で|により)|GC\s+analysis/gi],
  ['hplc', /HPLC\s*(?:yield|収率)|(?:determined|measured|analy[sz]ed)\s+by\s+HPLC|HPLC\s*(?:で|により)/gi],
  ['crude', /crude\s+yield|粗収率|crude\s+product/gi],
  ['isolated', /isolated|単離|after\s+(?:column|flash|silica|chromatograph|purification|recrystalli[sz])|カラム|精製後|再結晶/gi]
]
const SCALE_CUE = /gram[- ]scale|large[- ]scale|scale[- ]?up|scaled[- ]up|multi[- ]?gram|グラムスケール|スケールアップ|大量合成|gスケール|\d+\s*g\s+scale/i

/** 文を区切る（。・; ・英語のピリオド＋空白＋大文字） */
function splitSentences(text: string): { s: string; off: number }[] {
  const out: { s: string; off: number }[] = []
  let start = 0
  const re = /[。！？!?；]|;\s|(?<=[a-z0-9)%])\.\s+(?=[A-Z(\[*])/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length
    out.push({ s: text.slice(start, end), off: start })
    start = end
  }
  if (start < text.length) out.push({ s: text.slice(start), off: start })
  return out
}

function nearestKind(s: string, at: number, end: number): YieldKind {
  let best: YieldKind = 'unspecified'
  let bestDist = Infinity
  for (const [kind, re] of KIND_CUES) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(s))) {
      const before = at - (m.index + m[0].length)
      const after = m.index - end
      // 収率の数字の前は 30 字、後ろは 70 字まで（「…% yield, determined by 1H NMR using …」）
      const d = before >= 0 ? (before <= 30 ? before : Infinity) : after >= 0 ? (after <= 70 ? after : Infinity) : 0
      if (d < bestDist) {
        bestDist = d
        best = kind
      }
    }
  }
  return best
}

function findYields(line: Line): YieldHit[] {
  const hits: YieldHit[] = []
  // 表の行は、条件ごとの値なので読まない
  if (/^\s*\|/.test(line.text)) return hits
  // 行のどこにも化合物番号が無いときだけ、見出し・段落の化合物を使う（別の文の番号と取り違えないため）
  const lineHasMention = findMentions(line.text).length > 0
  for (const { s, off } of splitSentences(line.text)) {
    if (!s.includes('%')) continue
    // 収率らしい % を集める
    const pct: { pos: number; end: number; value: number; decimals: number }[] = []
    const re = /(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%/g
    let m: RegExpExecArray | null
    let prevCue = -1
    while ((m = re.exec(s))) {
      const pos = m.index
      const end = pos + m[0].length
      const value = Number(m[1])
      if (value > 100) continue
      const before = s.slice(Math.max(0, pos - 14), pos)
      const after = s.slice(end, end + 16)
      if (/mol\s*$/i.test(s.slice(Math.max(0, pos - 6), pos))) continue
      if (/^\s*(?:ee|de|dr|e\.e|conv|mol|wt|w\/w|v\/v|selectiv|選択率|変換率|転化率|純度|purity|\)?\s*(?:ee\b|de\b))/i.test(after)) continue
      if (/[\d.]\s*[–—~〜-]\s*$/.test(s.slice(0, pos))) continue
      if (/(?:ee|de|conv\.?|conversion|selectivity|purity|選択率|変換率|転化率|純度)\s*[:=は]?\s*(?:of\s+)?(?:約|ca\.?|~)?\s*$/i.test(before)) continue
      let cue = YIELD_CUE.test(before) || YIELD_CUE.test(after)
      // 「85% and 90% yield」「85%, 90%」のように続く値は、前の値の cue を引き継ぐ
      if (!cue && prevCue >= 0 && /^\s*(?:and|,|、|と|および|or|\/)\s*(?:約\s*)?$/i.test(s.slice(prevCue, pos))) cue = true
      // 「3a (85%)」: 化合物の直後のかっこ
      if (!cue && /(?:\*\*|\b\d{1,3}[a-z]?)\s*[(（]\s*$/i.test(s.slice(Math.max(0, pos - 8), pos)) && /^\s*[)）]/.test(after)) cue = true
      if (!cue) continue
      prevCue = end
      pct.push({ pos, end, value, decimals: (m[1].split('.')[1] ?? '').length })
    }
    if (!pct.length) continue
    const mentions = findMentions(s)
    const distinct = new Set(mentions.map((x) => x.id))
    const scale = SCALE_CUE.test(s)
    let prevEnd = 0
    for (const p of pct) {
      const between = mentions.filter((x) => x.pos >= prevEnd && x.pos < p.pos)
      const ids = new Set(between.map((x) => x.id))
      let id: string | null = null
      if (ids.size === 1) id = between[0].id
      else if (ids.size > 1 && pct.length === 1) id = between[between.length - 1].id
      else if (ids.size === 0 && p === pct[0]) {
        // 「85% の収率で 3a を得た」: 数字より後ろ。1 つだけのときだけ
        const after = mentions.filter((x) => x.pos >= p.end)
        const afterIds = new Set(after.map((x) => x.id))
        if (afterIds.size === 1) id = after[0].id
        else if (distinct.size === 0 && lineHasMention === false) id = line.ctx
      }
      prevEnd = p.end
      if (!id) continue
      hits.push({
        id,
        kind: nearestKind(s, p.pos, p.end),
        scale,
        value: p.value,
        decimals: p.decimals,
        ref: { rel: line.rel, line: line.no, excerpt: excerptAround(line.raw, off + p.pos) }
      })
    }
  }
  return hits
}

/** 小数の桁が違うとき、粗いほうの桁で丸めて同じなら同じ値とみなす（85 と 84.6 は、丸めの違い） */
function sameValue(a: YieldHit, b: YieldHit): boolean {
  const d = Math.min(a.decimals, b.decimals)
  const f = 10 ** d
  return Math.round(a.value * f) === Math.round(b.value * f)
}

function dedupeRefs(refs: ConsistencyRef[]): ConsistencyRef[] {
  const seen = new Set<string>()
  return refs.filter((r) => {
    const k = `${r.rel}:${r.line}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

function checkYields(hits: YieldHit[], issues: ConsistencyIssue[]): void {
  const groups = new Map<string, YieldHit[]>()
  for (const h of hits) {
    const k = `${h.id}|${h.kind}|${h.scale}`
    ;(groups.get(k) ?? groups.set(k, []).get(k)!).push(h)
  }
  for (const g of groups.values()) {
    const distinct: YieldHit[] = []
    for (const h of g) if (!distinct.some((d) => sameValue(d, h))) distinct.push(h)
    if (distinct.length < 2) continue
    const { id, kind, scale } = g[0]
    const vals = distinct.map((d) => `${d.value}%`).join(' と ')
    issues.push({
      severity: 'error',
      kind: 'yield-mismatch',
      message: `化合物 ${id} の${scale ? '（大スケールの）' : ''}${KIND_LABEL[kind]}が食い違っています（${vals}）`,
      refs: dedupeRefs(g.map((h) => h.ref))
    })
  }
  // 種類が書かれていない収率と、単離収率が食い違うとき（書かれていない収率が単離とは限らないので warn）
  const ids = new Set(hits.map((h) => h.id))
  for (const id of ids) {
    for (const scale of [false, true]) {
      const un = hits.filter((h) => h.id === id && h.kind === 'unspecified' && h.scale === scale)
      const iso = hits.filter((h) => h.id === id && h.kind === 'isolated' && h.scale === scale)
      if (!un.length || !iso.length) continue
      const bad = un.filter((u) => !iso.some((i) => sameValue(u, i)))
      if (!bad.length) continue
      // 単離収率どうしの食い違いが既に出ているなら重ねない
      issues.push({
        severity: 'warn',
        kind: 'yield-kind-unclear',
        message: `化合物 ${id} の、種類の書かれていない収率（${[...new Set(bad.map((b) => b.value + '%'))].join('、')}）が、単離収率（${[...new Set(iso.map((b) => b.value + '%'))].join('、')}）と合いません。同じ収率なら書き方をそろえてください`,
        refs: dedupeRefs([...bad, ...iso].map((h) => h.ref))
      })
    }
  }
}

// ---- NMR・HRMS ----

interface Peak {
  shift: string
  paren: string | null
}
interface NmrEntry {
  id: string | null
  nuc: string
  freq: string | null
  solvent: string | null
  peaks: Peak[]
  ref: ConsistencyRef
}

const NUC = String.raw`(\d{1,3}(?:H|C|F|P|B|N|Si|Li|Se|Sn|Pt))\s*-?\s*NMR`
const SOLVENT =
  /\b(?:CDCl3|CD2Cl2|CD3OD|CD3CN|CD3COCD3|C6D6|C6D5CD3|D2O|CCl4|DMSO-?d6|d6-?DMSO|DMSO|acetone-?d6|benzene-?d6|THF-?d8|toluene-?d8|methanol-?d4|pyridine-?d5|CD\w{1,6}|[A-Za-z]{2,8}-d\d+|d\d-[A-Za-z]{2,8})\b/i
const MULT = /^(?:br\.?\s*)?(?:app\.?\s*)?(?:[sdtqm]{1,5}|quint\w*|quin\w*|sext\w*|sept\w*|hept\w*|bs|brs|app)$/i
const STOP = /(?:^|[\s;,.])(?:HRMS|HR-MS|HR MS|ESI|FAB|EI-MS|MS\s*\(|IR\b|Anal\b|mp\b|m\.p\.|Rf\b|\[α\]|Elemental|LRMS|MALDI|APCI|Found|calcd?\b)/

function plainOf(text: string): string {
  return text.replace(/\*/g, '')
}

function nmrBold(text: string, pos: number): string | null {
  // NMR の手前（同じ行）で、いちばん近い太字の化合物番号
  let id: string | null = null
  for (const m of findMentions(text.slice(0, pos))) if (m.bold) id = m.id
  return id
}

function parseNmr(line: Line, issues: ConsistencyIssue[]): NmrEntry[] {
  const out: NmrEntry[] = []
  const text = plainOf(line.text)
  const re = new RegExp(NUC, 'gi')
  const occ: { index: number; end: number; nuc: string }[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    // 「1H NMR (」「1H NMR δ」「1H NMR:」のように、すぐ後にデータが続くものだけ。「1H NMR スペクトルは…」は文章
    if (!/^\s*(?:\(|（|δ|:|：|\[)/.test(text.slice(m.index + m[0].length))) continue
    occ.push({ index: m.index, end: m.index + m[0].length, nuc: m[1].toUpperCase() })
  }
  for (let k = 0; k < occ.length; k++) {
    const o = occ[k]
    let seg = text.slice(o.end, k + 1 < occ.length ? occ[k + 1].index : undefined)
    const stop = STOP.exec(seg)
    if (stop) seg = seg.slice(0, stop.index)
    let header = ''
    let data = seg
    const hm = /^\s*[(\[]([^()\]]*)[)\]]/.exec(seg)
    if (hm) {
      header = hm[1]
      data = seg.slice(hm[0].length)
    } else {
      const di = seg.indexOf('δ')
      header = di >= 0 ? seg.slice(0, di) : ''
    }
    // かっこの外に MHz や溶媒が来る書き方（… δ 7.26 (s, 1H) (400 MHz, CDCl3)）にも備える
    const hayHead = header || ''
    const freq = /(\d{2,4})\s*MHz/i.exec(hayHead)?.[1] ?? /(\d{2,4})\s*MHz/i.exec(seg)?.[1] ?? null
    const solvent = SOLVENT.exec(hayHead)?.[0] ?? SOLVENT.exec(seg)?.[0] ?? null
    data = data.replace(/^\s*[:：,]?\s*δ?\s*[:=]?\s*/, '').replace(/\bppm\b/gi, '')
    // δ の値と、後ろのかっこ（多重度・J・積分値）
    const peaks: Peak[] = []
    const pr = /(?<![\w.])(-?\d{1,3}(?:\.\d+)?)(?:\s*[–—-]\s*(-?\d{1,3}(?:\.\d+)?))?\s*(?:\(([^()]*)\))?/g
    let p: RegExpExecArray | null
    while ((p = pr.exec(data))) {
      if (p[0].trim() === '') break
      peaks.push({ shift: p[2] ? `${p[1]}–${p[2]}` : p[1], paren: p[3] ?? null })
    }
    const id = nmrBold(text, o.index) ?? line.ctx
    const ref: ConsistencyRef = { rel: line.rel, line: line.no, excerpt: excerptAround(line.raw, 0) }
    const who = id ? `化合物 ${id} の ` : ''
    const label = `${o.nuc} NMR`
    const add = (kind: string, severity: ConsistencySeverity, message: string): void => {
      issues.push({ severity, kind, message: `${who}${label}: ${message}`, refs: [ref] })
    }
    if (!freq) add('nmr-no-frequency', 'warn', '周波数（例: 400 MHz）がありません')
    if (!solvent) add('nmr-no-solvent', 'warn', '溶媒（例: CDCl3）がありません')
    if (peaks.length === 0) {
      add('nmr-no-shifts', 'warn', 'δ の値がありません')
    } else if (o.nuc === '1H') {
      const noMult: string[] = []
      const noInt: string[] = []
      for (const pk of peaks) {
        const toks = (pk.paren ?? '').split(/[,;]/).map((t) => t.trim())
        const hasMult = toks.some((t) => MULT.test(t))
        const hasInt = toks.some((t) => /^\d+(?:\.\d+)?\s*H$/i.test(t))
        if (!hasMult) noMult.push(pk.shift)
        if (!hasInt) noInt.push(pk.shift)
      }
      const list = (a: string[]): string => (a.length > 5 ? `${a.slice(0, 5).join('、')} ほか ${a.length - 5} 件` : a.join('、'))
      if (noMult.length) add('nmr-no-multiplicity', 'warn', `δ ${list(noMult)} に多重度（s, d, t, m など）がありません`)
      if (noInt.length) add('nmr-no-integral', 'warn', `δ ${list(noInt)} に積分値（1H, 2H など）がありません`)
    }
    out.push({ id, nuc: o.nuc, freq, solvent, peaks, ref })
  }
  return out
}

function peakKey(p: Peak): string {
  return `${p.shift}|${(p.paren ?? '').toLowerCase().replace(/\s+/g, '').replace(/hz/g, '')}`
}

function checkNmrDuplicates(entries: NmrEntry[], issues: ConsistencyIssue[]): void {
  const groups = new Map<string, NmrEntry[]>()
  for (const e of entries) {
    if (!e.id || e.peaks.length === 0) continue
    const k = `${e.id}|${e.nuc}`
    ;(groups.get(k) ?? groups.set(k, []).get(k)!).push(e)
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue
    const base = g[0]
    const differing: NmrEntry[] = []
    for (const e of g.slice(1)) {
      if (base.solvent && e.solvent && base.solvent.toLowerCase().replace(/-/g, '') !== e.solvent.toLowerCase().replace(/-/g, '')) continue
      const a = base.peaks.map(peakKey)
      const b = e.peaks.map(peakKey)
      if (a.length === b.length && a.every((v, i) => v === b[i])) continue
      differing.push(e)
    }
    if (!differing.length) continue
    const other = differing[0]
    const aShifts = new Set(base.peaks.map((p) => p.shift))
    const bShifts = new Set(other.peaks.map((p) => p.shift))
    const onlyA = [...aShifts].filter((s) => !bShifts.has(s))
    const onlyB = [...bShifts].filter((s) => !aShifts.has(s))
    let detail = `ピークの数は ${base.peaks.length} と ${other.peaks.length}`
    if (onlyA.length || onlyB.length) {
      const f = (a: string[]): string => a.slice(0, 4).join(', ') + (a.length > 4 ? ' …' : '')
      detail += `。片方だけにある δ: ${onlyA.length ? f(onlyA) : '（なし）'} / ${onlyB.length ? f(onlyB) : '（なし）'}`
    } else {
      detail += '。δ は同じで、多重度・J・積分値が違います'
    }
    issues.push({
      severity: 'warn',
      kind: 'nmr-mismatch',
      message: `化合物 ${base.id} の ${base.nuc} NMR が ${g.length} か所で違います（${detail}）`,
      refs: dedupeRefs([base.ref, ...differing.map((e) => e.ref)])
    })
  }
}

function decimalsOf(s: string): number {
  return (s.split('.')[1] ?? '').length
}

function checkHrms(line: Line, issues: ConsistencyIssue[]): void {
  const text = plainOf(line.text)
  const hi = text.search(/HRMS|HR-MS|HR MS|高分解能/)
  if (hi < 0) return
  const seg = text.slice(hi).replace(/\[M[^\]]*\]\+?/g, ' ')
  const calc = /calcd?\.?[^;]*?(\d{2,4}\.\d+)/i.exec(seg)
  const found = /found\.?\s*:?[^;]*?(\d{2,4}\.\d+)/i.exec(seg) ?? /実測[値は:：\s]*(\d{2,4}\.\d+)/.exec(seg)
  const id = nmrBold(text, hi) ?? line.ctx
  const who = id ? `化合物 ${id} の ` : ''
  const ref: ConsistencyRef = { rel: line.rel, line: line.no, excerpt: excerptAround(line.raw, hi) }
  if (!calc && !found) return
  if (!calc || !found) {
    issues.push({
      severity: 'warn',
      kind: 'hrms-incomplete',
      message: `${who}HRMS: ${calc ? 'found（実測値）' : 'calcd（計算値）'}がありません`,
      refs: [ref]
    })
    return
  }
  const c = Number(calc[1])
  const f = Number(found[1])
  if (decimalsOf(calc[1]) !== decimalsOf(found[1])) {
    issues.push({
      severity: 'warn',
      kind: 'hrms-digits',
      message: `${who}HRMS: calcd（${calc[1]}）と found（${found[1]}）で小数の桁数が違います`,
      refs: [ref]
    })
  }
  const ppm = ((f - c) / c) * 1e6
  if (Math.abs(ppm) > 5) {
    issues.push({
      severity: 'warn',
      kind: 'hrms-error',
      message: `${who}HRMS: calcd ${calc[1]} と found ${found[1]} の差が ${ppm.toFixed(1)} ppm です（5 ppm を超えています）`,
      refs: [ref]
    })
  }
}

// ---- 本文と SI の化合物 ----

/** 「SI」「supporting」「supplementary」「補足」を含むファイル名か */
export function isSiFile(rel: string): boolean {
  const base = rel.split('/').pop() ?? rel
  return /(^|[^A-Za-z])SI([^A-Za-z]|$)|supporting|supplement|補足|Supp(?![a-z])/i.test(base) && !/^(?:design|decision)/i.test(base)
}

function checkMainVsSi(files: ConsistencyInput[], lines: Line[], issues: ConsistencyIssue[]): void {
  const si = new Set(files.filter((f) => isSiFile(f.rel)).map((f) => f.rel))
  const main = new Set(files.filter((f) => !isSiFile(f.rel)).map((f) => f.rel))
  // 本文と SI のどちらも分からなければ、出さない
  if (si.size === 0 || main.size === 0) return
  const first = (side: Set<string>): Map<string, ConsistencyRef> => {
    const m = new Map<string, ConsistencyRef>()
    for (const l of lines) {
      if (!side.has(l.rel)) continue
      const ids = new Set(findMentions(l.text).map((x) => x.id))
      if (l.isHeading && l.ctx) ids.add(l.ctx)
      for (const id of ids) if (!m.has(id)) m.set(id, { rel: l.rel, line: l.no, excerpt: excerptAround(l.raw) })
    }
    return m
  }
  const inMain = first(main)
  const inSi = first(si)
  const onlyMain = [...inMain.keys()].filter((k) => !inSi.has(k)).sort(cmpId)
  const onlySi = [...inSi.keys()].filter((k) => !inMain.has(k)).sort(cmpId)
  if (onlyMain.length) {
    issues.push({
      severity: 'info',
      kind: 'only-in-main',
      message: `本文にだけ出てくる化合物があります（SI に見つかりません）: ${onlyMain.join('、')}`,
      refs: onlyMain.map((k) => inMain.get(k)!)
    })
  }
  if (onlySi.length) {
    issues.push({
      severity: 'info',
      kind: 'only-in-si',
      message: `SI にだけある化合物があります（本文に見つかりません）: ${onlySi.join('、')}`,
      refs: onlySi.map((k) => inSi.get(k)!)
    })
  }
}

function cmpId(a: string, b: string): number {
  const na = parseInt(a, 10)
  const nb = parseInt(b, 10)
  return na - nb || (a < b ? -1 : a > b ? 1 : 0)
}

// ---- 入口 ----

const ORDER: Record<ConsistencySeverity, number> = { error: 0, warn: 1, info: 2 }

export function checkConsistency(files: ConsistencyInput[]): ConsistencyIssue[] {
  const issues: ConsistencyIssue[] = []
  const lines: Line[] = []
  for (const f of files) lines.push(...readLines(f))
  const yields: YieldHit[] = []
  const nmrs: NmrEntry[] = []
  for (const l of lines) {
    if (l.isHeading) continue
    yields.push(...findYields(l))
    nmrs.push(...parseNmr(l, issues))
    checkHrms(l, issues)
  }
  checkYields(yields, issues)
  checkNmrDuplicates(nmrs, issues)
  checkMainVsSi(files, lines, issues)
  const rank = (i: ConsistencyIssue): string => `${i.refs[0]?.rel ?? ''}\u0000${String(i.refs[0]?.line ?? 0).padStart(7, '0')}`
  return issues.sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0))
}
