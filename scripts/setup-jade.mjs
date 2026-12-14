// Jade（https://github.com/s-orita-dev/jade-md, MIT）を reference/jade-md に取ってきて、
// jade-core の N-API モジュール（crates/jade-napi）をビルドし、native/jade_napi.node に置く。
// 無くても Manuscriptor は動く（一覧と検索が JS の簡単な実装になる）。
//
//   npm run setup:jade            # 決めたコミットで取ってきてビルド
//   JADE_REV=main npm run setup:jade   # 別の版で試す

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanAppleDouble } from './clean-appledouble.mjs'

const REPO = 'https://github.com/s-orita-dev/jade-md.git'
/** 取り込む版（Jade 2.11.0, 2026-12-09）。上げるときは docs/JADE.md も直す */
const PINNED = '0908fdc68fb703ced94bdc2902503c6d741f04ea'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const jadeDir = path.join(root, 'reference', 'jade-md')
const rev = process.env.JADE_REV || PINNED

function run(cmd, args, cwd) {
  console.log(`$ ${cmd} ${args.join(' ')}`)
  execFileSync(cmd, args, { cwd, stdio: 'inherit' })
}

if (!fs.existsSync(path.join(jadeDir, '.git'))) {
  fs.mkdirSync(path.dirname(jadeDir), { recursive: true })
  run('git', ['clone', REPO, jadeDir], root)
}
// exFAT では .git の中に AppleDouble ができ、git が読み違える。先に消す
cleanAppleDouble(path.join(jadeDir, '.git'))
run('git', ['fetch', '--quiet', 'origin'], jadeDir)
run('git', ['checkout', '--quiet', rev], jadeDir)

// target は原稿と同じドライブ（exFAT など）に置くと遅いので、既定では OS の一時フォルダの下に置く
const targetDir = process.env.CARGO_TARGET_DIR || path.join(fs.realpathSync(os.tmpdir()), 'manuscriptor-jade-target')
execFileSync('cargo', ['build', '--release', '-p', 'jade-napi'], {
  cwd: jadeDir,
  stdio: 'inherit',
  env: { ...process.env, CARGO_TARGET_DIR: targetDir }
})

const names = { win32: 'jade_napi.dll', darwin: 'libjade_napi.dylib', linux: 'libjade_napi.so' }
const lib = names[process.platform]
if (!lib) throw new Error(`この OS には対応していません: ${process.platform}`)
const dest = path.join(root, 'native', 'jade_napi.node')
fs.mkdirSync(path.dirname(dest), { recursive: true })
fs.copyFileSync(path.join(targetDir, 'release', lib), dest)

// 読めるかを確かめる
const mod = (await import('node:module')).createRequire(import.meta.url)(dest)
if (typeof mod.scanRoot !== 'function' || typeof mod.Vault !== 'function') {
  throw new Error(`${dest} の形が想定と違います`)
}
console.log(`${dest} を置きました（Jade ${rev.slice(0, 7)}）`)
