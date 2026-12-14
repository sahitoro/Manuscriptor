// 原稿フォルダ（Jade の Vault にあたる）。フォルダの .md をそのまま原稿として扱い、独自のデータベースは持たない。
// エクスプローラーの木は JS でたどり、全文検索は jade-core があればそれに任せる（無ければ JS の簡単な実装）。

import { shell } from 'electron'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { FileEntry, SearchResult, TreeNode, WorkspaceInfo, WriteResult } from '../shared/types'
import { loadJade, type JadeVault } from './jade'

/** たどらないフォルダ（. で始まるものも飛ばす） */
const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', '__pycache__'])
const MAX_ENTRIES = 10000
/** エディタで開けるもの。ほかは OS のアプリで開く */
const EDITABLE = /\.(md|markdown|txt|bib|tex|csv|tsv|json|ya?ml|toml)$/i
/** 原稿（検索の対象） */
const MARKDOWN = /\.(md|markdown)$/i

/** Jade と同じく、ほかのアプリでの変更を 0.4 秒ごとに見る */
const WATCH_INTERVAL_MS = 400

export class Workspace {
  onSaved?: (root: string, file: string, before: string | null, text: string) => void
  root: string | null = null
  private files: FileEntry[] = []
  private vault: JadeVault | null = null
  private rootName = ''
  private watched: string | null = null
  /** watched の、最後に読んだ・書いた中身。自分で保存した分の通知を出さないために持つ */
  private known: string | null = null
  private treeWatcher: fs.FSWatcher | null = null
  private treeTimer: NodeJS.Timeout | null = null
  /** 木にあるパス（相対）。保存の置き換え（あるものがあるまま）では木を読み直さないために持つ */
  private knownPaths = new Set<string>()
  /** 検索の索引（vault）が古い。保存・ほかのアプリでの変更で立て、次の検索で作り直す */
  private vaultStale = false

  constructor(
    private appRoot: string,
    private onFileChanged: (file: string, text: string) => void,
    private onTreeChanged: () => void
  ) {}

  async open(root: string): Promise<WorkspaceInfo> {
    const stat = await fsp.stat(root)
    if (!stat.isDirectory()) throw new Error(`フォルダではありません: ${root}`)
    this.unwatch()
    this.root = path.resolve(root)
    this.watchTree()
    return this.refresh()
  }

  async refresh(): Promise<WorkspaceInfo> {
    const root = this.requireRoot()
    const name = path.basename(root)
    const errors: string[] = []
    const tree = await buildTree(root, errors)
    const md: FileEntry[] = []
    const collect = (nodes: TreeNode[]): void => {
      for (const n of nodes) {
        if (n.kind === 'dir') collect(n.children ?? [])
        else if (MARKDOWN.test(n.name)) md.push({ path: n.path, rel: n.rel, title: n.name.replace(/\.[^.]+$/, '') })
      }
    }
    collect(tree)
    this.files = md
    this.knownPaths = new Set<string>()
    const remember = (nodes: TreeNode[]): void => {
      for (const n of nodes) {
        this.knownPaths.add(n.rel)
        if (n.children) remember(n.children)
      }
    }
    remember(tree)
    const jade = loadJade(this.appRoot)
    errors.push(...(await this.buildVault()))
    return { root, name, files: this.files, tree, engine: jade ? 'jade-core' : 'builtin', errors }
  }

  /** jade-core の索引を作り直す。読めなかったファイルを返す */
  private async buildVault(): Promise<string[]> {
    const root = this.requireRoot()
    const jade = loadJade(this.appRoot)
    this.vaultStale = false
    if (!jade) {
      this.vault = null
      return []
    }
    // 仮想パスの頭（ルート名）に / を含めない
    this.rootName = path.basename(root).replaceAll('/', '_') || 'root'
    const scan = await jade.scanRoot(root, this.rootName, 'node_modules')
    this.vault = new jade.Vault(scan.memos.filter((m) => !isHidden(m.file.slice(this.rootName.length + 1))))
    return scan.errors.map((e) => `${e.path}: ${e.message}`)
  }

  async search(query: string): Promise<SearchResult> {
    const q = query.trim()
    if (!q) return { files: this.files.map((f) => f.rel), errors: [] }
    // 保存や、ほかのアプリでの変更の後は、索引を作り直してから探す（保存した直後の語が出なかった。2026-12-13）
    if (this.vault && this.vaultStale) await this.buildVault()
    if (this.vault) {
      const r = this.vault.search(q)
      return {
        files: r.files.map((v) => v.slice(this.rootName.length + 1)),
        errors: r.errors.map((e) => `${e.text}: ${e.detail}`)
      }
    }
    // jade-core が無いとき: すべての語が、名前か本文に入っているもの
    const words = q.toLowerCase().split(/\s+/)
    const hits: string[] = []
    for (const f of this.files) {
      const text = (f.rel + '\n' + (await fsp.readFile(f.path, 'utf8').catch(() => ''))).toLowerCase()
      if (words.every((w) => text.includes(w))) hits.push(f.rel)
    }
    return { files: hits, errors: [] }
  }

  async read(file: string): Promise<string> {
    const abs = this.inside(file)
    const text = await fsp.readFile(abs, 'utf8')
    if (abs === this.watched) this.known = text
    return text
  }

  /**
   * 一時ファイルに書いてから置き換える（書いている途中で落ちても元のファイルを壊さない）。
   * base（エディタが最後に読んだ・保存した中身）を渡すと、ディスクが base と違えば書かずに conflict を返す。
   * 予約していた自動保存・タブの切り替え・終了の、どの道を通っても、ほかのアプリの変更を上書きしないため。
   */
  async write(file: string, text: string, base: string | null = null): Promise<WriteResult> {
    const abs = this.inside(file)
    const root = this.requireRoot()
    const disk = await fsp.readFile(abs, 'utf8').catch(() => null)
    if (base !== null) {
      if (disk !== null && disk !== base && disk !== text) return { ok: false, conflict: disk }
    }
    const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.manuscriptor-${process.pid}.tmp`)
    try {
      await fsp.writeFile(tmp, text, 'utf8')
      await fsp.rename(tmp, abs)
      this.onSaved?.(root, abs, disk, text)
      // 書き込みが成功してから known を更新する（失敗時に外部変更検知が狂わないように）
      if (abs === this.watched) this.known = text
      this.vaultStale = true
      return { ok: true }
    } catch (e) {
      await fsp.rm(tmp, { force: true }).catch(() => {})
      throw e
    }
  }

  /** 終了直前（beforeunload 等）の同期保存 */
  writeSync(file: string, text: string, base: string | null = null): WriteResult {
    const abs = this.inside(file)
    let disk: string | null = null
    try { disk = fs.readFileSync(abs, 'utf8') } catch { disk = null }
    if (base !== null) {
      if (disk !== null && disk !== base && disk !== text) return { ok: false, conflict: disk }
    }
    const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.manuscriptor-${process.pid}.tmp`)
    try {
      fs.writeFileSync(tmp, text, 'utf8')
      fs.renameSync(tmp, abs)
      this.onSaved?.(this.requireRoot(), abs, disk, text)
      if (abs === this.watched) this.known = text
      this.vaultStale = true
      return { ok: true }
    } catch (e) {
      fs.rmSync(tmp, { force: true })
      throw e
    }
  }

  /** 原稿フォルダの .manuscriptor/glossary.md に用語を 1 行追記する */
  async addGlossary(ja: string, en: string, note = ''): Promise<string> {
    const root = this.requireRoot()
    const dir = path.join(root, '.manuscriptor')
    const file = path.join(dir, 'glossary.md')
    await fsp.mkdir(dir, { recursive: true })
    const exists = fs.existsSync(file)
    const clean = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
    const row = `| ${clean(ja)} | ${clean(en)} | ${clean(note)} |\n`
    if (!exists) {
      const header = '# 用語集\n\n| 日本語 | English | メモ |\n| --- | --- | --- |\n'
      await fsp.writeFile(file, header + row, 'utf8')
    } else {
      const cur = await fsp.readFile(file, 'utf8')
      const sep = cur.endsWith('\n') ? '' : '\n'
      await fsp.writeFile(file, cur + sep + row, 'utf8')
    }
    return file
  }

  /** dir の中にファイルかフォルダを作る */
  async create(dir: string, name: string, kind: 'file' | 'dir'): Promise<string> {
    const parent = this.inside(dir)
    const clean = checkName(name)
    // 拡張子が無ければ .md にする（原稿を作ることがほとんどなので）
    const finalName = kind === 'file' && !/\.[^./]+$/.test(clean) ? `${clean}.md` : clean
    const abs = this.inside(path.join(parent, finalName))
    if (fs.existsSync(abs)) throw new Error(`同じ名前があります: ${finalName}`)
    if (kind === 'dir') await fsp.mkdir(abs)
    else await fsp.writeFile(abs, '', { flag: 'wx' })
    return abs
  }

  async rename(file: string, name: string): Promise<string> {
    const abs = this.inside(file)
    if (abs === this.root) throw new Error('原稿フォルダそのものの名前は変えられません')
    const dest = this.inside(path.join(path.dirname(abs), checkName(name)))
    if (dest !== abs && fs.existsSync(dest)) throw new Error(`同じ名前があります: ${name}`)
    await fsp.rename(abs, dest)
    if (this.watched === abs) this.unwatchFile()
    return dest
  }

  async trash(file: string): Promise<void> {
    const abs = this.inside(file)
    if (abs === this.root) throw new Error('原稿フォルダそのものは消せません')
    if (this.watched === abs) this.unwatchFile()
    await shell.trashItem(abs)
  }

  /** 開いているファイルを見張る。中身が known と違うときだけ知らせる */
  watch(file: string): void {
    const abs = this.inside(file)
    if (abs === this.watched) return
    this.unwatchFile()
    this.watched = abs
    this.known = null
    fs.watchFile(abs, { interval: WATCH_INTERVAL_MS }, async (cur) => {
      if (cur.mtimeMs === 0) return // 消えた（置き換えの途中を含む）
      const text = await fsp.readFile(abs, 'utf8').catch(() => null)
      if (text === null || text === this.known || abs !== this.watched) return
      this.known = text
      this.vaultStale = true
      this.onFileChanged(abs, text)
    })
  }

  unwatch(): void {
    this.unwatchFile()
    this.treeWatcher?.close()
    this.treeWatcher = null
  }

  /** 原稿フォルダの外のパスは扱わない */
  inside(file: string): string {
    const root = this.requireRoot()
    const abs = path.resolve(root, file)
    const rel = path.relative(root, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`原稿フォルダの外です: ${file}`)
    return abs
  }

  private unwatchFile(): void {
    if (this.watched) fs.unwatchFile(this.watched)
    this.watched = null
    this.known = null
  }

  /** フォルダの中身の変化（作る・消す・名前を変える）を見張る。保存のたびの変化はまとめて 1 回にする */
  private watchTree(): void {
    const root = this.requireRoot()
    try {
      this.treeWatcher = fs.watch(root, { recursive: true }, (event, name) => {
        if (!name) return
        const segs = String(name).split(path.sep)
        // 隠しファイル・保存の一時ファイル・AppleDouble は知らせない
        if (segs.some((s) => s.startsWith('.') || SKIP_DIRS.has(s))) return
        // 中身が変わった（ほかのアプリで開いていないファイルを含む）。検索の索引を古くする
        if (MARKDOWN.test(String(name))) this.vaultStale = true
        if (event !== 'rename') return
        // 保存（一時ファイルからの置き換え）は、あるものがあるまま。木は変わらない
        const rel = segs.join('/')
        if (this.knownPaths.has(rel) === fs.existsSync(path.join(root, String(name)))) return
        if (this.treeTimer) clearTimeout(this.treeTimer)
        this.treeTimer = setTimeout(() => this.onTreeChanged(), 300)
      })
    } catch {
      // 見張れないドライブでは、窓に戻ったときの読み直しだけになる
      this.treeWatcher = null
    }
  }

  private requireRoot(): string {
    if (!this.root) throw new Error('原稿フォルダが開かれていません')
    return this.root
  }
}

function isHidden(rel: string): boolean {
  return rel.split('/').some((seg) => seg.startsWith('.'))
}

function checkName(name: string): string {
  const n = name.trim()
  if (!n || n === '.' || n === '..' || /[/\\:]/.test(n) || n.startsWith('.')) {
    throw new Error(`使えない名前です: ${name}`)
  }
  return n
}

/** フォルダの木を作る（フォルダが先、名前は日本語の読み順と数の順） */
async function buildTree(root: string, errors: string[]): Promise<TreeNode[]> {
  let count = 0
  const collator = new Intl.Collator('ja', { numeric: true })
  async function visit(dir: string, depth: number): Promise<TreeNode[]> {
    if (depth > 12 || count >= MAX_ENTRIES) return []
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (e) {
      errors.push(`${dir}: ${(e as Error).message}`)
      return []
    }
    const out: TreeNode[] = []
    for (const ent of entries) {
      if (ent.name.startsWith('.') || count >= MAX_ENTRIES) continue
      const abs = path.join(dir, ent.name)
      const rel = path.relative(root, abs).split(path.sep).join('/')
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue
        count++
        out.push({ name: ent.name, path: abs, rel, kind: 'dir', editable: false, children: await visit(abs, depth + 1) })
      } else if (ent.isFile()) {
        count++
        out.push({ name: ent.name, path: abs, rel, kind: 'file', editable: EDITABLE.test(ent.name) })
      }
    }
    out.sort((a, b) => (a.kind === b.kind ? collator.compare(a.name, b.name) : a.kind === 'dir' ? -1 : 1))
    return out
  }
  return visit(root, 0)
}
