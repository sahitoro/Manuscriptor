// 本文に入れた訳文と、それを作った会話の記録。
// 原稿フォルダが開かれているときは <workspace>/.manuscriptor/provenance.json に相対パスで保存し、
// Mac・Windows・クラウド（Box / Google Drive）間で翻訳の紐付けを共有できるようにする。
// 従来の userData/provenance.json にある記録も読み取れる（後方互換）。

import fs from 'node:fs'
import path from 'node:path'
import type { Provenance } from '../shared/types'

/** パスを / 区切りに正規化 */
function normSlash(p: string): string {
  return p.split(path.sep).join('/')
}

export class ProvenanceStore {
  private entries: Provenance[] | null = null
  private wsRoot: string | null = null
  private wsEntries: Provenance[] | null = null

  constructor(private legacyFile: string) {}

  /** 原稿フォルダを切り替える（共有の .manuscriptor/provenance.json を使うため） */
  setWorkspace(root: string | null): void {
    const next = root ? path.resolve(root) : null
    if (this.wsRoot === next) return
    this.wsRoot = next
    this.wsEntries = null
  }

  private wsFile(): string | null {
    return this.wsRoot ? path.join(this.wsRoot, '.manuscriptor', 'provenance.json') : null
  }

  /** 原稿フォルダ内なら相対パス（/ 区切り）、外ならそのまま */
  private toKey(doc: string): { inWs: boolean; key: string } {
    if (this.wsRoot) {
      const abs = path.resolve(doc)
      const rel = path.relative(this.wsRoot, abs)
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        return { inWs: true, key: normSlash(rel) }
      }
    }
    return { inWs: false, key: doc }
  }

  list(doc: string): Provenance[] {
    const { inWs, key } = this.toKey(doc)
    const byId = new Map<string, Provenance>()
    // まず旧ストア（絶対パス）から読む
    for (const e of this.loadLegacy()) {
      if (e.file === doc) byId.set(e.id, e)
    }
    // ワークスペース共有ストア（相対パス）があれば上書き優先
    if (inWs) {
      for (const e of this.loadWs()) {
        if (e.file === key) byId.set(e.id, { ...e, file: doc })
      }
    }
    return [...byId.values()]
  }

  get(doc: string, id: string): Provenance | null {
    return this.list(doc).find((e) => e.id === id) ?? null
  }

  put(entry: Provenance): void {
    const { inWs, key } = this.toKey(entry.file)
    if (inWs) {
      const stored: Provenance = { ...entry, file: key }
      const all = this.loadWs().filter((e) => !(e.file === key && e.id === entry.id))
      all.push(stored)
      this.saveWs(all)
      return
    }
    const all = this.loadLegacy().filter((e) => !(e.file === entry.file && e.id === entry.id))
    all.push(entry)
    this.saveLegacy(all)
  }

  /**
   * 訳文の今の形に合わせる。本文に無いもの（消した・⌘Z で戻した訳）は、やり直し（⌘⇧Z）で戻ることがあるので消さずに残す。
   * 残したものは、次に開いたときに本文から見つからなければ、印が付かないだけ。
   */
  sync(doc: string, texts: { id: string; text: string }[]): void {
    const now = new Map(texts.map((t) => [t.id, t.text]))
    const { inWs, key } = this.toKey(doc)
    if (inWs) {
      let changed = false
      const all = this.loadWs().map((e) => {
        const text = e.file === key ? now.get(e.id) : undefined
        if (text === undefined || text === e.text) return e
        changed = true
        return { ...e, text }
      })
      if (changed) this.saveWs(all)
    }
    let legacyChanged = false
    const legacy = this.loadLegacy().map((e) => {
      const text = e.file === doc ? now.get(e.id) : undefined
      if (text === undefined || text === e.text) return e
      legacyChanged = true
      return { ...e, text }
    })
    if (legacyChanged) this.saveLegacy(legacy)
  }

  /** ファイル・フォルダの名前が変わったら、記録の場所も付け替える */
  move(from: string, to: string): void {
    const f = this.toKey(from)
    const t = this.toKey(to)
    if (f.inWs && t.inWs) {
      let changed = false
      const all = this.loadWs().map((e) => {
        if (e.file !== f.key && !e.file.startsWith(f.key + '/')) return e
        changed = true
        return { ...e, file: t.key + e.file.slice(f.key.length) }
      })
      if (changed) this.saveWs(all)
    }
    let legacyChanged = false
    const sep = path.sep
    const legacy = this.loadLegacy().map((e) => {
      if (e.file !== from && !e.file.startsWith(from + '/') && !e.file.startsWith(from + sep)) return e
      legacyChanged = true
      return { ...e, file: to + e.file.slice(from.length) }
    })
    if (legacyChanged) this.saveLegacy(legacy)
  }

  private loadWs(): Provenance[] {
    if (this.wsEntries) return this.wsEntries
    const file = this.wsFile()
    if (!file) return []
    try {
      this.wsEntries = JSON.parse(fs.readFileSync(file, 'utf8')) as Provenance[]
    } catch {
      this.wsEntries = []
    }
    return this.wsEntries
  }

  private saveWs(all: Provenance[]): void {
    const file = this.wsFile()
    if (!file) return
    this.wsEntries = all
    writeAtomic(file, all)
  }

  private loadLegacy(): Provenance[] {
    if (this.entries) return this.entries
    try {
      this.entries = JSON.parse(fs.readFileSync(this.legacyFile, 'utf8')) as Provenance[]
    } catch {
      this.entries = []
    }
    return this.entries
  }

  private saveLegacy(all: Provenance[]): void {
    this.entries = all
    writeAtomic(this.legacyFile, all)
  }
}

function writeAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1))
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
}
