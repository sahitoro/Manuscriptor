// 訳の前後で、数値・化学式・単位・化合物番号・引用・図表番号が変わっていないかを、本文に入れる前に機械で確かめる。
// 1. 同梱の materials-ja-en スキルの scripts/verify.py（数値・単位・化学式・電荷・図表番号。スキルと同じ照合）
// 2. アプリの照合（化合物番号・引用キー・図表番号・電荷。verify.py が見ない所と、Python が無いときの代わり）
// 指摘があれば、自動で入れずに確認カードで止める。指摘が無くても、意味の正しさは保証しない。

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FidelityFinding, FidelityReport } from '../shared/types'

const VERIFY_TIMEOUT_MS = 15000

/** 見比べる前の正規化（全角数字・上付き下付き・記号のゆれをそろえる） */
export function normalize(s: string): string {
  const sup: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-' }
  const sub: Record<string, string> = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', '₊': '+', '₋': '-' }
  // 上付きは NFKC より先に ^ を付ける（NFKC は ³⁺ をただの 3+ にしてしまう）
  return s
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (run) => '^' + [...run].map((c) => sup[c]).join(''))
    .replace(/[₀₁₂₃₄₅₆₇₈₉₊₋]/g, (c) => sub[c])
    .normalize('NFKC')
    .replace(/\^\{([^}]*)\}/g, '^$1')
    .replace(/[−–]/g, '-')
}

/**
 * mhchem（$\ce{Fe^{3+}}$）を、ふつうの書き方（Fe³⁺）に直す。verify.py は mhchem を読まないので、渡す前に両方をそろえる
 */
export function ceToPlain(s: string): string {
  const sup: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻' }
  const toSup = (x: string): string => [...x].map((c) => sup[c] ?? c).join('')
  return s.replace(/\$?\\ce\{((?:[^{}]|\{[^{}]*\})*)\}\$?/g, (_m, body: string) =>
    body.replace(/\^\{([0-9]*[+-])\}|\^([0-9]*[+-])/g, (_x, a?: string, b?: string) => toSup(a ?? b ?? ''))
  )
}

/** 多重集合の差（a にあって b に無いもの） */
function missing(a: string[], b: string[]): string[] {
  const rest = new Map<string, number>()
  for (const x of b) rest.set(x, (rest.get(x) ?? 0) + 1)
  const out: string[] = []
  for (const x of a) {
    const n = rest.get(x) ?? 0
    if (n > 0) rest.set(x, n - 1)
    else out.push(x)
  }
  return out
}

/** 引用キー（[@key]・[@a; @b]・@key） */
function citeKeys(s: string): string[] {
  const out: string[] = []
  for (const m of s.matchAll(/(?<![\w@])@([A-Za-z0-9_][\w:.#$%&+?<>~/-]*[A-Za-z0-9_])/g)) out.push(m[1])
  return out
}

/** 化合物番号（太字の 1a・**3**・**S1** など。論文の化合物は太字で書くのが普通） */
function compoundLabels(s: string): string[] {
  const out: string[] = []
  for (const m of s.matchAll(/\*\*\s*([0-9]{1,3}[a-z]{0,2}|S?[0-9]{1,3}[a-z]{0,2}(?:[·•][A-Za-z0-9]+)?)\s*\*\*/g)) out.push(m[1])
  return out
}

/** 図表・式・スキームの番号（図 2・Fig. 2・Figure S3・表 1・Table 1・式 (3)・Scheme 1） */
function labels(s: string): string[] {
  const t = normalize(s)
  const out: string[] = []
  const kinds: [RegExp, string][] = [
    [/(?:図|Fig(?:ure)?s?\.?)\s*(S?\d+[a-z]?)/gi, 'Fig.'],
    [/(?:表|Tables?)\s*(S?\d+)/gi, 'Table'],
    [/(?:スキーム|Schemes?)\s*(S?\d+)/gi, 'Scheme'],
    [/(?:式|Eqs?\.?|Equations?)\s*\(?(S?\d+)\)?/gi, 'Eq.']
  ]
  for (const [re, name] of kinds) for (const m of t.matchAll(re)) out.push(`${name} ${m[1].toUpperCase()}`)
  return out
}

/** 電荷つきのイオン・化学式（Fe³⁺・Fe^3+・Fe^{3+}・SO4^2-）。正規化した形で返す */
function charges(s: string): string[] {
  const out: string[] = []
  for (const m of normalize(s).matchAll(/([A-Z][a-z]?[A-Za-z0-9()]*)\^(\d*[+-])/g)) out.push(`${m[1]}${m[2]}`)
  return out
}

/** 数（Python が無いときだけ使う簡単な照合）。引用キー・図表番号・化合物番号の中の数は除く */
function numbers(s: string): string[] {
  let t = normalize(s)
  t = t.replace(/\[@[^\]]*\]|@[\w:.-]+/g, ' ')
  t = t.replace(/\*\*[^*]{1,8}\*\*/g, ' ')
  t = t.replace(/(?:図|Fig(?:ure)?s?\.?|表|Tables?|スキーム|Schemes?|式|Eqs?\.?)\s*\(?S?\d+[a-z]?\)?/gi, ' ')
  const out: string[] = []
  for (const m of t.matchAll(/(?<![\w.])\d+(?:[.,]\d+)*(?![\w])/g)) out.push(m[0].replace(/,/g, ''))
  return out
}

/** アプリの照合 */
export function appCheck(source: string, result: string, withNumbers: boolean): FidelityFinding[] {
  const f: FidelityFinding[] = []
  const add = (severity: FidelityFinding['severity'], code: string, message: string): void => {
    f.push({ severity, code, message, engine: 'app' })
  }
  const pairs: [string, (s: string) => string[], string][] = [
    ['COMPOUND', compoundLabels, '化合物番号'],
    ['CITE', citeKeys, '引用キー'],
    ['LABEL', labels, '図表・式の番号'],
    ['CHARGE', charges, '電荷つきの化学式']
  ]
  if (withNumbers) pairs.push(['NUMBER', numbers, '数値'])
  for (const [code, pick, name] of pairs) {
    const a = pick(source)
    const b = pick(result)
    for (const x of missing(a, b)) add('error', `${code}_MISSING`, `${name}が訳文に無い・変わった: ${x}`)
    for (const x of missing(b, a)) add('warn', `${code}_EXTRA`, `${name}が原文に無いのに訳文にある: ${x}`)
  }
  return f
}

// ---- verify.py ----

let pythonCache: string | null | undefined

/** 使える python3 を探す。Xcode の CLT が無い mac の /usr/bin/python3 や Windows Store スタブは避ける */
function findPython(): Promise<string | null> {
  if (pythonCache !== undefined) return Promise.resolve(pythonCache)
  return new Promise((resolve) => {
    const done = (p: string | null): void => {
      pythonCache = p
      resolve(p)
    }
    if (process.platform === 'win32') {
      const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean)
      const candidates: string[] = []
      for (const dir of pathDirs) {
        if (/\\Microsoft\\WindowsApps$/i.test(dir.replace(/\\+$/, ''))) continue
        for (const name of ['python.exe', 'python3.exe']) {
          const full = path.join(dir, name)
          if (fs.existsSync(full)) candidates.push(full)
        }
      }
      const tryNext = (idx: number): void => {
        if (idx >= candidates.length) return done(null)
        const cand = candidates[idx]
        execFile(cand, ['--version'], { timeout: 3000, windowsHide: true }, (err) => {
          if (!err) done(cand)
          else tryNext(idx + 1)
        })
      }
      tryNext(0)
      return
    }
    const candidates = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3']
    for (const c of candidates.slice(0, 2)) if (fs.existsSync(c)) return done(c)
    if (process.platform !== 'darwin') return done(fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : null)
    execFile('/usr/bin/xcode-select', ['-p'], { timeout: 3000 }, (err) => done(!err && fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : null))
  })
}

interface VerifyItem {
  severity: string
  code: string
  message: string
}

/** スキルの verify.py を動かす。動かせなければ null */
async function runVerify(pluginDir: string, source: string, draft: string): Promise<{ items: FidelityFinding[]; status: string } | null> {
  const script = path.join(pluginDir, 'skills', 'materials-ja-en', 'scripts', 'verify.py')
  const py = await findPython()
  if (!py || !fs.existsSync(script)) return null
  // 原稿フォルダには置かない（OS の一時フォルダ）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscriptor-verify-'))
  try {
    const ja = path.join(dir, 'ja.txt')
    const en = path.join(dir, 'en.txt')
    fs.writeFileSync(ja, source, 'utf8')
    fs.writeFileSync(en, draft, 'utf8')
    const out = await new Promise<string | null>((resolve) => {
      execFile(
        py,
        ['-B', script, '--source', ja, '--draft', en, '--json'],
        { timeout: VERIFY_TIMEOUT_MS, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
        (_err, stdout) => resolve(stdout ? String(stdout) : null) // 終了コード 1 は「要確認」なので、出力があれば読む
      )
    })
    if (!out) return null
    const j = JSON.parse(out) as { machine_status?: string; errors?: VerifyItem[]; warnings?: VerifyItem[]; judgement?: VerifyItem[] }
    if (!j.machine_status || j.machine_status === 'not_run') return null
    const items: FidelityFinding[] = []
    for (const [list, sev] of [
      [j.errors, 'error'],
      [j.warnings, 'warn'],
      [j.judgement, 'warn']
    ] as const) {
      for (const it of list ?? []) items.push({ severity: sev, code: it.code, message: it.message, engine: 'verify.py' })
    }
    return { items, status: j.machine_status }
  } catch {
    return null
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** 同じ指摘を 2 つのエンジンが出したら、1 つにまとめる（verify.py を残す） */
function dedupe(items: FidelityFinding[]): FidelityFinding[] {
  const seen = new Set<string>()
  const key = (x: FidelityFinding): string => {
    const tail = normalize(x.message.split(/:\s*/).pop() ?? '').toLowerCase().replace(/[\s.]/g, '')
    return `${x.code.split('_').pop()}|${tail}`
  }
  const out: FidelityFinding[] = []
  for (const x of [...items.filter((i) => i.engine === 'verify.py'), ...items.filter((i) => i.engine === 'app')]) {
    const k = key(x)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(x)
  }
  return out
}

/** 日本語が入っているか（日→英の訳かどうかの目安） */
function hasJapanese(s: string): boolean {
  return /[぀-ヿ一-鿿]/.test(s)
}

/**
 * 訳の前後を照らし合わせる。
 * 日→英の訳（原文に日本語があり、訳文がおもに英語）なら verify.py も使う。推敲など同じ言語どうしは、アプリの照合だけ
 */
export async function checkFidelity(pluginDir: string, source: string, result: string): Promise<FidelityReport> {
  const strip = (s: string): string => s.replace(/<!--[\s\S]*?-->/g, ' ')
  const src = strip(source)
  const out = strip(result)
  const jaToEn = hasJapanese(src) && !hasJapanese(out.replace(/\[[^\]]*\]/g, ''))
  const engines: string[] = []
  let items: FidelityFinding[] = []
  let pyRan = false
  if (jaToEn) {
    const v = await runVerify(pluginDir, ceToPlain(src), ceToPlain(out))
    if (v) {
      pyRan = true
      engines.push('verify.py')
      items.push(...v.items)
    }
  }
  engines.push('app')
  items.push(...appCheck(ceToPlain(src), ceToPlain(out), !pyRan))
  items = dedupe(items)
  const status: FidelityReport['status'] = items.some((i) => i.severity === 'error') ? 'error' : items.length ? 'review' : 'clear'
  return { status, findings: items, engines, note: jaToEn && !pyRan ? 'python3 が見つからないため、数値はアプリの簡単な照合だけです' : undefined }
}
