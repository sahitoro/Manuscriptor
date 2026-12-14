import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { ManuscriptorApi } from '../shared/api'

/** 受け取りを登録し、外す関数を返す */
function on<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as T))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: ManuscriptorApi = {
  platform: process.platform,
  state: {
    get: () => ipcRenderer.invoke('state:get')
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    onChanged: (cb) => on('settings:changed', cb)
  },
  workspace: {
    openDialog: () => ipcRenderer.invoke('workspace:openDialog'),
    open: (root) => ipcRenderer.invoke('workspace:open', root),
    openSample: () => ipcRenderer.invoke('workspace:openSample'),
    refresh: () => ipcRenderer.invoke('workspace:refresh'),
    search: (q) => ipcRenderer.invoke('workspace:search', q),
    create: (dir, name, kind) => ipcRenderer.invoke('workspace:create', dir, name, kind),
    rename: (file, name) => ipcRenderer.invoke('workspace:rename', file, name),
    trash: (file) => ipcRenderer.invoke('workspace:trash', file),
    reveal: (file) => ipcRenderer.send('workspace:reveal', file),
    openExternal: (file) => ipcRenderer.send('workspace:openExternal', file),
    onChanged: (cb) => on('workspace:changed', cb)
  },
  file: {
    read: (file) => ipcRenderer.invoke('file:read', file),
    write: (file, text, base) => ipcRenderer.invoke('file:write', file, text, base),
    writeSync: (file, text, base) => Boolean(ipcRenderer.sendSync('file:writeSync', file, text, base)),
    watch: (file) => ipcRenderer.send('file:watch', file),
    onChanged: (cb) => on('file:changed', cb),
    history: file => ipcRenderer.invoke('history:list', file),
    version: (file, id) => ipcRenderer.invoke('history:read', file, id),
    onHistoryError: cb => on('history:error', cb),
    chemistry: (file, action, input) => ipcRenderer.invoke('file:chemistry', file, action, input),
    pathForFile: (file) => webUtils.getPathForFile(file)
  },
  agents: {
    list: () => ipcRenderer.invoke('agents:list')
  },
  agent: {
    start: (cols, rows) => ipcRenderer.invoke('agent:start', cols, rows),
    restart: (cols, rows) => ipcRenderer.invoke('agent:restart', cols, rows),
    newChat: (cols, rows) => ipcRenderer.invoke('agent:newChat', cols, rows),
    resume: (session, fork, cols, rows) => ipcRenderer.invoke('agent:resume', session, fork, cols, rows),
    write: (data) => ipcRenderer.send('agent:write', data),
    message: (text) => ipcRenderer.invoke('agent:message', text),
    resize: (cols, rows) => ipcRenderer.send('agent:resize', cols, rows),
    flush: () => ipcRenderer.send('agent:flush'),
    resend: () => ipcRenderer.invoke('agent:resend'),
    request: (input) => ipcRenderer.invoke('agent:request', input),
    sessions: (file) => ipcRenderer.invoke('agent:sessions', file),
    candidates: (input) => ipcRenderer.invoke('agent:candidates', input),
    candidatesInNewChat: (input) => ipcRenderer.invoke('agent:candidatesInNewChat', input),
    onData: (cb) => on('agent:data', cb),
    onState: (cb) => on('agent:state', cb),
    onResult: (cb) => on('agent:result', cb),
    onError: (cb) => on('agent:error', cb)
  },
  provenance: {
    list: (file) => ipcRenderer.invoke('provenance:list', file),
    add: (entry) => ipcRenderer.invoke('provenance:add', entry),
    sync: (file, texts) => ipcRenderer.invoke('provenance:sync', file, texts)
  },
  ui: {
    contextMenu: (items) => ipcRenderer.invoke('ui:contextMenu', items),
    onBeforeClose: (cb) => on('app:before-close', cb),
    replyClose: (ok) => ipcRenderer.send('app:close-ready', ok)
  },
  glossary: {
    add: (ja, en, note) => ipcRenderer.invoke('glossary:add', ja, en, note)
  },
  consistency: {
    check: () => ipcRenderer.invoke('consistency:check')
  },
  cite: {
    list: () => ipcRenderer.invoke('cite:list'),
    import: (input) => ipcRenderer.invoke('cite:import', input),
    format: (key) => ipcRenderer.invoke('cite:format', key),
    onFormatted: (cb) => on('cite:formatted', cb),
    openExternal: (doiOrUrl) => ipcRenderer.send('cite:openExternal', doiOrUrl),
    openSourceFile: (filePath) => ipcRenderer.send('cite:openSourceFile', filePath)
  },
  export: {
    check: (file) => ipcRenderer.invoke('export:check', file),
    pick: (kind) => ipcRenderer.invoke('export:pick', kind),
    clear: (kind) => ipcRenderer.invoke('export:clear', kind),
    run: (input) => ipcRenderer.invoke('export:run', input),
    reveal: (output) => ipcRenderer.send('export:reveal', output)
  },
  docx: {
    importDialog: () => ipcRenderer.invoke('docx:importDialog'),
    importFile: (docxPath) => ipcRenderer.invoke('docx:importFile', docxPath)
  },
  xref: {
    files: () => ipcRenderer.invoke('xref:files')
  },
  onMenu: (cb) => on('menu', cb)
}

contextBridge.exposeInMainWorld('manuscriptor', api)
