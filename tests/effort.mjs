// node --test tests/effort.mjs (Node 24+)
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PROFILES, codexCatalog, codexModel } from '../src/main/agents.ts'
import { EFFORTS, normalizeEfforts, normalizeModels } from '../src/shared/effort.ts'

test('旧設定と未対応の値は CLI 既定に戻し、他の選択を保持する', () => {
  assert.deepEqual(normalizeEfforts(), {
    claude: 'default', codex: 'default', antigravity: 'default', custom: 'default'
  })
  assert.deepEqual(normalizeEfforts({ claude: 'ultra', codex: 'high', antigravity: 'none', custom: 'low' }), {
    claude: 'default', codex: 'high', antigravity: 'none', custom: 'default'
  })
  assert.equal(normalizeEfforts({ codex: "high' --extra" }).codex, 'default')
})

test('モデル名の正規化と制御文字の除去', () => {
  assert.deepEqual(normalizeModels(), { claude: '', codex: '', antigravity: '', custom: '' })
  assert.deepEqual(normalizeModels({ codex: ' gpt-6.2-sol ', claude: 'opus', antigravity: 'bad\nline', custom: 'x' }), {
    claude: 'opus', codex: 'gpt-6.2-sol', antigravity: '', custom: ''
  })
})

const base = { cwd: 'work', workspace: 'work', handoffDir: 'handoff', pluginDir: 'plugin',
  customCommand: 'my-cli --test', mcp: null }

for (const [id, profile] of Object.entries(PROFILES)) {
  test(id + ' の新規・再開・分岐・バックグラウンド実行でモデルと推論設定を渡す', () => {
    for (const effort of ['default', ...EFFORTS[id]]) {
      const model = id === 'custom' ? '' : 'my-model'
      const ctx = { ...base, model, effort }
      const commands = [profile.launch(ctx)]
      if (profile.history) {
        for (const fork of [false, true]) {
          commands.push(profile.launch({ ...ctx, resume: { id: 'session', fork } }))
        }
      }
      if (profile.headless) {
        commands.push(profile.headless(ctx, 'session', 'req', 'result'))
        commands.push(profile.headless(ctx, null, 'req', 'result'))
      }
      for (const cmd of commands) {
        if (id === 'custom') assert.equal(cmd, base.customCommand)
        else {
          const modelArg = id === 'codex' ? `-m 'my-model'` : `--model 'my-model'`
          assert.ok(cmd.includes(modelArg), cmd)
        }
        if (id === 'codex') {
          assert.ok(cmd.includes('check_for_update_on_startup=false'), cmd)
          if (cmd.includes('codex exec')) {
            assert.ok(cmd.includes('--skip-git-repo-check'), cmd)
            assert.ok(cmd.includes('--ephemeral'), cmd)
            if (!cmd.includes('exec resume')) assert.ok(cmd.includes('-s read-only'), cmd)
          } else {
            assert.ok(cmd.includes('-s workspace-write'), cmd)
          }
        }
        if (id === 'claude' && cmd.includes('claude -p') && !cmd.includes('--resume')) {
          assert.ok(cmd.includes('--no-session-persistence'), cmd)
          assert.ok(!cmd.includes('--fork-session'), cmd)
        }
        if (effort === 'default') assert.doesNotMatch(cmd, /--effort|model_reasoning_effort/)
        else {
          const arg = id === 'codex' ? `-c 'model_reasoning_effort=${effort}'` : `--effort '${effort}'`
          assert.ok(cmd.includes(arg), cmd)
        }
      }
    }
  })
}

test('Codex の既定モデルの候補を取得し、設定やキャッシュが読めない場合は絞り込まない', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'effort-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const config = join(home, 'config.toml')
  const cache = join(home, 'models_cache.json')
  assert.equal(codexModel(home), undefined)
  writeFileSync(config, 'model = "test"\n[profiles.other]\nmodel = "other"')
  writeFileSync(cache, '{')
  assert.equal(codexModel(home), undefined)
  writeFileSync(cache, JSON.stringify({ models: [
    { slug: 'test', display_name: 'Test Model', visibility: 'list', default_reasoning_level: 'medium',
      supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }] },
    { slug: 'hidden', display_name: 'Hidden', visibility: 'hide',
      supported_reasoning_levels: [{ effort: 'low' }] }
  ] }))
  assert.deepEqual(codexModel(home), { name: 'test', label: 'Test Model', efforts: ['medium', 'high'] })
  assert.deepEqual(codexCatalog(home).models, [
    { id: 'test', label: 'Test Model', efforts: ['medium', 'high'], defaultEffort: 'medium' }
  ])
  writeFileSync(config, 'model = "test"\nmodel_reasoning_effort = "medium"\n[profiles.other]\nmodel_reasoning_effort = "high"')
  assert.equal(codexModel(home).configuredEffort, 'medium')
  writeFileSync(config, '[profiles.other]\nmodel = "test"')
  assert.equal(codexModel(home), undefined)
})

test('Codex 画面判定: 正常準備で ready、読み込み中や各種確認画面ではブロック判定する', () => {
  const detect = PROFILES.codex.detectScreen
  assert.ok(detect)

  // loading 中は ready にしない
  assert.equal(
    detect('  >_ OpenAI Codex (v0.177.3)  loading\n› Ask Codex to do anything\n  ? for shortcuts'),
    null
  )

  // loading 後にステータスバーが出ていれば ready
  assert.deepEqual(
    detect(
      '  >_ OpenAI Codex (v0.177.3)\n› Ask Codex to do anything\n  gpt-6.2-astra low · ~/work\n  ← for agents · ? for shortcuts'
    ),
    { kind: 'ready' }
  )

  // 更新確認・信頼確認・ログイン画面はブロッキング
  assert.equal(
    detect('✨ Update available! 0.177.3 -> 0.177.4\n› Ask Codex to do anything\n  gpt-6.2-astra low · ~/work')?.kind,
    'blocking'
  )
  assert.equal(
    detect('Folder access\nTrust this folder?\n› 1. Trust and continue')?.kind,
    'blocking'
  )
  assert.equal(
    detect('Choose how you want to use Codex.\n> 1. Sign in with ChatGPT\n  Press enter to continue')?.kind,
    'blocking'
  )
})

test('Codex / Claude の TUI 出力からモデル名・推論強度を読み取る', () => {
  assert.deepEqual(
    PROFILES.codex.parseRuntimeInfo?.(
      '• Model changed to gpt-6.2-sol medium\n› Ask Codex to do anything\n  GPT-6.3-Astra high · ~/work'
    ),
    { model: 'GPT-6.3-Astra', effort: 'high' }
  )
  assert.deepEqual(
    PROFILES.codex.parseRuntimeInfo?.('• Model changed to gpt-6.2-sol medium\n› Ask Codex to do anything'),
    { model: 'gpt-6.2-sol', effort: 'medium' }
  )
  assert.deepEqual(
    PROFILES.claude.parseRuntimeInfo?.('Claude Code\nOpus 4.6 · with high effort\n> '),
    { model: 'Opus 4.6', effort: 'high' }
  )
  assert.deepEqual(
    PROFILES.claude.parseRuntimeInfo?.('Set model to sonnet\nEffort set to medium'),
    { model: 'sonnet', effort: 'medium' }
  )
})
