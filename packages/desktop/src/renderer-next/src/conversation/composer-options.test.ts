import { describe, expect, it } from 'vitest'
import type { AgentAccount, AgentAccounts, ModelProvider } from '@antumi/protocol'
import { accountSelection, providerSelection, servingProvidersOf } from './composer-options'

const provider = (changes: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'provider-1',
  name: '服务商',
  preset: 'custom',
  anthropic: { baseUrl: 'https://a.example.com/anthropic', auth: 'auth_token', env: {} },
  openai: { chatUrl: 'https://a.example.com/v1', responsesUrl: null },
  models: [{ id: 'm', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'm',
  smallModel: 'm',
  agents: ['claude', 'codex'],
  hasKey: true,
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
  ...changes
})

const account = (id: string, changes: Partial<AgentAccount> = {}): AgentAccount => ({
  id,
  agent: 'claude',
  label: null,
  email: null,
  plan: null,
  signedIn: true,
  createdAt: 0,
  ...changes
})

const accountsState = (
  accounts: AgentAccount[],
  active: AgentAccounts['active'] = {}
): AgentAccounts => ({ accounts, active, autoSwitch: false })

describe('provider selection', () => {
  it('keeps only providers with a key and a wire the agent speaks', () => {
    const providers = [
      provider({ id: 'mine', name: '我的服务商' }),
      provider({ id: 'no-key', hasKey: false }),
      provider({ id: 'codex-only', agents: ['codex'] })
    ]
    expect(servingProvidersOf(providers, 'claude').map((each) => each.id)).toEqual(['mine'])
  })

  it('shows the current provider label and the local account as the fallback', () => {
    const selection = providerSelection({
      providers: [provider({ id: 'mine', name: '我的服务商' })],
      agent: 'claude',
      providerId: 'mine'
    })
    expect(selection.label).toBe('我的服务商')
    expect(selection.selectable).toBe(true)
    expect(selection.options[0]).toMatchObject({ value: '', label: '本机账号' })
    expect(selection.options.some((option) => option.value === 'mine')).toBe(true)
  })

  it('keeps a missing current provider visible but not selectable', () => {
    const selection = providerSelection({
      providers: [],
      agent: 'claude',
      providerId: 'gone',
      fallbackName: '已删除的服务商'
    })
    expect(selection.missing).toBe(true)
    expect(selection.label).toBe('已删除的服务商')
    expect(selection.options.find((option) => option.value === 'gone')).toMatchObject({
      label: '已删除的服务商',
      disabled: true
    })
  })

  it('hides the control when there is nothing to switch to', () => {
    const selection = providerSelection({ providers: [], agent: 'claude', providerId: null })
    expect(selection.selectable).toBe(false)
    expect(selection.label).toBe('本机账号')
  })
})

describe('account selection', () => {
  it('reflects the chosen account and lists the follow-current fallback first', () => {
    const state = accountsState(
      [
        account('default', { label: '本机账号' }),
        account('work', { label: '工作号', email: 'me@work.example' })
      ],
      { claude: 'default' }
    )
    const selection = accountSelection({ accounts: state, agent: 'claude', selected: 'work' })
    expect(selection.selectable).toBe(true)
    expect(selection.label).toBe('工作号')
    expect(selection.options[0]).toMatchObject({ value: '', label: '跟随当前账号' })
    expect(selection.options.find((option) => option.value === 'work')).toMatchObject({
      label: '工作号',
      description: 'me@work.example'
    })
  })

  it('falls back to the active account when the conversation follows it', () => {
    const state = accountsState(
      [account('default'), account('work', { label: '工作号' })],
      { claude: 'work' }
    )
    const selection = accountSelection({ accounts: state, agent: 'claude', selected: null })
    expect(selection.selected).toBeNull()
    expect(selection.active?.id).toBe('work')
    expect(selection.label).toBe('跟随当前账号')
    expect(selection.options[0]?.description).toBe('当前：工作号')
  })

  it('falls back when the remembered account no longer exists', () => {
    const state = accountsState([account('default'), account('work')])
    const selection = accountSelection({ accounts: state, agent: 'claude', selected: 'removed' })
    expect(selection.selected).toBeNull()
    expect(selection.label).toBe('跟随当前账号')
    expect(selection.options.some((option) => option.value === 'removed')).toBe(false)
  })

  it('does not offer a menu with only the local account or no account support', () => {
    const one = accountsState([account('default')])
    expect(accountSelection({ accounts: one, agent: 'claude', selected: null }).selectable).toBe(false)
    const unsupported = accountsState([account('default'), account('work')])
    expect(accountSelection({ accounts: unsupported, agent: 'cursor', selected: null }).selectable).toBe(false)
  })

  it('keeps a signed-out chosen account visible so the user can see it', () => {
    const state = accountsState([account('default'), account('work', { signedIn: false })])
    const selection = accountSelection({ accounts: state, agent: 'claude', selected: 'work' })
    expect(selection.selectable).toBe(true)
    const chosen = selection.options.find((option) => option.value === 'work')
    expect(chosen).toMatchObject({ label: 'work', description: '未登录' })
    expect(chosen?.disabled).toBeUndefined()
  })
})
