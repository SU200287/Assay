import { useEffect, useState } from 'react'
import type { ChatCommand, RpcConnection, RpcParams } from '@antumi/protocol'
import { useCore } from './core-store'

type CommandQuery = RpcParams<'conversations.chatCommands'>
const pending = new WeakMap<RpcConnection, Map<string, Promise<ChatCommand[] | null>>>()
// What each agent last announced for a folder and account. A new chat in the same place opens
// with the list at once while the read that keeps it current runs, as Orca keeps its at-rest
// commands. Bounded because a long session visits many folders.
const remembered = new WeakMap<RpcConnection, Map<string, ChatCommand[]>>()
const MAX_REMEMBERED_READS = 50

function requestKey(params: CommandQuery, environment: string): string {
  return JSON.stringify([params, environment])
}

// A conversation's read depends on its agent, projects and choices, not on which chat asked, so
// chats under the same choices share what was read. Without an environment the request itself
// tells them apart.
function commandKey(params: CommandQuery, environment: string): string {
  return 'id' in params && environment ? environment : requestKey(params, environment)
}

// The last non-empty list read for these choices, while a fresh read is on its way.
export function cachedAgentCommands(rpc: RpcConnection | null | undefined, params: CommandQuery | null, environment = ''): ChatCommand[] | undefined {
  return rpc && params ? remembered.get(rpc)?.get(commandKey(params, environment)) : undefined
}

// Share only in-flight reads: reopening / can discover skills installed since the last read.
export function loadAgentCommands(rpc: RpcConnection, params: CommandQuery, environment = ''): Promise<ChatCommand[] | null> {
  let reads = pending.get(rpc)
  if (!reads) { reads = new Map(); pending.set(rpc, reads) }
  const key = requestKey(params, environment)
  const known = reads.get(key)
  if (known) return known
  const request = rpc.call('conversations.chatCommands', params).then((commands) => {
    // An empty or failed read is not remembered, so the next menu open tries again.
    if (!commands?.length) return commands
    let byChoices = remembered.get(rpc)
    if (!byChoices) { byChoices = new Map(); remembered.set(rpc, byChoices) }
    const cacheKey = commandKey(params, environment)
    // Re-inserting keeps the entry newest, so the cap drops a folder that has been away longest.
    byChoices.delete(cacheKey)
    byChoices.set(cacheKey, commands)
    const oldest = byChoices.keys().next().value
    if (oldest !== undefined && byChoices.size > MAX_REMEMBERED_READS) byChoices.delete(oldest)
    return commands
  }).finally(() => reads.delete(key))
  reads.set(key, request)
  return request
}

// commands: null until a read comes back, or when core reads none for this agent.
export function useAgentCommands(params: CommandQuery | null, enabled: boolean, environment = ''): { commands: readonly ChatCommand[] | null; loading: boolean } {
  const rpc = useCore((state) => state.rpc)
  const key = JSON.stringify([params, environment])
  const [offered, setOffered] = useState<{ key: string; commands: ChatCommand[] | null } | null>(null)
  useEffect(() => {
    if (!enabled || !params || !rpc?.features.includes('chat-command-discovery')) return
    let current = true
    void loadAgentCommands(rpc, params, environment).then(
      (commands) => { if (current) setOffered({ key, commands }) },
      () => { if (current) setOffered({ key, commands: null }) }
    )
    return () => { current = false }
    // The serialized query includes every choice; edits to the slash query do not restart a read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, key, enabled])
  const settled = offered?.key === key
  // A remembered list shows without waiting; the read this effect starts replaces it when it answers.
  const kept = settled ? undefined : cachedAgentCommands(rpc, params, environment)
  return {
    commands: settled ? offered.commands : kept ?? null,
    loading: Boolean(enabled && params && rpc?.features.includes('chat-command-discovery') && !settled && kept === undefined)
  }
}
