import { describe, expect, it } from 'vitest'
import {
  initialAgentCliStatus,
  type AgentCliStatus,
  type AgentKind,
  type ChatModel
} from '@antumi/protocol'
import { chooseLaunchAgent, readyAgentKinds, resolveLaunchPermission } from './launch-defaults'

function status(agent: AgentKind, overrides: Partial<AgentCliStatus> = {}): AgentCliStatus {
  return { ...initialAgentCliStatus(agent), ...overrides }
}

function model(overrides: Partial<ChatModel> = {}): ChatModel {
  return {
    id: 'sonnet',
    label: 'Sonnet',
    description: null,
    efforts: ['high'],
    isDefault: true,
    ...overrides
  }
}

describe('readiness filtering', () => {
  const statuses = [
    status('claude', { availability: 'current', currentVersion: '2.1.0' }),
    status('codex', { availability: 'missing' }),
    status('cursor', { availability: 'managed' })
  ]

  it('keeps only the agents core found installed, in protocol order', () => {
    expect(readyAgentKinds(statuses)).toEqual(['claude', 'cursor'])
  })

  it('keeps a CLI it saw but could not compare, and drops a failed check with no path', () => {
    expect(
      readyAgentKinds([
        status('claude', { availability: 'unknown', phase: 'idle', path: null }),
        status('codex', { availability: 'unknown', phase: 'error', path: null })
      ])
    ).toEqual(['claude'])
  })

  it('takes the wanted agent when it is installed', () => {
    expect(chooseLaunchAgent(statuses, 'cursor')).toBe('cursor')
  })

  it('falls to the only installed agent when the remembered one is missing', () => {
    const onlyClaude = [
      status('claude', { availability: 'current' }),
      status('codex', { availability: 'missing' })
    ]
    expect(chooseLaunchAgent(onlyClaude, 'codex')).toBe('claude')
  })

  it('leaves the choice open when several installed agents remain and none was wanted', () => {
    expect(chooseLaunchAgent(statuses, 'codex')).toBeNull()
    expect(chooseLaunchAgent([], null)).toBeNull()
  })
})

describe('launch permission resolution', () => {
  it('offers auto only when the chosen model says it takes it', () => {
    const withAuto = resolveLaunchPermission({
      agent: 'claude',
      globalDefault: 'auto',
      model: model({ autoMode: true }),
      backend: null,
      onProvider: false
    })
    expect(withAuto.offered).toContain('auto')
    expect(withAuto.mode).toBe('auto')
    expect(withAuto.fallbackFrom).toBeNull()

    const withoutAuto = resolveLaunchPermission({
      agent: 'claude',
      globalDefault: 'auto',
      model: model({ autoMode: false }),
      backend: null,
      onProvider: false
    })
    expect(withoutAuto.offered).not.toContain('auto')
    expect(withoutAuto.mode).toBe('ask')
    expect(withoutAuto.fallbackFrom).toBe('auto')
  })

  it('waits for the catalog before reporting auto as a fallback', () => {
    const loading = resolveLaunchPermission({
      agent: 'claude',
      globalDefault: 'auto',
      model: undefined,
      backend: null,
      onProvider: false,
      catalogLoading: true
    })
    expect(loading.mode).toBe('ask')
    expect(loading.fallbackFrom).toBeNull()
  })

  it('falls back to the agent default for a mode it does not offer', () => {
    const resolved = resolveLaunchPermission({
      agent: 'codex',
      globalDefault: 'auto',
      model: model(),
      backend: null,
      onProvider: false
    })
    expect(resolved.mode).toBe('acceptEdits')
    expect(resolved.fallbackFrom).toBe('auto')
    expect(resolved.offered).toContain('acceptEdits')
  })

  it('always returns a mode the agent actually offers', () => {
    const combos: Array<Parameters<typeof resolveLaunchPermission>[0]> = [
      { agent: 'claude', globalDefault: 'bypass', model: model(), backend: null, onProvider: false },
      { agent: 'cursor', globalDefault: 'bypass', model: model(), backend: null, onProvider: false },
      { agent: 'antigravity', globalDefault: 'auto', model: model({ autoMode: true }), backend: 'agy-cli', onProvider: false },
      { agent: 'antigravity', globalDefault: 'auto', model: model({ autoMode: true }), backend: 'agy-cli', onProvider: true }
    ]
    for (const combo of combos) {
      const resolved = resolveLaunchPermission(combo)
      expect(resolved.offered).toContain(resolved.mode)
    }
  })
})
