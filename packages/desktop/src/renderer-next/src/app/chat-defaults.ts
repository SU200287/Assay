import type { AgentKind, ChatModel } from '@antumi/protocol'

// The model and reasoning strength last used for an agent on a given provider. A new conversation
// starts from these, so a user who chose "deepseek-flash · 高" does not silently fall back to a
// default when the provider changes. Provider routes are kept apart: a provider's model names are
// meaningless to another provider or to the agent's own account.
const KEY = 'assay.chatDefaults'

export type ChatDefaults = {
  model: string
  effort: string
}

/**
 * The storage key a choice belongs to. Provider routes use `agent|providerId`; the agent's own
 * account keeps the historical agent-only key so preferences written by older builds still read.
 */
export function chatDefaultsKey(agent: AgentKind, providerId: string | null = null): string {
  return providerId ? `${agent}|${providerId}` : agent
}

function readAll(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function entryOf(value: unknown): Partial<ChatDefaults> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const model = Reflect.get(value, 'model')
  const effort = Reflect.get(value, 'effort')
  return {
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof effort === 'string' ? { effort } : {})
  }
}

/**
 * What was last picked for this agent and provider. A provider route falls back to the agent's own
 * entry, so a choice made before providers were kept apart still seeds the next start.
 */
export function readChatDefaults(agent: AgentKind, providerId: string | null = null): Partial<ChatDefaults> {
  const all = readAll()
  const route = providerId ? entryOf(all[chatDefaultsKey(agent, providerId)]) : {}
  if (Object.keys(route).length > 0) return route
  return entryOf(all[agent])
}

export function rememberChatDefaults(
  agent: AgentKind,
  defaults: ChatDefaults,
  providerId: string | null = null
): void {
  if (!defaults.model && !defaults.effort) return
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({ ...readAll(), [chatDefaultsKey(agent, providerId)]: defaults })
    )
  } catch {
    // A full or read-only store only costs the next chat's default.
  }
}

/**
 * 新会话从哪组模型/强度开始：优先沿用上一次会话留下的选择，草稿页保存的值只作兜底。
 * 草稿页可能很久没有打开，它的空强度表示“没选过”；用 ?? 会让它把刚记住的强度清掉。
 * 草稿属于另一个 Agent 时，里面的模型和强度对这次启动没有意义。
 */
export function mergeStartDefaults(
  route: Partial<ChatDefaults>,
  draft: Partial<ChatDefaults>,
  sameAgent: boolean
): Partial<ChatDefaults> {
  if (!sameAgent) return route
  return {
    model: route.model || draft.model || '',
    effort: route.effort || draft.effort || ''
  }
}

/**
 * Revalidate a remembered choice against the catalog it will actually run with.
 *
 * A model the catalog no longer lists falls back to the catalog default (not to nothing: an empty
 * model lets the CLI read a local config that may name a dead model); an effort the chosen model no
 * longer takes is dropped. No catalog means no model is sent and core uses the agent's own default.
 */
export function resolveCatalogDefaults(
  wanted: Partial<ChatDefaults>,
  models: readonly Pick<ChatModel, 'id' | 'efforts' | 'isDefault'>[]
): ChatDefaults {
  if (!models.length) return { model: '', effort: '' }
  const remembered = wanted.model ? models.find((model) => model.id === wanted.model) : undefined
  const model =
    remembered ??
    models.find((each) => each.isDefault) ??
    models.find((each) => each.id === 'sonnet') ??
    models[0]
  const effort = model && wanted.effort && model.efforts.includes(wanted.effort) ? wanted.effort : ''
  return { model: model?.id ?? '', effort }
}
