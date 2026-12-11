import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentCliStatus, AgentKind, ChatModel, RpcConnection } from '@antumi/protocol'
import { useCore } from '../core/core'
import { agentPickerErrorText } from './agent-picker'

export type AgentCliStatusState = {
  /** Every agent core reported, including the ones that cannot run. */
  statuses: AgentCliStatus[]
  loading: boolean
  error: string | null
  /** Ask core again; the next read reuses core's cached check unless a menu needs a fresh one. */
  refresh: () => void
}

/** Replace one agent's row in place, keeping the rest of core's last answer. */
function mergeStatus(
  statuses: readonly AgentCliStatus[],
  next: AgentCliStatus
): AgentCliStatus[] {
  const found = statuses.some((status) => status.agent === next.agent)
  return found
    ? statuses.map((status) => (status.agent === next.agent ? next : status))
    : [...statuses, next]
}

// The last readiness answer this window saw. Opening a new chat reads it at once: asking core
// again can probe every agent CLI when the cached check expired, which made New chat wait seconds.
let latest: { rpc: RpcConnection; statuses: AgentCliStatus[]; error: string | null } | null = null

/** The readiness already on screen for this connection, or null before the first answer. */
export function readAgentCliSnapshot(rpc: RpcConnection | null): AgentCliStatusState | null {
  if (!rpc || !latest || latest.rpc !== rpc || latest.statuses.length === 0) return null
  return { statuses: latest.statuses, loading: false, error: latest.error, refresh: () => {} }
}

/**
 * Core's agent CLI readiness, kept current by `system.agentCliChanged`.
 *
 * `rpc` may be passed in so a picker rendered before/away from the shared store can still read
 * status; omitted, it follows the store like every other renderer component. A caller that already
 * holds the state (the new-chat page) passes `supplied` so one surface asks core once.
 */
export function useAgentCliStatus(
  rpcOverride?: RpcConnection | null,
  supplied?: AgentCliStatusState
): AgentCliStatusState {
  const storeRpc = useCore((state) => state.rpc)
  const rpc = rpcOverride === undefined ? storeRpc : rpcOverride
  const [statuses, setStatuses] = useState<AgentCliStatus[]>([])
  const [loading, setLoading] = useState(rpc !== null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((current) => current + 1), [])

  useEffect(() => {
    if (supplied) return
    if (!rpc) {
      setStatuses([])
      setLoading(false)
      setError(null)
      return
    }
    let disposed = false
    setLoading(true)
    setError(null)
    void rpc.call('system.agentCliStatus', {}).then(
      (list) => {
        if (disposed) return
        latest = { rpc, statuses: list, error: null }
        setStatuses(list)
        setLoading(false)
      },
      (reason: unknown) => {
        if (disposed) return
        // 读取失败时不保留旧状态：菜单宁可全部禁用，也不能把没验证过的 CLI 当成可用。
        latest = { rpc, statuses: [], error: agentPickerErrorText(reason) }
        setStatuses([])
        setError(agentPickerErrorText(reason))
        setLoading(false)
      }
    )
    const stop = rpc.on('system.agentCliChanged', ({ status }) => {
      if (!disposed) setStatuses((current) => mergeStatus(current, status))
    })
    return () => {
      disposed = true
      stop()
    }
  }, [rpc, revision, supplied])

  useEffect(() => {
    if (!supplied && rpc && statuses.length > 0) latest = { rpc, statuses, error }
  }, [supplied, rpc, statuses, error])

  return useMemo(
    () => supplied ?? { statuses, loading, error, refresh },
    [supplied, statuses, loading, error, refresh]
  )
}

export type AgentModelsState = {
  models: ChatModel[]
  loading: boolean
  error: string | null
  refresh: () => void
}

/**
 * The models an agent offers, optionally through a model provider.
 *
 * A caller that already holds a catalog (the draft page) passes it as `state`, and this hook reads
 * it directly instead of asking core a second time. That state's `error` is shown like a fetched
 * one, so a failed provider/catalog read never looks like an agent with no models.
 */
export function useAgentModels(
  agent: AgentKind,
  options: {
    rpc?: RpcConnection | null
    modelProvider?: string | null
    state?: AgentModelsState
  } = {}
): AgentModelsState {
  const storeRpc = useCore((state) => state.rpc)
  const rpc = options.rpc === undefined ? storeRpc : options.rpc
  const supplied = options.state
  const modelProvider = options.modelProvider ?? null
  const [fetched, setFetched] = useState<ChatModel[]>([])
  const [loading, setLoading] = useState(!supplied && rpc !== null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((current) => current + 1), [])

  useEffect(() => {
    if (supplied) return
    if (!rpc) {
      setFetched([])
      setLoading(false)
      setError(null)
      return
    }
    let disposed = false
    // 换 Agent 时先清空列表，避免在新目录返回前把上个 Agent 的模型显示出来。
    setFetched([])
    setLoading(true)
    setError(null)
    void rpc
      .call('conversations.chatCatalog', {
        agent,
        ...(modelProvider ? { modelProvider } : {})
      })
      .then(
        (catalog) => {
          if (disposed) return
          setFetched(catalog?.models ?? [])
          setLoading(false)
        },
        (reason: unknown) => {
          if (disposed) return
          setFetched([])
          setError(agentPickerErrorText(reason))
          setLoading(false)
        }
      )
    return () => {
      disposed = true
    }
  }, [rpc, agent, modelProvider, supplied, revision])

  return useMemo(
    () => supplied ?? { models: fetched, loading, error, refresh },
    [supplied, fetched, loading, error, refresh]
  )
}
