import {
  AGENT_KINDS,
  needsCatalogForMode,
  resolveDefaultPermissionMode,
  startModes,
  type AgentKind,
  type AgentCliStatus,
  type ChatModel,
  type ChatPermissionMode
} from '@antumi/protocol'
import { isAgentReady, statusByAgent } from '../ui/agent-picker'

/**
 * The agents core found installed, in the protocol's order. An undefined or missing status is left
 * out: readiness filtering never guesses that a CLI exists.
 */
export function readyAgentKinds(statuses: readonly AgentCliStatus[]): AgentKind[] {
  const byAgent = statusByAgent(statuses)
  return AGENT_KINDS.filter((agent) => isAgentReady(byAgent.get(agent)))
}

/**
 * The agent a new launch may use: the wanted one when it can run here, else the only agent that
 * can. null leaves the choice open instead of starting a conversation its agent cannot run.
 *
 * readiness must come from core (system.agentCliStatus); an undefined status is not ready.
 */
export function chooseLaunchAgent(
  statuses: readonly AgentCliStatus[],
  wanted: AgentKind | null
): AgentKind | null {
  const ready = readyAgentKinds(statuses)
  if (wanted && ready.includes(wanted)) return wanted
  return ready.length === 1 ? (ready[0] ?? null) : null
}

export type LaunchPermission = {
  /** Every mode the agent offers for this model and route, in the order a running chat lists them. */
  offered: readonly ChatPermissionMode[]
  /** The mode a start carries; always one of `offered`. */
  mode: ChatPermissionMode
  /** The core default that could not be offered, so the caller can say what was used instead. */
  fallbackFrom: ChatPermissionMode | null
}

/**
 * Resolve the core default permission mode through the agent's offered modes.
 *
 * auto is offered only where the chosen model's catalog says it takes it, so callers must pass the
 * model that will actually run. While that catalog is still loading, a core default of auto is not
 * reported as a fallback: the mode will become available as soon as the catalog arrives.
 */
export function resolveLaunchPermission(input: {
  agent: AgentKind
  globalDefault: ChatPermissionMode | null | undefined
  model: ChatModel | undefined
  backend: string | null
  onProvider: boolean
  catalogLoading?: boolean
}): LaunchPermission {
  const offered = startModes(input.agent, input.model, input.backend, input.onProvider)
  const resolved = resolveDefaultPermissionMode(input.agent, input.globalDefault, offered)
  const waitingForCatalog =
    Boolean(input.catalogLoading) &&
    needsCatalogForMode(input.agent, input.globalDefault, input.backend, input.onProvider)
  return {
    offered,
    mode: resolved.mode,
    fallbackFrom: resolved.fallback && !waitingForCatalog ? (input.globalDefault ?? null) : null
  }
}
