// node --test tests/docx-xref.mjs (Node 24+)
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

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

const { collectCrossRefs, isSiFile, resolveCrossRefsForExport } = await import('../src/shared/xref.ts')
const { extractDocxComments, extractDocxTextBoxes, importDocxToMarkdown, postprocessDocxMarkdown } = await import(
  '../src/main/docx-import.ts'
)
const { findTools, runExport } = await import('../src/main/export.ts')

/** テスト用の最小 ZIP（非圧縮または Deflate）を構築する */
function makeMinimalZip(entries) {
  const localParts = []
  const cdParts = []
  let offset = 0
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const comp = zlib.deflateRawSync(raw)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(8, 8) // deflate
    lh.writeUInt32LE(comp.length, 18)
    lh.writeUInt32LE(raw.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    localParts.push(lh, nameBuf, comp)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt32LE(comp.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    cdParts.push(cd, nameBuf)
    offset += lh.length + nameBuf.length + comp.length
  }
  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

test('Fig・Table・Scheme・Eq の自動採番（本文: 1,2… / SI: S1,S2…）と順番入れ替えの追従', () => {
  assert.equal(isSiFile('SI.md', ''), true)
  assert.equal(isSiFile('supporting_info.md', ''), true)
  assert.equal(isSiFile('paper.md', '---\nsi: true\n---\n'), true)
  assert.equal(isSiFile('paper.md', '---\ntitle: Main\n---\n'), false)

  const mainV1 = [
    '# Main Paper',
    'As shown in @fig-second and @tbl-summary (see also @fig-xrd and @tbl-extra in SI).',
    '![First figure](f1.png){#fig-first}',
    '![Second figure](f2.png){#fig-second}',
    '| A | B |',
    '|---|---|',
    '| 1 | 2 |',
    ': Summary of results {#tbl-summary}',
    '$$ E = mc^2 $$ {#eq-energy}'
  ].join('\n')

  const siDoc = [
    '# Supporting Information',
    '![XRD pattern](xrd.png){#fig-xrd}',
    '![SEM image](sem.png){#fig-sem}',
    ': Additional parameters {#tbl-extra}'
  ].join('\n')

  const r1 = collectCrossRefs([
    { rel: 'paper.md', text: mainV1 },
    { rel: 'SI.md', text: siDoc }
  ], 'paper.md')

  assert.equal(r1.byId.get('fig-first')?.label, 'Fig. 1')
  assert.equal(r1.byId.get('fig-second')?.label, 'Fig. 2')
  assert.equal(r1.byId.get('tbl-summary')?.label, 'Table 1')
  assert.equal(r1.byId.get('eq-energy')?.label, 'Eq. 1')
  assert.equal(r1.byId.get('fig-xrd')?.label, 'Fig. S1')
  assert.equal(r1.byId.get('fig-sem')?.label, 'Fig. S2')
  assert.equal(r1.byId.get('tbl-extra')?.label, 'Table S1')

  // 図の順番を入れ替えると番号が自動で入れ替わり、書き出し結果にも反映される
  const mainV2 = mainV1.replace(
    '![First figure](f1.png){#fig-first}\n![Second figure](f2.png){#fig-second}',
    '![Second figure](f2.png){#fig-second}\n![First figure](f1.png){#fig-first}'
  )
  const r2 = collectCrossRefs([
    { rel: 'paper.md', text: mainV2 },
    { rel: 'SI.md', text: siDoc }
  ], 'paper.md')
  assert.equal(r2.byId.get('fig-second')?.label, 'Fig. 1')
  assert.equal(r2.byId.get('fig-first')?.label, 'Fig. 2')

  const exported = resolveCrossRefsForExport(mainV2, r2.byId, 'docx')
  assert.match(exported, /As shown in Fig\. 1 and Table 1 \(see also Fig\. S1 and Table S1 in SI\)\./)
  assert.match(exported, /!\[Figure 1\. Second figure\]\(f2\.png\)/)
  assert.match(exported, /!\[Figure 2\. First figure\]\(f1\.png\)/)
  assert.match(exported, /: Table 1\. Summary of results/)
  assert.match(exported, /\\tag\{1\}/)
})

test('.docx の XML からテキストボックスとコメントを重複なく抽出し、落ちた分を Markdown へ補完できる', () => {
  const docXml = `<?xml version="1.0"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>Main body text.</w:t></w:r></w:p>
        <mc:AlternateContent>
          <mc:Choice><w:txbxContent><w:p><w:r><w:t>Important Box Note</w:t></w:r></w:p></w:txbxContent></mc:Choice>
          <mc:Fallback><w:txbxContent><w:p><w:r><w:t>Important Box Note</w:t></w:r></w:p></w:txbxContent></mc:Fallback>
        </mc:AlternateContent>
      </w:body>
    </w:document>`
  const commentsXml = `<?xml version="1.0"?>
    <w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:comment w:id="1" w:author="Reviewer A"><w:p><w:r><w:t>Please clarify the catalyst loading.</w:t></w:r></w:p></w:comment>
    </w:comments>`
  const zip = makeMinimalZip([
    ['word/document.xml', docXml],
    ['word/comments.xml', commentsXml]
  ])

  const boxes = extractDocxTextBoxes(zip)
  assert.deepEqual(boxes, [['Important Box Note']])
  const comments = extractDocxComments(zip)
  assert.deepEqual(comments, [{ author: 'Reviewer A', text: 'Please clarify the catalyst loading.' }])

  const post = postprocessDocxMarkdown('Main body text.\n', {
    mediaDirAbs: 'C:\\work\\doc_media',
    mdDirAbs: 'C:\\work',
    textBoxes: boxes,
    comments
  })
  assert.equal(post.appendedBoxes, 1)
  assert.equal(post.appendedComments, 1)
  assert.match(post.markdown, /> \*\*\[Text Box 1\]\*\*\n>\n> Important Box Note/)
  assert.match(post.markdown, /<!-- Word Comment \(Reviewer A\): Please clarify the catalyst loading\. -->/)
})

test('Pandoc 実機往復: MD（図表自動採番＋SI参照）→ DOCX 書き出し → MD 取り込み', async (t) => {
  const tools = await findTools()
  if (!tools.pandoc) {
    t.skip('Pandoc が未導入のためスキップ')
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'docx-roundtrip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const paperMd = [
    '# Catalyst Study',
    '',
    'See @fig-rxn and @tbl-perf (details in @fig-nmr).',
    '',
    'Figure {#fig-rxn}: Reaction overview.',
    '',
    '| Catalyst | Yield (%) |',
    '| --- | --- |',
    '| Pd/C | 92 |',
    '',
    ': Catalytic performance {#tbl-perf}'
  ].join('\n')
  const siMd = '# SI\n\nFigure {#fig-nmr}: 1H NMR spectrum.\n'
  const paperPath = join(dir, 'paper.md')
  const siPath = join(dir, 'SI.md')
  writeFileSync(paperPath, paperMd, 'utf8')
  writeFileSync(siPath, siMd, 'utf8')

  const docxPath = join(dir, 'paper.docx')
  const exp = await runExport(
    {
      file: paperPath,
      root: dir,
      format: 'docx',
      output: docxPath,
      csl: null,
      referenceDoc: null,
      workspaceFiles: [
        { rel: 'paper.md', text: paperMd },
        { rel: 'SI.md', text: siMd }
      ]
    },
    tools
  )
  assert.equal(exp.ok, true, exp.ok ? '' : exp.error)

  // 生成された Word をもう一度 Markdown に取り込んで中身を確認する
  const imp = await importDocxToMarkdown(docxPath, dir)
  assert.equal(imp.ok, true, imp.ok ? '' : imp.error)
  if (imp.ok) {
    const converted = readFileSync(imp.file, 'utf8')
    assert.match(converted, /Catalyst Study/)
    assert.match(converted, /Fig\. 1/)
    assert.match(converted, /Table 1/)
    assert.match(converted, /Fig\. S1/)
    assert.match(converted, /Pd\/C/)
  }
})
