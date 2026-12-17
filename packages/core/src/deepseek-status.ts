import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { AgentKind, DeepSeekBalanceEntry, DeepSeekStatus } from '@antumi/protocol'
import { parseJson } from './usage-source'
import { claudeDefaultHome } from './agents/claude/claude-account'
import type { ModelProviderStore } from './model-providers'

const BALANCE_URL = 'https://api.deepseek.com/user/balance'
const TIMEOUT_MS = 10_000

const NumericText = z.string().max(64).regex(/^-?\d+(?:\.\d+)?$/)
const BalanceRow = z.object({
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/),
  total_balance: NumericText,
  granted_balance: NumericText,
  topped_up_balance: NumericText
})
const BalanceResponse = z.object({
  is_available: z.boolean(),
  balance_infos: z.array(BalanceRow).max(8)
})

// Parses DeepSeek's /user/balance payload; null when the body is not one we can trust.
export function parseDeepSeekBalance(payload: unknown): { available: boolean; entries: DeepSeekBalanceEntry[] } | null {
  const parsed = BalanceResponse.safeParse(payload)
  if (!parsed.success) return null
  const entries: DeepSeekBalanceEntry[] = []
  for (const row of parsed.data.balance_infos) {
    const total = Number(row.total_balance)
    const granted = Number(row.granted_balance)
    const toppedUp = Number(row.topped_up_balance)
    if (![total, granted, toppedUp].every(Number.isFinite)) return null
    entries.push({ currency: row.currency.toUpperCase(), total, granted, toppedUp })
  }
  return { available: parsed.data.is_available, entries }
}

export async function fetchDeepSeekBalance(apiKey: string): Promise<DeepSeekStatus> {
  let response: Response
  try {
    response = await fetch(BALANCE_URL, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch (error) {
    return { status: 'failed', message: error instanceof Error ? error.message : 'request failed' }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return { status: 'failed', message: response.status === 401 || response.status === 403 ? 'API Key 被拒绝' : `HTTP ${response.status}` }
  }
  const payload = parseJson(await response.text().catch(() => null))
  const balance = parseDeepSeekBalance(payload)
  if (!balance) return { status: 'failed', message: '余额返回格式无法识别' }
  return { status: 'ok', available: balance.available, entries: balance.entries }
}

function isDeepSeekUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'deepseek.com' || host.endsWith('.deepseek.com')
  } catch {
    return false
  }
}

function providerIsDeepSeek(provider: { preset: string; anthropic?: { baseUrl: string } | null; openai?: { chatUrl: string | null; responsesUrl: string | null } | null }): boolean {
  if (provider.preset === 'deepseek') return true
  return [provider.anthropic?.baseUrl, provider.openai?.chatUrl, provider.openai?.responsesUrl].some((url) => isDeepSeekUrl(url ?? undefined))
}

const SettingsFile = z.looseObject({ env: z.record(z.string(), z.unknown()).optional() })

// Claude Code reads env from settings.json and settings.local.json; local wins over global.
async function claudeSettingsEnv(home: string): Promise<Record<string, string>> {
  const env: Record<string, string> = {}
  for (const name of ['settings.json', 'settings.local.json']) {
    const parsed = SettingsFile.safeParse(parseJson(await readFile(path.join(home, name), 'utf8').catch(() => null)))
    if (!parsed.success) continue
    for (const [key, value] of Object.entries(parsed.data.env ?? {})) {
      if (typeof value === 'string') env[key] = value
    }
  }
  return env
}

// The key the active agent runs on, when it points at DeepSeek. A conversation pinned to a saved
// provider uses that provider's key; otherwise Claude Code's own settings/environment are read.
export async function resolveDeepSeekKey(
  input: { agent?: AgentKind | null; providerId?: string | null },
  deps: { modelProviders?: Pick<ModelProviderStore, 'resolve'>; claudeHome?: () => string } = {}
): Promise<string | null> {
  if (input.providerId) {
    const resolved = deps.modelProviders?.resolve(input.providerId)
    if (!resolved || !providerIsDeepSeek(resolved.provider)) return null
    return resolved.apiKey
  }
  if (input.agent && input.agent !== 'claude') return null
  const settings = await claudeSettingsEnv((deps.claudeHome ?? claudeDefaultHome)())
  const base = settings.ANTHROPIC_BASE_URL ?? process.env.ANTHROPIC_BASE_URL
  const key = settings.ANTHROPIC_AUTH_TOKEN || settings.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY
  return isDeepSeekUrl(base) && key ? key : null
}

export async function deepSeekStatus(
  input: { agent?: AgentKind | null; providerId?: string | null },
  deps: { modelProviders?: Pick<ModelProviderStore, 'resolve'>; claudeHome?: () => string } = {}
): Promise<DeepSeekStatus> {
  const key = await resolveDeepSeekKey(input, deps)
  if (!key) return { status: 'not-configured' }
  return fetchDeepSeekBalance(key)
}
