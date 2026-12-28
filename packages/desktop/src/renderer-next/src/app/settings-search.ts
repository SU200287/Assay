import {
  AGENT_KINDS,
  DEFAULT_ACCOUNT,
  agentDescriptor,
  type AgentAccount,
  type AgentAccounts,
  type McpServer,
  type ModelProvider
} from '@antumi/protocol'
import type { IconName } from '../ui/Icon'

// 设置目录与搜索共用同一份元数据：界面按这里的分类/卡片渲染，搜索也从同一份数据建索引，
// 避免“界面上有的设置搜不到”或两处标题逐渐不一致。

export type CategoryId =
  | 'general'
  | 'shortcuts'
  | 'appearance'
  | 'agent'
  | 'extensions'
  | 'sources'
  | 'automation'
  | 'usage'
  | 'diagnostics'

export type CardSpec = {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly keywords: readonly string[]
}

export type CategorySpec = {
  readonly id: CategoryId
  readonly label: string
  readonly description: string
  readonly icon: IconName
  readonly keywords: readonly string[]
  readonly cards: readonly CardSpec[]
}

// 单行设置项的搜索入口；anchor 必须与 SettingRow/行容器渲染出的 id 一致。
export type SettingsRowSpec = {
  readonly id: string
  readonly sectionId: CategoryId
  readonly cardId: string
  readonly title: string
  readonly description: string
  readonly keywords: readonly string[]
}

// 动态实例（Provider、MCP 服务器、Agent 账号）来自 core，渲染时的行锚点也由同一组函数生成，
// 保证搜索结果跳转到的就是用户能看见的那一行。
export type SettingsInstanceKind = 'provider' | 'mcp' | 'account'

// ready：当前可用；disabled：被用户关闭或未分配给任何 Agent；error：core 报告了问题；
// unavailable：还缺少用户操作（未配置密钥、未登录），行仍渲染并可在卡片内修复。
export type SettingsInstanceState = 'ready' | 'disabled' | 'error' | 'unavailable'

export type SettingsInstanceMeta = {
  readonly kind: SettingsInstanceKind
  readonly state: SettingsInstanceState
  /** 不可用或异常时的原因，直接显示在搜索结果说明里；可用时为 null。 */
  readonly reason: string | null
  /** Agent 账号专用：是否为该 Agent 当前使用的账号。 */
  readonly active?: boolean
}

// 某个动态列表的加载状态。加载中/失败/不支持时不生成结果，静态设置搜索照常工作。
export type SettingsDynamicList<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'unavailable' }
  | { readonly status: 'ready'; readonly items: readonly T[] }

// 账号接口返回的是单个对象（含 active 映射），与 Provider/MCP 的数组不同，单独描述。
export type SettingsDynamicAccounts =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'unavailable' }
  | {
      readonly status: 'ready'
      readonly accounts: readonly AgentAccount[]
      readonly active: AgentAccounts['active']
    }

export type SettingsDynamicSearchInput = {
  readonly providers: SettingsDynamicList<ModelProvider>
  readonly mcpServers: SettingsDynamicList<McpServer>
  readonly accounts: SettingsDynamicAccounts
}

export function settingsProviderAnchor(id: string): string {
  return `settings-instance-provider-${id}`
}

export function settingsMcpAnchor(name: string): string {
  return `settings-instance-mcp-${name}`
}

export function settingsAccountAnchor(agent: string, id: string): string {
  return `settings-instance-account-${agent}-${id}`
}

export const CARD_LINK_PREVIEW: CardSpec = {
  id: 'link-previews',
  title: '链接预览',
  description: '悬停终端里的链接时显示预览卡片；关闭后不请求网页，GitHub 仍可用已登录凭据读取。',
  keywords: ['link', 'preview', 'hover', 'url', '链接', '预览', '悬停', '网页']
}

export const CARD_COMPUTER: CardSpec = {
  id: 'computer-use',
  title: '桌面控制',
  description: '允许 Agent 读取并操作这台电脑上的其他应用窗口；默认关闭。',
  keywords: ['computer', 'use', '桌面', '控制', '截图', '点击', '输入', '辅助功能', '屏幕录制', '权限']
}

export const CARD_POWER: CardSpec = {
  id: 'power',
  title: '保持唤醒',
  description: 'Agent 工作或预约任务等待时阻止电脑休眠，并可让屏幕保持常亮。',
  keywords: ['power', 'awake', 'sleep', 'screen', 'display', '保持唤醒', '休眠', '屏幕常亮', '电源', '亮屏']
}

export const CARD_UPDATE: CardSpec = {
  id: 'update',
  title: '软件更新',
  description: '检查新版本、后台自动下载并安装更新，查看当前版本与发布说明；支持内置镜像加速。',
  keywords: ['update', 'upgrade', 'version', 'release', 'about', 'mirror', '更新', '升级', '检查更新', '新版本', '自动更新', '版本', '关于', '镜像', '加速', 'GitHub']
}

export const CARD_SHORTCUTS: CardSpec = {
  id: 'shortcuts',
  title: '按键绑定',
  description: '工作台里所有键盘操作，点击组合键即可重新录入。',
  keywords: ['shortcut', 'keyboard', 'hotkey', 'keybinding', '快捷键', '键盘', '按键', '绑定', 'Ctrl', 'Enter']
}

export const CARD_THEME: CardSpec = {
  id: 'theme',
  title: '主题',
  description: '跟随系统，或固定为浅色、深色。',
  keywords: ['theme', 'appearance', 'color', 'dark', 'light', 'system', '主题', '外观', '深浅色', '浅色', '深色', '跟随系统']
}

export const CARD_APPEARANCE_SCOPE: CardSpec = {
  id: 'appearance-scope',
  title: '界面范围',
  description: '新设置壳沿用当前配色令牌；阅读、Markdown 与终端字号仍在经典设置中调整。',
  keywords: ['palette', '配色', '字体', '阅读', 'markdown', '终端', '字号', '外观']
}

export const CARD_AGENT_CLI: CardSpec = {
  id: 'agent-cli',
  title: 'Agent CLI',
  description: '检查本机安装的 Agent；安装与登录在终端完成。',
  keywords: ['agent', 'cli', 'install', 'terminal', 'version', '智能体', '本机', '安装', '版本', '终端', '登录', ...AGENT_KINDS]
}

export const CARD_ACCOUNTS: CardSpec = {
  id: 'accounts',
  title: 'Agent 账号',
  description: '为每个 Agent 管理登录账号，并决定额度用尽时是否自动换号。',
  keywords: ['account', 'login', 'sign', 'auto', 'switch', 'key', '账号', '登录', '切换', '自动换号', 'API Key', '额度']
}

export const CARD_PROVIDERS: CardSpec = {
  id: 'model-providers',
  title: '模型 Provider',
  description: '选择每个 Provider 服务的 Agent，并设置新会话的默认 Provider。',
  keywords: ['provider', 'model', 'api', 'key', 'default', '模型', '服务商', '密钥', '默认', '新会话']
}

export const CARD_PERMISSION: CardSpec = {
  id: 'permission',
  title: '默认权限模式',
  description: '新建会话的默认权限；输入框输入 /plan 只让这一条消息使用规划模式。',
  keywords: ['permission', '权限', '默认', 'plan', '规划', '放行', 'confirm']
}

export const CARD_TRANSLATION: CardSpec = {
  id: 'translation',
  title: '翻译',
  description: '把 Agent 的回复和计划翻译成你的语言，并可选择显示时自动翻译。',
  keywords: ['translate', 'translation', 'language', 'reply', 'plan', '翻译', '语言', '回复', '计划', '自动翻译', '原文', '译文']
}

export const CARD_COMPACTION: CardSpec = {
  id: 'compaction',
  title: '后台压缩',
  description: 'Claude Code、Codex 或 OpenCode 工作中提前准备上下文摘要，长会话不必卡在压缩上。',
  keywords: ['compact', 'compaction', 'context', 'summary', '背景压缩', '上下文', '摘要', '长会话']
}

export const CARD_MCP: CardSpec = {
  id: 'mcp',
  title: 'MCP 服务器',
  description: '把 MCP 服务器交给所有 Agent；启停与删除在这里完成。',
  keywords: ['mcp', 'server', 'tool', 'stdio', 'http', 'env', 'header', '服务器', '工具', '环境变量', '请求头']
}

export const CARD_SKILLS: CardSpec = {
  id: 'skills',
  title: '技能',
  description: '从 Git 仓库安装 Agent Skills，按版本更新或回滚。',
  keywords: ['skill', 'skills', 'repo', 'git', 'readme', 'install', 'update', '技能', '仓库', '安装', '更新', '回滚', 'README']
}

export const CARD_PLUGINS: CardSpec = {
  id: 'plugins',
  title: '插件',
  description: '管理本机插件、浏览推荐来源，或按目录、ZIP、GitHub 仓库手动安装。',
  keywords: ['plugin', 'plugins', 'market', 'recommend', 'install', 'uninstall', '插件', '市场', '推荐', '安装', '卸载', '更新', 'GitHub', 'ZIP']
}

export const CARD_SOURCES: CardSpec = {
  id: 'sources',
  title: '任务来源',
  description: '配置禅道等来源的连接、登录、定时获取间隔、事项自动化、项目映射与附件跳过规则。',
  keywords: ['source', 'task source', 'zentao', '禅道', 'jira', 'tapd', 'github', '来源', '任务来源', '定时获取', '轮询', '监控', '自动接单', '事项自动化', '直接执行', '项目映射', 'Agent', '连接', '登录']
}

export const CARD_SCHEDULES: CardSpec = {
  id: 'schedules',
  title: '定时',
  description: '到时间给当前会话发一条消息，或在额度允许时运行任务。',
  keywords: ['schedule', 'timer', 'automation', 'conversation', 'task', '定时', '预约', '自动化', '会话', '任务']
}

export const CARD_USAGE: CardSpec = {
  id: 'usage-dashboard',
  title: '用量与成本',
  description: '当前额度、成本与任务运行汇总。',
  keywords: ['usage', 'quota', 'cost', 'token', 'analytics', '用量', '额度', '成本', '账单', '统计', '任务']
}

export const CARD_DATA_DIRECTORY: CardSpec = {
  id: 'data-directory',
  title: '数据目录',
  description: 'core 保存会话、任务和配置的位置。',
  keywords: ['data', 'home', 'folder', 'path', '数据', '目录', '路径', '文件夹']
}

export const CARD_DIAGNOSTICS: CardSpec = {
  id: 'diagnostics',
  title: '诊断信息',
  description: '复制版本、平台、能力与 Agent 状态，用于排查问题。',
  keywords: ['diagnostics', 'debug', 'log', 'copy', '诊断', '调试', '日志', '复制', '排查']
}

export const CARD_ENVIRONMENT: CardSpec = {
  id: 'environment',
  title: '运行环境',
  description: 'core 连接状态、能力数量与各 Agent 的检测结果。',
  keywords: ['environment', 'core', 'connection', 'feature', 'version', '环境', '连接', '能力', '版本', '状态']
}

export const CARD_ONBOARDING: CardSpec = {
  id: 'onboarding',
  title: '首次使用引导',
  description: '重新打开 Agent、项目、主题与默认权限的检查清单。',
  keywords: ['onboarding', 'setup', 'first', 'run', 'guide', '引导', '首次', '新手', '安装', '项目', '主题', '权限', '检查清单']
}

export const CATEGORY_BY_ID: Record<CategoryId, CategorySpec> = {
  general: {
    id: 'general',
    label: '通用',
    description: '桌面控制、软件更新、首次引导与工作台的基础行为。',
    icon: 'gear',
    keywords: ['general', '通用', '基础', '桌面', 'computer', '引导', 'onboarding', '更新', 'update'],
    cards: [CARD_POWER, CARD_LINK_PREVIEW, CARD_COMPUTER, CARD_UPDATE, CARD_ONBOARDING]
  },
  shortcuts: {
    id: 'shortcuts',
    label: '快捷键',
    description: '查看并自定义工作台各处的键盘快捷键。',
    icon: 'keyboard',
    keywords: ['shortcut', 'keyboard', 'hotkey', 'keybinding', '快捷键', '键盘', '按键', '绑定', 'Ctrl', 'Enter'],
    cards: [CARD_SHORTCUTS]
  },
  appearance: {
    id: 'appearance',
    label: '外观',
    description: '深浅色主题与界面外观范围。',
    icon: 'image',
    keywords: ['appearance', '外观', '主题', '配色', '深色', '浅色', 'theme', 'palette'],
    cards: [CARD_THEME, CARD_APPEARANCE_SCOPE]
  },
  agent: {
    id: 'agent',
    label: 'Agent',
    description: '本机 Agent CLI、账号与模型 Provider。',
    icon: 'users',
    keywords: ['agent', '智能体', '本机', 'cli', '账号', 'provider', '模型', '安装', '登录'],
    cards: [CARD_AGENT_CLI, CARD_ACCOUNTS, CARD_PROVIDERS, CARD_PERMISSION, CARD_TRANSLATION, CARD_COMPACTION]
  },
  extensions: {
    id: 'extensions',
    label: '扩展',
    description: 'MCP 服务器、Agent Skills 与本机插件。',
    icon: 'list',
    keywords: ['extensions', '扩展', 'mcp', 'skill', '技能', '插件', 'plugin', '工具'],
    cards: [CARD_MCP, CARD_SKILLS, CARD_PLUGINS]
  },
  sources: {
    id: 'sources',
    label: '来源',
    description: '禅道等任务来源的连接、登录、定时获取和自动接单设置。',
    icon: 'globe',
    keywords: ['sources', '来源', '任务来源', '禅道', 'zentao', 'jira', 'tapd', '登录', '定时', '监控', '自动接单', '事项自动化', '项目映射'],
    cards: [CARD_SOURCES]
  },
  automation: {
    id: 'automation',
    label: '自动化',
    description: '当前会话与任务的定时安排。',
    icon: 'refresh',
    keywords: ['automation', '自动化', '定时', 'schedule', '预约', '任务'],
    cards: [CARD_SCHEDULES]
  },
  usage: {
    id: 'usage',
    label: '用量',
    description: '额度、成本与任务运行统计。',
    icon: 'spark',
    keywords: ['usage', '用量', '额度', '成本', 'quota', 'cost', 'token'],
    cards: [CARD_USAGE]
  },
  diagnostics: {
    id: 'diagnostics',
    label: '诊断',
    description: '数据目录、运行环境与可复制的诊断信息。',
    icon: 'terminal',
    keywords: ['diagnostics', '诊断', '调试', '环境', '数据目录', 'core', '版本'],
    cards: [CARD_DATA_DIRECTORY, CARD_DIAGNOSTICS, CARD_ENVIRONMENT]
  }
}

export const CATEGORY_ORDER: readonly CategoryId[] = [
  'general',
  'shortcuts',
  'appearance',
  'agent',
  'extensions',
  'sources',
  'automation',
  'usage',
  'diagnostics'
] as const

export const CATEGORIES: readonly CategorySpec[] = CATEGORY_ORDER.map((id) => CATEGORY_BY_ID[id])

// 这些行有独立的 SettingRow/行容器锚点；搜索命中后直接滚到这一行，而不是整张卡片。
export const SETTINGS_ROW_SPECS: readonly SettingsRowSpec[] = [
  {
    id: 'computer-use',
    sectionId: 'general',
    cardId: CARD_COMPUTER.id,
    title: '桌面控制开关',
    description: '开启或关闭 Agent 读取并操作其他应用窗口的能力。',
    keywords: ['computer', 'desktop', 'control', '开关', '截图', '点击', '输入', '权限']
  },
  {
    id: 'power-awake',
    sectionId: 'general',
    cardId: CARD_POWER.id,
    title: '保持电脑唤醒',
    description: '始终、仅在 Agent 工作或预约任务等待时，或关闭；阻止电脑进入休眠。',
    keywords: ['awake', 'sleep', 'power', '保持唤醒', '休眠', '电源', '始终', '自动']
  },
  {
    id: 'keep-screen-on',
    sectionId: 'general',
    cardId: CARD_POWER.id,
    title: '保持屏幕常亮',
    description: '在保持电脑唤醒生效时阻止屏幕关闭；默认关闭，屏幕可正常熄灭。',
    keywords: ['screen', 'display', 'awake', '屏幕', '常亮', '亮屏', '熄屏']
  },
  {
    id: 'link-previews',
    sectionId: 'general',
    cardId: CARD_LINK_PREVIEW.id,
    title: '链接预览',
    description: '悬停终端里的链接时显示预览卡片；关闭后不请求网页。',
    keywords: ['link', 'preview', 'hover', 'url', '链接', '预览', '悬停', '网页']
  },
  {
    id: 'update-check',
    sectionId: 'general',
    cardId: CARD_UPDATE.id,
    title: '检查更新',
    description: '手动检查 GitHub Releases 是否有新版本。',
    keywords: ['update', 'check', 'upgrade', 'release', '更新', '检查更新', '新版本', '手动']
  },
  {
    id: 'update-automatic',
    sectionId: 'general',
    cardId: CARD_UPDATE.id,
    title: '后台自动更新',
    description: '启动后及定时在后台检查并下载更新，下次启动时安装。',
    keywords: ['update', 'auto', 'background', '更新', '自动更新', '后台', '下载']
  },
  {
    id: 'update-prerelease',
    sectionId: 'general',
    cardId: CARD_UPDATE.id,
    title: '接收测试版',
    description: '同时接收带 beta 等后缀的预发布版本。',
    keywords: ['update', 'beta', 'prerelease', 'canary', '更新', '测试版', '预发布']
  },
  {
    id: 'update-mirror',
    sectionId: 'general',
    cardId: CARD_UPDATE.id,
    title: '自定义镜像',
    description: '填写自己的 GitHub 代理镜像地址，多个用逗号分隔。',
    keywords: ['update', 'mirror', 'proxy', '更新', '镜像', '代理', '加速']
  },
  {
    id: 'appearance-palette',
    sectionId: 'appearance',
    cardId: CARD_APPEARANCE_SCOPE.id,
    title: '配色',
    description: '浅色与深色共用同一套语义配色令牌。',
    keywords: ['palette', 'color', '配色', '颜色', '令牌', '浅色', '深色']
  },
  {
    id: 'appearance-fonts',
    sectionId: 'appearance',
    cardId: CARD_APPEARANCE_SCOPE.id,
    title: '阅读与代码字体',
    description: '字体、Markdown 主题和终端字号仍在经典设置中调整。',
    keywords: ['font', 'markdown', 'terminal', '字体', '阅读', '代码', '终端', '字号']
  },
  {
    id: 'accounts-auto-switch',
    sectionId: 'agent',
    cardId: CARD_ACCOUNTS.id,
    title: '额度用尽时自动换号',
    description: '某个账号触发用量上限时，core 把下一次运行换到还有额度的账号。',
    keywords: ['auto', 'switch', 'account', 'quota', '限制', '自动换号', '额度', '账号', '切换']
  },
  {
    id: 'default-permission',
    sectionId: 'agent',
    cardId: CARD_PERMISSION.id,
    title: '新会话默认权限',
    description: '选择之后新建会话使用的权限模式。',
    keywords: ['permission', 'default', 'mode', '权限', '默认', '新会话', '规划', '只读', '自动']
  },
  {
    id: 'translate-to',
    sectionId: 'agent',
    cardId: CARD_TRANSLATION.id,
    title: '翻译目标语言',
    description: '回复和计划不是这种语言时显示翻译按钮。',
    keywords: ['translate', 'language', 'target', 'chinese', 'english', 'japanese', 'korean', '翻译', '语言', '目标', '中文', '英文', '日文', '韩文']
  },
  {
    id: 'auto-translate',
    sectionId: 'agent',
    cardId: CARD_TRANSLATION.id,
    title: '自动翻译',
    description: '回复或计划出现在屏幕上时自动翻译，可随时切回原文。',
    keywords: ['translate', 'auto', 'automatic', 'reply', 'plan', '翻译', '自动翻译', '回复', '计划', '原文']
  },
  {
    id: 'background-compaction',
    sectionId: 'agent',
    cardId: CARD_COMPACTION.id,
    title: '后台压缩',
    description: '在 Agent 工作时提前准备上下文摘要；默认关闭，避免提前消耗额度。',
    keywords: ['compact', 'compaction', 'context', 'summary', '后台压缩', '上下文', '摘要', '长会话']
  },
  {
    id: 'diagnostics-export',
    sectionId: 'diagnostics',
    cardId: CARD_DIAGNOSTICS.id,
    title: '导出诊断包',
    description: '导出不含密钥的诊断 JSON，包含版本、Agent、数据库版本、最近错误和 RPC 统计。',
    keywords: ['export', 'diagnostics', 'package', '导出', '诊断包', '日志', '排查']
  },
  {
    id: 'diagnostics-copy',
    sectionId: 'diagnostics',
    cardId: CARD_DIAGNOSTICS.id,
    title: '复制诊断信息',
    description: '复制版本、平台、数据目录与 Agent 状态；不含密钥。',
    keywords: ['copy', 'diagnostics', 'debug', 'log', '复制', '诊断', '调试', '日志']
  },
  {
    id: 'environment-connection',
    sectionId: 'diagnostics',
    cardId: CARD_ENVIRONMENT.id,
    title: 'core 连接',
    description: '本地 core 负责会话、任务和持久化。',
    keywords: ['core', 'connection', 'status', '连接', '状态', '环境']
  },
  {
    id: 'onboarding-restart',
    sectionId: 'general',
    cardId: CARD_ONBOARDING.id,
    title: '重新打开首次使用引导',
    description: '重新检查 Agent、项目、主题和默认权限。',
    keywords: ['onboarding', 'restart', 'setup', '重新打开', '引导', '首次', '检查']
  }
]

export type SettingsSearchDoc = {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly keywords: readonly string[]
  readonly sectionId: CategoryId
  readonly sectionLabel: string
  readonly cardId: string | null
  readonly cardTitle: string | null
  /** DOM id to scroll to and highlight. */
  readonly anchorId: string
  readonly kind: 'section' | 'card' | 'row'
  /** 来自 core 的动态实例才有；静态设置项为 undefined。 */
  readonly instance?: SettingsInstanceMeta
  /** Catalog order; keeps equal scores stable and predictable. */
  readonly order: number
}

export type SettingsSearchTitleRange = {
  readonly start: number
  readonly end: number
}

export type SettingsSearchHit = {
  readonly doc: SettingsSearchDoc
  readonly score: number
  readonly titleRange: SettingsSearchTitleRange | null
}

export const SETTINGS_SEARCH_LIMIT = 50

// 动态实例单独限流，避免大量账号/服务器把索引撑大；与搜索结果上限分开。
export const SETTINGS_DYNAMIC_ENTRY_LIMIT = 200

function anchorOfSection(section: CategorySpec): string {
  return `settings-section-${section.id}`
}

function anchorOfCard(card: CardSpec): string {
  return `settings-${card.id}`
}

function anchorOfRow(row: SettingsRowSpec): string {
  return `settings-row-${row.id}`
}

// 索引按“分类 → 卡片 → 单行”展开；同一份目录既用于渲染也用于搜索。
export function buildSettingsSearchIndex(
  categories: readonly CategorySpec[] = CATEGORIES,
  rows: readonly SettingsRowSpec[] = SETTINGS_ROW_SPECS
): readonly SettingsSearchDoc[] {
  const docs: SettingsSearchDoc[] = []
  let order = 0
  for (const category of categories) {
    docs.push({
      id: `section-${category.id}`,
      title: category.label,
      description: category.description,
      keywords: category.keywords,
      sectionId: category.id,
      sectionLabel: category.label,
      cardId: null,
      cardTitle: null,
      anchorId: anchorOfSection(category),
      kind: 'section',
      order: order++
    })
    for (const card of category.cards) {
      docs.push({
        id: `card-${card.id}`,
        title: card.title,
        description: card.description,
        keywords: card.keywords,
        sectionId: category.id,
        sectionLabel: category.label,
        cardId: card.id,
        cardTitle: card.title,
        anchorId: anchorOfCard(card),
        kind: 'card',
        order: order++
      })
    }
  }
  for (const row of rows) {
    const category = categories.find((each) => each.id === row.sectionId)
    const card = category?.cards.find((each) => each.id === row.cardId)
    docs.push({
      id: `row-${row.id}`,
      title: row.title,
      description: row.description,
      keywords: row.keywords,
      sectionId: row.sectionId,
      sectionLabel: category?.label ?? row.sectionId,
      cardId: row.cardId,
      cardTitle: card?.title ?? null,
      anchorId: anchorOfRow(row),
      kind: 'row',
      order: order++
    })
  }
  return docs
}

export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchDoc[] = buildSettingsSearchIndex()

// Turkish İ lowercases to i + U+0307; drop the combining dot so plain-i queries still match.
export function foldSettingsSearchText(value: string): string {
  return value.toLowerCase().replaceAll('̇', '')
}

export function normalizeSettingsSearchQuery(query: string): string {
  return foldSettingsSearchText(query.trim())
}

const TITLE_TIER = { exact: 900, prefix: 800, substring: 700 } as const
const CARD_TITLE_TIER = { exact: 600, prefix: 550, substring: 500 } as const
const DESCRIPTION_TIER = { exact: 450, prefix: 400, substring: 350 } as const
const KEYWORD_TIER = { exact: 300, prefix: 250, substring: 200 } as const
const SECTION_TIER = { exact: 150, prefix: 120, substring: 100 } as const

type ScoreTier = { readonly exact: number; readonly prefix: number; readonly substring: number }

function scoreText(query: string, value: string | null | undefined, tier: ScoreTier): number {
  if (!value) return 0
  const folded = foldSettingsSearchText(value)
  if (folded === query) return tier.exact
  if (folded.startsWith(query)) return tier.prefix
  if (folded.includes(query)) return tier.substring
  return 0
}

function scoreValues(query: string, values: readonly string[], tier: ScoreTier): number {
  let best = 0
  for (const value of values) best = Math.max(best, scoreText(query, value, tier))
  return best
}

function kindBonus(kind: SettingsSearchDoc['kind']): number {
  if (kind === 'row') return 3
  if (kind === 'card') return 2
  return 1
}

// 每个词都必须在标题/说明/关键词/分类名里出现，避免长查询被单个常用词带偏。
function scoreDoc(query: string, doc: SettingsSearchDoc): number {
  const tokens = query.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return 0
  let total = 0
  for (const token of tokens) {
    const best = Math.max(
      scoreText(token, doc.title, TITLE_TIER),
      scoreText(token, doc.cardTitle, CARD_TITLE_TIER),
      scoreText(token, doc.description, DESCRIPTION_TIER),
      scoreValues(token, doc.keywords, KEYWORD_TIER),
      scoreText(token, doc.sectionLabel, SECTION_TIER)
    )
    if (best === 0) return 0
    total += best
  }
  // 完整查询直接命中标题时额外加分，让“主题”排在只提到主题的条目之前。
  const wholeTitle = scoreText(query, doc.title, TITLE_TIER)
  return total + (wholeTitle > 0 ? 200 : 0) + kindBonus(doc.kind)
}

// 把折叠后的匹配区间映射回原字符串；标题里出现大小写/İ 时高亮也不会错位。
export function settingsSearchTitleRange(title: string, query: string): SettingsSearchTitleRange | null {
  const needle = normalizeSettingsSearchQuery(query)
  if (!needle) return null
  let folded = ''
  const starts: number[] = []
  const ends: number[] = []
  let offset = 0
  for (const char of title) {
    const chunk = foldSettingsSearchText(char)
    for (let index = 0; index < chunk.length; index += 1) {
      starts.push(offset)
      ends.push(offset + char.length)
    }
    folded += chunk
    offset += char.length
  }
  const at = folded.indexOf(needle)
  if (at === -1) return null
  const start = starts[at]
  const end = ends[at + needle.length - 1]
  return start === undefined || end === undefined ? null : { start, end }
}

export function rankSettingsSearch(
  query: string,
  docs: readonly SettingsSearchDoc[] = SETTINGS_SEARCH_INDEX
): readonly SettingsSearchHit[] {
  const needle = normalizeSettingsSearchQuery(query)
  if (!needle) return []
  const hits: SettingsSearchHit[] = []
  for (const doc of docs) {
    const score = scoreDoc(needle, doc)
    if (score === 0) continue
    hits.push({ doc, score, titleRange: settingsSearchTitleRange(doc.title, needle) })
  }
  hits.sort((left, right) => right.score - left.score || left.doc.order - right.doc.order)
  return hits.slice(0, SETTINGS_SEARCH_LIMIT)
}

type InstanceAvailability = {
  readonly state: SettingsInstanceState
  readonly reason: string | null
}

function providerAvailability(provider: ModelProvider): InstanceAvailability {
  if (!provider.hasKey) return { state: 'unavailable', reason: '未配置密钥；填写密钥后才能使用' }
  const quota = provider.newApiQuota
  // 额度检查是 core 对该 Provider 最近一次的实际探测结果，失败/拒绝时说明这个实例当前不可靠。
  if (quota?.status === 'failed' || quota?.status === 'denied') {
    return { state: 'error', reason: quota.status === 'failed' ? '额度检查失败' : '额度检查被拒绝' }
  }
  if (provider.agents.length === 0) return { state: 'disabled', reason: '未启用给任何 Agent' }
  return { state: 'ready', reason: null }
}

function providerDescription(provider: ModelProvider, availability: InstanceAvailability): string {
  const base = `默认模型 ${provider.defaultModel}`
  if (availability.reason) return `${availability.reason} · ${base}`
  const agents = provider.agents.map((agent) => agentDescriptor(agent).label).join('、')
  return `${base} · 服务 ${agents}`
}

function providerKeywords(provider: ModelProvider): string[] {
  return [
    'provider',
    '模型',
    '服务商',
    'model',
    provider.name,
    provider.preset,
    provider.defaultModel,
    ...provider.agents,
    ...provider.agents.map((agent) => agentDescriptor(agent).label),
    ...provider.models.slice(0, 8).flatMap((model) => [model.id, model.label ?? '']),
    provider.hasKey ? '已配置密钥' : '未配置密钥'
  ].filter(Boolean)
}

function mcpTransportLabel(server: McpServer): string {
  if (server.transport.type === 'stdio') {
    const args = server.transport.args.length ? ` ${server.transport.args.join(' ')}` : ''
    return `stdio · ${server.transport.command}${args}`
  }
  return `HTTP · ${server.transport.url}`
}

function mcpAvailability(server: McpServer): InstanceAvailability {
  if (!server.enabled) return { state: 'disabled', reason: '已停用' }
  if (server.agents.length === 0) return { state: 'disabled', reason: '未启用给任何 Agent' }
  return { state: 'ready', reason: null }
}

function mcpDescription(server: McpServer, availability: InstanceAvailability): string {
  const transport = mcpTransportLabel(server)
  return availability.reason ? `${transport} · ${availability.reason}` : transport
}

function mcpKeywords(server: McpServer): string[] {
  return [
    'mcp',
    'server',
    '服务器',
    '工具',
    server.name,
    server.transport.type,
    ...(server.transport.type === 'stdio'
      ? [server.transport.command, ...server.transport.args]
      : [server.transport.url]),
    ...server.agents,
    ...server.agents.map((agent) => agentDescriptor(agent).label),
    server.enabled ? '已启用' : '已停用'
  ].filter(Boolean)
}

function accountTitle(account: AgentAccount): string {
  if (account.label) return account.label
  if (account.email) return account.email
  return account.id === DEFAULT_ACCOUNT ? '默认账号' : account.id
}

function accountAvailability(
  account: AgentAccount,
  active: boolean
): InstanceAvailability & { readonly active: boolean } {
  // core 记录的登录异常优先于“未登录”展示，用户能看到具体原因。
  if (account.loginNote) return { state: 'error', reason: account.loginNote, active }
  if (!account.signedIn) return { state: 'unavailable', reason: '未登录；在卡片内登录后可用', active }
  return { state: 'ready', reason: null, active }
}

function accountDescription(
  account: AgentAccount,
  active: boolean,
  availability: InstanceAvailability
): string {
  const agent = agentDescriptor(account.agent).label
  const role = active ? '当前账号' : '其他账号'
  const signIn = account.signedIn ? '已登录' : '未登录'
  const base = `${agent} · ${role} · ${signIn}`
  if (availability.reason) return `${base} · ${availability.reason}`
  return account.email ? `${base} · ${account.email}` : base
}

function accountKeywords(
  account: AgentAccount,
  active: boolean
): string[] {
  return [
    'account',
    '账号',
    '登录',
    account.agent,
    agentDescriptor(account.agent).label,
    account.id,
    account.email ?? '',
    account.plan ?? '',
    active ? '当前账号' : '其他账号',
    account.signedIn ? '已登录' : '未登录'
  ].filter(Boolean)
}

// 把 core 返回的动态实例展开成与静态设置同构的搜索文档；非 ready 的列表直接跳过，
// 加载失败不会影响静态设置项，也不会留下点不开的死结果。
export function buildDynamicSettingsSearchDocs(
  input: SettingsDynamicSearchInput,
  limit: number = SETTINGS_DYNAMIC_ENTRY_LIMIT
): readonly SettingsSearchDoc[] {
  const docs: SettingsSearchDoc[] = []
  const push = (doc: SettingsSearchDoc) => {
    if (docs.length < limit) docs.push(doc)
  }

  if (input.providers.status === 'ready') {
    for (const provider of input.providers.items) {
      const availability = providerAvailability(provider)
      push({
        id: `instance-provider-${provider.id}`,
        title: provider.name,
        description: providerDescription(provider, availability),
        keywords: providerKeywords(provider),
        sectionId: 'agent',
        sectionLabel: CATEGORY_BY_ID.agent.label,
        cardId: CARD_PROVIDERS.id,
        cardTitle: CARD_PROVIDERS.title,
        anchorId: settingsProviderAnchor(provider.id),
        kind: 'row',
        instance: { kind: 'provider', state: availability.state, reason: availability.reason },
        order: docs.length
      })
    }
  }

  if (input.mcpServers.status === 'ready') {
    for (const server of input.mcpServers.items) {
      const availability = mcpAvailability(server)
      push({
        id: `instance-mcp-${server.name}`,
        title: server.name,
        description: mcpDescription(server, availability),
        keywords: mcpKeywords(server),
        sectionId: 'extensions',
        sectionLabel: CATEGORY_BY_ID.extensions.label,
        cardId: CARD_MCP.id,
        cardTitle: CARD_MCP.title,
        anchorId: settingsMcpAnchor(server.name),
        kind: 'row',
        instance: { kind: 'mcp', state: availability.state, reason: availability.reason },
        order: docs.length
      })
    }
  }

  if (input.accounts.status === 'ready') {
    for (const account of input.accounts.accounts) {
      const activeId = input.accounts.active[account.agent] ?? DEFAULT_ACCOUNT
      const active = activeId === account.id
      const availability = accountAvailability(account, active)
      push({
        id: `instance-account-${account.agent}-${account.id}`,
        title: accountTitle(account),
        description: accountDescription(account, active, availability),
        keywords: accountKeywords(account, active),
        sectionId: 'agent',
        sectionLabel: CATEGORY_BY_ID.agent.label,
        cardId: CARD_ACCOUNTS.id,
        cardTitle: CARD_ACCOUNTS.title,
        anchorId: settingsAccountAnchor(account.agent, account.id),
        kind: 'row',
        instance: {
          kind: 'account',
          state: availability.state,
          reason: availability.reason,
          active
        },
        order: docs.length
      })
    }
  }

  return docs
}

// 静态索引与动态实例合并：按锚点去重（同一行只出现一次），动态条目排在静态条目之后，
// 并单独限流。搜索结果的上限仍由 rankSettingsSearch 统一裁剪。
export function mergeSettingsSearchIndex(
  staticDocs: readonly SettingsSearchDoc[],
  dynamicDocs: readonly SettingsSearchDoc[],
  limit: number = SETTINGS_DYNAMIC_ENTRY_LIMIT
): readonly SettingsSearchDoc[] {
  const docs = [...staticDocs]
  const seen = new Set(docs.map((doc) => doc.anchorId))
  let added = 0
  for (const doc of dynamicDocs) {
    if (added >= limit) break
    if (seen.has(doc.anchorId)) continue
    seen.add(doc.anchorId)
    // 静态目录长度会影响排序稳定性，动态条目的 order 在这里重新编号。
    docs.push({ ...doc, order: staticDocs.length + added })
    added += 1
  }
  return docs
}

const DYNAMIC_LIST_LABEL = {
  providers: 'Provider',
  mcpServers: 'MCP 服务器',
  accounts: 'Agent 账号'
} as const

// 搜索框下方的非阻塞提示：动态实例还在读取或读取失败时仍然可以搜静态设置。
export function settingsDynamicSearchNotice(input: SettingsDynamicSearchInput): string | null {
  const loading: string[] = []
  const failures: string[] = []
  for (const key of ['providers', 'mcpServers', 'accounts'] as const) {
    const list = input[key]
    if (list.status === 'loading') loading.push(DYNAMIC_LIST_LABEL[key])
    if (list.status === 'error') failures.push(`${DYNAMIC_LIST_LABEL[key]}：${list.message}`)
  }
  const parts: string[] = []
  if (loading.length) parts.push(`正在读取 ${loading.join('、')} 实例…`)
  if (failures.length) parts.push(`部分实例读取失败（${failures.join('；')}），仍可搜索设置项。`)
  return parts.length ? parts.join(' ') : null
}

// 搜索结果的深链目标：分类负责切页，anchorId 负责滚动、聚焦和高亮。
export type SettingsSearchTarget = {
  readonly sectionId: CategoryId
  readonly anchorId: string
}
export function resolveSettingsSearchTarget(doc: SettingsSearchDoc): SettingsSearchTarget {
  return { sectionId: doc.sectionId, anchorId: doc.anchorId }
}

export function settingsSearchSectionIds(hits: readonly SettingsSearchHit[]): CategoryId[] {
  const ids: CategoryId[] = []
  for (const hit of hits) {
    if (!ids.includes(hit.doc.sectionId)) ids.push(hit.doc.sectionId)
  }
  return ids
}

export function isCategoryId(value: string): value is CategoryId {
  return Object.prototype.hasOwnProperty.call(CATEGORY_BY_ID, value)
}
