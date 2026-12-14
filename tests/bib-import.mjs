// node --test tests/bib-import.mjs (Node 24+)
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import {
  extractArxivId,
  extractBibtexBlock,
  extractDoi,
  extractPdfHints,
  findRawBibEntry,
  formatBibtex,
  generateCiteKey,
  importCitation,
  listCitations,
  parseHtmlMetadata,
  replaceBibEntry
} from '../src/main/bib.ts'

test('URL やテキストから DOI・arXiv ID を正しく抽出できる', () => {
  assert.equal(extractDoi('https://doi.org/10.1038/s41586-024-00001-2.'), '10.1038/s41586-024-00001-2')
  assert.equal(extractDoi('doi: 10.1021/jacs.3c12345;'), '10.1021/jacs.3c12345')
  assert.equal(extractArxivId('https://arxiv.org/pdf/2401.12345v2.pdf'), '2401.12345v2')
  assert.equal(extractArxivId('arXiv:2312.00001'), '2312.00001')
})

test('PDF バイナリから圧縮ストリーム内の DOI と Info メタデータを抽出できる', () => {
  const compressed = zlib.deflateSync(Buffer.from('BT (DOI: 10.1000/) Tj (xyz123) Tj ET', 'latin1'))
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.7\n1 0 obj\n<< /Title (Catalytic Study) /Author (Alice Smith) /CreationDate (D:20250401) >>\nendobj\n2 0 obj\n<< /Filter /FlateDecode >>\nstream\n', 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')
  ])
  const hints = extractPdfHints(pdf)
  assert.equal(hints.doi, '10.1000/xyz123')
  assert.equal(hints.title, 'Catalytic Study')
  assert.equal(hints.author, 'Alice Smith')
  assert.equal(hints.year, '2025')
})

test('HTML メタタグから論文情報・一般 Web ページ情報を抽出できる', () => {
  const paperHtml = `
    <html><head>
      <meta name="citation_title" content="Urban Heat Island Mitigation">
      <meta name="citation_author" content="T. R. Oke">
      <meta name="citation_author" content="J. Smith">
      <meta name="citation_publication_date" content="2024/05/12">
      <meta name="citation_journal_title" content="Nature Climate">
      <meta name="citation_doi" content="10.1038/nclimate-2024">
    </head></html>`
  const r = parseHtmlMetadata(paperHtml, 'https://example.com/paper')
  assert.equal(r.doi, '10.1038/nclimate-2024')
  assert.equal(r.draft?.type, 'article')
  assert.equal(r.draft?.title, 'Urban Heat Island Mitigation')
  assert.deepEqual(r.draft?.authors, ['T. R. Oke', 'J. Smith'])
  assert.equal(r.draft?.year, '2024')

  const webHtml = '<html><head><title>OpenAI Documentation</title></head></html>'
  const w = parseHtmlMetadata(webHtml, 'https://platform.openai.com/docs')
  assert.equal(w.draft?.type, 'misc')
  assert.equal(w.draft?.title, 'OpenAI Documentation')
  assert.equal(w.draft?.url, 'https://platform.openai.com/docs')
})

test('引用キーの自動生成と重複回避・BibTeX 整形', () => {
  const existing = new Set(['smith2024'])
  const key = generateCiteKey({ type: 'article', title: 'Test Paper', authors: ['Smith, John'], year: '2024' }, existing)
  assert.equal(key, 'smith2024a')
  const bib = formatBibtex(key, {
    type: 'article',
    title: 'Test Paper',
    authors: ['Smith, John'],
    year: '2024',
    journal: 'Science',
    doi: '10.1126/science.123'
  })
  assert.match(bib, /^@article\{smith2024a,/)
  assert.match(bib, /author = \{Smith, John\}/)
  assert.match(bib, /doi = \{10\.1126\/science\.123\}/)
})

test('.bib ファイルとローカル PDF の取り込みと重複スキップが機能する', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bib-import-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // 1. .bib をインポートして references.bib を自動生成
  const srcBib = join(dir, 'incoming.bib')
  writeFileSync(
    srcBib,
    `@article{oke1982,\n  author = {Oke, T. R.},\n  title = {The energetic basis of the urban heat island},\n  journal = {QJRMS},\n  year = {1982},\n  doi = {10.1002/qj.49710845502}\n}\n`
  )
  const ws = join(dir, 'ws')
  const r1 = await importCitation(ws, { kind: 'file', path: srcBib })
  assert.equal(r1.ok, true)
  if (r1.ok) {
    assert.equal(r1.entry.key, 'oke1982')
    assert.equal(r1.duplicate, false)
    assert.equal(r1.bibFile, 'references.bib')
  }

  // 2. 同じ .bib を再取り込みすると重複スキップされる
  const r2 = await importCitation(ws, { kind: 'file', path: srcBib })
  assert.equal(r2.ok, true)
  if (r2.ok) assert.equal(r2.duplicate, true)

  // 3. DOI の無いローカル PDF（Info 辞書のみ）でもフォールバック登録できる
  const localPdf = join(dir, 'my_local_note.pdf')
  writeFileSync(localPdf, '%PDF-1.4\n1 0 obj << /Title (Local Lab Note) /Author (Ken Sato) /CreationDate (D:20260101) >> endobj\n%%EOF')
  const r3 = await importCitation(ws, { kind: 'file', path: localPdf })
  assert.equal(r3.ok, true)
  if (r3.ok) {
    assert.equal(r3.entry.key, 'sato2026')
    assert.equal(r3.entry.title, 'Local Lab Note')
    assert.equal(r3.duplicate, false)
  }

  const list = await listCitations(ws)
  assert.equal(list.entries.length, 2)
  const saved = readFileSync(join(ws, 'references.bib'), 'utf8')
  assert.match(saved, /@article\{oke1982,/)
  assert.match(saved, /@misc\{sato2026,/)
  assert.match(saved, /Manuscriptor: 要整形/)
  assert.equal(list.entries.find((e) => e.key === 'sato2026')?.needsFormat, true)
  assert.equal(list.entries.find((e) => e.key === 'sato2026')?.sourceFile, localPdf)

  // 4. AI 整形結果（コードフェンス付き）の抽出と安全なエントリ差し替え
  const found = await findRawBibEntry(ws, 'sato2026')
  assert.ok(found)
  assert.match(found.raw, /Local Lab Note/)

  const aiReply = '```bibtex\n@article{sato2026catalysis,\n  author = {Sato, Ken},\n  title = {{Catalytic} Lab Report},\n  journal = {Journal of Catalysis},\n  year = {2026},\n  doi = {10.1016/j.jcat.2026.01.001}\n}\n```'
  const extracted = extractBibtexBlock(aiReply)
  assert.ok(extracted)
  assert.equal(extracted.entry.key, 'sato2026catalysis')

  await replaceBibEntry(found.bibFile, 'sato2026', extracted.block)
  const after = await listCitations(ws)
  assert.equal(after.entries.length, 2)
  const updated = after.entries.find((e) => e.key === 'sato2026catalysis')
  assert.ok(updated)
  assert.equal(updated.journal, 'Journal of Catalysis')
  assert.equal(updated.needsFormat, undefined)
})
