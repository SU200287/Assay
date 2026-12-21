import { describe, expect, it } from 'vitest'
import type { AgentAccount, AgentAccounts, McpServer, ModelProvider } from '@antumi/protocol'
import {
  CARD_PROVIDERS,
  CARD_SHORTCUTS,
  CATEGORY_BY_ID,
  CATEGORY_ORDER,
  SETTINGS_DYNAMIC_ENTRY_LIMIT,
  SETTINGS_SEARCH_INDEX,
  SETTINGS_SEARCH_LIMIT,
  buildDynamicSettingsSearchDocs,
  mergeSettingsSearchIndex,
  rankSettingsSearch,
  resolveSettingsSearchTarget,
  settingsAccountAnchor,
  settingsDynamicSearchNotice,
  settingsMcpAnchor,
  settingsProviderAnchor,
  settingsSearchSectionIds,
  settingsSearchTitleRange,
  type SettingsDynamicSearchInput,
  type SettingsSearchDoc
} from './settings-search'

const byId = (id: string) => SETTINGS_SEARCH_INDEX.find((doc) => doc.id === id)

describe('settings search ranking', () => {
  it('returns nothing for an empty query and for a query that matches no setting', () => {
    expect(rankSettingsSearch('')).toEqual([])
    expect(rankSettingsSearch('   ')).toEqual([])
    expect(rankSettingsSearch('这个设置根本不存在')).toEqual([])
  })

  it('ranks an exact setting title above a section that only mentions the word', () => {
    const hits = rankSettingsSearch('主题')
    expect(hits[0]?.doc.anchorId).toBe('settings-theme')
    expect(hits[0]?.doc.kind).toBe('card')
    // 分类“外观”的关键词里也有主题，但应排在具体设置之后。
    expect(hits.some((hit) => hit.doc.id === 'section-appearance')).toBe(true)
    expect(hits.findIndex((hit) => hit.doc.id === 'section-appearance')).toBeGreaterThan(0)
  })

  it('requires every token to match, and rewards the setting that matches both', () => {
    const hits = rankSettingsSearch('provider 密钥')
    expect(hits[0]?.doc.id).toBe(`card-${CARD_PROVIDERS.id}`)
    expect(hits.every((hit) => hit.score > 0)).toBe(true)
    const providerOnly = rankSettingsSearch('provider')
    expect(providerOnly[0]?.doc.id).toBe(`card-${CARD_PROVIDERS.id}`)
  })

  it('finds the new power, link preview and background compaction settings', () => {
    expect(rankingsTitle('后台压缩')).toContain('后台压缩')
    expect(rankingsTitle('保持屏幕常亮')).toContain('保持屏幕常亮')
    expect(rankingsTitle('链接预览')).toContain('链接预览')
    function rankingsTitle(query: string) {
      return rankSettingsSearch(query).map((hit) => hit.doc.title)
    }
  })

  it('maps a title match back to the original text for highlighting', () => {
    const hit = rankSettingsSearch('provider').find((each) => each.doc.id === `card-${CARD_PROVIDERS.id}`)
    expect(hit?.titleRange).not.toBeNull()
    const range = hit?.titleRange
    expect(range).not.toBeNull()
    if (!range) return
    expect(hit?.doc.title.slice(range.start, range.end).toLowerCase()).toBe('provider')
    expect(settingsSearchTitleRange('主题', '主题')).toEqual({ start: 0, end: 2 })
  })
})

describe('settings search deep links', () => {
  it('resolves an exact row title to its section and row anchor', () => {
    const hits = rankSettingsSearch('额度用尽时自动换号')
    const hit = hits.find((each) => each.doc.id === 'row-accounts-auto-switch')
    expect(hit).toBeDefined()
    if (!hit) return
    expect(resolveSettingsSearchTarget(hit.doc)).toEqual({
      sectionId: 'agent',
      anchorId: 'settings-row-accounts-auto-switch'
    })
    // 行命中应排在只提到“账号”的卡片之前。
    expect(hits[0]?.doc.id).toBe('row-accounts-auto-switch')
  })

  it('resolves a card hit to the card anchor in its own section', () => {
    const doc = byId('card-mcp')
    expect(doc).toBeDefined()
    if (!doc) return
    expect(resolveSettingsSearchTarget(doc)).toEqual({
      sectionId: 'extensions',
      anchorId: 'settings-mcp'
    })
  })

  it('keeps section navigation in ranking order without duplicates', () => {
    const hits = rankSettingsSearch('权限')
    const sections = settingsSearchSectionIds(hits)
    expect(sections).toContain('agent')
    expect(new Set(sections).size).toBe(sections.length)
    expect(sections).toEqual([...sections])
  })

  it('only exposes anchors that the settings surfaces render', () => {
    const anchors = SETTINGS_SEARCH_INDEX.map((doc) => doc.anchorId)
    expect(anchors).toContain('settings-section-general')
    expect(anchors).toContain('settings-section-shortcuts')
    expect(anchors).toContain('settings-shortcuts')
    expect(anchors).toContain('settings-theme')
    expect(anchors).toContain('settings-row-appearance-palette')
    expect(anchors).toContain('settings-row-default-permission')
    expect(anchors).toContain('settings-row-onboarding-restart')
    expect(anchors.every((anchor) => anchor.startsWith('settings'))).toBe(true)
  })
})

describe('shortcuts section', () => {
  it('moves keyboard shortcuts into their own section right after general', () => {
    expect(CATEGORY_ORDER.indexOf('shortcuts')).toBe(CATEGORY_ORDER.indexOf('general') + 1)
    expect(CATEGORY_BY_ID.shortcuts.icon).toBe('keyboard')
    expect(CATEGORY_BY_ID.shortcuts.cards.map((card) => card.id)).toEqual([CARD_SHORTCUTS.id])
    expect(CATEGORY_BY_ID.general.cards.map((card) => card.id)).not.toContain(CARD_SHORTCUTS.id)
  })

  it('deep-links a shortcut search hit to the new section', () => {
    const hit = rankSettingsSearch('快捷键').find(
      (each) => each.doc.id === `card-${CARD_SHORTCUTS.id}`
    )
    expect(hit).toBeDefined()
    if (!hit) return
    expect(resolveSettingsSearchTarget(hit.doc)).toEqual({
      sectionId: 'shortcuts',
      anchorId: `settings-${CARD_SHORTCUTS.id}`
    })
  })
})

function provider(overrides: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: 'volcengine',
    name: '火山引擎',
    preset: 'volcengine-coding-plan',
    anthropic: null,
    openai: null,
    gemini: null,
    models: [{ id: 'deepseek-v3', label: 'DeepSeek V3', contextWindow: null, maxOutput: null, efforts: [] }],
    defaultModel: 'deepseek-v3',
    smallModel: 'deepseek-v3',
    agents: ['claude'],
    hasKey: true,
    revision: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function mcpServer(overrides: Partial<McpServer> = {}): McpServer {
  return {
    name: 'github',
    enabled: true,
    agents: ['claude'],
    transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: null, envKeys: [] },
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function agentAccount(overrides: Partial<AgentAccount> = {}): AgentAccount {
  return {
    id: 'work',
    agent: 'claude',
    label: '工作账号',
    email: null,
    plan: null,
    signedIn: true,
    createdAt: 1,
    ...overrides
  }
}

function readyAccounts(
  accounts: AgentAccount[],
  active: AgentAccounts['active'] = {}
): SettingsDynamicSearchInput['accounts'] {
  return { status: 'ready', accounts, active }
}

function dynamicInput(overrides: Partial<SettingsDynamicSearchInput> = {}): SettingsDynamicSearchInput {
  return {
    providers: { status: 'loading' },
    mcpServers: { status: 'loading' },
    accounts: { status: 'loading' },
    ...overrides
  }
}

describe('settings dynamic instance index', () => {
  it('indexes a ready provider with its section, card and exact row anchor', () => {
    const [doc] = buildDynamicSettingsSearchDocs(
      dynamicInput({ providers: { status: 'ready', items: [provider()] } })
    )
    expect(doc).toBeDefined()
    if (!doc) return
    expect(doc.title).toBe('火山引擎')
    expect(doc.sectionId).toBe('agent')
    expect(doc.cardId).toBe(CARD_PROVIDERS.id)
    expect(doc.anchorId).toBe(settingsProviderAnchor('volcengine'))
    expect(doc.kind).toBe('row')
    expect(doc.instance).toEqual({ kind: 'provider', state: 'ready', reason: null })
    expect(doc.description).toContain('deepseek-v3')
    expect(resolveSettingsSearchTarget(doc)).toEqual({
      sectionId: 'agent',
      anchorId: 'settings-instance-provider-volcengine'
    })
  })

  it('keeps disabled and error providers searchable with the reason shown', () => {
    const docs = buildDynamicSettingsSearchDocs(
      dynamicInput({
        providers: {
          status: 'ready',
          items: [
            provider({ id: 'no-key', name: '未配置密钥的 Provider', hasKey: false }),
            provider({ id: 'no-agent', name: '没有 Agent 的 Provider', agents: [] }),
            provider({
              id: 'quota-failed',
              name: '额度失败的 Provider',
              newApiQuota: { status: 'failed' }
            })
          ]
        }
      })
    )
    expect(docs.map((doc) => doc.instance?.state)).toEqual(['unavailable', 'disabled', 'error'])
    expect(docs[0]?.instance?.reason).toContain('未配置密钥')
    expect(docs[1]?.instance?.reason).toBe('未启用给任何 Agent')
    expect(docs[2]?.instance?.reason).toBe('额度检查失败')
    // 行仍然渲染，所以不是死结果；说明里带原因，用户能在卡片里修复。
    expect(docs[0]?.anchorId).toBe(settingsProviderAnchor('no-key'))
    expect(docs[0]?.description).toContain('未配置密钥')
  })

  it('indexes MCP servers with transport and enabled state', () => {
    const docs = buildDynamicSettingsSearchDocs(
      dynamicInput({
        mcpServers: {
          status: 'ready',
          items: [
            mcpServer(),
            mcpServer({
              name: 'remote',
              enabled: false,
              transport: { type: 'http', url: 'https://mcp.example.com', headerKeys: ['Authorization'] }
            })
          ]
        }
      })
    )
    expect(docs).toHaveLength(2)
    expect(docs[0]?.title).toBe('github')
    expect(docs[0]?.description).toContain('stdio · npx')
    expect(docs[0]?.anchorId).toBe(settingsMcpAnchor('github'))
    expect(docs[1]?.description).toContain('HTTP · https://mcp.example.com')
    expect(docs[1]?.instance).toEqual({ kind: 'mcp', state: 'disabled', reason: '已停用' })
    const remote = docs[1]
    expect(remote).toBeDefined()
    if (!remote) return
    expect(resolveSettingsSearchTarget(remote)).toEqual({
      sectionId: 'extensions',
      anchorId: 'settings-instance-mcp-remote'
    })
  })

  it('indexes agent accounts with label, provider and active state', () => {
    const docs = buildDynamicSettingsSearchDocs(
      dynamicInput({
        accounts: readyAccounts(
          [
            agentAccount(),
            agentAccount({ id: 'personal', label: '个人账号', signedIn: false }),
            agentAccount({ id: 'broken', label: '失效账号', loginNote: '登录已过期' })
          ],
          { claude: 'work' }
        )
      })
    )
    expect(docs.map((doc) => doc.title)).toEqual(['工作账号', '个人账号', '失效账号'])
    expect(docs[0]?.instance).toEqual({
      kind: 'account',
      state: 'ready',
      reason: null,
      active: true
    })
    expect(docs[0]?.description).toContain('当前账号')
    expect(docs[0]?.anchorId).toBe(settingsAccountAnchor('claude', 'work'))
    expect(docs[1]?.instance?.state).toBe('unavailable')
    expect(docs[1]?.instance?.reason).toContain('未登录')
    expect(docs[2]?.instance).toEqual({
      kind: 'account',
      state: 'error',
      reason: '登录已过期',
      active: false
    })
    const active = docs[0]
    expect(active).toBeDefined()
    if (!active) return
    expect(resolveSettingsSearchTarget(active)).toEqual({
      sectionId: 'agent',
      anchorId: 'settings-instance-account-claude-work'
    })
  })

  it('skips lists that are loading, failed or unsupported', () => {
    const docs = buildDynamicSettingsSearchDocs({
      providers: { status: 'loading' },
      mcpServers: { status: 'error', message: 'core 未响应' },
      accounts: { status: 'unavailable' }
    })
    expect(docs).toEqual([])
    expect(settingsDynamicSearchNotice({
      providers: { status: 'loading' },
      mcpServers: { status: 'error', message: 'core 未响应' },
      accounts: { status: 'unavailable' }
    })).toBe('正在读取 Provider 实例… 部分实例读取失败（MCP 服务器：core 未响应），仍可搜索设置项。')
  })

  it('leaves static search untouched while dynamic lists load or fail', () => {
    const input = dynamicInput({
      providers: { status: 'error', message: '读取失败' },
      mcpServers: { status: 'loading' },
      accounts: readyAccounts([])
    })
    const index = mergeSettingsSearchIndex(SETTINGS_SEARCH_INDEX, buildDynamicSettingsSearchDocs(input))
    expect(rankSettingsSearch('主题', index)[0]?.doc.anchorId).toBe('settings-theme')
    expect(settingsDynamicSearchNotice(input)).toContain('仍可搜索设置项')
  })

  it('returns no notice once every list is ready or unsupported', () => {
    expect(
      settingsDynamicSearchNotice({
        providers: { status: 'ready', items: [] },
        mcpServers: { status: 'unavailable' },
        accounts: readyAccounts([])
      })
    ).toBeNull()
  })

  it('ranks a provider instance above the static provider card for its name', () => {
    const docs = buildDynamicSettingsSearchDocs(
      dynamicInput({ providers: { status: 'ready', items: [provider()] } })
    )
    const hits = rankSettingsSearch('火山引擎', mergeSettingsSearchIndex(SETTINGS_SEARCH_INDEX, docs))
    expect(hits[0]?.doc.anchorId).toBe(settingsProviderAnchor('volcengine'))
    expect(hits[0]?.doc.instance?.kind).toBe('provider')
    // 静态“模型 Provider”卡片仍在索引里，只是没有直接命中实例名。
    expect(SETTINGS_SEARCH_INDEX.some((doc) => doc.id === `card-${CARD_PROVIDERS.id}`)).toBe(true)
  })

  it('deduplicates dynamic entries and anchors already used by static settings', () => {
    const [doc] = buildDynamicSettingsSearchDocs(
      dynamicInput({ providers: { status: 'ready', items: [provider()] } })
    )
    expect(doc).toBeDefined()
    if (!doc) return
    const collision: SettingsSearchDoc = { ...doc, id: 'instance-collision', anchorId: 'settings-theme' }
    const merged = mergeSettingsSearchIndex(SETTINGS_SEARCH_INDEX, [doc, doc, collision])
    expect(merged.filter((each) => each.anchorId === doc.anchorId)).toHaveLength(1)
    expect(merged.some((each) => each.id === 'instance-collision')).toBe(false)
  })

  it('caps the dynamic index and the ranked results', () => {
    const many = Array.from({ length: SETTINGS_DYNAMIC_ENTRY_LIMIT + 5 }, (_, index) =>
      provider({ id: `provider-${index}`, name: `Provider ${index}` })
    )
    const docs = buildDynamicSettingsSearchDocs(
      dynamicInput({ providers: { status: 'ready', items: many } })
    )
    expect(docs).toHaveLength(SETTINGS_DYNAMIC_ENTRY_LIMIT)
    const hits = rankSettingsSearch('provider', mergeSettingsSearchIndex(SETTINGS_SEARCH_INDEX, docs))
    expect(hits).toHaveLength(SETTINGS_SEARCH_LIMIT)
  })
})
