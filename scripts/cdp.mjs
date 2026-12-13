// 動いている Manuscriptor を、Chrome DevTools Protocol で外から操作する（画面の確かめ用）。
//
//   MANUSCRIPTOR_USER_DATA=<一時フォルダ> npx electron . --remote-debugging-port=9333 &
//   node scripts/cdp.mjs eval 'document.querySelector(".chip")?.textContent'
//   node scripts/cdp.mjs shot /tmp/shot.png
//   node scripts/cdp.mjs key Meta+Shift+e
//   node scripts/cdp.mjs click 512 300        （左ボタンで 1 回押す。right を足すと右ボタン）
//
// エディタの EditorView は document.querySelector(".cm-content").cmTile.view で取れる（CodeMirror 6.44 時点）。
import fs from 'node:fs'

const port = process.env.CDP_PORT || 9333
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })

const [cmd, arg] = process.argv.slice(2)
if (cmd === 'eval') {
  const r = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true })
  console.log(JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails ?? r, null, 2))
} else if (cmd === 'shot') {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(arg, Buffer.from(r.result.data, 'base64'))
  console.log('saved', arg)
} else if (cmd === 'key') {
  // 修飾キー付きの 1 打鍵: "Meta+Shift+e" など
  const parts = arg.split('+')
  const key = parts.pop()
  const mods = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
  const modifiers = parts.reduce((m, p) => m | (mods[p] ?? 0), 0)
  // keyCode も渡す（⌘⇧ の組み合わせでは、CodeMirror が key ではなく keyCode を見るため）
  const keyCode = /^[a-z]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : undefined
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', { type, key, modifiers, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: keyCode })
  console.log('key', arg)
} else if (cmd === 'click') {
  const [x, y, which] = process.argv.slice(3)
  const button = which === 'right' ? 'right' : 'left'
  const at = { x: Number(x), y: Number(y), button, clickCount: 1 }
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at })
  console.log('click', x, y, button)
}
ws.close()
