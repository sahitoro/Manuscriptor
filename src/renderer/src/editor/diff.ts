// 語単位の差分（推敲の前と後を見比べる）。外部ライブラリなしの、小さな LCS（最長共通部分列）。
// 英語は語・空白・記号のまとまり、日本語は 1 文字ずつに区切って比べる。

export type DiffKind = 'eq' | 'del' | 'add'

export interface DiffPart {
  kind: DiffKind
  text: string
}

/** 語・空白・日本語の 1 文字・記号 1 つ、のどれかにあたる */
const TOKEN = /[\p{L}\p{N}_'’-]+|\s+|./gsu
const JA_CHAR = /[぀-ヿ㐀-鿿ｦ-ﾟ]/u

/** 文字列を比べる単位に区切る。日本語の文字は 1 文字ずつ */
export function tokenize(s: string): string[] {
  const out: string[] = []
  for (const m of s.matchAll(TOKEN)) {
    const t = m[0]
    if (JA_CHAR.test(t)) {
      // 「語」の regex は日本語の連続も 1 つにまとめるので、ここで 1 文字ずつに割る
      for (const ch of t) out.push(ch)
    } else out.push(t)
  }
  return out
}

/** 表の大きさの上限（これを超えたら、細かい差分はあきらめて丸ごと入れ替えとして出す） */
const MAX_CELLS = 4_000_000

/** 2 つの列の LCS から、残る・消える・増えるを並べる */
function diffSeq(a: string[], b: string[]): DiffPart[] {
  const parts: DiffPart[] = []
  const push = (kind: DiffKind, text: string): void => {
    if (!text) return
    const last = parts[parts.length - 1]
    if (last && last.kind === kind) last.text += text
    else parts.push({ kind, text })
  }
  // 頭と尻の同じところは先に外す
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  push('eq', a.slice(0, head).join(''))
  const x = a.slice(head, a.length - tail)
  const y = b.slice(head, b.length - tail)
  if (x.length === 0 || y.length === 0 || (x.length + 1) * (y.length + 1) > MAX_CELLS) {
    push('del', x.join(''))
    push('add', y.join(''))
  } else {
    const w = y.length + 1
    // lcs[i*w+j] = x[i..] と y[j..] の LCS の長さ
    const lcs = new Uint32Array((x.length + 1) * w)
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) {
        push('eq', x[i])
        i++
        j++
      } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) push('del', x[i++])
      else push('add', y[j++])
    }
    while (i < x.length) push('del', x[i++])
    while (j < y.length) push('add', y[j++])
  }
  push('eq', a.slice(a.length - tail).join(''))
  return parts
}

/** before から after への差分。連なる削除と追加は、削除を先にそろえて並べる */
export function diffText(before: string, after: string): DiffPart[] {
  const raw = diffSeq(tokenize(before), tokenize(after))
  // del/add が交互に出ても読みやすいよう、変更のかたまりごとに「削除 → 追加」の順にまとめる
  const out: DiffPart[] = []
  let dels = ''
  let adds = ''
  const flush = (): void => {
    if (dels) out.push({ kind: 'del', text: dels })
    if (adds) out.push({ kind: 'add', text: adds })
    dels = ''
    adds = ''
  }
  for (const p of raw) {
    if (p.kind === 'del') dels += p.text
    else if (p.kind === 'add') adds += p.text
    else {
      flush()
      out.push(p)
    }
  }
  flush()
  return out
}

/** 日本語が含まれる（英訳か、日本語の推敲か）の見分けに使う */
export function hasJapanese(s: string): boolean {
  return JA_CHAR.test(s)
}

/** 差分の大きさ（変わった文字の割合 0〜1）。ほぼ別の文なら、差分より並べて見るほうが読みやすい */
export function changeRatio(parts: DiffPart[]): number {
  let same = 0
  let changed = 0
  for (const p of parts) {
    if (p.kind === 'eq') same += p.text.length
    else changed += p.text.length
  }
  return same + changed === 0 ? 0 : changed / (same + changed)
}
