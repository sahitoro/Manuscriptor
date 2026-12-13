// Jade（https://github.com/s-orita-dev/jade-md, MIT）の jade-core を、N-API モジュール jade-napi 経由で使う。
// native/jade_napi.node は npm run setup:jade で作る。無ければ null を返し、呼ぶ側は JS の実装に切り替える。
// 型は reference/jade-md/crates/jade-napi/index.d.ts の写し（使う所だけ）。

import fs from 'node:fs'
import path from 'node:path'

export interface JadeMemo {
  /** 仮想パス（ルート名/サブフォルダ/タイトル.md） */
  file: string
  folder: string
  title: string
  body: string
  meta: Record<string, string>
  updated: number
  broken: boolean
}

export interface JadeScanResult {
  memos: JadeMemo[]
  dirs: string[]
  errors: { path: string; message: string }[]
}

export interface JadeVault {
  readonly size: number
  search(query: string): { files: string[]; errors: { text: string; detail: string }[] }
  backlinks(file: string): { file: string; lineStarts: number[] }[]
  resolveWiki(target: string, fromFolder: string): string | null
  tagsOf(file: string): string[]
}

export interface JadeNapi {
  scanRoot(dir: string, rootName: string, ignore?: string | null): Promise<JadeScanResult>
  Vault: new (memos: JadeMemo[]) => JadeVault
}

let loaded: JadeNapi | null | undefined

export function loadJade(appRoot: string): JadeNapi | null {
  if (loaded !== undefined) return loaded
  const file = path.join(appRoot, 'native', 'jade_napi.node')
  loaded = null
  if (!fs.existsSync(file)) return loaded
  try {
    // .node は bundler に通さず、そのまま読む
    loaded = require(file) as JadeNapi
  } catch (e) {
    console.warn(`[jade] ${file} を読めませんでした。JS の実装で動きます`, e)
  }
  return loaded
}
