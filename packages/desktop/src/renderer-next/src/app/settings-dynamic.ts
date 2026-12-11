import { useEffect, useState } from 'react'
import type { AgentAccounts, McpServer, ModelProvider, RpcConnection } from '@antumi/protocol'
import type { SettingsDynamicSearchInput } from './settings-search'

// 设置搜索里的动态实例：Provider、MCP 服务器和 Agent 账号都由 core 拥有，页面只读取与订阅。
// 与设置卡片使用同一组 RPC / 事件，保证搜索结果与卡片内容始终一致。

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function hasFeature(rpc: RpcConnection, feature: string): boolean {
  return rpc.features.includes(feature)
}

function initialLists(rpc: RpcConnection): SettingsDynamicSearchInput {
  return {
    providers: hasFeature(rpc, 'model-providers') ? { status: 'loading' } : { status: 'unavailable' },
    mcpServers: hasFeature(rpc, 'mcp-servers') ? { status: 'loading' } : { status: 'unavailable' },
    accounts: hasFeature(rpc, 'agent-accounts') ? { status: 'loading' } : { status: 'unavailable' }
  }
}

// 三份列表并行读取，任一份失败只影响自己的动态结果；订阅 core 推送后，
// 设置卡片里的增删改会立即反映到下一次搜索。
export function useSettingsDynamicLists(rpc: RpcConnection): SettingsDynamicSearchInput {
  const [lists, setLists] = useState<SettingsDynamicSearchInput>(() => initialLists(rpc))

  useEffect(() => {
    let cancelled = false
    setLists(initialLists(rpc))
    const unsubscribes: Array<() => void> = []

    const setProviders = (next: SettingsDynamicSearchInput['providers']) => {
      if (!cancelled) setLists((current) => ({ ...current, providers: next }))
    }
    const setMcpServers = (next: SettingsDynamicSearchInput['mcpServers']) => {
      if (!cancelled) setLists((current) => ({ ...current, mcpServers: next }))
    }
    const setAccounts = (next: SettingsDynamicSearchInput['accounts']) => {
      if (!cancelled) setLists((current) => ({ ...current, accounts: next }))
    }

    if (hasFeature(rpc, 'model-providers')) {
      void rpc.call('modelProviders.list', {}).then(
        (items: ModelProvider[]) => setProviders({ status: 'ready', items }),
        (reason: unknown) => setProviders({ status: 'error', message: errorText(reason) })
      )
      unsubscribes.push(
        rpc.on('modelProviders.changed', ({ providers }) => setProviders({ status: 'ready', items: providers }))
      )
    }

    if (hasFeature(rpc, 'mcp-servers')) {
      void rpc.call('mcpServers.list', {}).then(
        (items: McpServer[]) => setMcpServers({ status: 'ready', items }),
        (reason: unknown) => setMcpServers({ status: 'error', message: errorText(reason) })
      )
      unsubscribes.push(
        rpc.on('mcpServers.changed', ({ servers }) => setMcpServers({ status: 'ready', items: servers }))
      )
    }

    if (hasFeature(rpc, 'agent-accounts')) {
      void rpc.call('accounts.list', {}).then(
        (items: AgentAccounts) =>
          setAccounts({ status: 'ready', accounts: items.accounts, active: items.active }),
        (reason: unknown) => setAccounts({ status: 'error', message: errorText(reason) })
      )
      unsubscribes.push(
        rpc.on('accounts.changed', ({ accounts }) =>
          setAccounts({ status: 'ready', accounts: accounts.accounts, active: accounts.active })
        )
      )
    }

    return () => {
      cancelled = true
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  }, [rpc])

  return lists
}
