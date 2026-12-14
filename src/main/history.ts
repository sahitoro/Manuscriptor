import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const hash = (s: string) => createHash('sha256').update(s).digest('hex')

export class History {
  queue = Promise.resolve()
  pending = 0
  private ready = new Set<string>()
  private verified = new Set<string>()
  private errors = new Map<string, string>()

  constructor(private base: string, private warn: (message: string) => void) {}

  private repo(root: string, file: string) {
    const cwd = path.join(this.base, hash(root))
    // Keep manuscript names (including .git and .gitattributes) out of the shadow tree.
    const key = hash(path.relative(root, file)) + '.txt'
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)))
    const git = async (...args: string[]) => (await exec('git', [
      '-c', 'user.name=Manuscriptor', '-c', 'user.email=history@localhost',
      '-c', 'core.autocrlf=false', ...args
    ], { cwd, env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(cwd, 'empty.config') },
      windowsHide: true, timeout: 30000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' })).stdout
    return { cwd, key, git }
  }

  record(root: string, file: string, before: string | null, text: string) {
    const { cwd, key, git } = this.repo(root, file)
    this.pending++
    this.queue = this.queue.then(async () => {
      if (!this.ready.has(cwd)) {
        await fs.mkdir(cwd, { recursive: true })
        await git('init', '-q')
        this.ready.add(cwd)
      }
      const copy = path.join(cwd, key)
      // After a crash the working copy may be newer than the last completed commit.
      let last: string | null = null
      if (this.verified.has(copy)) last = await fs.readFile(copy, 'utf8')
      else if (await fs.stat(copy).catch(() => null)) {
        const head = await git('rev-parse', '--verify', '--quiet', 'HEAD').catch(() => '')
        if (head && (await git('ls-tree', 'HEAD', '--', key)).trim()) last = await git('show', 'HEAD:' + key)
        if (last !== null) await fs.writeFile(copy, last)
      }
      for (const value of [before, text]) {
        if (value === null || value === last) continue
        await fs.writeFile(copy, value)
        try {
          await git('add', '-f', '--', key)
          await git('commit', '-q', '--only', '-m', 'Save ' + path.basename(file), '--', key)
        } catch (e) {
          if (last === null) await fs.unlink(copy)
          else await fs.writeFile(copy, last)
          throw e
        }
        last = value
      }
      this.verified.add(copy)
      this.errors.delete(file)
    }).catch(e => {
      const message = '原稿は保存済みですが、Git 履歴の記録に失敗しました。' + e.message
      this.errors.set(file, message)
      this.warn(message)
    }).finally(() => { this.pending-- })
  }

  async list(root: string, file: string) {
    await this.queue
    const { cwd, key, git } = this.repo(root, file)
    const exists = await fs.stat(path.join(cwd, key)).catch(() => null)
    const log = exists ? await git('log', '--format=%H %at', '--', key) : ''
    const entries = log.trim().split('\n').filter(Boolean).map(line => {
      const [id, time] = line.split(' ')
      return { id, time: Number(time) * 1000 }
    })
    return { entries, error: this.errors.get(file) }
  }

  async read(root: string, file: string, id: string) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) throw Error('履歴 ID が不正です')
    const { git, key } = this.repo(root, file)
    return git('show', id + ':' + key)
  }
}
