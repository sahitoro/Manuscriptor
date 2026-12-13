// main・preload・renderer で共有する型。IPC で受け渡すものは、ここに書く。

/** 原稿フォルダの中の、エディタで開けるファイル（検索の対象） */
export interface FileEntry {
  /** 絶対パス */
  path: string
  /** 原稿フォルダからの相対パス（区切りは /） */
  rel: string
  /** 見出し（ファイル名から拡張子を除いたもの） */
  title: string
}

/** エクスプローラーの木の 1 つ */
export interface TreeNode {
  name: string
  /** 絶対パス */
  path: string
  /** 原稿フォルダからの相対パス（区切りは /） */
  rel: string
  kind: 'dir' | 'file'
  /** エディタで開けるか（.md・.txt・.bib など）。開けないものは OS のアプリで開く */
  editable: boolean
  children?: TreeNode[]
}

/** 開いている原稿フォルダ */
export interface WorkspaceInfo {
  root: string
  name: string
  /** エディタで開ける Markdown（検索の対象） */
  files: FileEntry[]
  /** フォルダの木（ルートの直下から） */
  tree: TreeNode[]
  /** 検索を誰がするか。jade-core は Jade の N-API モジュール（npm run setup:jade） */
  engine: 'jade-core' | 'builtin'
  /** 読めなかったフォルダ・ファイル */
  errors: string[]
}

/**
 * 保存の結果。base（エディタが最後に読んだ・保存した中身）とディスクの中身が違えば、書かずに conflict を返す。
 * ほかのアプリ（共著者・同期）の変更を上書きしないため。
 */
export type WriteResult = { ok: true } | { ok: false; conflict: string }

export interface SearchResult {
  /** 一致したファイルの相対パス */
  files: string[]
  /** 条件にできなかった語（誤った正規表現など） */
  errors: string[]
}

// ---- エージェント ----

/** 右のパネルで動かすエージェント CLI */
export type AgentId = 'claude' | 'codex' | 'antigravity' | 'custom'

export interface AgentInfo {
  id: AgentId
  label: string
  /** 起動コマンド */
  command: string
  /** コマンドが見つかったか */
  available: boolean
  /** 過去の会話を探して再開できるか */
  history: boolean
  /** 起動の合図（フック）を受け取れるか。無ければ、最初の依頼は人が「送る」を押す */
  hooks: boolean
}

/** エージェントに頼む仕事。plugin/skills の名前と対応 */
export type AgentTask = 'translate' | 'materials-ja-en' | 'polish' | 'audit' | 'ask' | 'alternatives'

/** エディタからエージェントへの依頼 */
export interface AgentRequestInput {
  task: Exclude<AgentTask, 'alternatives'>
  /** 選んだ範囲のあるファイル（絶対パス） */
  file: string
  /** 選んだ文字 */
  text: string
  /** 選んだ範囲の行（1 から） */
  lineFrom: number
  lineTo: number
}

/** エージェントの書いた結果（依頼ファイルの result に書かれたもの） */
export interface AgentResult {
  id: string
  text: string
  /** 英訳・推敲の結果を、原文と照らし合わせた結果（照らし合わせないタスクでは無い） */
  check?: FidelityReport
}

/** 訳の前後の照らし合わせで見つかった食い違い */
export interface FidelityFinding {
  /** error: はっきりした食い違い（数値・番号が消えた・変わった）。warn: 確かめたい所（原文に無いものが増えた など） */
  severity: 'error' | 'warn'
  code: string
  message: string
  /** どの照合が出したか（verify.py: materials-ja-en スキルの照合、app: アプリの照合） */
  engine: 'verify.py' | 'app'
}

export interface FidelityReport {
  /** clear: 機械の照合では指摘なし（意味の正しさの保証ではない）。review: 確かめたい所あり。error: 食い違いあり */
  status: 'clear' | 'review' | 'error'
  findings: FidelityFinding[]
  /** 使った照合 */
  engines: string[]
  /** 照合が欠けたときの断り書き */
  note?: string
}

/** 依頼がうまくいかなかったとき（裏で動かした claude -p が落ちたなど） */
export interface AgentError {
  id: string
  message: string
}

/**
 * 右のパネルの状態。
 * - stopped: まだ起動していない
 * - starting: シェルとエージェントを起動中
 * - setup: セッションが始まった合図がまだ無い（初回の設定・ログイン・フォルダの信頼の画面、またはフックの無いエージェント）
 * - ready: エージェントが入力を待っている
 * - shell: エージェントが終わり、シェルに戻っている（次の依頼で起動し直す）
 * - exited: シェルごと終わった
 */
export type AgentStatus = 'stopped' | 'starting' | 'setup' | 'ready' | 'shell' | 'exited'

/** 今のパネルの会話 */
export interface AgentSessionState {
  agent: AgentId
  status: AgentStatus
  /** 会話の id（Claude はフックで分かる。分からなければ null） */
  sessionId: string | null
  /** 送信待ち（まだエージェントに打ち込んでいない）依頼の数 */
  queued?: number
}

/** 過去の会話 */
export interface SessionInfo {
  agent: AgentId
  id: string
  /** 会話を始めたフォルダ */
  cwd: string
  title: string
  /** 最後に書かれた時刻（ミリ秒） */
  updated: number
  /** 会話の記録ファイル */
  transcript: string
}

// ---- 訳の出どころと、ほかの候補 ----

/** 本文に入れた訳文と、それを作った会話 */
export interface Provenance {
  /** 依頼の id */
  id: string
  /** 原稿（絶対パス） */
  file: string
  agent: AgentId
  /** 訳した会話（見つからなければ null） */
  sessionId: string | null
  /** その会話のフォルダ（再開するときの場所） */
  cwd: string | null
  /** 原文（日本語） */
  source: string
  /** 本文に入れた訳文（今の形） */
  text: string
  createdAt: number
  /** 頼んだ作業（古い記録には無い） */
  task?: AgentRequestInput['task']
}

/** 英単語の「ほかの候補」を頼む */
export interface CandidatesInput {
  /** 原稿（絶対パス） */
  file: string
  /** クリックした語 */
  word: string
  /** 語の入っている文・段落（訳文） */
  passage: string
  /** 訳の出どころ（分かれば） */
  provenanceId: string | null
}

/**
 * 候補の頼み方の結果。
 * - history: 元の会話が見つかり、その続き（分岐）で候補を作っている。結果は onResult で届く
 * - none: 元の会話が見つからない。新しい会話を始めるかを人に聞く
 */
export type CandidatesStart =
  | { via: 'history'; id: string; session: SessionInfo }
  | { via: 'none'; reason: string }

/** 候補 1 つ（alternatives スキルの結果の JSON） */
export interface Candidate {
  /** 置き換える文字（passage の中の部分。省略なら word） */
  replace?: string
  text: string
  /** 違い・使い分け（日本語） */
  note: string
}

// ---- 設定とメニュー ----

/**
 * 結果の入れ方。
 * - auto-replace: 届いたらすぐ置き換える
 * - auto-replace-keep: 届いたらすぐ、原文を <!-- --> に残して置き換える
 * - card: カードで確かめてから入れる
 */
export type ResultMode = 'auto-replace' | 'auto-replace-keep' | 'card'

export interface AppSettings {
  agent: AgentId
  /** agent が custom のときの起動コマンド */
  customCommand: string
  resultMode: ResultMode
  /** MAGI の MCP（magi-library など）をエージェントに渡す */
  magi: boolean
  /** MAGI の設定が見つかったか（読むだけ） */
  magiFound: boolean
}

/** 次に起動したときに戻す状態 */
export interface AppState {
  lastRoot?: string
  lastFile?: string
  agent?: AgentId
  customCommand?: string
  resultMode?: ResultMode
  magi?: boolean
  /** 書き出しで前に選んだもの */
  exportFormat?: ExportFormat
  exportCsl?: string
  exportReferenceDoc?: string
}

/** メニューから renderer へ送る命令 */
export type MenuCommand =
  | 'open-folder'
  | 'save'
  | 'toggle-agent'
  | 'translate'
  | 'materials-ja-en'
  | 'polish'
  | 'audit'
  | 'ask'
  | 'open-sample'
  | 'new-chat'
  | 'history'
  | 'new-file'
  | 'consistency'
  | 'history-panel'
  | 'export'
  | 'chem'

/** 文献ファイル（.bib・CSL JSON）の 1 件 */
export interface CiteEntry {
  key: string
  title: string
  /** 「姓, 名」の形のまま（BibTeX の and で分けたもの） */
  authors: string[]
  year: string
  journal: string
  doi: string
}

/** 原稿フォルダの文献一覧。files が 0 なら文献ファイルが無い（キーの確かめはしない） */
export interface CiteList {
  files: number
  entries: CiteEntry[]
}

/** 右クリックのメニューの項目（main が OS のメニューで出す） */
export interface ContextMenuItem {
  id?: string
  label?: string
  type?: 'separator'
  role?: 'cut' | 'copy' | 'paste' | 'selectAll'
  enabled?: boolean
  accelerator?: string
}

// ---- 投稿用ファイルの書き出し（Pandoc）----

export type ExportFormat = 'docx' | 'pdf' | 'latex'
export type ExportPickKind = 'csl' | 'reference-doc'

/** 書き出しの画面を開いたときの確かめ */
export interface ExportCheck {
  /** Pandoc の場所と版。見つからなければ null */
  pandoc: { path: string; version: string } | null
  /** PDF に使える LaTeX の処理系（xelatex など）。無ければ null */
  latex: string | null
  /** 文献として使う .bib など（原稿フォルダからの相対パス） */
  bibliography: string[]
  /** 原稿の先頭（YAML）に bibliography・csl が書いてあるか。あれば画面の選択より優先される */
  frontmatter: { bibliography: boolean; csl: boolean }
  /** 前に選んだもの（無ければ null） */
  csl: string | null
  referenceDoc: string | null
  format: ExportFormat
}

export interface ExportInput {
  file: string
  format: ExportFormat
  csl: string | null
  referenceDoc: string | null
}

export interface ExportResult {
  ok: boolean
  /** 書き出したファイル */
  output?: string
  /** 保存の画面でやめた */
  canceled?: boolean
  /** うまくいかなかった理由（人に見せる） */
  error?: string
}

// ---- 本文と SI の整合チェック ----

export type ConsistencySeverity = 'error' | 'warn' | 'info'

/** 照合に渡す原稿 1 つ（rel は原稿フォルダからの相対パス） */
export interface ConsistencyInput {
  rel: string
  text: string
}

/** 指摘の場所（line は 1 から） */
export interface ConsistencyRef {
  rel: string
  line: number
  excerpt: string
}

export interface ConsistencyIssue {
  severity: ConsistencySeverity
  kind: string
  message: string
  refs: ConsistencyRef[]
}

export interface ConsistencyResult {
  issues: ConsistencyIssue[]
  /** 調べた .md の数 */
  fileCount: number
  /** 読めなかったファイル */
  errors: string[]
}
