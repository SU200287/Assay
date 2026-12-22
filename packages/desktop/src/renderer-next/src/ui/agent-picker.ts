import {
  agentDescriptor,
  type AgentCliStatus,
  type AgentKind,
  type ChatModel
} from '@antumi/protocol'

/**
 * An agent is launchable once core found its CLI. `available` only means a newer release exists,
 * and `unknown` means core found the binary but could not compare its version, so both still run.
 * No status at all means core has not said yet, and must not be offered as a choice.
 */
export function isAgentReady(status: AgentCliStatus | undefined): boolean {
  if (status === undefined || status.availability === 'missing') return false
  // A check that failed before finding a path says nothing about an installed CLI, so it is not
  // offered; one that failed after finding the binary still is, as an update check may be offline.
  return status.phase !== 'error' || status.path !== null || status.currentVersion !== null
}

/**
 * Agents the in-chat switcher offers: ready ones, plus the conversation's own agent so its
 * current choice never disappears. Readiness stays in `isAgentReady` so both pickers agree.
 */
export function switchableAgentKinds(
  kinds: readonly AgentKind[],
  statuses: readonly AgentCliStatus[],
  current: AgentKind | undefined
): AgentKind[] {
  const byAgent = statusByAgent(statuses)
  return kinds.filter((kind) => kind === current || isAgentReady(byAgent.get(kind)))
}

/** Why an agent cannot be picked, or null when it can. */
export function agentUnavailableReason(
  status: AgentCliStatus | undefined,
  loading: boolean
): string | null {
  if (isAgentReady(status)) return null
  if (loading) return '正在检查安装状态'
  if (!status) return '未检测到 Agent CLI'
  if (status.availability === 'missing') return '未安装 · 在设置 → Agent CLI 安装'
  return '检查失败 · 稍后重试'
}

/** The second line under an agent in the picker: its version, or why it cannot run. */
export function agentStatusDetail(
  status: AgentCliStatus | undefined,
  loading: boolean
): string {
  const reason = agentUnavailableReason(status, loading)
  if (reason) return reason
  if (!status) return '已安装'
  if (status.availability === 'managed') return '由工作台管理'
  return status.currentVersion ? `v${status.currentVersion}` : '已安装'
}

/** Search matches the display name or the kind, so both “Claude” and “claude” find it. */
export function agentMatches(query: string, agent: AgentKind): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return (
    agentDescriptor(agent).label.toLowerCase().includes(needle) ||
    agent.toLowerCase().includes(needle)
  )
}

/** Index the statuses core returned so a menu row can ask about its agent directly. */
export function statusByAgent(
  statuses: readonly AgentCliStatus[]
): Map<AgentKind, AgentCliStatus> {
  return new Map(statuses.map((status) => [status.agent, status]))
}

/**
 * Ready agents first, each group keeping the protocol's order. Sorting is stable, so a user who
 * scans the list sees installed choices before the CLIs they still have to install.
 */
export function sortAgentKinds(
  kinds: readonly AgentKind[],
  statuses: readonly AgentCliStatus[]
): AgentKind[] {
  const byAgent = statusByAgent(statuses)
  const rank = (kind: AgentKind): number => (isAgentReady(byAgent.get(kind)) ? 0 : 1)
  return [...kinds].sort((left, right) => rank(left) - rank(right))
}

/** What a model takes and costs, where its agent tells: “200K · 0.12x”. */
export function modelMeta(
  model: Pick<ChatModel, 'contextWindow' | 'costRate'>
): string | undefined {
  const context = model.contextWindow
    ? model.contextWindow >= 1_000_000
      ? `${Math.round(model.contextWindow / 1_000_000)}M`
      : `${Math.round(model.contextWindow / 1000)}K`
    : null
  const parts = [context, model.costRate].filter((part) => part !== null && part !== undefined)
  return parts.length ? parts.join(' · ') : undefined
}

export type AgentPickerModelChoice = {
  id: string
  /** The agent's own label, kept verbatim so a custom model never reads as an alias. */
  label: string
  description: string | null
  efforts: readonly string[]
  meta?: string
}

/** Models as the menu shows them, without rewriting labels or descriptions into short aliases. */
export function modelChoices(models: readonly ChatModel[]): AgentPickerModelChoice[] {
  return models.map((model) => ({
    id: model.id,
    label: model.label,
    description: model.description,
    efforts: model.efforts,
    ...(modelMeta(model) ? { meta: modelMeta(model) } : {})
  }))
}

/** The model an empty choice runs: the catalog's default, else the first it lists. */
export function resolveChatModel(
  models: readonly ChatModel[],
  id: string
): ChatModel | undefined {
  return models.find((model) => model.id === id) ?? models.find((model) => model.isDefault) ?? models[0]
}

/** An effort the chosen model still accepts; a stale one falls back to the agent's default. */
export function effectiveEffort(model: ChatModel | undefined, effort: string): string {
  return model?.efforts.includes(effort) ? effort : ''
}

/** Error text safe to show: RPC rejections are Errors, but a bridge may pass anything. */
export function agentPickerErrorText(reason: unknown): string {
  if (reason instanceof Error) return reason.message
  if (typeof reason === 'string' && reason.trim()) return reason
  return '未知错误'
}
