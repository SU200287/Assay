import {
  AGENT_KINDS,
  providerEndpoint,
  type AgentKind,
  type ModelProvider
} from '@antumi/protocol'

const ANTUMI_PREFERENCES_KEY = 'antumi.preferences'

/**
 * 旧壳把每个 Agent 的默认 Provider 放在 `antumi.preferences.defaultProviders`。
 * 这里只读这份偏好；会话自身的 Provider 始终以 core 的 Conversation 为准。
 *
 * 返回 null 表示用户显式选择“本机账号”，字段缺失表示还没选过。
 */
export function readDefaultProviders(): Partial<Record<AgentKind, string | null>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ANTUMI_PREFERENCES_KEY) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const stored = Reflect.get(parsed, 'defaultProviders')
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {}
    const result: Partial<Record<AgentKind, string | null>> = {}
    for (const agent of AGENT_KINDS) {
      const value = Reflect.get(stored, agent)
      if (typeof value === 'string' || value === null) result[agent] = value
    }
    return result
  } catch {
    return {}
  }
}

/**
 * Provider 要能被这个 Agent 启动，必须已有密钥，且其接口类型能服务该 Agent。
 * 新建会话和草稿页共用这一条规则，避免把失效的默认值交给 core。
 */
export function servingProvidersOf(
  providers: readonly ModelProvider[],
  agent: AgentKind
): ModelProvider[] {
  return providers.filter((provider) => provider.hasKey && providerEndpoint(provider, agent) !== null)
}
