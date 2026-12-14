// node --test tests/agent-session.mjs (Node 24+)
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      const target = fileURLToPath(new URL(specifier, context.parentURL))
      if (!existsSync(target) && existsSync(target + '.ts')) {
        return nextResolve(specifier + '.ts', context)
      }
    }
    return nextResolve(specifier, context)
  }
})

const { AgentSession, Handoff } = await import('../src/main/agent.ts')
const { PROFILES } = await import('../src/main/agents.ts')

function makeFakePty() {
  const writes = []
  let onDataCb = null
  let onExitCb = null
  let failWrite = null
  const handle = {
    write(data) {
      if (failWrite && failWrite(data)) throw new Error('PTY write failed')
      writes.push(data)
    },
    resize() {},
    kill() {},
    onData(cb) {
      onDataCb = cb
    },
    onExit(cb) {
      onExitCb = cb
    }
  }
  return {
    writes,
    emitData(d) {
      onDataCb?.(d)
    },
    emitExit(code = 0) {
      onExitCb?.({ exitCode: code })
    },
    setFailWrite(fn) {
      failWrite = fn
    },
    spawn: () => handle
  }
}

const baseCtx = {
  pluginDir: 'plugin',
  handoffDir: 'handoff',
  workspace: 'work',
  cwd: 'work',
  mcp: null,
  customCommand: '',
  model: '',
  effort: 'default'
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('Codex セッションは正常準備の出力で自動 ready になり、キューの依頼を送信する', async (t) => {
  const handoff = new Handoff(() => {})
  t.after(() => {
    handoff.dispose()
    rmSync(handoff.dir, { recursive: true, force: true })
  })
  const fake = makeFakePty()
  const states = []
  const session = new AgentSession({
    profile: PROFILES.codex,
    ctx: { ...baseCtx, handoffDir: handoff.dir },
    handoff,
    onData: () => {},
    onState: (s) => states.push(s),
    spawn: fake.spawn,
    setupHintMs: 500,
    quietMs: 30,
    sendStepMs: 15,
    sendNextMs: 20
  })

  session.start(100, 30)
  assert.equal(session.state.status, 'starting')

  session.send('依頼1', true)
  assert.equal(session.state.queued, 1)
  assert.deepEqual(fake.writes, [])

  // loading スプラッシュ（まだ準備完了ではない）
  fake.emitData('\x1b[1;1H  >_ OpenAI Codex (v0.177.3) loading\x1b[28;1H› Ask Codex to do anything\x1b[30;1H  ? for shortcuts')
  await wait(60)
  assert.equal(session.state.status, 'starting')
  assert.deepEqual(fake.writes, [])

  // 初期化完了し、ステータスバーが表示される
  fake.emitData('\x1b[1;1H\x1b[2J  >_ OpenAI Codex (v0.177.3)\x1b[27;1H› Ask Codex to do anything\x1b[29;1H  GPT-6.3-Astra medium · ~/work\x1b[30;1H  ← for agents · ? for shortcuts')
  await wait(120)

  assert.equal(session.state.status, 'ready')
  assert.equal(session.state.model, 'GPT-6.3-Astra')
  assert.equal(session.state.effort, 'medium')
  assert.equal(session.state.queued, 0)
  assert.deepEqual(fake.writes, ['依頼1', '\r'])
  await session.kill()
})

test('Codex ブロッキング画面（信頼確認・更新確認）では setup に留まり誤送信しない', async (t) => {
  const handoff = new Handoff(() => {})
  t.after(() => {
    handoff.dispose()
    rmSync(handoff.dir, { recursive: true, force: true })
  })
  const fake = makeFakePty()
  const session = new AgentSession({
    profile: PROFILES.codex,
    ctx: { ...baseCtx, handoffDir: handoff.dir },
    handoff,
    onData: () => {},
    onState: () => {},
    spawn: fake.spawn,
    setupHintMs: 500,
    quietMs: 30,
    sendStepMs: 15,
    sendNextMs: 20
  })

  session.start(100, 30)
  session.send('誤送信してはいけない依頼', true)

  // 一瞬プロンプトが見えてから信頼確認が出たケースでも quiet 中にブロックされる
  fake.emitData('\x1b[2J› Ask Codex to do anything\n  gpt-6.2-astra low · ~/work')
  await wait(10)
  fake.emitData('\x1b[2JFolder access\nTrust this folder?\n› 1. Trust and continue')
  await wait(80)

  assert.equal(session.state.status, 'setup')
  assert.match(session.state.setupReason ?? '', /信頼確認/)
  assert.equal(session.state.queued, 1)
  assert.deepEqual(fake.writes, [])

  // 人が信頼確認を進め、通常の準備画面に切り替わったら自動送信される
  fake.emitData('\x1b[2J› Ask Codex to do anything\n  gpt-6.2-astra low · ~/work')
  await wait(120)
  assert.equal(session.state.status, 'ready')
  assert.equal(session.state.setupReason, undefined)
  assert.equal(session.state.queued, 0)
  assert.deepEqual(fake.writes, ['誤送信してはいけない依頼', '\r'])
  await session.kill()
})

test('送信キューは完了分のみ取り除かれ、途中失敗・切断時に未送信依頼を保持して再送できる', async (t) => {
  const handoff = new Handoff(() => {})
  t.after(() => {
    handoff.dispose()
    rmSync(handoff.dir, { recursive: true, force: true })
  })
  const fake = makeFakePty()
  const session = new AgentSession({
    profile: PROFILES.codex,
    ctx: { ...baseCtx, handoffDir: handoff.dir },
    handoff,
    onData: () => {},
    onState: () => {},
    spawn: fake.spawn,
    setupHintMs: 500,
    quietMs: 20,
    sendStepMs: 25,
    sendNextMs: 40
  })

  session.start(100, 30)
  fake.emitData('\x1b[2J› Ask Codex to do anything\n  gpt-6.2-astra low · ~/work')
  await wait(60)
  assert.equal(session.state.status, 'ready')

  // 2件目の Enter (\r) で書き込みエラーを発生させる
  let enterCount = 0
  fake.setFailWrite((d) => {
    if (d === '\r') {
      enterCount++
      return enterCount === 2
    }
    return false
  })

  session.send('1件目', true)
  session.send('2件目', true)
  await wait(200)

  // 1件目は完了してキューから消え、2件目は未完了として先頭に残る
  assert.equal(session.state.queued, 1)
  assert.equal(session.state.sendError, true)
  assert.equal(session.state.canResend, true)
  assert.deepEqual(fake.writes, ['1件目', '\r', '2件目'])

  // エラー解消後に再送すると 2件目だけが送られる
  fake.setFailWrite(null)
  assert.equal(session.resend(), true)
  await wait(100)
  assert.equal(session.state.queued, 0)
  assert.equal(session.state.sendError, undefined)
  assert.deepEqual(fake.writes, ['1件目', '\r', '2件目', '2件目', '\r'])

  // 完了後に resend() すると直近送信済み（2件目）を再送できる
  assert.equal(session.resend(), true)
  await wait(100)
  assert.deepEqual(fake.writes, ['1件目', '\r', '2件目', '2件目', '\r', '2件目', '\r'])

  // 途中で PTY が終了しても未送信アイテムは消えない
  session.send('3件目', true)
  fake.emitExit(1)
  assert.equal(session.state.status, 'exited')
  assert.equal(session.state.queued, 1)
  assert.equal(session.state.sendError, true)
  assert.deepEqual(session.takeResendItems(), [{ text: '3件目', enter: true }])
})

test('CLI 出力でモデル・推論強度が変わると session.state に反映される', async (t) => {
  const handoff = new Handoff(() => {})
  t.after(() => {
    handoff.dispose()
    rmSync(handoff.dir, { recursive: true, force: true })
  })
  const fake = makeFakePty()
  const session = new AgentSession({
    profile: PROFILES.codex,
    ctx: { ...baseCtx, handoffDir: handoff.dir, model: 'gpt-6.2-astra', effort: 'low' },
    handoff,
    onData: () => {},
    onState: () => {},
    spawn: fake.spawn,
    setupHintMs: 500,
    quietMs: 20
  })

  session.start(100, 30)
  assert.equal(session.state.model, 'gpt-6.2-astra')
  assert.equal(session.state.effort, 'low')
  assert.equal(session.state.configuredModel, 'gpt-6.2-astra')
  assert.equal(session.state.configuredEffort, 'low')

  fake.emitData('\x1b[2J› Ask Codex to do anything\n  GPT-6.2-Sol high · ~/work')
  await wait(60)

  assert.equal(session.state.model, 'GPT-6.2-Sol')
  assert.equal(session.state.effort, 'high')
  // 起動時設定は保持される（設定不一致誤検知を防ぐ）
  assert.equal(session.state.configuredModel, 'gpt-6.2-astra')
  assert.equal(session.state.configuredEffort, 'low')
  await session.kill()
})

test('自動検知できない場合や自動検知非対応プロファイルは setup に遷移し誤送信しない', async (t) => {
  const handoff = new Handoff(() => {})
  t.after(() => {
    handoff.dispose()
    rmSync(handoff.dir, { recursive: true, force: true })
  })

  // Codex で制限時間内に準備完了サインが来なければ setup に遷移する
  const fakeCodex = makeFakePty()
  const codexSession = new AgentSession({
    profile: PROFILES.codex,
    ctx: { ...baseCtx, handoffDir: handoff.dir },
    handoff,
    onData: () => {},
    onState: () => {},
    spawn: fakeCodex.spawn,
    setupHintMs: 50,
    quietMs: 20
  })
  codexSession.start(100, 30)
  codexSession.send('待機中の依頼', true)
  assert.equal(codexSession.state.status, 'starting')
  await wait(80)
  assert.equal(codexSession.state.status, 'setup')
  assert.deepEqual(fakeCodex.writes, [])
  await codexSession.kill()

  // Antigravity（detectScreen なし）は最初から setup 待ちになる
  const fakeAgy = makeFakePty()
  const agySession = new AgentSession({
    profile: PROFILES.antigravity,
    ctx: { ...baseCtx, handoffDir: handoff.dir },
    handoff,
    onData: () => {},
    onState: () => {},
    spawn: fakeAgy.spawn
  })
  agySession.start(100, 30)
  assert.equal(agySession.state.status, 'setup')
  agySession.send('手動確認依頼', true)
  assert.deepEqual(fakeAgy.writes, [])
  await agySession.kill()
})

test('文字書き込み直後にエコー出力が続く間は Enter を早撃ちせず、落ち着いてから送信する', async (t) => {
  const handoff = new Handoff(() => {})
  t.after(() => {
    handoff.dispose()
    rmSync(handoff.dir, { recursive: true, force: true })
  })
  const fake = makeFakePty()
  const session = new AgentSession({
    profile: PROFILES.codex,
    ctx: { ...baseCtx, handoffDir: handoff.dir },
    handoff,
    onData: () => {},
    onState: () => {},
    spawn: fake.spawn,
    setupHintMs: 500,
    quietMs: 20,
    sendStepMs: 60,
    sendNextMs: 20
  })

  session.start(100, 30)
  fake.emitData('\x1b[2J› Ask Codex to do anything\n  gpt-6.2-astra low · ~/work')
  await wait(50)
  assert.equal(session.state.status, 'ready')

  session.send('長い依頼テキスト', true)
  assert.deepEqual(fake.writes, ['長い依頼テキスト'])

  // 40ms ごとにエコー出力が届く間は Enter を送らない
  await wait(35)
  fake.emitData('長い依頼')
  await wait(35)
  fake.emitData('テキスト')
  assert.deepEqual(fake.writes, ['長い依頼テキスト'])

  // 出力が止まって sendStepMs 経過したら Enter が送られる
  await wait(100)
  assert.deepEqual(fake.writes, ['長い依頼テキスト', '\r'])
  assert.equal(session.state.queued, 0)
  await session.kill()
})

