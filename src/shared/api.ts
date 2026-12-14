// preload が window.manuscriptor として渡す API の形。renderer はこの型だけを見る。

import type {
  ConsistencyResult,
  AgentError,
  AgentInfo,
  AgentRequestInput,
  AgentResult,
  AgentSessionState,
  AppSettings,
  AppState,
  CiteFormattedEvent,
  CiteImportInput,
  CiteImportResult,
  CiteList,
  CandidatesInput,
  CandidatesStart,
  ContextMenuItem,
  DocxImportResult,
  ExportCheck,
  ExportInput,
  ExportPickKind,
  ExportResult,
  MenuCommand,
  Provenance,
  SearchResult,
  SessionInfo,
  WorkspaceInfo,
  WriteResult
} from './types'

import type { XrefFileInput } from './xref'

type Unsubscribe = () => void

export interface ManuscriptorApi {
  /** 動作中の OS（'darwin' | 'win32' | 'linux' など） */
  platform: string
  state: {
    get(): Promise<AppState>
  }
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
    onChanged(cb: (s: AppSettings) => void): Unsubscribe
  }
  workspace: {
    openDialog(): Promise<WorkspaceInfo | null>
    open(root: string): Promise<WorkspaceInfo>
    openSample(): Promise<WorkspaceInfo>
    refresh(): Promise<WorkspaceInfo | null>
    search(q: string): Promise<SearchResult>
    /** dir の中に作る。作ったものの絶対パスを返す */
    create(dir: string, name: string, kind: 'file' | 'dir'): Promise<string>
    /** 名前を変える。新しい絶対パスを返す */
    rename(path: string, name: string): Promise<string>
    /** ゴミ箱に入れる */
    trash(path: string): Promise<void>
    reveal(path: string): void
    openExternal(path: string): void
    /** フォルダの中身が変わった（ほかのアプリを含む） */
    onChanged(cb: () => void): Unsubscribe
  }
  file: {
    read(file: string): Promise<string>
    /**
     * 保存する。base を渡すと、ディスクが base と違うとき（ほかのアプリが変えた）は書かずに conflict を返す。
     * base を省く（null）と、確かめずに書く（「こちらを残して保存」など、人が選んだとき）
     */
    write(file: string, text: string, base: string | null): Promise<WriteResult>
    /** 終了の直前の保存。base の扱いは write と同じ。書けなかった・競合なら false */
    writeSync(file: string, text: string, base: string | null): boolean
    watch(file: string): void
    onChanged(cb: (file: string, text: string) => void): Unsubscribe
    /** ドラッグ＆ドロップされた File オブジェクトから OS の絶対パスを取得する */
    history(file: string): Promise<{ entries: { id: string; time: number }[]; error?: string }>
    version(file: string, id: string): Promise<string>
    onHistoryError(cb: (message: string) => void): () => void
    chemistry(file: string, action: 'launch' | 'load' | 'smiles' | 'refresh' | 'insert', input?: string): Promise<{ png?: string; token?: string; link?: string; smiles?: string }>
    pathForFile(file: File): string
  }
  agents: {
    list(): Promise<AgentInfo[]>
  }
  agent: {
    start(cols: number, rows: number): Promise<AgentSessionState>
    restart(cols: number, rows: number): Promise<AgentSessionState>
    /** 新しい会話で起こし直す */
    newChat(cols: number, rows: number): Promise<AgentSessionState>
    /** 過去の会話を開く（fork なら分岐して開き、元の会話は変えない） */
    resume(session: SessionInfo, fork: boolean, cols: number, rows: number): Promise<AgentSessionState>
    write(data: string): void
    message(text: string): Promise<void>
    resize(cols: number, rows: number): void
    /** 合図を待たずに、待っている依頼を送る */
    flush(): void
    /** 未送信または直近の依頼を再送する */
    resend(): Promise<boolean>
    /** 依頼の id を返す */
    request(input: AgentRequestInput): Promise<string>
    /** このファイルを扱った過去の会話（新しい順） */
    sessions(file: string): Promise<SessionInfo[]>
    /** 英単語のほかの候補。元の会話が見つかれば、裏でその続きに聞く */
    candidates(input: CandidatesInput): Promise<CandidatesStart>
    /** 新しい会話を右のパネルで始めて、候補を聞く。依頼の id を返す */
    candidatesInNewChat(input: CandidatesInput): Promise<string>
    onData(cb: (data: string) => void): Unsubscribe
    onState(cb: (s: AgentSessionState) => void): Unsubscribe
    onResult(cb: (r: AgentResult) => void): Unsubscribe
    onError(cb: (e: AgentError) => void): Unsubscribe
  }
  provenance: {
    list(file: string): Promise<Provenance[]>
    /** 本文に入れた訳文を記録する（会話は main が依頼の id から埋める） */
    add(entry: {
      id: string
      file: string
      source: string
      text: string
      task?: Provenance['task']
    }): Promise<void>
    /** 訳文が編集されたら、今の形に合わせる（本文に無いものは、やり直しで戻ることがあるので残す） */
    sync(file: string, texts: { id: string; text: string }[]): Promise<void>
  }
  ui: {
    /** OS の右クリックのメニューを出し、選ばれた id を返す（選ばなければ null） */
    contextMenu(items: ContextMenuItem[]): Promise<string | null>
    /** 閉じる前の保存確認（renderer が保存を終えたら reply を呼ぶ） */
    onBeforeClose(cb: () => void): Unsubscribe
    replyClose(ok: boolean): void
  }
  glossary: {
    /** 原稿フォルダの .manuscriptor/glossary.md に用語を 1 行追記する */
    add(ja: string, en: string, note?: string): Promise<string>
  }
  consistency: {
    /** 原稿フォルダの .md を全部読んで、本文と SI の食い違い・書き漏れを調べる */
    check(): Promise<ConsistencyResult>
  }
  cite: {
    /** 原稿フォルダの文献（.bib・CSL JSON）の一覧 */
    list(): Promise<CiteList>
    /** URL・DOI・PDF・.bib から文献を取り込み .bib に追記する */
    import(input: CiteImportInput): Promise<CiteImportResult>
    /** 指定キーの文献を AI エージェントに整形依頼する（依頼 id を返す） */
    format(key: string): Promise<string>
    /** AI による文献整形が完了し .bib が更新された通知 */
    onFormatted(cb: (ev: CiteFormattedEvent) => void): Unsubscribe
    /** 文献の DOI / URL をブラウザで開く */
    openExternal(doiOrUrl: string): void
    /** 文献の元ローカルファイル（PDF 等）を OS のアプリで開く */
    openSourceFile(filePath: string): void
  }
  export: {
    /** Pandoc の有無と版、文献、前に選んだ CSL など */
    check(file: string | null): Promise<ExportCheck>
    /** CSL（.csl）または参照 docx を選ぶ。選んだパス（やめたら null）。選んだものは覚える */
    pick(kind: ExportPickKind): Promise<string | null>
    /** 覚えた選択を外す */
    clear(kind: ExportPickKind): Promise<void>
    /** 出力先を聞いて書き出す。原稿は書き換えない */
    run(input: ExportInput): Promise<ExportResult>
    /** 書き出したファイルを Finder で表示する */
    reveal(output: string): void
  }
  docx: {
    /** ダイアログで Word (.docx) を選んで Markdown に変換し、原稿フォルダへ保存する */
    importDialog(): Promise<DocxImportResult>
    /** 指定した Word (.docx) を Markdown に変換し、原稿フォルダへ保存する */
    importFile(docxPath: string): Promise<DocxImportResult>
  }
  xref: {
    /** 原稿フォルダの全 .md（本文＋SI）を返す（図表自動採番用） */
    files(): Promise<XrefFileInput[]>
  }
  onMenu(cb: (cmd: MenuCommand) => void): Unsubscribe
}
