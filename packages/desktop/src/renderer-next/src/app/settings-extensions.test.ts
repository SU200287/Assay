import { describe, expect, it } from 'vitest'
import type { McpProbe, McpServer, PluginInfo, SkillRepo } from '@antumi/protocol'
import {
  absolutePathProblem,
  activatedSkillNamesOf,
  mcpDraftFromServer,
  mcpDraftProblem,
  mcpNameProblem,
  mcpProbeLabel,
  mcpProbeTone,
  mcpProbeView,
  mcpSaveInput,
  mergeMcpServer,
  parseMcpSecretLines,
  pluginPageSummary,
  settingsLocalSkillAnchor,
  settingsPluginAnchor,
  settingsSkillAnchor,
  skillActivationAfterRepo,
  skillActivationAfterSkill,
  skillActivationSummary,
  skillClonePath,
  skillRepoEnabled,
  skillScopeLabel,
  splitMcpArgs,
  urlProblem
} from './settings-extensions'
import {
  buildExtensionsSearchDocs,
  settingsExtensionsSearchNotice,
  type ExtensionsSearchInput
} from './settings-extensions-search'
import {
  CARD_SKILLS,
  SETTINGS_SEARCH_INDEX,
  mergeSettingsSearchIndex,
  rankSettingsSearch,
  resolveSettingsSearchTarget
} from './settings-search'

const server = (overrides: Partial<McpServer> = {}): McpServer => ({
  name: 'github',
  enabled: true,
  agents: ['claude', 'codex'],
  transport: {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    cwd: null,
    envKeys: ['GITHUB_TOKEN']
  },
  createdAt: 1,
  updatedAt: 2,
  ...overrides
})

const skillRepo = (overrides: Partial<SkillRepo> = {}): SkillRepo => ({
  id: 'owner-skills',
  url: 'https://github.com/owner/skills',
  commit: 'a'.repeat(40),
  previousCommit: null,
  installedAt: 1,
  updatedAt: 2,
  plugin: null,
  skills: [
    { name: 'alpha', description: 'A', dir: 'alpha', problem: null },
    { name: 'beta', description: 'B', dir: 'beta', problem: null },
    { name: 'broken', description: 'C', dir: 'broken', problem: '缺少 name' }
  ],
  activation: { mode: 'selected', skills: ['alpha'], agents: null },
  ...overrides
})

const plugin = (overrides: Partial<PluginInfo> = {}): PluginInfo => ({
  id: 'owner.plugin',
  version: '1.2.0',
  enabled: true,
  sources: [],
  pages: [],
  versions: ['1.1.0', '1.2.0'],
  origin: { kind: 'github', repository: 'owner/plugin' },
  problem: null,
  ...overrides
})

const probe = (overrides: Partial<McpProbe>): McpProbe => ({
  ok: false,
  tools: [],
  error: null,
  stderr: null,
  at: 10,
  ...overrides
})

describe('MCP probe state', () => {
  it('reports tools on success and remembers when it was checked', () => {
    const view = mcpProbeView(probe({ ok: true, tools: [{ name: 'a', description: '' }, { name: 'b', description: '' }], at: 99 }))
    expect(view).toEqual({ state: 'ok', tools: 2, at: 99 })
    expect(mcpProbeLabel(view)).toContain('2 个工具')
    expect(mcpProbeTone(view)).toBe('ok')
  })

  it('separates an authentication failure from a transport failure', () => {
    const auth = mcpProbeView(probe({ error: 'HTTP 401：Unauthorized' }))
    expect(auth.state).toBe('auth')
    expect(mcpProbeTone(auth)).toBe('warn')
    expect(mcpProbeLabel(auth)).toBe('需要登录/授权')

    const failed = mcpProbeView(probe({ error: '进程退出了（1）', stderr: 'boom' }))
    expect(failed).toEqual({ state: 'error', error: '进程退出了（1）', stderr: 'boom', at: 10 })
    expect(mcpProbeTone(failed)).toBe('bad')

    // 本机权限错误是启动失败，不是让用户去登录。
    expect(mcpProbeView(probe({ error: '启动不了 server：EACCES: permission denied' })).state).toBe('error')
  })

  it('treats an empty failure reason as an error rather than a successful probe', () => {
    expect(mcpProbeView(probe({ error: '   ' }))).toMatchObject({ state: 'error' })
  })
})

describe('MCP form validation and request building', () => {
  it('parses secret lines and keeps stored values only while editing', () => {
    expect(parseMcpSecretLines('A=1\n\nB=two words', '=', false)).toEqual({
      entries: [
        { key: 'A', value: '1' },
        { key: 'B', value: 'two words' }
      ],
      problem: null
    })

    // 编辑时留空表示保留 core 里已有的值；新增时留空必须当场拦住。
    expect(parseMcpSecretLines('GITHUB_TOKEN=', '=', true).entries).toEqual([{ key: 'GITHUB_TOKEN', value: null }])
    expect(parseMcpSecretLines('GITHUB_TOKEN=', '=', false).problem).toContain('缺少值')
  })

  it('rejects malformed keys, duplicate keys and missing separators', () => {
    expect(parseMcpSecretLines('A=1\nA=2', '=', false).problem).toContain('重复')
    expect(parseMcpSecretLines('bad key=1', '=', false).problem).toContain('不合法')
    expect(parseMcpSecretLines('Name only', ':', false).problem).toContain('Name: value')
    expect(parseMcpSecretLines('=value', '=', false).problem).toContain('不能为空')
  })

  it('validates names, absolute working directories and URLs before calling core', () => {
    expect(mcpNameProblem('')).toBe('名称必填')
    expect(mcpNameProblem('antumi')).toContain('Assay 自己')
    expect(mcpNameProblem('Bad Name')).toContain('小写字母')
    expect(mcpNameProblem('github-2')).toBeNull()

    expect(absolutePathProblem('relative/dir')).toContain('绝对路径')
    expect(absolutePathProblem('C:\\work dir')).toBeNull()
    expect(absolutePathProblem('/opt/work')).toBeNull()

    expect(urlProblem('http://example.com/mcp', false)).toContain('https')
    expect(urlProblem('http://localhost:3000/mcp', false)).toBeNull()
    expect(urlProblem('https://example.com/mcp', false)).toBeNull()
  })

  it('builds a stdio save request, preserving the previous name and quoted arguments', () => {
    const draft = {
      previousName: 'github',
      name: 'github-renamed',
      kind: 'stdio' as const,
      command: ' npx ',
      args: '-y "some package" --flag \'two words\'',
      cwd: ' C:\\work ',
      url: '',
      env: 'GITHUB_TOKEN=',
      headers: '',
      enabled: false,
      agents: ['claude' as const]
    }
    expect(mcpDraftProblem(draft)).toBeNull()
    expect(mcpSaveInput(draft)).toEqual({
      name: 'github-renamed',
      previousName: 'github',
      enabled: false,
      agents: ['claude'],
      transport: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'some package', '--flag', 'two words'],
        cwd: 'C:\\work',
        env: [{ key: 'GITHUB_TOKEN', value: null }]
      }
    })
    expect(splitMcpArgs('a "b c" \'d e\'')).toEqual(['a', 'b c', 'd e'])
  })

  it('builds an HTTP save request and rejects insecure remote URLs', () => {
    const draft = {
      previousName: null,
      name: 'remote',
      kind: 'http' as const,
      command: '',
      args: '',
      cwd: '',
      url: 'http://example.com/mcp',
      env: '',
      headers: 'Authorization: Bearer x',
      enabled: true,
      agents: ['claude' as const]
    }
    expect(mcpDraftProblem(draft)).toContain('https')
    expect(mcpSaveInput({ ...draft, url: 'https://example.com/mcp' })).toMatchObject({
      previousName: null,
      transport: {
        type: 'http',
        url: 'https://example.com/mcp',
        headers: [{ key: 'Authorization', value: 'Bearer x' }]
      }
    })
  })

  it('turns a saved server back into an editable draft with blank secret values', () => {
    const draft = mcpDraftFromServer(server())
    expect(draft).toMatchObject({
      previousName: 'github',
      name: 'github',
      kind: 'stdio',
      command: 'npx',
      env: 'GITHUB_TOKEN=',
      enabled: true,
      agents: ['claude', 'codex']
    })
  })

  it('replaces a renamed server instead of leaving the old row behind', () => {
    const renamed = server({ name: 'github-renamed' })
    expect(mergeMcpServer([server(), server({ name: 'other' })], renamed, 'github')).toEqual([renamed, server({ name: 'other' })])
    expect(mergeMcpServer([server()], server({ name: 'new' }))).toEqual([server(), server({ name: 'new' })])
  })
})

describe('skill activation changes', () => {
  it('enables only usable skills and disables by clearing the selection', () => {
    expect(skillActivationAfterRepo(skillRepo(), true)).toEqual({
      mode: 'selected',
      skills: ['alpha', 'beta'],
      agents: null
    })
    expect(skillActivationAfterRepo(skillRepo(), false)).toEqual({ mode: 'selected', skills: [], agents: null })
    expect(skillRepoEnabled(skillRepo())).toBe(true)
    expect(skillRepoEnabled(skillRepo({ activation: { mode: 'selected', skills: [], agents: null } }))).toBe(false)
  })

  it('toggles one skill while preserving the agent scope', () => {
    const repo = skillRepo({ activation: { mode: 'selected', skills: ['alpha'], agents: ['claude'] } })
    expect(skillActivationAfterSkill(repo, 'beta', true)).toEqual({
      mode: 'selected',
      skills: ['alpha', 'beta'],
      agents: ['claude']
    })
    expect(skillActivationAfterSkill(repo, 'alpha', false)).toEqual({
      mode: 'selected',
      skills: [],
      agents: ['claude']
    })
  })

  it('treats an all-mode repository as all usable skills and summarizes it', () => {
    const all = skillRepo({ activation: { mode: 'all', skills: [], agents: null } })
    expect(activatedSkillNamesOf(all)).toEqual(['alpha', 'beta'])
    expect(skillActivationSummary(all)).toBe('已启用全部 2 个技能')

    const selected = skillRepo()
    expect(skillActivationSummary(selected)).toBe('已启用 1/2 个技能')
    expect(skillActivationSummary(skillRepo({ activation: undefined }))).toBe('旧版启用策略')
    expect(skillActivationSummary(skillRepo({ activation: { mode: 'selected', skills: [], agents: null } }))).toBe('未启用')
  })

  it('describes the agent scope without hiding unsupported agents', () => {
    const labels: Record<string, string> = { claude: 'Claude', codex: 'Codex' }
    const label = (agent: string) => labels[agent] ?? agent
    expect(skillScopeLabel(skillRepo(), label)).toBe('全部兼容 Agent')
    expect(skillScopeLabel(skillRepo({ activation: { mode: 'selected', skills: ['alpha'], agents: ['claude'] } }), label)).toBe('Claude')
    expect(skillScopeLabel(skillRepo({ activation: { mode: 'selected', skills: ['alpha'], agents: [] } }), label)).toBe('未分配给任何 Agent')
  })

  it('points at the core data directory for the clone and uses a short commit', () => {
    expect(skillClonePath('owner-skills')).toBe('core 数据目录/skills/repos/owner-skills')
  })
})

describe('extensions search anchors and plugin pages', () => {
  it('generates stable, whitespace-free anchors for dynamic rows', () => {
    expect(settingsSkillAnchor('owner-skills')).toBe('settings-instance-skill-owner-skills')
    expect(settingsPluginAnchor('owner.plugin')).toBe('settings-instance-plugin-owner.plugin')
    expect(settingsLocalSkillAnchor(3)).toBe('settings-instance-local-skill-3')
    for (const anchor of [settingsSkillAnchor('a'), settingsPluginAnchor('a'), settingsLocalSkillAnchor(0)]) {
      expect(anchor).toMatch(/^\S+$/)
    }
  })

  it('shows plugin page labels only when the plugin declares pages', () => {
    const plugin = { pages: [{ id: 'dashboard', label: '仪表盘', entry: 'index.html' }] } as Pick<PluginInfo, 'pages'>
    expect(pluginPageSummary(plugin)).toBe('页面：仪表盘')
    expect(pluginPageSummary({ pages: [] })).toBeNull()
  })
})

describe('extensions dynamic search rows', () => {
  it('turns installed skills and plugins into rows that jump to their card anchors', () => {
    const input: ExtensionsSearchInput = {
      skills: { status: 'ready', items: [skillRepo()] },
      plugins: {
        status: 'ready',
        items: [
          plugin({
            pages: [{ id: 'dashboard', label: '仪表盘', entry: 'index.html' }],
            problem: '启动失败：入口缺失'
          })
        ]
      }
    }
    const docs = buildExtensionsSearchDocs(input)
    const skill = docs.find((doc) => doc.id === 'instance-skill-owner-skills')
    expect(skill).toMatchObject({
      title: 'owner-skills',
      cardId: CARD_SKILLS.id,
      anchorId: settingsSkillAnchor('owner-skills'),
      kind: 'row'
    })
    expect(skill?.description).toContain('https://github.com/owner/skills')
    expect(skill?.keywords).toContain('alpha')

    const pluginDoc = docs.find((doc) => doc.id === 'instance-plugin-owner.plugin')
    // 没有来源时退到页面名，插件面板的展示名选择一致。
    expect(pluginDoc?.title).toBe('仪表盘')
    expect(pluginDoc?.description).toContain('v1.2.0')
    expect(pluginDoc?.description).toContain('启动失败')
    expect(pluginDoc?.description).toContain('页面：仪表盘')
    expect(pluginDoc?.anchorId).toBe(settingsPluginAnchor('owner.plugin'))
  })

  it('skips unsupported or failed lists instead of leaving dead search results', () => {
    expect(
      buildExtensionsSearchDocs({ skills: { status: 'unavailable' }, plugins: { status: 'unavailable' } })
    ).toEqual([])
    expect(
      buildExtensionsSearchDocs({
        skills: { status: 'error', message: 'boom' },
        plugins: { status: 'loading' }
      })
    ).toEqual([])
  })

  it('merges extension rows into the settings index and resolves a skill name to its row', () => {
    const docs = buildExtensionsSearchDocs({
      skills: { status: 'ready', items: [skillRepo()] },
      plugins: { status: 'ready', items: [plugin()] }
    })
    const index = mergeSettingsSearchIndex(SETTINGS_SEARCH_INDEX, docs)
    const hits = rankSettingsSearch('alpha', index)
    const hit = hits.find((each) => each.doc.id === 'instance-skill-owner-skills')
    expect(hit).toBeDefined()
    if (!hit) return
    expect(resolveSettingsSearchTarget(hit.doc)).toEqual({
      sectionId: 'extensions',
      anchorId: settingsSkillAnchor('owner-skills')
    })
  })

  it('reports loading and failed extension lists without blocking static search', () => {
    expect(
      settingsExtensionsSearchNotice({
        skills: { status: 'loading' },
        plugins: { status: 'error', message: 'core unavailable' }
      })
    ).toBe('正在读取 技能 实例… 部分实例读取失败（插件：core unavailable），仍可搜索设置项。')
    expect(
      settingsExtensionsSearchNotice({
        skills: { status: 'ready', items: [] },
        plugins: { status: 'unavailable' }
      })
    ).toBeNull()
  })
})
