import { useRef } from 'react'
import type { KeyboardEvent, MouseEvent, ReactElement } from 'react'
import './ManuscriptToolbar.css'

export type ManuscriptAction =
  | 'figure'
  | 'table'
  | 'reference'
  | 'equation'
  | 'chemistry'
  | 'history'
  | 'xref'
  | 'image'
  | 'bold'
  | 'italic'

interface Props {
  disabled: boolean
  hasFile: boolean
  onAction: (action: ManuscriptAction) => void
}

interface Item {
  action: ManuscriptAction
  label: string
  title: string
  icon: ReactElement
  group: number
}

const svg = (children: ReactElement | ReactElement[]): ReactElement => (
  <svg
    className="mt-ico"
    viewBox="0 0 16 16"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {children}
  </svg>
)

const ITEMS: Item[] = [
  {
    action: 'figure',
    label: '図',
    title: '図を挿入（番号付きキャプション）',
    group: 0,
    icon: svg([
      <rect key="a" x="2" y="2.5" width="12" height="8" rx="1.2" />,
      <path key="b" d="M2.5 9l3-3 2.5 2.5L10 6.5l3.5 3.5" />,
      <path key="c" d="M4 13h8" />
    ])
  },
  {
    action: 'table',
    label: '表',
    title: '表を挿入（番号付きキャプション）',
    group: 0,
    icon: svg([
      <rect key="a" x="2" y="3" width="12" height="10" rx="1.2" />,
      <path key="b" d="M2 6.5h12M2 9.8h12M6.2 3v10" />
    ])
  },
  {
    action: 'image',
    label: '画像',
    title: '画像を挿入',
    group: 0,
    icon: svg([
      <rect key="a" x="2" y="2" width="12" height="12" rx="1.6" />,
      <circle key="b" cx="5.6" cy="5.8" r="1.1" />,
      <path key="c" d="M2.5 12l3.6-3.6L9 11.3l1.8-1.8L13.5 12" />
    ])
  },
  {
    action: 'chemistry', label: '構造式', title: 'ReShiki で構造式を作成・編集', group: 1,
    icon: svg(<path d="M8 1 14 4.5V11.5L8 15 2 11.5V4.5Z M4 6v4 M7 12l4-2 M7 4l4 2" />)
  },
  {
    action: 'equation',
    label: '数式',
    title: '数式エディタを開く',
    group: 1,
    icon: svg([
      <path key="a" d="M12 3.2H4.6L8.4 8 4.6 12.8H12" />
    ])
  },
  {
    action: 'reference',
    label: '文献',
    title: '文献（引用）を挿入',
    group: 1,
    icon: svg([
      <path key="a" d="M3.5 2.5h6.2a2 2 0 0 1 2 2v9H5.5a2 2 0 0 1-2-2z" />,
      <path key="b" d="M5.8 5.5h3.8M5.8 8h3.8" />
    ])
  },
  {
    action: 'xref',
    label: '相互参照',
    title: '相互参照（図・表・式への参照）を挿入',
    group: 1,
    icon: svg([
      <path key="a" d="M6.8 9.2a2.4 2.4 0 0 0 3.4 0l2.4-2.4a2.4 2.4 0 0 0-3.4-3.4l-.8.8" />,
      <path key="b" d="M9.2 6.8a2.4 2.4 0 0 0-3.4 0L3.4 9.2a2.4 2.4 0 0 0 3.4 3.4l.8-.8" />
    ])
  },
  {
    action: 'bold',
    label: '太字',
    title: '太字（選択範囲）',
    group: 2,
    icon: svg([
      <path key="a" d="M4.8 2.8h3.6a2.3 2.3 0 0 1 0 4.6H4.8zM4.8 7.4h4.2a2.4 2.4 0 0 1 0 4.8H4.8z" />
    ])
  },
  {
    action: 'italic',
    label: '斜体',
    title: '斜体（選択範囲）',
    group: 2,
    icon: svg([<path key="a" d="M6.5 3h5M4.5 13h5M9.6 3L6.4 13" />])
  },
  {
    action: 'history', label: '履歴', title: '編集履歴を確認・復元', group: 3,
    icon: svg(<path d="M2 3v4h4 M2 7a6 6 0 1 1 1 5 M8 4v4l3 2" />)
  }
]

export default function ManuscriptToolbar({ disabled, hasFile, onAction }: Props): ReactElement {
  const rootRef = useRef<HTMLDivElement>(null)

  // Keep the editor's selection/focus: never let the button take focus on pointer press.
  const keepSelection = (e: MouseEvent): void => {
    e.preventDefault()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End']
    if (!keys.includes(e.key)) return
    const btns = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    if (btns.length === 0) return
    const cur = btns.indexOf(document.activeElement as HTMLButtonElement)
    let next = cur
    if (e.key === 'ArrowRight') next = (cur + 1) % btns.length
    else if (e.key === 'ArrowLeft') next = (cur - 1 + btns.length) % btns.length
    else if (e.key === 'Home') next = 0
    else next = btns.length - 1
    e.preventDefault()
    btns[next]?.focus()
  }

  return (
    <div
      ref={rootRef}
      className="mt-bar"
      role="toolbar"
      aria-label="原稿ツールバー"
      aria-disabled={!hasFile || undefined}
      onKeyDown={onKeyDown}
    >
      {ITEMS.map((it, i) => (
        <span key={it.action} className="mt-slot">
          {i > 0 && it.group !== ITEMS[i - 1].group && (
            <span className="mt-sep" role="separator" aria-orientation="vertical" />
          )}
          <button
            type="button"
            className={`mt-btn mt-${it.action}`}
            disabled={it.action === 'history' ? !hasFile : disabled}
            title={it.title}
            aria-label={it.title}
            onMouseDown={keepSelection}
            onClick={() => onAction(it.action)}
          >
            {it.icon}
            <span className="mt-label">{it.label}</span>
          </button>
        </span>
      ))}
    </div>
  )
}
