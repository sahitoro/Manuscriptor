import { autocompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { yamlFrontmatter } from '@codemirror/lang-yaml'
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import type { Extension } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, keymap, placeholder } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { cite, citeCompletion } from './cite'
import { xref, xrefCompletion } from './xref'
import { livePreview } from './livePreview'
import { mathPreview } from './math'
import { pendingField } from './pending'
import { translatedField, translatedHistory } from './translated'

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.55em', fontWeight: '700' },
  { tag: t.heading2, fontSize: '1.3em', fontWeight: '700' },
  { tag: t.heading3, fontSize: '1.12em', fontWeight: '700' },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.url, color: 'var(--muted)' },
  { tag: t.monospace, fontFamily: 'var(--mono)', fontSize: '0.92em', color: 'var(--code)' },
  { tag: t.quote, color: 'var(--muted)', fontStyle: 'italic' },
  // <!-- --> は、原文を残したコメントに使う。薄く出す
  { tag: t.comment, color: 'var(--faint)' },
  { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: 'var(--faint)' },
  { tag: t.list, color: 'var(--accent)' }
])

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: 'var(--editor-size)' },
  '.cm-scroller': { fontFamily: 'var(--serif)', lineHeight: '1.9' },
  '.cm-content': {
    maxWidth: '46em',
    margin: '0 auto',
    padding: '48px 32px 40vh',
    caretColor: 'var(--accent)',
    // 日本語の禁則（Jade の jade-linebreak にあたる所は、ブラウザの line-break に任せる）
    lineBreak: 'strict',
    overflowWrap: 'anywhere'
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'var(--selection) !important' },
  '.cm-pending': {
    backgroundColor: 'var(--pending)',
    borderBottom: '2px dotted var(--accent)'
  },
  // エージェントの訳を入れた所。単語をクリックすると、訳したときの会話にほかの候補を聞ける
  '.cm-translated': {
    textDecoration: 'underline dotted var(--translated)',
    textDecorationThickness: '1px',
    textUnderlineOffset: '5px'
  }
})

export function editorExtensions(extra: Extension[] = []): Extension[] {
  return [
    history(),
    drawSelection(),
    highlightActiveLine(),
    bracketMatching(),
    highlightSelectionMatches(),
    search({ top: true }),
    EditorView.lineWrapping,
    // 頭の --- で囲んだ YAML（Jade の frontmatter と同じ）を、見出しとして読まない
    yamlFrontmatter({ content: markdown({ base: markdownLanguage }) }),
    syntaxHighlighting(highlight),
    livePreview,
    mathPreview,
    cite,
    xref,
    autocompletion({ override: [citeCompletion, xrefCompletion], icons: false }),
    pendingField,
    translatedField,
    translatedHistory,
    placeholder('ここに日本語で書きます。選ぶと、英訳・推敲をエージェントに頼めます。'),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    theme,
    ...extra
  ]
}
