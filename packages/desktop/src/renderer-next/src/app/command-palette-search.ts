import {
  type ConversationSearchMessage,
  type ProjectContentMatch,
  type ProjectFileMatch,
  type TaskStatus
} from '@antumi/protocol'
import { taskStatusLabel } from './task-board'

// 统一跳转面板的纯逻辑：候选来源、模糊匹配、分组、排序和“这一行会做什么”。
// 组件只负责取数据与执行副作用，排序与动作解析放在这里以便单测。

export type PaletteDockTab = 'turn' | 'files' | 'git' | 'terminal' | 'browser' | 'accept'
export type PaletteRowKind = 'action' | 'conversation' | 'task' | 'file' | 'content' | 'message' | 'settings'

// 面板里的固定操作沿用旧版入口，执行时再换成真实的 shell/RPC 调用。
export type PaletteCommand =
  | { readonly type: 'new-chat' }
  | { readonly type: 'new-task' }
  | { readonly type: 'review-guide'; readonly conversationId: string }
  | { readonly type: 'open-settings'; readonly section?: string }
  | { readonly type: 'toggle-theme' }
  | { readonly type: 'toggle-dock' }
  | { readonly type: 'open-dock-tab'; readonly tab: PaletteDockTab }
  | { readonly type: 'open-task-board' }

export type ActionCandidate = {
  readonly id: string
  readonly title: string
  readonly detail?: string
  readonly hint?: string
  readonly keywords?: readonly string[]
  readonly command: PaletteCommand
  /** 当前环境不能执行时的说明；保留在结果里，避免出现点了没反应的按钮。 */
  readonly disabledReason?: string
}

export type ConversationCandidate = {
  readonly id: string
  readonly title: string
  readonly project: string | null
  readonly updatedAt: number
  readonly archived: boolean
  readonly active: boolean
}

export type TaskCandidate = {
  readonly id: string
  readonly title: string
  readonly details: string
  readonly project: string | null
  readonly status: TaskStatus
  readonly updatedAt: number
  readonly conversationId: string | null
  readonly shortId: string
}

export type MessageCandidate = {
  readonly conversationId: string
  /** 同一会话的多条命中需要不同的行 id；旧搜索结果可以没有。 */
  readonly messageId?: string
  /** 要定位的聊天条目（该回合的用户消息）；旧 core 没有时退回按关键词查找。 */
  readonly itemId?: string | null
  readonly title: string
  readonly snippet: string
  readonly query: string
  readonly updatedAt: number
  readonly archived: boolean
  readonly message?: ConversationSearchMessage
}

export type SettingsCandidate = {
  readonly id: string
  readonly title: string
  readonly detail?: string
  readonly section: string
  readonly keywords?: readonly string[]
}

type PaletteRowBase = {
  readonly id: string
  readonly kind: PaletteRowKind
  readonly title: string
  readonly detail: string | null
  readonly score: number
  /** 有值时该行仍展示，但 Enter/点击只说明原因，不执行任何操作。 */
  readonly unavailableReason: string | null
}

export type PaletteActionRow = PaletteRowBase & {
  readonly kind: 'action'
  readonly hint: string | null
  readonly command: PaletteCommand
}

export type PaletteConversationRow = PaletteRowBase & {
  readonly kind: 'conversation'
  readonly conversationId: string
  readonly updatedAt: number
  readonly archived: boolean
}

export type PaletteTaskRow = PaletteRowBase & {
  readonly kind: 'task'
  readonly taskId: string
  readonly conversationId: string | null
  readonly status: TaskStatus
  readonly updatedAt: number
}

export type PaletteFileRow = PaletteRowBase & {
  readonly kind: 'file'
  readonly path: string
  readonly root: string
  readonly relative: string
}

export type PaletteContentRow = PaletteRowBase & {
  readonly kind: 'content'
  readonly path: string
  readonly root: string
  readonly relative: string
  readonly lineNumber: number
  readonly preview: string
}

export type PaletteMessageRow = PaletteRowBase & {
  readonly kind: 'message'
  readonly conversationId: string
  readonly query: string
  readonly itemId?: string | null
  readonly message?: ConversationSearchMessage
}

export type PaletteSettingsRow = PaletteRowBase & {
  readonly kind: 'settings'
  readonly section: string
}

export type PaletteRow =
  | PaletteActionRow
  | PaletteConversationRow
  | PaletteTaskRow
  | PaletteFileRow
  | PaletteContentRow
  | PaletteMessageRow
  | PaletteSettingsRow

export type PaletteSection = {
  readonly kind: PaletteRowKind
  readonly label: string
  readonly total: number
  readonly items: PaletteRow[]
}

// 动作解析后的副作用。组件按顺序执行；纯测试只用它核对“会打开什么”。
export type PaletteEffect =
  | { readonly type: 'open-conversation'; readonly conversationId: string }
  | { readonly type: 'open-task-board' }
  | { readonly type: 'open-file'; readonly path: string; readonly line?: number }
  | { readonly type: 'open-settings'; readonly section?: string }
  | {
      readonly type: 'find-in-chat'
      readonly conversationId: string
      readonly query: string
      readonly message?: ConversationSearchMessage
    }
  | { readonly type: 'reveal-message'; readonly conversationId: string; readonly itemId: string }
  | { readonly type: 'open-dock-tab'; readonly tab: PaletteDockTab }
  | { readonly type: 'run-command'; readonly command: PaletteCommand }

export const PALETTE_SECTION_LABELS: Record<PaletteRowKind, string> = {
  action: '操作',
  conversation: '会话',
  task: '任务',
  file: '文件',
  content: '文件内容',
  message: '消息',
  settings: '设置'
}

// 同分时固定顺序：命令优先，其次会话、任务，再是文件和消息。
const ROW_PRIORITY: Record<PaletteRowKind, number> = {
  action: 0,
  conversation: 1,
  task: 2,
  message: 3,
  file: 4,
  content: 5,
  settings: 6
}

export const MAX_ACTIONS = 14
export const MAX_ROWS_PER_SECTION = 6
export const MAX_ROWS = 30
const RECENT_LIMIT = 8

// 静态设置索引：标题与关键词取自设置页现有卡片，选中后统一打开设置。
export const PALETTE_SETTINGS: readonly SettingsCandidate[] = [
  {
    id: 'computer-use',
    title: '桌面控制',
    detail: '通用',
    section: 'general',
    keywords: ['computer', 'use', '桌面', '控制', '截图', '点击', '输入', '权限']
  },
  {
    id: 'shortcuts',
    title: '快捷键',
    detail: '快捷键',
    section: 'shortcuts',
    keywords: ['shortcut', 'keyboard', 'hotkey', 'keybinding', '快捷键', '键盘', '按键', '绑定', 'Ctrl', 'Enter']
  },
  {
    id: 'theme',
    title: '主题',
    detail: '外观',
    section: 'appearance',
    keywords: ['theme', 'appearance', 'dark', 'light', 'system', '主题', '外观', '深色', '浅色', '跟随系统']
  },
  {
    id: 'appearance-scope',
    title: '界面范围',
    detail: '外观',
    section: 'appearance',
    keywords: ['palette', '配色', '字体', '阅读', 'markdown', '终端', '字号', '外观']
  },
  {
    id: 'agent-cli',
    title: 'Agent CLI',
    detail: 'Agent',
    section: 'agent',
    keywords: ['agent', 'cli', 'install', 'terminal', 'version', '智能体', '安装', '版本', '终端', '登录']
  },
  {
    id: 'accounts',
    title: 'Agent 账号',
    detail: 'Agent',
    section: 'agent',
    keywords: ['account', 'login', 'sign', 'auto', 'switch', '账号', '登录', '切换', '额度']
  },
  {
    id: 'model-providers',
    title: '模型 Provider',
    detail: 'Agent',
    section: 'agent',
    keywords: ['provider', 'model', 'api', 'key', 'default', '模型', '服务商', '密钥', '默认']
  },
  {
    id: 'permission',
    title: '默认权限模式',
    detail: 'Agent',
    section: 'agent',
    keywords: ['permission', '权限', '默认', 'plan', '规划', '放行', 'confirm']
  },
  {
    id: 'mcp',
    title: 'MCP 服务器',
    detail: '扩展',
    section: 'extensions',
    keywords: ['mcp', 'server', 'tool', 'stdio', 'http', '环境变量', '请求头', '服务器']
  },
  {
    id: 'skills',
    title: '技能',
    detail: '扩展',
    section: 'extensions',
    keywords: ['skill', 'skills', 'repo', 'git', 'install', 'update', '技能', '仓库', '安装', '回滚']
  },
  {
    id: 'plugins',
    title: '插件',
    detail: '扩展',
    section: 'extensions',
    keywords: ['plugin', 'plugins', 'market', 'install', 'uninstall', '插件', '市场', '安装', '卸载']
  },
  {
    id: 'schedules',
    title: '定时',
    detail: '自动化',
    section: 'automation',
    keywords: ['schedule', 'timer', 'automation', 'task', '定时', '预约', '自动化', '任务']
  },
  {
    id: 'usage-dashboard',
    title: '用量与成本',
    detail: '用量',
    section: 'usage',
    keywords: ['usage', 'quota', 'cost', 'token', 'analytics', '用量', '额度', '成本', '统计']
  },
  {
    id: 'data-directory',
    title: '数据目录',
    detail: '诊断',
    section: 'diagnostics',
    keywords: ['data', 'home', 'folder', 'path', '数据', '目录', '路径', '文件夹']
  },
  {
    id: 'diagnostics',
    title: '诊断信息',
    detail: '诊断',
    section: 'diagnostics',
    keywords: ['diagnostics', 'debug', 'log', 'copy', '诊断', '调试', '日志', '复制']
  },
  {
    id: 'environment',
    title: '运行环境',
    detail: '诊断',
    section: 'diagnostics',
    keywords: ['environment', 'core', 'connection', 'feature', 'version', '环境', '连接', '能力', '版本']
  }
]

export function normalizePaletteQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ')
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 逐字按序出现即可算模糊命中；只在没有子串命中时兜底，避免把无关结果抬得太高。
function isSubsequence(needle: string, haystack: string): boolean {
  let at = 0
  for (const char of haystack) {
    if (char === needle[at]) at += 1
    if (at === needle.length) return true
  }
  return needle.length === 0
}

/** 文本对单个词的匹配等级：0 未命中，5 完全相同，4 前缀，3 词首，2 子串，1 按序模糊。 */
export function matchPaletteText(text: string, query: string): number {
  const needle = normalizePaletteQuery(query)
  if (!needle) return 0
  // 标题两端的空白不应影响“前缀命中”的判断。
  const hay = text.trim().toLowerCase().replace(/\s+/g, ' ')
  if (hay === needle) return 5
  if (hay.startsWith(needle)) return 4
  if (new RegExp(`(^|[\\s/_.\\-:·,，。])${escaped(needle)}`).test(hay)) return 3
  if (hay.includes(needle)) return 2
  return isSubsequence(needle, hay) ? 1 : 0
}

/** 多词查询要求每个词都命中；整串直接命中优先，否则取最弱的词作为下限。 */
export function matchPaletteScore(text: string, query: string): number {
  const needle = normalizePaletteQuery(query)
  if (!needle) return 0
  const words = needle.split(' ').filter(Boolean)
  if (words.length === 0) return 0
  const wordScores = words.map((word) => matchPaletteText(text, word))
  if (wordScores.some((score) => score === 0)) return 0
  const direct = matchPaletteText(text, needle)
  return Math.max(direct, Math.min(...wordScores))
}

type ScoredPart = { readonly text: string | null | undefined; readonly penalty: number }

// 标题权重最高；项目、说明、关键词略降，避免它们压过标题完全匹配的行。
function scoreParts(parts: readonly ScoredPart[], query: string): number {
  let best = 0
  for (const part of parts) {
    if (!part.text) continue
    const score = matchPaletteScore(part.text, query) - part.penalty
    if (score > best) best = score
  }
  return best
}

function baseName(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1)
  return name ?? path
}

function folderOf(relative: string): string {
  return relative.replace(/[\\/]?[^\\/]*$/, '')
}

function clip(text: string, max = 140): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > max ? `${single.slice(0, max - 1)}…` : single
}

function recency(row: PaletteRow): number {
  if (row.kind === 'conversation' || row.kind === 'task') return row.updatedAt
  return 0
}

type RankedRow = { readonly row: PaletteRow; readonly order: number }

function sortRanked(rows: readonly RankedRow[]): RankedRow[] {
  return [...rows].sort(
    (left, right) =>
      right.row.score - left.row.score ||
      recency(right.row) - recency(left.row) ||
      left.order - right.order ||
      left.row.title.localeCompare(right.row.title)
  )
}

function actionRow(candidate: ActionCandidate, score: number): PaletteActionRow {
  return {
    kind: 'action',
    id: `action:${candidate.id}`,
    title: candidate.title,
    detail: candidate.detail ?? null,
    score,
    unavailableReason: candidate.disabledReason ?? null,
    hint: candidate.hint ?? null,
    command: candidate.command
  }
}

function conversationRow(candidate: ConversationCandidate, score: number): PaletteConversationRow {
  return {
    kind: 'conversation',
    id: `conversation:${candidate.id}`,
    title: candidate.title,
    detail: candidate.project,
    score,
    unavailableReason: candidate.archived ? '已归档，先在侧栏恢复后才能打开' : null,
    conversationId: candidate.id,
    updatedAt: candidate.updatedAt,
    archived: candidate.archived
  }
}

function taskRow(candidate: TaskCandidate, score: number): PaletteTaskRow {
  const canOpenBoard = candidate.status === 'pending' || candidate.status === 'running'
  const unavailable =
    candidate.conversationId === null && !canOpenBoard ? '任务还没有可打开的会话' : null
  const detail = [taskStatusLabel[candidate.status], candidate.project, `#${candidate.shortId}`]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  return {
    kind: 'task',
    id: `task:${candidate.id}`,
    title: candidate.title,
    detail,
    score,
    unavailableReason: unavailable,
    taskId: candidate.id,
    conversationId: candidate.conversationId,
    status: candidate.status,
    updatedAt: candidate.updatedAt
  }
}

function fileRow(match: ProjectFileMatch, score: number): PaletteFileRow {
  return {
    kind: 'file',
    id: `file:${match.path}`,
    title: `${baseName(match.relative)}${match.kind === 'directory' ? '/' : ''}`,
    detail: match.relative,
    score,
    unavailableReason: null,
    path: match.path,
    root: match.root,
    relative: match.relative
  }
}

function contentRow(match: ProjectContentMatch, score: number): PaletteContentRow {
  return {
    kind: 'content',
    id: `content:${match.path}:${match.lineNumber}`,
    title: `${baseName(match.relative)}:${match.lineNumber}`,
    detail: clip(match.preview),
    score,
    unavailableReason: null,
    path: match.path,
    root: match.root,
    relative: match.relative,
    lineNumber: match.lineNumber,
    preview: match.preview
  }
}

function messageRow(candidate: MessageCandidate, score: number): PaletteMessageRow {
  return {
    kind: 'message',
    id: `message:${candidate.conversationId}:${candidate.messageId ?? ''}`,
    title: candidate.title,
    detail: clip(candidate.snippet),
    score,
    unavailableReason: candidate.archived ? '会话已归档，无法打开并定位消息' : null,
    conversationId: candidate.conversationId,
    query: candidate.query,
    ...(candidate.itemId ? { itemId: candidate.itemId } : {}),
    ...(candidate.message ? { message: candidate.message } : {})
  }
}

function settingsRow(candidate: SettingsCandidate, score: number): PaletteSettingsRow {
  return {
    kind: 'settings',
    id: `settings:${candidate.id}`,
    title: candidate.title,
    detail: candidate.detail ?? null,
    score,
    unavailableReason: null,
    section: candidate.section
  }
}

export type BuildPaletteSectionsInput = {
  readonly query: string
  readonly actions: readonly ActionCandidate[]
  readonly conversations: readonly ConversationCandidate[]
  readonly tasks: readonly TaskCandidate[]
  readonly files: readonly ProjectFileMatch[]
  readonly content: readonly ProjectContentMatch[]
  readonly messages: readonly MessageCandidate[]
  readonly settings: readonly SettingsCandidate[]
  readonly maxPerSection?: number
  readonly maxTotal?: number
}

function toSections(
  groups: readonly { readonly kind: PaletteRowKind; readonly rows: readonly RankedRow[] }[],
  maxPerSection: number,
  maxTotal: number
): PaletteSection[] {
  const sorted = groups
    .filter((group) => group.rows.length > 0)
    .sort(
      (left, right) =>
        (right.rows[0]?.row.score ?? 0) - (left.rows[0]?.row.score ?? 0) ||
        ROW_PRIORITY[left.kind] - ROW_PRIORITY[right.kind]
    )
  const sections: PaletteSection[] = []
  let budget = maxTotal
  for (const group of sorted) {
    if (budget <= 0) break
    const cap = group.kind === 'action' ? MAX_ACTIONS : maxPerSection
    const items = group.rows.slice(0, Math.min(cap, budget)).map((entry) => entry.row)
    if (items.length === 0) continue
    budget -= items.length
    sections.push({
      kind: group.kind,
      label: PALETTE_SECTION_LABELS[group.kind],
      total: group.rows.length,
      items
    })
  }
  return sections
}

// 空查询时给出“最近/正在用”的入口：动作、活跃会话、未结束任务。
function recentSections(input: BuildPaletteSectionsInput, maxPerSection: number, maxTotal: number): PaletteSection[] {
  const actions = input.actions
    .slice(0, MAX_ACTIONS)
    .map((candidate, order) => ({ row: actionRow(candidate, 0), order }))
  const conversations = input.conversations
    .filter((candidate) => !candidate.archived)
    .sort(
      (left, right) =>
        Number(right.active) - Number(left.active) ||
        right.updatedAt - left.updatedAt ||
        left.title.localeCompare(right.title)
    )
    .slice(0, RECENT_LIMIT)
    .map((candidate) => conversationRow(candidate, 0))
  const tasks = input.tasks
    .filter((candidate) => candidate.status !== 'done' && candidate.status !== 'abandoned')
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, RECENT_LIMIT)
    .map((candidate) => taskRow(candidate, 0))

  return toSections(
    [
      { kind: 'action', rows: actions },
      { kind: 'conversation', rows: conversations.map((row, order) => ({ row, order })) },
      { kind: 'task', rows: tasks.map((row, order) => ({ row, order })) }
    ],
    maxPerSection,
    maxTotal
  )
}

/** 统一跳转面板的全部结果：按匹配等级分区，区内按匹配、最近使用和原始顺序排序。 */
export function buildPaletteSections(input: BuildPaletteSectionsInput): PaletteSection[] {
  const maxPerSection = input.maxPerSection ?? MAX_ROWS_PER_SECTION
  const maxTotal = input.maxTotal ?? MAX_ROWS
  const needle = normalizePaletteQuery(input.query)
  if (!needle) return recentSections(input, maxPerSection, maxTotal)

  const actionRows = sortRanked(
    input.actions.flatMap((candidate, order) => {
      const score = scoreParts(
        [
          { text: candidate.title, penalty: 0 },
          { text: candidate.detail, penalty: 0.5 },
          ...(candidate.keywords ?? []).map((keyword) => ({ text: keyword, penalty: 0.5 }))
        ],
        needle
      )
      return score > 0 ? [{ row: actionRow(candidate, score), order }] : []
    })
  )

  const conversationRows = sortRanked(
    input.conversations.flatMap((candidate, order) => {
      const base = scoreParts(
        [
          { text: candidate.title, penalty: 0 },
          { text: candidate.project, penalty: 0.5 }
        ],
        needle
      )
      if (base === 0) return []
      const score =
        base + (candidate.active ? 0.25 : 0) - (candidate.archived ? 0.75 : 0)
      return score > 0 ? [{ row: conversationRow(candidate, score), order }] : []
    })
  )

  const taskRows = sortRanked(
    input.tasks.flatMap((candidate, order) => {
      const base = scoreParts(
        [
          { text: candidate.title, penalty: 0 },
          { text: candidate.project, penalty: 0.5 },
          { text: candidate.details, penalty: 0.75 },
          { text: candidate.shortId, penalty: 0.25 },
          { text: candidate.id, penalty: 0.75 }
        ],
        needle
      )
      if (base === 0) return []
      const score = base - (candidate.status === 'abandoned' ? 0.5 : 0)
      return score > 0 ? [{ row: taskRow(candidate, score), order }] : []
    })
  )

  const fileRows = sortRanked(
    input.files.flatMap((match, order) => {
      const score = scoreParts(
        [
          { text: baseName(match.relative), penalty: 0 },
          { text: match.relative, penalty: 0.5 },
          { text: match.path, penalty: 0.75 }
        ],
        needle
      )
      return score > 0 ? [{ row: fileRow(match, score), order }] : []
    })
  )

  const contentRows = sortRanked(
    input.content.flatMap((match, order) => {
      const score = scoreParts(
        [
          { text: match.preview, penalty: 0 },
          { text: match.relative, penalty: 0.5 },
          { text: match.path, penalty: 0.75 }
        ],
        needle
      )
      return score > 0 ? [{ row: contentRow(match, score), order }] : []
    })
  )

  const messageRows = sortRanked(
    input.messages.flatMap((candidate, order) => {
      const base = scoreParts(
        [
          { text: candidate.title, penalty: 0 },
          { text: candidate.snippet, penalty: 0.25 }
        ],
        needle
      )
      if (base === 0) return []
      const score = base - (candidate.archived ? 0.75 : 0)
      return score > 0 ? [{ row: messageRow(candidate, score), order }] : []
    })
  )

  const settingsRows = sortRanked(
    input.settings.flatMap((candidate, order) => {
      const score = scoreParts(
        [
          { text: candidate.title, penalty: 0 },
          { text: candidate.detail, penalty: 0.5 },
          // 设置面板通用叫法：输入“设置/settings”也能把具体条目列出来。
          { text: 'settings 设置', penalty: 1 },
          ...(candidate.keywords ?? []).map((keyword) => ({ text: keyword, penalty: 0.5 }))
        ],
        needle
      )
      return score > 0 ? [{ row: settingsRow(candidate, score), order }] : []
    })
  )

  return toSections(
    [
      { kind: 'action', rows: actionRows },
      { kind: 'conversation', rows: conversationRows },
      { kind: 'task', rows: taskRows },
      { kind: 'message', rows: messageRows },
      { kind: 'file', rows: fileRows },
      { kind: 'content', rows: contentRows },
      { kind: 'settings', rows: settingsRows }
    ],
    maxPerSection,
    maxTotal
  )
}

/** 把一行换算成可见副作用；不可用的行不产生任何操作。 */
export function paletteRowEffects(row: PaletteRow, query: string): PaletteEffect[] {
  if (row.unavailableReason) return []
  switch (row.kind) {
    case 'action':
      return [{ type: 'run-command', command: row.command }]
    case 'conversation':
      return [{ type: 'open-conversation', conversationId: row.conversationId }]
    case 'task': {
      if (row.conversationId) {
        const effects: PaletteEffect[] = [
          { type: 'open-conversation', conversationId: row.conversationId }
        ]
        // 待验收任务直接落到交付页签，和任务看板的行为一致。
        if (row.status === 'review') effects.push({ type: 'open-dock-tab', tab: 'accept' })
        return effects
      }
      // 还没有会话的待开始/进行中任务先打开任务看板，而不是给一个空操作。
      return [{ type: 'open-task-board' }]
    }
    case 'file':
      return [{ type: 'open-file', path: row.path }]
    case 'content':
      // 现有打开文件事件只认路径；同时带上行号，监听方以后可按行定位。
      return [{ type: 'open-file', path: row.path, line: row.lineNumber }]
    case 'message':
      return [
        { type: 'open-conversation', conversationId: row.conversationId },
        ...(row.itemId
          ? [{ type: 'reveal-message' as const, conversationId: row.conversationId, itemId: row.itemId }]
          : [{
              type: 'find-in-chat' as const,
              conversationId: row.conversationId,
              query: row.query || query.trim(),
              ...(row.message ? { message: row.message } : {})
            }])
      ]
    case 'settings':
      return [{ type: 'open-settings', section: row.section }]
  }
}
