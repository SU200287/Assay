import {
  AGENT_KINDS,
  DEFAULT_ACCOUNT,
  accountsSupported,
  activeAccount,
  agentDescriptor,
  providerEndpoint,
  type AgentAccount,
  type AgentAccounts,
  type AgentKind,
  type ModelProvider
} from '@antumi/protocol'

/** 下拉项与 SelectChip 的选项形状一致；disabled 只用于“当前值已不可用”的占位项。 */
export type ComposerChoice = {
  value: string
  label: string
  description?: string
  disabled?: boolean
}

/** Provider 必须已有密钥，且其接口类型能服务这个 Agent；core 是列表的唯一来源。 */
export function servingProvidersOf(providers: readonly ModelProvider[], agent: string): ModelProvider[] {
  const kind = AGENT_KINDS.find((each) => each === agent)
  if (!kind) return []
  return providers.filter((provider) => provider.hasKey && providerEndpoint(provider, kind) !== null)
}

export type ProviderSelection = {
  /** 第一项永远是 Agent 自己的账号；当前值缺失时再补一个不可选的占位项。 */
  options: ComposerChoice[]
  /** 当前会话实际使用的 Provider 名称（无 Provider 时为“本机账号”）。 */
  label: string
  /** 当前 Provider 已从列表消失或没有密钥，会话仍保留它以便用户看见原因。 */
  missing: boolean
  /** 有当前 Provider，或至少有一个可切换的 Provider；否则不渲染空菜单。 */
  selectable: boolean
}

/**
 * 计算 Provider 下拉。只返回真正能服务的 Provider，避免展示选中后只会报错的条目；
 * 当前 Provider 不可用时保留在列表里并标记为不可选，用户才能理解为什么仍然运行在旧配置上。
 */
export function providerSelection(input: {
  providers: readonly ModelProvider[]
  agent: AgentKind
  providerId: string | null
  fallbackName?: string | null
}): ProviderSelection {
  const served = servingProvidersOf(input.providers, input.agent)
  const current = input.providerId
    ? input.providers.find((provider) => provider.id === input.providerId)
    : undefined
  const missing = Boolean(input.providerId && !served.some((provider) => provider.id === input.providerId))
  const label = input.providerId
    ? (current?.name ?? input.fallbackName?.trim() ?? input.providerId)
    : '本机账号'
  const options: ComposerChoice[] = [
    {
      value: '',
      label: '本机账号',
      description: `${agentDescriptor(input.agent).label} 自己的账号`
    },
    ...(missing && input.providerId
      ? [{ value: input.providerId, label, description: '当前不可用或没有密钥', disabled: true }]
      : []),
    ...served.map((provider) => ({
      value: provider.id,
      label: provider.name,
      description: `默认 ${provider.defaultModel}`
    }))
  ]
  return {
    options,
    label,
    missing,
    selectable: Boolean(input.providerId) || served.length > 0
  }
}

/** 账号在界面上的名字：用户命名的优先，其次登录邮箱，本机账号兜底。 */
export function accountName(account: AgentAccount): string {
  return account.label?.trim() || account.email?.trim() || (account.id === DEFAULT_ACCOUNT ? '本机账号' : account.id)
}

function accountDetail(account: AgentAccount): string | undefined {
  if (account.email) return account.email
  if (account.plan) return account.plan
  return account.signedIn ? undefined : '未登录'
}

export type AccountSelection = {
  options: ComposerChoice[]
  /** 选择一个具体账号时显示账号名；跟随 Agent 当前账号时显示“跟随当前账号”。 */
  label: string
  /** 会话实际生效的选择；null 表示跟随 Agent 当前账号。 */
  selected: string | null
  /** Agent 当前活动的账号，用来把“跟随当前账号”讲清楚。 */
  active: AgentAccount | null
  /** 至少有两个可用账号时才渲染；只有一个账号的菜单没有可选内容。 */
  selectable: boolean
}

/**
 * 计算会话账号下拉。空值是“跟随 Agent 当前账号”；会话记住的账号已被删除时自动回退到空值，
 * 与 core 的 keptAccount 行为一致，避免界面显示一个不会再被使用的账号。
 */
export function accountSelection(input: {
  accounts: AgentAccounts | null
  agent: AgentKind
  selected: string | null
}): AccountSelection {
  const empty: AccountSelection = {
    options: [],
    label: '跟随当前账号',
    selected: null,
    active: null,
    selectable: false
  }
  const state = input.accounts
  if (!state || !accountsSupported(input.agent)) return empty
  const own = state.accounts.filter((account) => account.agent === input.agent)
  const active = own.find((account) => account.id === activeAccount(state, input.agent)) ?? null
  // 本机账号始终可选；其他账号只在已登录时出现，已选中的账号即使掉线也保留，便于用户看见。
  const available = own.filter(
    (account) => account.id === DEFAULT_ACCOUNT || account.signedIn || account.id === input.selected
  )
  const selected =
    input.selected && available.some((account) => account.id === input.selected) ? input.selected : null
  const picked = selected ? available.find((account) => account.id === selected) : undefined
  return {
    options: [
      {
        value: '',
        label: '跟随当前账号',
        ...(active ? { description: `当前：${accountName(active)}` } : {})
      },
      ...available.map((account) => ({
        value: account.id,
        label: accountName(account),
        ...(accountDetail(account) ? { description: accountDetail(account) } : {})
      }))
    ],
    label: picked ? accountName(picked) : '跟随当前账号',
    selected,
    active,
    selectable: available.length >= 2
  }
}
