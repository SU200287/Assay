import { describe, expect, it } from 'vitest'
import {
  initialAgentCliStatus,
  type AgentCliStatus,
  type AgentKind,
  type ChatModel
} from '@antumi/protocol'
import {
  agentMatches,
  agentPickerErrorText,
  agentStatusDetail,
  agentUnavailableReason,
  effectiveEffort,
  isAgentReady,
  modelChoices,
  modelMeta,
  resolveChatModel,
  sortAgentKinds,
  statusByAgent,
  switchableAgentKinds
} from './agent-picker'

function status(agent: AgentKind, overrides: Partial<AgentCliStatus> = {}): AgentCliStatus {
  return { ...initialAgentCliStatus(agent), ...overrides }
}

function model(overrides: Partial<ChatModel> = {}): ChatModel {
  return {
    id: 'deepseek-flash',
    label: 'Custom Opus model',
    description: 'deepseek-flash',
    efforts: ['high'],
    isDefault: true,
    ...overrides
  }
}

describe('agent readiness', () => {
  it('offers an installed CLI even when an upgrade or an unverified version is reported', () => {
    expect(isAgentReady(status('claude', { availability: 'current' }))).toBe(true)
    expect(isAgentReady(status('claude', { availability: 'available' }))).toBe(true)
    expect(isAgentReady(status('claude', { availability: 'managed' }))).toBe(true)
    expect(isAgentReady(status('claude', { availability: 'unknown' }))).toBe(true)
  })

  it('never offers a missing CLI, or one core has not checked', () => {
    expect(isAgentReady(status('codex', { availability: 'missing' }))).toBe(false)
    expect(isAgentReady(undefined)).toBe(false)
  })

  it('refuses a failed check that found no CLI, but keeps one whose binary it found', () => {
    const lost = status('codex', { availability: 'unknown', phase: 'error', error: 'daemon-unavailable' })
    expect(isAgentReady(lost)).toBe(false)
    expect(agentUnavailableReason(lost, false)).toBe('检查失败 · 稍后重试')
    const offline = status('claude', {
      availability: 'current',
      phase: 'error',
      error: 'agent-cli-network',
      path: '/usr/local/bin/claude',
      currentVersion: '2.1.0'
    })
    expect(isAgentReady(offline)).toBe(true)
  })

  it('explains a disabled row, and keeps the version on a ready one', () => {
    const missing = status('codex', { availability: 'missing' })
    expect(agentUnavailableReason(missing, false)).toBe('未安装 · 在设置 → Agent CLI 安装')
    expect(agentUnavailableReason(undefined, true)).toBe('正在检查安装状态')
    expect(agentUnavailableReason(undefined, false)).toBe('未检测到 Agent CLI')
    expect(agentStatusDetail(status('claude', { availability: 'current', currentVersion: '2.1.0' }), false)).toBe(
      'v2.1.0'
    )
    expect(agentStatusDetail(status('claude', { availability: 'managed' }), false)).toBe('由工作台管理')
    expect(agentStatusDetail(missing, false)).toBe('未安装 · 在设置 → Agent CLI 安装')
  })

  it('keeps ready agents first while preserving the protocol order inside each group', () => {
    const statuses = [
      status('claude', { availability: 'current' }),
      status('codex', { availability: 'missing' }),
      status('cursor', { availability: 'current' })
    ]
    expect(sortAgentKinds(['claude', 'codex', 'cursor'], statuses)).toEqual(['claude', 'cursor', 'codex'])
  })

  it('offers ready agents to the in-chat switcher, including ones with an update available', () => {
    const statuses = [
      status('claude', { availability: 'current' }),
      status('codex', { availability: 'available' }),
      status('cursor', { availability: 'missing' }),
      status('opencode', { availability: 'unknown', phase: 'error', error: 'daemon-unavailable' })
    ]
    expect(switchableAgentKinds(['claude', 'codex', 'cursor', 'opencode'], statuses, 'claude')).toEqual([
      'claude',
      'codex'
    ])
  })

  it('keeps the conversation agent in the switcher even when it is not ready', () => {
    const statuses = [status('claude', { availability: 'current' }), status('codex', { availability: 'missing' })]
    expect(switchableAgentKinds(['claude', 'codex'], statuses, 'codex')).toEqual(['claude', 'codex'])
  })

  it('indexes statuses by agent', () => {
    const byAgent = statusByAgent([status('claude'), status('codex', { availability: 'missing' })])
    expect(byAgent.get('claude')?.availability).toBe('unknown')
    expect(byAgent.get('codex')?.availability).toBe('missing')
  })
})

describe('agent search', () => {
  it('matches the display label or the kind, ignoring case and padding', () => {
    expect(agentMatches('', 'claude')).toBe(true)
    expect(agentMatches('  CLAUDE ', 'claude')).toBe(true)
    expect(agentMatches('codex', 'codex')).toBe(true)
    expect(agentMatches('cur', 'cursor')).toBe(true)
    expect(agentMatches('claude', 'codex')).toBe(false)
  })
})

describe('model choices', () => {
  it('passes the agent label and description through unchanged', () => {
    expect(modelChoices([model()])).toEqual([
      {
        id: 'deepseek-flash',
        label: 'Custom Opus model',
        description: 'deepseek-flash',
        efforts: ['high']
      }
    ])
  })

  it('describes context and cost without inventing an alias', () => {
    expect(modelMeta({ contextWindow: 1_000_000, costRate: null })).toBe('1M')
    expect(modelMeta({ contextWindow: 200_000, costRate: '0.12x' })).toBe('200K · 0.12x')
    expect(modelMeta({ contextWindow: null, costRate: null })).toBeUndefined()
    expect(modelChoices([model({ contextWindow: 200_000, costRate: '0.12x' })])[0]?.meta).toBe(
      '200K · 0.12x'
    )
  })

  it('resolves an empty choice to the catalog default, then to the first model', () => {
    const first = model({ id: 'first', isDefault: false })
    const fallback = model({ id: 'default', isDefault: true })
    expect(resolveChatModel([first, fallback], '')?.id).toBe('default')
    expect(resolveChatModel([first, fallback], 'first')?.id).toBe('first')
    expect(resolveChatModel([first], 'gone')?.id).toBe('first')
    expect(resolveChatModel([], '')).toBeUndefined()
  })

  it('drops an effort the chosen model no longer takes', () => {
    expect(effectiveEffort(model(), 'high')).toBe('high')
    expect(effectiveEffort(model(), 'max')).toBe('')
    expect(effectiveEffort(undefined, 'high')).toBe('')
  })
})

describe('error text', () => {
  it('shows an Error message or a non-empty string, never an empty note', () => {
    expect(agentPickerErrorText(new Error('连接失败'))).toBe('连接失败')
    expect(agentPickerErrorText('超时')).toBe('超时')
    expect(agentPickerErrorText('   ')).toBe('未知错误')
    expect(agentPickerErrorText(null)).toBe('未知错误')
  })
})
