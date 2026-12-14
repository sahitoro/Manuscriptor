// 数式エディタ。TeX を打ちながら KaTeX（mhchem 入り）で仕上がりを確かめ、記号・ひな形をパレットから差し込む。
// 区切り記号（$ / $$）の付け外しや、どこから開くか（ダブルクリック等）は呼び出し側が受け持つ。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import katex from 'katex'
import 'katex/contrib/mhchem'
import './EquationEditor.css'

interface Props {
  /** 区切り記号を除いた TeX */
  initialTex: string
  /** true なら別行立て（$$…$$）、false なら文中（$…$） */
  initialDisplay: boolean
  onApply: (tex: string, display: boolean) => void
  onClose: () => void
}

/** 差し込む TeX。`{}` の空きは Tab で順に巡る入力欄になる。`sel` を付けると選択中の文字列を最初の空きに入れる */
interface Item {
  tex: string
  /** ボタンに描く TeX（省略時は tex の空きを □ にしたもの） */
  show?: string
  label: string
}

interface Group {
  id: string
  name: string
  items: Item[]
}

const g = (cmds: string[], names?: string[]): Item[] =>
  cmds.map((c, i) => ({ tex: c, label: names?.[i] ?? c }))

const GROUPS: Group[] = [
  {
    id: 'tpl',
    name: '構造',
    items: [
      { tex: '\\frac{}{}', label: '分数' },
      { tex: '^{}', show: 'x^{\\square}', label: '上付き' },
      { tex: '_{}', show: 'x_{\\square}', label: '下付き' },
      { tex: '_{}^{}', show: 'x_{\\square}^{\\square}', label: '上下付き' },
      { tex: '\\sqrt{}', label: '平方根' },
      { tex: '\\sqrt[]{}', label: 'n 乗根' },
      { tex: '\\sum_{}^{}', label: '総和' },
      { tex: '\\prod_{}^{}', label: '総乗' },
      { tex: '\\int_{}^{}', label: '積分' },
      { tex: '\\oint', label: '周回積分' },
      { tex: '\\lim_{ \\to }', show: '\\lim_{\\square\\to\\square}', label: '極限' },
      { tex: '\\left(  \\right)', show: '\\left(\\square\\right)', label: '丸括弧（伸縮）' },
      { tex: '\\left[  \\right]', show: '\\left[\\square\\right]', label: '角括弧（伸縮）' },
      { tex: '\\left\\{  \\right\\}', show: '\\left\\{\\square\\right\\}', label: '波括弧（伸縮）' },
      { tex: '\\left|  \\right|', show: '\\left|\\square\\right|', label: '絶対値' },
      { tex: '\\langle  \\rangle', show: '\\langle\\square\\rangle', label: '山括弧' },
      { tex: '\\begin{pmatrix}  &  \\\\  &  \\end{pmatrix}', show: '\\begin{pmatrix}\\square&\\square\\\\\\square&\\square\\end{pmatrix}', label: '行列 2×2' },
      { tex: '\\begin{cases}  & \\text{if }  \\\\  & \\text{otherwise} \\end{cases}', show: '\\begin{cases}a&b\\\\c&d\\end{cases}', label: '場合分け' },
      { tex: '\\begin{aligned}  &=  \\\\  &=  \\end{aligned}', show: '\\begin{aligned}a&=b\\\\&=c\\end{aligned}', label: '揃えた式' },
      { tex: '\\binom{}{}', label: '二項係数' },
      { tex: '\\overline{}', label: '上線' },
      { tex: '\\hat{}', label: 'ハット' },
      { tex: '\\vec{}', label: 'ベクトル' },
      { tex: '\\dot{}', label: '時間微分' },
      { tex: '\\tilde{}', label: 'チルダ' },
      { tex: '\\underbrace{}_{}', label: '下括弧' }
    ]
  },
  {
    id: 'greek',
    name: 'ギリシャ',
    items: g([
      '\\alpha', '\\beta', '\\gamma', '\\delta', '\\epsilon', '\\varepsilon', '\\zeta', '\\eta',
      '\\theta', '\\vartheta', '\\iota', '\\kappa', '\\lambda', '\\mu', '\\nu', '\\xi',
      '\\pi', '\\rho', '\\sigma', '\\tau', '\\upsilon', '\\phi', '\\varphi', '\\chi', '\\psi', '\\omega',
      '\\Gamma', '\\Delta', '\\Theta', '\\Lambda', '\\Xi', '\\Pi', '\\Sigma', '\\Upsilon', '\\Phi', '\\Psi', '\\Omega'
    ])
  },
  {
    id: 'ops',
    name: '演算',
    items: g([
      '\\pm', '\\mp', '\\times', '\\cdot', '\\div', '\\ast', '\\circ', '\\otimes', '\\oplus',
      '\\partial', '\\nabla', '\\infty', '\\hbar', '\\ell', '\\Re', '\\Im', '\\cup', '\\cap',
      '\\setminus', '\\wedge', '\\vee', '\\neg', '\\forall', '\\exists', '\\emptyset',
      '\\ldots', '\\cdots', '\\vdots', '\\ddots', '\\prime', '^\\circ', '\\text{\\AA}'
    ])
  },
  {
    id: 'rel',
    name: '関係',
    items: g([
      '=', '\\neq', '<', '>', '\\leq', '\\geq', '\\ll', '\\gg', '\\approx', '\\simeq', '\\sim',
      '\\equiv', '\\cong', '\\propto', '\\in', '\\notin', '\\subset', '\\subseteq', '\\supset',
      '\\supseteq', '\\perp', '\\parallel', '\\mid', '\\coloneqq'
    ])
  },
  {
    id: 'arrow',
    name: '矢印',
    items: g([
      '\\rightarrow', '\\leftarrow', '\\leftrightarrow', '\\Rightarrow', '\\Leftarrow', '\\Leftrightarrow',
      '\\uparrow', '\\downarrow', '\\mapsto', '\\longrightarrow', '\\rightleftharpoons', '\\xrightarrow{}'
    ])
  },
  {
    id: 'func',
    name: '関数',
    items: [
      ...g(['\\sin', '\\cos', '\\tan', '\\exp', '\\ln', '\\log', '\\log_{}', '\\max', '\\min', '\\det', '\\arg', '\\Pr']),
      { tex: '\\frac{d  }{d  }', show: '\\frac{d\\square}{d\\square}', label: '微分' },
      { tex: '\\frac{\\partial }{\\partial }', show: '\\frac{\\partial\\square}{\\partial\\square}', label: '偏微分' },
      { tex: '\\mathrm{}', label: '立体（単位・名前）' },
      { tex: '\\mathbf{}', label: '太字' },
      { tex: '\\boldsymbol{}', label: '太字イタリック' },
      { tex: '\\mathcal{}', label: '筆記体' },
      { tex: '\\text{}', show: '\\text{文字}', label: '文字（日本語可）' },
      { tex: '\\,', show: 'a\\,b', label: '細いすき間' },
      { tex: '\\quad', show: 'a\\quad b', label: '全角すき間' }
    ]
  },
  {
    id: 'chem',
    name: '化学',
    items: [
      { tex: '\\ce{}', show: '\\ce{H2O}', label: '化学式 \\ce{…}' },
      { tex: '\\ce{ -> }', show: '\\ce{A -> B}', label: '反応' },
      { tex: '\\ce{ <=> }', show: '\\ce{A <=> B}', label: '平衡' },
      { tex: '\\ce{ ->[] }', show: '\\ce{A ->[\\Delta] B}', label: '条件つき反応' },
      { tex: '\\ce{  ^{2+}}', show: '\\ce{Fe^2+}', label: 'イオン' },
      { tex: '\\ce{ v }', show: '\\ce{A v}', label: '沈殿' },
      { tex: '\\ce{ ^ }', show: '\\ce{A ^}', label: '気体発生' },
      { tex: '\\ce{^{}_{}}', show: '\\ce{^{14}_{6}C}', label: '核種' },
      { tex: '\\pu{}', show: '\\pu{1.5 mol L-1}', label: '物理量 \\pu{…}' },
      { tex: '\\mathrm{mol\\,L^{-1}}', label: 'mol L⁻¹' },
      { tex: '\\mathrm{J\\,mol^{-1}\\,K^{-1}}', label: 'J mol⁻¹ K⁻¹' },
      { tex: '\\Delta H^\\circ', label: '標準エンタルピー' }
    ]
  }
]

const SAMPLES: { name: string; tex: string }[] = [
  { name: '二次方程式の解', tex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
  { name: 'アレニウス式', tex: 'k = A \\exp\\left(-\\frac{E_\\mathrm{a}}{RT}\\right)' },
  { name: '燃焼反応', tex: '\\ce{CH4 + 2O2 -> CO2 + 2H2O}' },
  { name: 'ギブズエネルギー', tex: '\\Delta G = \\Delta H - T\\Delta S' }
]

function render(tex: string, display: boolean): { html: string; error: string | null } {
  try {
    return {
      html: katex.renderToString(tex, { displayMode: display, throwOnError: true, output: 'html', trust: false, strict: 'ignore' }),
      error: null
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message.replace(/^KaTeX parse error:\s*/, '') : String(e)
    return { html: '', error: msg }
  }
}

function previewOf(item: Item): string {
  const src = item.show ?? item.tex.replace(/\{\}/g, '{\\square}').replace(/\[\]/g, '[\\square]')
  try {
    return katex.renderToString(src, { throwOnError: true, output: 'html', strict: 'ignore' })
  } catch {
    return ''
  }
}

/** pos 以降（wrap なら先頭から）で最初の空き `{}` / `[]` / 二重空白の中を返す */
function findSlot(text: string, from: number, back = false): number | null {
  const re = /\{\}|\[\]|\{ +\}| {2}/g
  const hits: number[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) hits.push(m.index + 1)
  if (hits.length === 0) return null
  if (back) {
    const prev = hits.filter((h) => h < from)
    return prev.length ? prev[prev.length - 1] : hits[hits.length - 1]
  }
  return hits.find((h) => h > from) ?? hits[0]
}

const FOCUSABLE = 'button:not([disabled]), textarea, input, [tabindex]:not([tabindex="-1"])'

export default function EquationEditor({ initialTex, initialDisplay, onApply, onClose }: Props) {
  const [tex, setTex] = useState(initialTex)
  const [display, setDisplay] = useState(initialDisplay)
  const [group, setGroup] = useState(() => (/\\(ce|pu)\{/.test(initialTex) ? 'chem' : 'tpl'))
  const [shown, setShown] = useState(() => render(initialTex, initialDisplay))
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const pendingCaret = useRef<[number, number] | null>(null)

  // 打鍵ごとに描き直すと重い長い式もあるので、少しだけ待つ。描けない途中の式では直前の絵を薄く残す
  useEffect(() => {
    const t = window.setTimeout(() => setShown((prev) => {
      const next = render(tex, display)
      return next.error && prev.html ? { html: prev.html, error: next.error } : next
    }), 90)
    return () => window.clearTimeout(t)
  }, [tex, display])

  const palette = useMemo(
    () => GROUPS.map((gr) => ({ ...gr, items: gr.items.map((it) => ({ ...it, html: previewOf(it) })) })),
    []
  )
  const samples = useMemo(() => SAMPLES.map((s) => ({ ...s, html: previewOf({ tex: s.tex, label: s.name }) })), [])

  // 開いたら入力欄へ。閉じたら元の場所へフォーカスを返す
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const a = areaRef.current
    if (a) {
      a.focus()
      a.setSelectionRange(a.value.length, a.value.length)
    }
    return () => { if (document.activeElement === document.body) before?.focus() }
  }, [])

  useEffect(() => {
    const a = areaRef.current
    if (a && pendingCaret.current) {
      const [s, e] = pendingCaret.current
      pendingCaret.current = null
      a.focus()
      a.setSelectionRange(s, e)
    }
  })

  const insert = useCallback((snippet: string) => {
    const a = areaRef.current
    if (!a) return
    const s = a.selectionStart
    const e = a.selectionEnd
    const selected = tex.slice(s, e)
    let body = snippet
    let caret: number
    const slot = snippet.search(/\{\}|\[\]/)
    if (selected && slot >= 0) {
      // 選択していた文字列を最初の空きに包む（例：x を選んで分数 → \frac{x}{}）
      body = snippet.slice(0, slot + 1) + selected + snippet.slice(slot + 1)
      const next = findSlot(body, slot + 1 + selected.length)
      caret = next !== null && next > slot + selected.length ? next : body.length
    } else {
      const first = findSlot(body, -1)
      caret = first ?? body.length
    }
    // 直前がコマンド名で、差し込みが英字で始まると繋がってしまうので空白を挟む
    const before = tex.slice(0, s)
    if (/\\[A-Za-z]+$/.test(before) && /^[A-Za-z]/.test(body)) {
      body = ' ' + body
      caret += 1
    }
    const next = before + body + tex.slice(e)
    pendingCaret.current = [s + caret, s + caret]
    setTex(next)
  }, [tex])

  const apply = (): void => {
    const t = tex.trim()
    if (!t || hasDelimiter) return
    onApply(t, display)
  }

  const onAreaKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return
    const a = e.currentTarget
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // 空きがあれば巡る。無ければ普通にフォーカス移動
      const pos = findSlot(a.value, e.shiftKey ? a.selectionStart : a.selectionEnd, e.shiftKey)
      if (pos !== null && pos !== a.selectionStart) {
        e.preventDefault()
        a.setSelectionRange(pos, pos)
      }
      return
    }
    // 括弧を打ったら閉じも添える
    if (a.value[a.selectionStart - 1] === '\\') return
    const pairs: Record<string, string> = { '{': '}', '(': ')', '[': ']' }
    if (pairs[e.key] && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      const s = a.selectionStart
      const en = a.selectionEnd
      const sel = a.value.slice(s, en)
      const next = a.value.slice(0, s) + e.key + sel + pairs[e.key] + a.value.slice(en)
      pendingCaret.current = sel ? [s + 1, s + 1 + sel.length] : [s + 1, s + 1]
      setTex(next)
      return
    }
    const closer = Object.values(pairs).includes(e.key)
    if (closer && a.selectionStart === a.selectionEnd && a.value[a.selectionStart] === e.key) {
      e.preventDefault()
      a.setSelectionRange(a.selectionStart + 1, a.selectionStart + 1)
      return
    }
    if (e.key === 'Backspace' && a.selectionStart === a.selectionEnd && a.selectionStart > 0) {
      const p = a.selectionStart
      const open = a.value[p - 1]
      if (pairs[open] && a.value[p] === pairs[open]) {
        e.preventDefault()
        pendingCaret.current = [p - 1, p - 1]
        setTex(a.value.slice(0, p - 1) + a.value.slice(p + 1))
      }
    }
  }

  const onDialogKey = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      e.stopPropagation()
      apply()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
      e.preventDefault()
      setDisplay((d) => !d)
      return
    }
    if (e.key === 'Tab' && !e.defaultPrevented) {
      // ダイアログの外へフォーカスを逃がさない
      const els = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(
        (el) => el.offsetParent !== null
      )
      if (els.length === 0) return
      const first = els[0]
      const last = els[els.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  // パレットのタブは ←→ で移る
  const onTabsKey = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const i = GROUPS.findIndex((x) => x.id === group)
    const n = (i + (e.key === 'ArrowRight' ? 1 : GROUPS.length - 1)) % GROUPS.length
    setGroup(GROUPS[n].id)
    const btn = e.currentTarget.querySelectorAll<HTMLButtonElement>('button')[n]
    btn?.focus()
  }

  // パレットの記号は矢印キーで格子状に動ける
  const onGridKey = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(e.key)) return
    const btns = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
    const i = btns.indexOf(document.activeElement as HTMLButtonElement)
    if (i < 0) return
    e.preventDefault()
    const top = btns[0].offsetTop
    const cols = Math.max(1, btns.filter((b) => b.offsetTop === top).length)
    let n = i
    if (e.key === 'ArrowRight') n = i + 1
    else if (e.key === 'ArrowLeft') n = i - 1
    else if (e.key === 'ArrowDown') n = i + cols
    else if (e.key === 'ArrowUp') n = i - cols
    else if (e.key === 'Home') n = 0
    else n = btns.length - 1
    btns[Math.max(0, Math.min(btns.length - 1, n))]?.focus()
  }

  const current = palette.find((x) => x.id === group) ?? palette[0]
  const empty = tex.trim() === ''
  const hasDelimiter = /(^|[^\\])(?:\\\\)*\$/.test(tex)

  return (
    <div className="eqe-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        className="eqe-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="eqe-title"
        onKeyDown={onDialogKey}
      >
        <header className="eqe-head">
          <h2 id="eqe-title">数式を編集</h2>
          <div className="eqe-mode" role="radiogroup" aria-label="数式の置き方">
            <button
              type="button"
              role="radio"
              aria-checked={!display}
              className={!display ? 'on' : ''}
              onClick={() => setDisplay(false)}
              title="文中に置く（$…$）"
            >
              文中
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={display}
              className={display ? 'on' : ''}
              onClick={() => setDisplay(true)}
              title="別行に立てる（$$…$$）　Ctrl+Shift+D で切り替え"
            >
              別行立て
            </button>
          </div>
          <button type="button" className="eqe-x" onClick={onClose} aria-label="閉じる" title="閉じる（Esc）">
            ×
          </button>
        </header>

        <section
          className={`eqe-preview${display ? ' display' : ''}${shown.error ? ' stale' : ''}`}
          aria-live="polite"
          aria-label="仕上がり"
        >
          {empty ? (
            <p className="eqe-hint">下の欄に TeX を打つか、パレットから選んでください。</p>
          ) : shown.html ? (
            <div className="eqe-render" dangerouslySetInnerHTML={{ __html: shown.html }} />
          ) : null}
        </section>
        <p className={`eqe-status${shown.error && !empty ? ' err' : ''}`} role="status">
          {hasDelimiter ? '区切りの $ は自動で付きます。式の中身だけを入力してください。' :
            empty ? '' : shown.error ? shown.error : '描けています'}
        </p>

        <div className="eqe-palette">
          <div className="eqe-tabs" role="tablist" aria-label="記号の種類" onKeyDown={onTabsKey}>
            {palette.map((gr) => (
              <button
                key={gr.id}
                type="button"
                role="tab"
                id={`eqe-tab-${gr.id}`}
                aria-selected={gr.id === group}
                aria-controls="eqe-grid"
                tabIndex={gr.id === group ? 0 : -1}
                className={gr.id === group ? 'on' : ''}
                onClick={() => setGroup(gr.id)}
              >
                {gr.name}
              </button>
            ))}
          </div>
          <div
            id="eqe-grid"
            className={`eqe-grid${current.id === 'tpl' || current.id === 'chem' ? ' wide' : ''}`}
            role="tabpanel"
            aria-labelledby={`eqe-tab-${current.id}`}
            onKeyDown={onGridKey}
          >
            {current.items.map((it) => (
              <button
                key={it.tex + it.label}
                type="button"
                className="eqe-sym"
                title={`${it.label}　${it.tex}`}
                aria-label={it.label === it.tex ? it.tex : `${it.label}（${it.tex}）`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(it.tex)}
              >
                {it.html ? <span dangerouslySetInnerHTML={{ __html: it.html }} /> : <code>{it.tex}</code>}
              </button>
            ))}
          </div>
        </div>

        <label className="eqe-label" htmlFor="eqe-src">
          TeX
          <span>Tab で次の空欄へ ・ 文字列を選んでからパレットを押すと包みます</span>
        </label>
        <textarea
          id="eqe-src"
          ref={areaRef}
          className="eqe-src"
          value={tex}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={display ? 4 : 2}
          placeholder={'例）E = mc^2　／　\\ce{2H2 + O2 -> 2H2O}'}
          onChange={(e) => setTex(e.target.value)}
          onKeyDown={onAreaKey}
        />

        {empty && (
          <div className="eqe-samples" aria-label="例から始める">
            <span>例から始める：</span>
            {samples.map((s) => (
              <button key={s.name} type="button" title={s.tex} onClick={() => { setTex(s.tex); pendingCaret.current = [s.tex.length, s.tex.length] }}>
                {s.name}
              </button>
            ))}
          </div>
        )}

        <footer className="eqe-foot">
          <span className="eqe-keys">
            <kbd>Ctrl</kbd>+<kbd>Enter</kbd> 確定 ・ <kbd>Esc</kbd> 取り消し
          </span>
          <button type="button" className="eqe-btn" onClick={onClose}>
            取り消し
          </button>
          <button
            type="button"
            className="eqe-btn primary"
            onClick={apply}
            disabled={empty || hasDelimiter}
            title={shown.error ? 'まだ描けない式ですが、このまま入れることもできます' : undefined}
          >
            {shown.error && !empty ? 'このまま入れる' : '入れる'}
          </button>
        </footer>
      </div>
    </div>
  )
}
