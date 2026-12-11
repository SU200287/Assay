import type {
  AgentKind,
  McpProbe,
  McpServer,
  McpServerInput,
  McpSecretInput,
  PluginInfo,
  SkillActivation,
  SkillEntry,
  SkillRepo
} from '@antumi/protocol'

// 扩展设置（MCP、技能）的表单校验、状态归一和搜索锚点集中在这里：
// 卡片只负责渲染，测试可以直接覆盖这些“请求参数/校验/状态变化”的纯函数。

// ---------------------------------------------------------------------------
// MCP 服务器
// ---------------------------------------------------------------------------

// unknown：还没检测；probing：检测请求进行中；ok：能列出工具；auth：服务端要求登录/授权；
// error：进程、网络或协议失败。auth 单独区分，是为了让用户先补凭据，而不是反复重试。
export type McpProbeState = 'unknown' | 'probing' | 'ok' | 'auth' | 'error'

export type McpProbeView =
  | { readonly state: 'unknown' }
  | { readonly state: 'probing' }
  | { readonly state: 'ok'; readonly tools: number; readonly at: number }
  | { readonly state: 'auth' | 'error'; readonly error: string; readonly stderr: string | null; readonly at: number }

export type McpProbeTone = 'ok' | 'warn' | 'bad' | 'neutral'

// 凭据类失败的关键词：大小写无关，覆盖常见英文与中文提示。只用于展示分类，不改变 core 的判断。
const AUTH_FAILURE = /(?:\b(?:401|403)\b|unauthori[sz]ed|forbidden|authentication|authori[sz]ation|oauth|invalid[_ -]?(?:api[_ -]?)?(?:token|key)\b|access denied|missing (?:api )?key|未登录|需要登录|登录失败|认证|鉴权|授权|凭据|密钥)/i

export function isMcpAuthError(message: string | null): boolean {
  return message ? AUTH_FAILURE.test(message) : false
}

// 把 core 的探针结果折叠成界面要展示的一种状态；core 不抛出，失败原因一定在 error 里。
export function mcpProbeView(probe: McpProbe): McpProbeView {
  if (probe.ok) return { state: 'ok', tools: probe.tools.length, at: probe.at }
  const error = probe.error?.trim() || '连接失败（core 没有返回原因）'
  return {
    state: isMcpAuthError(error) ? 'auth' : 'error',
    error,
    stderr: probe.stderr?.trim() || null,
    at: probe.at
  }
}

export function mcpProbeLabel(view: McpProbeView): string {
  if (view.state === 'unknown') return '未检测'
  if (view.state === 'probing') return '检测中…'
  if (view.state === 'ok') return `连接正常 · ${view.tools} 个工具`
  if (view.state === 'auth') return '需要登录/授权'
  return '连接失败'
}

export function mcpProbeTone(view: McpProbeView): McpProbeTone {
  if (view.state === 'ok') return 'ok'
  if (view.state === 'auth') return 'warn'
  if (view.state === 'error') return 'bad'
  return 'neutral'
}

// 表单草稿：只保存用户输入，提交时再组装成 core 的 McpServerInput。
// previousName 非空表示编辑已有服务器；密钥行留空表示保留已保存的值。
export type McpDraft = {
  readonly previousName: string | null
  readonly name: string
  readonly kind: 'stdio' | 'http'
  readonly command: string
  readonly args: string
  readonly cwd: string
  readonly url: string
  readonly env: string
  readonly headers: string
  readonly enabled: boolean
  readonly agents: readonly AgentKind[]
}

// 已保存的密钥只回显键名，不回显值：新增时提醒必须填值，编辑时留空即保留。
function secretLines(keys: readonly string[], separator: '=' | ':'): string {
  return keys.map((key) => `${key}${separator}`).join('\n')
}

export function mcpDraftFromServer(server: McpServer): McpDraft {
  if (server.transport.type === 'stdio') {
    return {
      previousName: server.name,
      name: server.name,
      kind: 'stdio',
      command: server.transport.command,
      args: server.transport.args.join(' '),
      cwd: server.transport.cwd ?? '',
      url: '',
      env: secretLines(server.transport.envKeys, '='),
      headers: '',
      enabled: server.enabled,
      agents: server.agents
    }
  }
  return {
    previousName: server.name,
    name: server.name,
    kind: 'http',
    command: '',
    args: '',
    cwd: '',
    url: server.transport.url,
    env: '',
    headers: secretLines(server.transport.headerKeys, ':'),
    enabled: server.enabled,
    agents: server.agents
  }
}

// 参数按空白拆分，但保留引号内的空格：路径和 JSON 片段经常需要引号。
export function splitMcpArgs(value: string): string[] {
  const tokens = value.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
  return tokens.map((token) => {
    if (token.length >= 2 && token.startsWith('"') && token.endsWith('"')) return token.slice(1, -1)
    if (token.length >= 2 && token.startsWith("'") && token.endsWith("'")) return token.slice(1, -1)
    return token
  })
}

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const HEADER_NAME = /^[A-Za-z0-9-]{1,128}$/

// 解析多行密钥输入。keepStored 为 true（编辑）时，空值表示保留原值（null）；
// 为 false（新增）时空值是错误，避免 core 在保存阶段才报“还没有填值”。
export function parseMcpSecretLines(
  value: string,
  separator: '=' | ':',
  keepStored: boolean
): { readonly entries: McpSecretInput[]; readonly problem: string | null } {
  const entries: McpSecretInput[] = []
  const seen = new Set<string>()
  const lines = value.split('\n')
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim()
    if (!line) continue
    const at = index + 1
    const split = line.indexOf(separator)
    if (split < 0) {
      return {
        entries,
        problem: separator === '=' ? `第 ${at} 行需要写成 KEY=value` : `第 ${at} 行需要写成 Name: value`
      }
    }
    const key = line.slice(0, split).trim()
    if (!key) return { entries, problem: separator === '=' ? `第 ${at} 行的 KEY 不能为空` : `第 ${at} 行的请求头名称不能为空` }
    if (separator === '=' && !ENV_KEY.test(key)) return { entries, problem: `第 ${at} 行的环境变量名不合法` }
    if (separator === ':' && !HEADER_NAME.test(key)) return { entries, problem: `第 ${at} 行的请求头名称不合法` }
    if (seen.has(key)) return { entries, problem: `第 ${at} 行的 ${key} 重复` }
    seen.add(key)
    const raw = line.slice(split + 1).trim()
    if (!raw && !keepStored) {
      return { entries, problem: separator === '=' ? `第 ${at} 行的 ${key} 缺少值` : `第 ${at} 行的 ${key} 缺少值` }
    }
    entries.push({ key, value: raw || null })
  }
  return { entries, problem: null }
}

// 与旧壳保持一致的表单校验；MCP 和技能安装共用同一套地址规则。
export function commandProblem(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return '命令必填'
  if (/[\r\n]/.test(trimmed)) return '命令不能换行'
  if (trimmed.startsWith('-')) return '命令不能以参数开头'
  return null
}

export function urlProblem(value: string, httpsOnly: boolean): string | null {
  const trimmed = value.trim()
  if (!trimmed) return '地址必填'
  if (/\s/.test(trimmed)) return '地址不能包含空格'
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return '地址格式不正确'
  }
  if (httpsOnly) return parsed.protocol === 'https:' ? null : '只接受 https:// 地址'
  if (parsed.protocol === 'https:') return null
  if (parsed.protocol !== 'http:') return '只接受 http(s) 地址'
  // 与 core 的 MCP 规则一致：明文 HTTP 只允许本机，远程服务器必须用 HTTPS。
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  return local ? null : '远程服务器只接受 https://'
}

export function absolutePathProblem(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  // Windows 盘符、UNC（\\server\share）和 POSIX 绝对路径；core 还要求工作目录必须是绝对路径。
  return /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(trimmed) ? null : '工作目录要写绝对路径'
}

export function mcpNameProblem(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return '名称必填'
  if (trimmed === 'antumi') return 'antumi 是 Assay 自己的服务器名'
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(trimmed)) return '名称只能用小写字母、数字、下划线和连字符，最长 32 个字符'
  return null
}

// 返回第一个会阻止提交的问题；null 表示可以提交。
export function mcpDraftProblem(draft: McpDraft): string | null {
  const name = mcpNameProblem(draft.name)
  if (name) return name
  if (draft.kind === 'stdio') {
    const command = commandProblem(draft.command)
    if (command) return command
    const cwd = absolutePathProblem(draft.cwd)
    if (cwd) return cwd
    return parseMcpSecretLines(draft.env, '=', draft.previousName !== null).problem
  }
  const url = urlProblem(draft.url, false)
  if (url) return url
  return parseMcpSecretLines(draft.headers, ':', draft.previousName !== null).problem
}

// 组装 RPC 参数。编辑时 previousName 让 core 把旧名称下的密钥带到新名称。
export function mcpSaveInput(draft: McpDraft): McpServerInput {
  const transport: McpServerInput['transport'] =
    draft.kind === 'stdio'
      ? {
          type: 'stdio',
          command: draft.command.trim(),
          args: splitMcpArgs(draft.args),
          cwd: draft.cwd.trim() || null,
          env: parseMcpSecretLines(draft.env, '=', draft.previousName !== null).entries
        }
      : {
          type: 'http',
          url: draft.url.trim(),
          headers: parseMcpSecretLines(draft.headers, ':', draft.previousName !== null).entries
        }
  return {
    name: draft.name.trim(),
    previousName: draft.previousName,
    enabled: draft.enabled,
    agents: [...draft.agents],
    transport
  }
}

// 本地列表按名称替换；重命名后旧行移除，并保留原来的位置，避免保存一次就跳到最后。
export function mergeMcpServer(current: readonly McpServer[], server: McpServer, previousName: string | null = null): McpServer[] {
  const index = current.findIndex((each) => each.name === previousName || each.name === server.name)
  const rest = current.filter((each) => each.name !== previousName && each.name !== server.name)
  const at = index < 0 ? rest.length : Math.min(index, rest.length)
  return [...rest.slice(0, at), server, ...rest.slice(at)]
}

// ---------------------------------------------------------------------------
// 技能
// ---------------------------------------------------------------------------

// 只把可用（frontmatter 正常）的技能当作可启用项，与 core 的激活校验一致。
export function usableSkills(repo: SkillRepo): readonly SkillEntry[] {
  return repo.skills.filter((skill) => skill.problem === null)
}

// 没有 activation 的仓库来自旧版本；它们由功能自带的技能清单启用，这里不擅自当成“全部启用”。
export function activatedSkillNamesOf(repo: SkillRepo): string[] {
  const activation = repo.activation
  if (!activation) return []
  if (activation.mode === 'all') return usableSkills(repo).map((skill) => skill.name)
  const usable = new Set(usableSkills(repo).map((skill) => skill.name))
  return activation.skills.filter((name) => usable.has(name))
}

export function skillRepoEnabled(repo: SkillRepo): boolean {
  return activatedSkillNamesOf(repo).length > 0
}

export function skillActivationAfterRepo(repo: SkillRepo, enabled: boolean): SkillActivation {
  return {
    mode: 'selected',
    skills: enabled ? usableSkills(repo).map((skill) => skill.name) : [],
    agents: repo.activation?.agents ?? null
  }
}

export function skillActivationAfterSkill(repo: SkillRepo, name: string, enabled: boolean): SkillActivation {
  const selected = new Set(activatedSkillNamesOf(repo))
  if (enabled) selected.add(name)
  else selected.delete(name)
  return {
    mode: 'selected',
    skills: usableSkills(repo).filter((skill) => selected.has(skill.name)).map((skill) => skill.name),
    agents: repo.activation?.agents ?? null
  }
}

export function skillActivationSummary(repo: SkillRepo): string {
  if (!repo.activation) return '旧版启用策略'
  const active = activatedSkillNamesOf(repo).length
  if (active === 0) return '未启用'
  if (repo.activation.mode === 'all') return `已启用全部 ${active} 个技能`
  return `已启用 ${active}/${usableSkills(repo).length} 个技能`
}

// 技能仓库的本地克隆位置；渲染层拿不到 core 的绝对数据目录，只给出可核对的相对路径。
export function skillClonePath(id: string): string {
  return `core 数据目录/skills/repos/${id}`
}

export function skillScopeLabel(repo: SkillRepo, label: (agent: AgentKind) => string): string {
  const agents = repo.activation?.agents
  if (agents === null || agents === undefined) return '全部兼容 Agent'
  if (agents.length === 0) return '未分配给任何 Agent'
  return agents.map(label).join('、')
}

export function skillSourceLabel(repo: SkillRepo): string {
  return repo.plugin?.name ?? repo.id
}

// 技能更新只换 commit；提示里用短哈希方便和 git 日志核对。
export function shortCommit(commit: string): string {
  return commit.slice(0, 7)
}

// ---------------------------------------------------------------------------
// 搜索锚点与插件页面摘要
// ---------------------------------------------------------------------------

// 动态行的锚点与 settings-search.ts 的命名约定一致，搜索文档生成后即可直接跳转。
export function settingsSkillAnchor(id: string): string {
  return `settings-instance-skill-${id}`
}

export function settingsPluginAnchor(id: string): string {
  return `settings-instance-plugin-${id}`
}

export function settingsLocalSkillAnchor(index: number): string {
  return `settings-instance-local-skill-${index}`
}

// 插件声明的页面只做展示；是否能在当前壳里打开由插件页面宿主决定。
export function pluginPageSummary(plugin: Pick<PluginInfo, 'pages'>): string | null {
  if (plugin.pages.length === 0) return null
  return `页面：${plugin.pages.map((page) => page.label).join('、')}`
}
