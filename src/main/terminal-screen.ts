// PTY 出力の ANSI エスケープ列を解釈し、現在の端末画面に近いプレーンテキストを保つ小さな仮想画面。
// ConPTY などのカーソル移動・行消去を反映することで、読み込み中表示の消去や下端ステータス行の更新を正確に読み取れる。

export class TerminalScreen {
  private cols: number
  private rows: number
  private lines: string[][]
  private row = 0
  private col = 0
  private pendingEsc = ''

  constructor(cols = 100, rows = 30) {
    this.cols = Math.max(1, cols)
    this.rows = Math.max(1, rows)
    this.lines = Array.from({ length: this.rows }, () => [])
  }

  resize(cols: number, rows: number): void {
    this.cols = Math.max(1, cols)
    this.rows = Math.max(1, rows)
    while (this.lines.length < this.rows) this.lines.push([])
    if (this.lines.length > this.rows) this.lines.splice(0, this.lines.length - this.rows)
    this.row = Math.min(this.row, this.rows - 1)
    this.col = Math.min(this.col, this.cols - 1)
  }

  clear(): void {
    this.lines = Array.from({ length: this.rows }, () => [])
    this.row = 0
    this.col = 0
    this.pendingEsc = ''
  }

  feed(chunk: string): void {
    const s = this.pendingEsc + chunk
    this.pendingEsc = ''
    let i = 0
    while (i < s.length) {
      const ch = s[i]
      if (ch === '\x1b') {
        if (i + 1 >= s.length) {
          this.pendingEsc = s.slice(i)
          break
        }
        const next = s[i + 1]
        if (next === '[') {
          const m = /^\x1b\[([0-9;?<>!=]*)([ -/]*[@-~])/.exec(s.slice(i))
          if (!m) {
            if (s.length - i < 64) {
              this.pendingEsc = s.slice(i)
              break
            }
            i += 2
            continue
          }
          this.handleCsi(m[1], m[2])
          i += m[0].length
          continue
        }
        if (next === ']') {
          const endBel = s.indexOf('\x07', i + 2)
          const endSt = s.indexOf('\x1b\\', i + 2)
          let end = -1
          let termLen = 0
          if (endBel !== -1 && (endSt === -1 || endBel < endSt)) {
            end = endBel
            termLen = 1
          } else if (endSt !== -1) {
            end = endSt
            termLen = 2
          }
          if (end === -1) {
            if (s.length - i < 512) {
              this.pendingEsc = s.slice(i)
              break
            }
            i += 2
            continue
          }
          i = end + termLen
          continue
        }
        if (next === 'c') {
          this.clear()
          i += 2
          continue
        }
        i += 2
        continue
      }
      if (ch === '\r') {
        this.col = 0
        i++
        continue
      }
      if (ch === '\n') {
        this.newline()
        i++
        continue
      }
      if (ch === '\b') {
        this.col = Math.max(0, this.col - 1)
        i++
        continue
      }
      if (ch === '\t') {
        this.col = Math.min(this.cols - 1, (Math.floor(this.col / 8) + 1) * 8)
        i++
        continue
      }
      if (ch < ' ') {
        i++
        continue
      }
      const cp = s.codePointAt(i)!
      const glyph = String.fromCodePoint(cp)
      const width = isWide(cp) ? 2 : 1
      if (this.col >= this.cols) {
        this.newline()
        this.col = 0
      }
      const line = this.lines[this.row]
      while (line.length < this.col) line.push(' ')
      line[this.col] = glyph
      if (width === 2 && this.col + 1 < this.cols) line[this.col + 1] = ''
      this.col += width
      i += glyph.length
    }
  }

  text(): string {
    return this.lines
      .map((line) => line.join('').replace(/\s+$/, ''))
      .join('\n')
      .trimEnd()
  }

  private newline(): void {
    if (this.row < this.rows - 1) {
      this.row++
    } else {
      this.lines.shift()
      this.lines.push([])
    }
  }

  private handleCsi(params: string, final: string): void {
    if (params.startsWith('?') || params.startsWith('>') || params.startsWith('!')) return
    const nums = params ? params.split(';').map((x) => (x === '' ? 0 : Number(x))) : []
    const n1 = nums[0] || 1
    if (final === 'H' || final === 'f') {
      this.row = Math.min(this.rows - 1, Math.max(0, (nums[0] || 1) - 1))
      this.col = Math.min(this.cols - 1, Math.max(0, (nums[1] || 1) - 1))
    } else if (final === 'A') {
      this.row = Math.max(0, this.row - n1)
    } else if (final === 'B') {
      this.row = Math.min(this.rows - 1, this.row + n1)
    } else if (final === 'C') {
      this.col = Math.min(this.cols - 1, this.col + n1)
    } else if (final === 'D') {
      this.col = Math.max(0, this.col - n1)
    } else if (final === 'E') {
      this.row = Math.min(this.rows - 1, this.row + n1)
      this.col = 0
    } else if (final === 'F') {
      this.row = Math.max(0, this.row - n1)
      this.col = 0
    } else if (final === 'G') {
      this.col = Math.min(this.cols - 1, Math.max(0, n1 - 1))
    } else if (final === 'd') {
      this.row = Math.min(this.rows - 1, Math.max(0, n1 - 1))
    } else if (final === 'K') {
      const mode = nums[0] || 0
      const line = this.lines[this.row]
      if (mode === 0) line.length = Math.min(line.length, this.col)
      else if (mode === 1) for (let c = 0; c <= this.col && c < line.length; c++) line[c] = ' '
      else if (mode === 2) line.length = 0
    } else if (final === 'J') {
      const mode = nums[0] || 0
      if (mode === 2 || mode === 3) {
        this.lines = Array.from({ length: this.rows }, () => [])
        this.row = 0
        this.col = 0
      } else if (mode === 0) {
        this.lines[this.row].length = Math.min(this.lines[this.row].length, this.col)
        for (let r = this.row + 1; r < this.rows; r++) this.lines[r] = []
      }
    }
  }
}

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff)
  )
}
