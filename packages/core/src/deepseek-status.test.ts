import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchDeepSeekBalance, parseDeepSeekBalance, resolveDeepSeekKey } from './deepseek-status'

describe('DeepSeek status', () => {
  let home: string | null = null

  afterEach(async () => {
    vi.unstubAllGlobals()
    if (home) await rm(home, { recursive: true, force: true })
    home = null
  })

  it('parses CNY and USD balance rows', () => {
    expect(parseDeepSeekBalance({ is_available: true, balance_infos: [{ currency: 'cny', total_balance: '12.50', granted_balance: '2.50', topped_up_balance: '10.00' }] })).toEqual({
      available: true,
      entries: [{ currency: 'CNY', total: 12.5, granted: 2.5, toppedUp: 10 }]
    })
    expect(parseDeepSeekBalance({ is_available: true, balance_infos: [] })).toEqual({ available: true, entries: [] })
    expect(parseDeepSeekBalance({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: 'x', granted_balance: '0', topped_up_balance: '0' }] })).toBeNull()
  })

  it('reads the balance with the bearer key and reports failures', async () => {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '5226.45', granted_balance: '0', topped_up_balance: '5226.45' }] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchDeepSeekBalance('sk-test')).resolves.toEqual({ status: 'ok', available: true, entries: [{ currency: 'CNY', total: 5226.45, granted: 0, toppedUp: 5226.45 }] })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.deepseek.com/user/balance')
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: 'Bearer sk-test' } })

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })))
    await expect(fetchDeepSeekBalance('sk-bad')).resolves.toEqual({ status: 'failed', message: 'API Key 被拒绝' })
  })

  it('reads the DeepSeek key from Claude settings only when its endpoint is DeepSeek', async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'deepseek-status-'))
    await writeFile(path.join(home, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: 'sk-test' } }))
    await expect(resolveDeepSeekKey({ agent: 'claude' }, { claudeHome: () => home! })).resolves.toBe('sk-test')
    await expect(resolveDeepSeekKey({ agent: 'codex' }, { claudeHome: () => home! })).resolves.toBeNull()

    await writeFile(path.join(home, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com', ANTHROPIC_AUTH_TOKEN: 'sk-test' } }))
    await expect(resolveDeepSeekKey({ agent: 'claude' }, { claudeHome: () => home! })).resolves.toBeNull()
  })

  it('uses a saved DeepSeek provider key and leaves other providers alone', async () => {
    const deepseek = {
      preset: 'deepseek',
      anthropic: { baseUrl: 'https://api.deepseek.com/anthropic' },
      openai: { chatUrl: 'https://api.deepseek.com', responsesUrl: 'https://api.deepseek.com' }
    }
    const other = { preset: 'custom', anthropic: { baseUrl: 'https://example.com' }, openai: null }
    const modelProviders = {
      resolve: (id: string) => (id === 'ds' ? { provider: deepseek, apiKey: 'sk-ds' } : id === 'other' ? { provider: other, apiKey: 'sk-other' } : null)
    } as never
    await expect(resolveDeepSeekKey({ agent: 'claude', providerId: 'ds' }, { modelProviders })).resolves.toBe('sk-ds')
    await expect(resolveDeepSeekKey({ agent: 'claude', providerId: 'other' }, { modelProviders })).resolves.toBeNull()
  })
})
