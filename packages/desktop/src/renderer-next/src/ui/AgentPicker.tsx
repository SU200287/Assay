import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  AGENT_KINDS,
  agentDescriptor,
  type AgentKind,
  type ChatModel,
  type RpcConnection
} from '@antumi/protocol'
import { AgentMark } from './AgentMark'
import { Icon } from './Icon'
import { effortLabel } from './effort-label'
import {
  agentMatches,
  agentStatusDetail,
  effectiveEffort,
  isAgentReady,
  modelChoices,
  resolveChatModel,
  sortAgentKinds,
  statusByAgent
} from './agent-picker'
import { useAgentCliStatus, useAgentModels, type AgentCliStatusState, type AgentModelsState } from './use-agent-picker'
import '../app/provider-picker.css'

/** What this picker owns: the agent that will run, and its model and reasoning effort. */
export type AgentPickerValue = {
  agent: AgentKind
  /** An empty model means the agent's own default; core resolves it at start. */
  model: string
  /** An empty effort means the model's default. */
  effort: string
}

export type AgentPickerProps = {
  value: AgentPickerValue
  onChange: (next: AgentPickerValue) => void
  /** Follows the shared core connection when omitted. */
  rpc?: RpcConnection | null
  /** The third-party provider the catalog should come from; ignored by agents without one. */
  modelProvider?: string | null
  /** A catalog the caller already loaded; the picker then reuses it instead of asking core again. */
  catalog?: AgentModelsState
  /** Readiness the caller already holds, so the launch surface asks core only once. */
  readiness?: AgentCliStatusState
  /** Opens the settings surface that installs and signs in agent CLIs. */
  onSetup?: () => void
  disabled?: boolean
  ariaLabel?: string
}

/**
 * Agent, model and reasoning effort in one launcher surface.
 *
 * Only an agent core found installed can be picked; the others stay visible with the reason so a
 * missing CLI is discoverable instead of a silently shorter list. Search and Enter pick an agent,
 * Escape closes, and the current agent keeps a check mark.
 */
export function AgentPicker({
  value,
  onChange,
  rpc,
  modelProvider = null,
  catalog: suppliedCatalog,
  readiness: suppliedReadiness,
  onSetup,
  disabled = false,
  ariaLabel = '选择 Agent、模型和推理强度'
}: AgentPickerProps) {
  const readiness = useAgentCliStatus(rpc, suppliedReadiness)
  const catalog = useAgentModels(value.agent, {
    rpc,
    modelProvider,
    ...(suppliedCatalog ? { state: suppliedCatalog } : {})
  })
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const wrap = useRef<HTMLSpanElement>(null)
  const search = useRef<HTMLInputElement>(null)

  const byAgent = statusByAgent(readiness.statuses)
  const agentOptions = sortAgentKinds(AGENT_KINDS, readiness.statuses).filter((agent) =>
    agentMatches(query, agent)
  )
  const currentModel = resolveChatModel(catalog.models, value.model)
  const effort = effectiveEffort(currentModel, value.effort)
  const agentLabel = agentDescriptor(value.agent).label
  const readyAgents = AGENT_KINDS.filter((agent) => isAgentReady(byAgent.get(agent)))
  const currentReady = isAgentReady(byAgent.get(value.agent))
  // Core answered and found no launchable CLI: say so here rather than let an empty list read as
  // a loading failure, and offer the one place that fixes it.
  const noneReady =
    !readiness.loading && !readiness.error && readiness.statuses.length > 0 && readyAgents.length === 0

  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !wrap.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  useEffect(() => {
    if (open) search.current?.focus({ preventScroll: true })
  }, [open])

  const openMenu = () => {
    setQuery('')
    setOpen(true)
  }

  const chooseAgent = (agent: AgentKind) => {
    // 点当前 Agent 等于确认选择：收起菜单，把注意力还给模型和输入框。
    if (agent === value.agent) {
      setOpen(false)
      return
    }
    // 新 Agent 的模型目录还没回来，先回到它的默认模型和默认强度。
    onChange({ agent, model: '', effort: '' })
    setQuery('')
  }

  const chooseModel = (model: ChatModel) => {
    const nextEffort = model.efforts.includes(value.effort) ? value.effort : ''
    if (model.id !== value.model || nextEffort !== value.effort) {
      onChange({ ...value, model: model.id, effort: nextEffort })
    }
    // 有推理强度的模型留在菜单里继续选强度；没有的选完即关闭。
    if (!model.efforts.length) setOpen(false)
  }

  const chooseEffort = (next: string) => {
    if (next !== effort) onChange({ ...value, effort: next })
  }

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    // 搜索框回车选择第一个可用的 Agent；方向键和 Tab 仍交给浏览器的原生焦点。
    const first = agentOptions.find((agent) => isAgentReady(byAgent.get(agent)))
    if (first) chooseAgent(first)
  }

  const shownModel = currentModel?.label ?? '默认模型'
  const spoken = `${ariaLabel}：${agentLabel} · ${shownModel}${effort ? ` · ${effortLabel(effort)}` : ''}`

  return (
    <span className="agent-picker-wrap" ref={wrap}>
      <button
        type="button"
        className="composer-chip agent-picker-trigger"
        aria-label={spoken}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={spoken}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <AgentMark agent={value.agent} size={13} />
        <span className="composer-chip-label">{agentLabel}</span>
        <span className="agent-picker-model">{shownModel}</span>
        {effort ? <span className="composer-chip-effort">· {effortLabel(effort)}</span> : null}
        <Icon name="chevron" size={10} />
      </button>
      {open ? (
        <div className="select-menu agent-picker-menu" role="dialog" aria-label={ariaLabel}>
          <div className="agent-picker-search-row">
            <Icon name="search" size={12} />
            <input
              ref={search}
              className="agent-picker-search"
              type="search"
              value={query}
              placeholder="搜索 Agent"
              aria-label="搜索 Agent"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onSearchKeyDown}
            />
          </div>

          {readiness.loading ? (
            <p className="agent-picker-note">正在检查 Agent 安装状态…</p>
          ) : null}
          {readiness.error ? (
            <p className="agent-picker-note" data-tone="warn">
              无法读取 Agent 状态：{readiness.error}
              <button type="button" className="agent-picker-retry" onClick={() => readiness.refresh()}>
                重试
              </button>
            </p>
          ) : null}
          {!readiness.loading && !readiness.error && readiness.statuses.length === 0 ? (
            <p className="agent-picker-note">尚未连接 core，无法读取 Agent 状态。</p>
          ) : null}
          {noneReady ? (
            <p className="agent-picker-note" data-tone="warn">
              没有可启动的 Agent，先安装并登录一个。
              {onSetup ? (
                <button
                  type="button"
                  className="agent-picker-retry"
                  onClick={() => {
                    setOpen(false)
                    onSetup()
                  }}
                >
                  打开设置
                </button>
              ) : null}
            </p>
          ) : readiness.statuses.length > 0 && !currentReady ? (
            <p className="agent-picker-note" data-tone="warn">
              当前 Agent 未就绪，无法启动。
              {onSetup ? (
                <button
                  type="button"
                  className="agent-picker-retry"
                  onClick={() => {
                    setOpen(false)
                    onSetup()
                  }}
                >
                  去设置
                </button>
              ) : null}
            </p>
          ) : null}

          <div className="agent-picker-section-label">Agent</div>
          <div role="listbox" aria-label="Agent">
            {agentOptions.map((agent) => {
              const status = byAgent.get(agent)
              const ready = isAgentReady(status)
              const current = agent === value.agent
              return (
                <button
                  key={agent}
                  type="button"
                  role="option"
                  aria-selected={current}
                  aria-disabled={!ready}
                  disabled={!ready}
                  className="select-menu-option agent-picker-option"
                  title={ready ? agentDescriptor(agent).label : agentStatusDetail(status, readiness.loading)}
                  onClick={() => chooseAgent(agent)}
                >
                  <AgentMark agent={agent} size={14} />
                  <span className="select-menu-option-main">
                    <span className="agent-picker-option-line">
                      <strong>{agentDescriptor(agent).label}</strong>
                      {agentDescriptor(agent).tier === 'basic' ? <span className="agent-picker-tier">基础</span> : null}
                      {current ? <span className="agent-picker-current">当前</span> : null}
                    </span>
                    <small>{agentStatusDetail(status, readiness.loading)}</small>
                  </span>
                  {current ? <Icon name="check" size={12} className="agent-picker-check" /> : null}
                </button>
              )
            })}
            {agentOptions.length === 0 ? (
              <p className="agent-picker-note">没有匹配的 Agent</p>
            ) : null}
          </div>

          <div className="agent-picker-section-label">模型</div>
          {catalog.loading ? (
            <p className="agent-picker-note">正在读取模型…</p>
          ) : catalog.error ? (
            <p className="agent-picker-note" data-tone="warn">
              无法读取模型：{catalog.error}
              <button type="button" className="agent-picker-retry" onClick={() => catalog.refresh()}>
                重试
              </button>
            </p>
          ) : catalog.models.length === 0 ? (
            <p className="agent-picker-note">
              该 Agent 没有提供模型列表，将使用它的默认模型。
            </p>
          ) : (
            <div role="listbox" aria-label="模型">
              {modelChoices(catalog.models).map((model) => (
                <button
                  key={model.id}
                  type="button"
                  role="option"
                  aria-selected={model.id === currentModel?.id}
                  className="select-menu-option agent-picker-option"
                  onClick={() => {
                    const found = catalog.models.find((each) => each.id === model.id)
                    if (found) chooseModel(found)
                  }}
                >
                  <Icon name="spark" size={12} />
                  <span className="select-menu-option-main">
                    <span className="agent-picker-option-line">
                      <strong>{model.label}</strong>
                      {model.meta ? <span className="agent-picker-meta">{model.meta}</span> : null}
                    </span>
                    {model.description ? <small>{model.description}</small> : null}
                  </span>
                  {model.id === currentModel?.id ? (
                    <Icon name="check" size={12} className="agent-picker-check" />
                  ) : null}
                </button>
              ))}
            </div>
          )}

          {currentModel && currentModel.efforts.length ? (
            <div className="select-menu-efforts">
              <div className="select-menu-efforts-label">推理强度</div>
              <div className="select-menu-efforts-chips" role="group" aria-label="推理强度">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={effort === ''}
                  className="select-menu-effort"
                  onClick={() => chooseEffort('')}
                >
                  默认
                </button>
                {currentModel.efforts.map((each) => (
                  <button
                    key={each}
                    type="button"
                    role="menuitemradio"
                    aria-checked={each === effort}
                    className="select-menu-effort"
                    onClick={() => chooseEffort(each)}
                  >
                    {effortLabel(each)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </span>
  )
}
