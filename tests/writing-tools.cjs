// Run with Electron after building. Keep sample edits and preferences isolated.
const { app } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'writing-tools-'))
process.env.MANUSCRIPTOR_USER_DATA = temp
app.setPath('documents', temp)
app.getAppPath = () => path.resolve(__dirname, '..')
setTimeout(() => app.exit(2), 45000)
app.once('browser-window-created', (_, w) => {
  w.show = () => {}
  w.webContents.once('did-finish-load', async () => {
    try {
      for (const width of [900, 1000, 1150, 1440]) {
        w.setSize(width, 800)
        await new Promise(resolve => setTimeout(resolve, 100))
        const fits = await w.webContents.executeJavaScript(`document.querySelector('.topbar').scrollWidth <= innerWidth`)
        if (!fits) throw Error('Toolbar overflow at ' + width)
      }
      const chemistry = !!process.env.RESHIKI_EXE || fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'Programs/ReShiki/reshiki.exe'))
      await w.webContents.executeJavaScript('(' + exercise.toString() + ')(' + chemistry + ')')
      console.log('Writing tools smoke passed')
      app.exit(0)
    } catch (err) {
      console.error(err)
      app.exit(1)
    }
  })
})
require('../out/main/index.js')

async function exercise(chemistry) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const get = async selector => {
    for (let i = 0; i < 300; i++) {
      const el = document.querySelector(selector)
      if (el) return el
      await wait(35)
    }
    throw Error('Missing ' + selector + ' ' + document.querySelector('.doc-tool')?.textContent)
  }
  const click = async selector => {
    ;(await get(selector)).click()
    await wait(100)
  }
  Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('サンプル原稿を開く')).click()
  await get('.mt-equation:enabled')
  await wait(350)
  await click('.mt-equation')
  await click('.eqe-samples button')
  const tex = (await get('.eqe-dialog textarea')).value
  await click('.eqe-btn.primary')
  await click('.mt-bold')
  const widget = await get('.cm-math')
  widget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 2 }))
  if ((await get('.eqe-dialog textarea')).value !== tex) throw Error('Wrong equation')
  await click('.eqe-btn.primary')
  await click('.mt-figure')
  await wait(450)
  await click('.mt-xref')
  await click('.insert-picker section button')
  await click('.mt-reference')
  await click('.insert-picker section button')
  if (!document.querySelector('.cm-content').textContent.includes('[@')) throw Error('Citation missing')
  if (chemistry) {
    await click('.mt-chemistry')
    const input = await get('.doc-tool input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'CCO')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await click('.convert:enabled')
    await (await get('.doc-tool img')).decode()
    await click('.add-structure:enabled')
  }
  await click('.mt-history')
  const list = await get('.doc-tool select:enabled')
  const latest = document.querySelector('.doc-tool textarea').value
  if (list.length < 2 || !latest.includes('[@') || (chemistry && !latest.includes('.smi.png'))) throw Error('Missing saves')
  list.selectedIndex = list.length - 1
  list.dispatchEvent(new Event('change', { bubbles: true }))
  await wait(100)
  await get('.restore:enabled')
  const original = document.querySelector('.doc-tool textarea').value
  if (original === latest) throw Error('Missing original')
  await click('.restore')
  await wait(1200)
  await click('.mt-history')
  const restored = await get('.doc-tool select:enabled')
  if (restored.length !== list.length + 1 || document.querySelector('.doc-tool textarea').value !== original) throw Error('Restore failed')
  restored.selectedIndex = 1
  restored.dispatchEvent(new Event('change', { bubbles: true }))
  await wait(100)
  await get('.restore:enabled')
  if (document.querySelector('.doc-tool textarea').value !== latest) throw Error('Lost pre-restore version')
}
