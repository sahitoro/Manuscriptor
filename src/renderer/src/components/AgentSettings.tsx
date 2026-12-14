import { useEffect, useRef, useState } from 'react'
import { EFFORTS, type Effort } from '../../../shared/effort'
import type { AgentId, AgentInfo, AgentSessionState, AppSettings } from '../../../shared/types'

const descriptions: Record<Effort, string> = {
  default: 'CLI の設定をそのまま使います。迷ったらこちらを選んでください。',
  none: '追加の推論をオフにします。',
  low: '速さを優先します。短い言い換えや表記の修正に。',
  medium: '速さと検討の深さを両立します。普段の翻訳や推敲に。',
  high: '文脈や論理をじっくり検討します。長い段落や論理監査に。',
  xhigh: '複雑な課題をさらに深く検討します。応答に時間がかかります。',
  max: '特に深い検討を求めます。時間や使用量が増える場合があります。',
  ultra: '非常に深く検討します。自動で他のエージェントに作業を委ねる場合があります。',
  persistent: '長時間の作業を継続します。時間や使用量が大きく増える場合があります。'
}

export function effortLabel(value: Effort): string {
  return value === 'default' ? '既定' : value
}

export function modelLabel(info: AgentInfo | undefined, modelId: string): string {
  if (modelId) {
    const lower = modelId.toLowerCase()
    return info?.models?.find((m) => m.id.toLowerCase() === lower || m.label.toLowerCase() === lower)?.label ?? modelId
  }
  return info?.model?.label ?? info?.model?.name ?? ''
}

export function effectiveEffortLabel(info: AgentInfo | undefined, modelId: string, effort: Effort): string {
  if (effort !== 'default') return effort
  if (!modelId && info?.model?.configuredEffort) return info.model.configuredEffort
  const lower = modelId.toLowerCase()
  const opt = modelId
    ? info?.models?.find((m) => m.id.toLowerCase() === lower || m.label.toLowerCase() === lower)
    : undefined
  if (opt?.defaultEffort) return opt.defaultEffort
  return '既定'
}

interface Props {
  initialAgent: AgentId
  settings: AppSettings
  agents: AgentInfo[]
  state: AgentSessionState
  onRestart: () => void
  onClose: () => void
}

export function AgentSettings({ initialAgent, settings, agents, state, onRestart, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [agent, setAgent] = useState(initialAgent)
  const [command, setCommand] = useState(settings.customCommand)
  const [models, setModels] = useState(settings.models)
  const [efforts, setEfforts] = useState(settings.efforts)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  const info = agents.find((item) => item.id === agent)
  const custom = agent === 'custom'
  const model = models[agent] ?? ''
  const effort = efforts[agent] ?? 'default'
  const modelOptions = info?.models ?? []
  const selectedModel = model ? modelOptions.find((m) => m.id === model) : undefined
  const allowedEfforts = selectedModel?.efforts ?? (!model ? info?.model?.efforts : undefined)
  const choices = EFFORTS[agent].filter((level) => !allowedEfforts || allowedEfforts.includes(level))
  const unsupported = effort !== 'default' && !choices.some((level) => level === effort)
  const running = state.status !== 'stopped' && state.status !== 'exited'
  const switching = running && (agent !== settings.agent || (custom && command.trim() !== settings.customCommand))
  const currentModel = state.configuredModel ?? state.model ?? ''
  const currentEffort = state.configuredEffort ?? state.effort ?? 'default'
  const pending = running && !switching && state.status !== 'shell' && (currentEffort !== effort || currentModel !== model)
  const queued = !!state.queued
  const invalid = (custom ? !command.trim() : !info?.available) || unsupported
  const defaultModelName = info?.model?.label ?? info?.model?.name
  const defaultEffortHint = model ? selectedModel?.defaultEffort : info?.model?.configuredEffort

  function changeModel(nextModel: string) {
    const nextOpt = nextModel ? modelOptions.find((m) => m.id === nextModel) : undefined
    const nextAllowed = nextOpt?.efforts ?? (!nextModel ? info?.model?.efforts : undefined)
    setModels({ ...models, [agent]: nextModel })
    if (effort !== 'default' && nextAllowed && !nextAllowed.includes(effort)) {
      setEfforts({ ...efforts, [agent]: 'default' })
    }
  }

  async function save(restart: boolean) {
    setSaving(true)
    try {
      await window.manuscriptor.settings.set({
        agent,
        models,
        efforts,
        ...(custom ? { customCommand: command.trim() } : {})
      })
      if (restart) onRestart()
      onClose()
    } catch (e) {
      setError(String(e))
      setSaving(false)
    }
  }

  return (
    <dialog className="agent-settings" ref={dialog} aria-labelledby="agent-settings-title"
      onCancel={(e) => { e.preventDefault(); if (!saving) onClose() }}>
      <h2 id="agent-settings-title">エージェント設定</h2>
      <label htmlFor="agent-choice">使用するエージェント</label>
      <select id="agent-choice" value={agent} onChange={(e) => setAgent(e.target.value as AgentId)}>
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}{!a.available && a.id !== 'custom' ? '（未検出）' : ''}
          </option>
        ))}
      </select>
      {custom ? (
        <>
          <label htmlFor="agent-command">起動コマンド</label>
          <input id="agent-command" value={command} placeholder="例　aider --model …"
            onChange={(e) => setCommand(e.target.value)} />
          <p>モデルと推論の強さはコマンドに直接指定してください。信頼できるコマンドだけを入力してください。</p>
        </>
      ) : (
        <>
          {!info?.available && (
            <p>{info?.command ?? 'CLI'} が見つかりません。インストール後にアプリを再起動してください。</p>
          )}
          <label htmlFor="agent-model">モデル</label>
          {modelOptions.length > 0 ? (
            <select id="agent-model" value={model} onChange={(e) => changeModel(e.target.value)}>
              <option value="">
                {defaultModelName ? `既定（CLI の設定は ${defaultModelName}）` : '既定（CLI に任せる）'}
              </option>
              {model && !modelOptions.some((m) => m.id === model) && (
                <option value={model}>{model}</option>
              )}
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}{m.label !== m.id ? ` (${m.id})` : ''}
                </option>
              ))}
            </select>
          ) : (
            <input
              id="agent-model"
              value={model}
              placeholder="空欄なら CLI の既定モデル"
              onChange={(e) => changeModel(e.target.value)}
            />
          )}
          <label htmlFor="agent-effort">推論の強さ（effort）</label>
          <select id="agent-effort" value={effort} aria-describedby="effort-description"
            onChange={(e) => setEfforts({ ...efforts, [agent]: e.target.value as Effort })}>
            <option value="default">{defaultEffortHint
              ? `既定（${model ? 'モデルの既定' : 'CLI の設定'}は ${defaultEffortHint}）`
              : '既定（CLI に任せる）'}</option>
            {unsupported && <option disabled value={effort}>{effort}（未対応）</option>}
            {choices.map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
          <p id="effort-description" aria-live="polite">
            {unsupported ? 'モデルが対応する強さを選び直してください。' : descriptions[effort]}
          </p>
          <p>モデルと推論の強さはエージェントごとに記憶します。{!allowedEfforts && '利用できる強さはモデルによって異なります。'}</p>
        </>
      )}
      {(switching || pending) && (
        <div className="agent-change" role="status">
          {queued ? '送信待ちの依頼があります。送信後に会話を切り替えてください。'
            : switching ? '切り替えると現在の会話を終了し、新しい会話を始めます。'
            : `現在の会話は「${modelLabel(info, currentModel) || '既定モデル'} / 推論 ${effortLabel(currentEffort)}」です。すぐに変更すると現在の会話を終了します。`}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="ghost" disabled={saving} onClick={onClose}>キャンセル</button>
        {pending && <button disabled={saving || invalid} onClick={() => save(false)}>次の会話から</button>}
        <button className="primary" disabled={saving || invalid || ((switching || pending) && queued)}
          onClick={() => save(pending)}>
          {switching || pending ? '保存して新しい会話' : '保存'}
        </button>
      </footer>
    </dialog>
  )
}
