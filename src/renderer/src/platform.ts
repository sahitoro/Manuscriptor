// OS ごとの表記ゆれ（ショートカットキー・ファイルマネージャー名）をまとめる

export const isMac = window.manuscriptor.platform === 'darwin'

export const revealLabel = isMac ? 'Finder で表示' : 'エクスプローラーで表示'

/** 例: mod('Z') → '⌘Z' (macOS) / 'Ctrl+Z' (Windows・Linux) */
export function mod(key: string): string {
  return isMac ? `⌘${key}` : `Ctrl+${key}`
}

/** 例: modShift('E') → '⌘⇧E' (macOS) / 'Ctrl+Shift+E' (Windows・Linux) */
export function modShift(key: string): string {
  return isMac ? `⌘⇧${key}` : `Ctrl+Shift+${key}`
}
