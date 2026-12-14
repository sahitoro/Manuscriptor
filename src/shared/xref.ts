// Fig / Table / Scheme / Eq の自動採番（本文: 1, 2, ... / SI: S1, S2, ...）。
// Quarto / manuscript-markdown 互換の {#fig-id}・{#tbl-id}・{#sch-id}・{#eq-id} と @fig-id 参照を扱う。
// main（書き出し・ワークスペース集計）と renderer（リアルタイムプレビュー・補完・図表リスト）の両方から使う純粋モジュール。

export type XrefKind = 'fig' | 'tbl' | 'sch' | 'eq'

export interface XrefEntry {
  /** ラベル ID（例: 'fig-overview', 'tbl-s-summary'） */
  id: string
  kind: XrefKind
  /** 連番文字列（本文: '1', '2' / SI: 'S1', 'S2'） */
  number: string
  /** SI 扱いなら true */
  si: boolean
  /** 短い表示名（例: 'Fig. 1', 'Table S1', 'Scheme 2', 'Eq. 1'） */
  label: string
  /** キャプション文字列（取れた場合） */
  caption: string
  /** 定義されているファイル（原稿フォルダからの相対パス） */
  file: string
  /** 定義行（1 始まり） */
  line: number
}

export interface XrefFileInput {
  rel: string
  text: string
}

export const XREF_ID_RE = /^(fig|tbl|sch|eq)-([A-Za-z0-9][A-Za-z0-9_-]*)$/i

const KIND_DISPLAY: Record<XrefKind, string> = {
  fig: 'Fig.',
  tbl: 'Table',
  sch: 'Scheme',
  eq: 'Eq.'
}

const KIND_FULL: Record<XrefKind, string> = {
  fig: 'Figure',
  tbl: 'Table',
  sch: 'Scheme',
  eq: 'Eq.'
}

/** ファイル名または frontmatter から SI（Supporting Information）ファイルか判定する */
export function isSiFile(rel: string, text = ''): boolean {
  const norm = rel.replace(/\\/g, '/')
  if (/(?:^|\/)(?:si|supporting|supplement|supplementary|appendix|s\d+)(?:[._\-\s/]|$)/i.test(norm)) return true
  const fm = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)?.[1]
  if (fm && (/^\s*si\s*:\s*true\b/im.test(fm) || /^\s*prefix\s*:\s*["']?S["']?\s*$/im.test(fm))) return true
  return false
}

/** ラベル ID 自体が SI プレフィックス（fig-s-xxx など）を持つか */
function isSiId(id: string): boolean {
  return /^(?:fig|tbl|sch|eq)-s-/i.test(id)
}

/** コードブロック・YAML frontmatter を除いた各行を走査するためのマスク付き行一覧 */
function scannableLines(text: string): { lineNo: number; line: string; skip: boolean }[] {
  const rawLines = text.split(/\r?\n/)
  const out: { lineNo: number; line: string; skip: boolean }[] = []
  let inFront = false
  let inFence: string | null = null

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    if (i === 0 && /^\uFEFF?---[ \t]*$/.test(line)) {
      inFront = true
      out.push({ lineNo: i + 1, line, skip: true })
      continue
    }
    if (inFront) {
      out.push({ lineNo: i + 1, line, skip: true })
      if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) inFront = false
      continue
    }
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (!inFence) inFence = fence[1][0]
      else if (fence[1][0] === inFence) inFence = null
      out.push({ lineNo: i + 1, line, skip: true })
      continue
    }
    out.push({ lineNo: i + 1, line, skip: inFence !== null })
  }
  return out
}

function cleanCaption(raw: string): string {
  return raw
    .replace(/^\s*[:.：。\-\s]+/, '')
    .replace(/\{#[A-Za-z0-9_-]+[^}]*\}/g, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 1 行の中から図表ラベル定義 `{#(fig|tbl|sch|eq)-...}` を抽出する */
function parseDefInLine(line: string): { id: string; kind: XrefKind; caption: string } | null {
  // 1. 画像キャプション: ![Caption](path){#fig-xxx ...}
  const img = /!\[([^\]]*)\]\([^)]*\)\s*\{[^}]*#((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)\b[^}]*\}/i.exec(line)
  if (img) {
    const id = img[2]
    const kind = id.split('-')[0].toLowerCase() as XrefKind
    return { id, kind, caption: cleanCaption(img[1]) }
  }
  // 2. 表キャプション: : Caption {#tbl-xxx}
  const tbl = /^\s*:\s+(.+?)\s*\{[^}]*#((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)\b[^}]*\}\s*$/i.exec(line)
  if (tbl) {
    const id = tbl[2]
    const kind = id.split('-')[0].toLowerCase() as XrefKind
    return { id, kind, caption: cleanCaption(tbl[1]) }
  }
  // 3. 数式ブロックや一般キャプション行内の {#fig-xxx} / {#tbl-xxx} / {#sch-xxx} / {#eq-xxx}
  const gen = /\{[^}]*#((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)\b[^}]*\}/i.exec(line)
  if (gen) {
    const id = gen[1]
    const kind = id.split('-')[0].toLowerCase() as XrefKind
    // "Figure {#fig-a}: Caption" や "$$ ... $$ {#eq-a}" からキャプションらしき部分を抜く
    const after = line.slice(gen.index + gen[0].length)
    const before = line.slice(0, gen.index)
    let caption = cleanCaption(after)
    if (!caption) {
      caption = cleanCaption(
        before
          .replace(/\$\$.*?\$\$/g, '')
          .replace(/^(?:\*\*|__)?(?:Figures?|Figs?\.?|Tables?|Schemes?|Equations?|Eqs?\.?|図|表|スキーム|式)(?:\*\*|__)?\s*/i, '')
      )
    }
    return { id, kind, caption }
  }
  return null
}

/** ワークスペース内のファイル群を出現順に採番して一覧とマップを返す */
export function collectCrossRefs(files: XrefFileInput[], activeRel?: string | null): {
  entries: XrefEntry[]
  byId: Map<string, XrefEntry>
} {
  // 本文ファイルを先に、SI ファイルを後に並べる（同グループ内は activeRel を先頭、あとは名前順）
  const sorted = [...files].sort((a, b) => {
    const aSi = isSiFile(a.rel, a.text) ? 1 : 0
    const bSi = isSiFile(b.rel, b.text) ? 1 : 0
    if (aSi !== bSi) return aSi - bSi
    if (activeRel) {
      if (a.rel === activeRel) return -1
      if (b.rel === activeRel) return 1
    }
    return a.rel.localeCompare(b.rel, 'en')
  })

  const counters = {
    main: { fig: 0, tbl: 0, sch: 0, eq: 0 } as Record<XrefKind, number>,
    si: { fig: 0, tbl: 0, sch: 0, eq: 0 } as Record<XrefKind, number>
  }
  const entries: XrefEntry[] = []
  const byId = new Map<string, XrefEntry>()

  for (const f of sorted) {
    const fileIsSi = isSiFile(f.rel, f.text)
    for (const { lineNo, line, skip } of scannableLines(f.text)) {
      if (skip) continue
      const def = parseDefInLine(line)
      if (!def || byId.has(def.id)) continue
      const si = fileIsSi || isSiId(def.id)
      const bucket = si ? counters.si : counters.main
      bucket[def.kind]++
      const number = si ? `S${bucket[def.kind]}` : String(bucket[def.kind])
      const entry: XrefEntry = {
        id: def.id,
        kind: def.kind,
        number,
        si,
        label: `${KIND_DISPLAY[def.kind]} ${number}`,
        caption: def.caption,
        file: f.rel,
        line: lineNo
      }
      entries.push(entry)
      byId.set(def.id, entry)
    }
  }
  return { entries, byId }
}

/** 相互参照文字列（@fig-xxx / [-@fig-xxx]）を書き出し用の表示テキストに展開する */
function formatRef(entry: XrefEntry, numberOnly: boolean, useFull: boolean): string {
  if (numberOnly) return entry.number
  if (entry.kind === 'eq') return `Eq. (${entry.number})`
  const prefix = useFull ? KIND_FULL[entry.kind] : KIND_DISPLAY[entry.kind]
  return `${prefix} ${entry.number}`
}

/**
 * 書き出し（Word / PDF / LaTeX）前に、図表キャプションの {#fig-xxx} と本文中の @fig-xxx を
 * ワークスペース最新の自動番号へ展開する（原稿ファイル自体は変更しない）。
 */
export function resolveCrossRefsForExport(
  md: string,
  byId: Map<string, XrefEntry>,
  format: 'docx' | 'pdf' | 'latex'
): string {
  if (byId.size === 0) return md
  const rows = scannableLines(md)
  const outLines = rows.map(({ line, skip }) => {
    if (skip) return line
    let s = line

    // 1. 画像キャプション: ![Caption](img){#fig-xxx ...}
    s = s.replace(
      /!\[([^\]]*)\]\(([^)]*)\)\s*\{([^}]*)\}/g,
      (whole, cap: string, src: string, attrs: string) => {
        const m = /#((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)\b/i.exec(attrs)
        if (!m) return whole
        const e = byId.get(m[1])
        if (!e) return whole
        const restAttrs = attrs.replace(/#(?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*/i, '').trim()
        const tail = restAttrs ? `{${restAttrs}}` : ''
        // Word では Pandoc が Figure 番号を自動付与しないため明示する。LaTeX/PDF は SI のとき S番号を明示
        const needPrefix = format === 'docx' || e.si || e.kind === 'sch'
        const already = /^(?:Figures?|Figs?\.?|Schemes?|図|スキーム)\s*S?\d+/i.test(cap.trim())
        const nextCap = needPrefix && !already ? `${KIND_FULL[e.kind]} ${e.number}. ${cap.trim()}` : cap
        return `![${nextCap}](${src})${tail}`
      }
    )

    // 2. 表キャプション: : Caption {#tbl-xxx}
    s = s.replace(
      /^(\s*:\s+)(.+?)\s*\{[^}]*#((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)\b[^}]*\}\s*$/i,
      (whole, lead: string, cap: string, id: string) => {
        const e = byId.get(id)
        if (!e) return whole
        const needPrefix = format === 'docx' || e.si
        const already = /^(?:Tables?|表)\s*S?\d+/i.test(cap.trim())
        return needPrefix && !already ? `${lead}${KIND_FULL[e.kind]} ${e.number}. ${cap.trim()}` : `${lead}${cap.trim()}`
      }
    )

    // 3. 数式ラベル: $$ ... $$ {#eq-xxx}
    s = s.replace(
      /\$\$([^$]+)\$\$\s*\{[^}]*#(eq-[A-Za-z0-9][A-Za-z0-9_-]*)\b[^}]*\}/gi,
      (whole, expr: string, id: string) => {
        const e = byId.get(id)
        if (!e) return whole
        return `$$${expr.trimEnd()} \\tag{${e.number}}$$`
      }
    )

    // 4. 明示キャプション行: Figure {#fig-xxx}: Caption / Table {#tbl-xxx}. Caption
    s = s.replace(
      /\{[^}]*#((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)\b[^}]*\}/gi,
      (whole, id: string) => {
        const e = byId.get(id)
        return e ? e.number : whole
      }
    )

    // 5. インラインコードを避けながら @fig-xxx / [-@fig-xxx] / [@fig-xxx; @fig-yyy] を展開
    s = s.replace(/(`[^`\n]*`)|(\[[^\]]*@(?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*[^\]]*\])|(?<![\w@])(-?)@((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)/gi,
      (whole, code?: string, bracketed?: string, minus?: string, id?: string) => {
        if (code) return whole
        if (bracketed) {
          // 文献キー（@oke1982 等）が混ざっていなければ角括弧を展開、混ざっていれば図表だけ置換
          const replaced = bracketed.replace(
            /(?<![\w@])(-?)@((?:fig|tbl|sch|eq)-[A-Za-z0-9][A-Za-z0-9_-]*)/gi,
            (m, neg: string, bid: string) => {
              const e = byId.get(bid)
              return e ? formatRef(e, neg === '-', false) : m
            }
          )
          // すべて展開されて他に @ が無ければ外側の [ ] を外す（[-@fig-a] → 1, [@fig-a] → Fig. 1）
          if (!/@[A-Za-z]/.test(replaced)) return replaced.slice(1, -1)
          return replaced
        }
        if (id) {
          const e = byId.get(id)
          if (!e) return whole
          return formatRef(e, minus === '-', false)
        }
        return whole
      }
    )

    return s
  })
  return outLines.join('\n')
}
