import { z } from 'zod'
import { ConversationConfiguration } from './conversation'

// 批量问题拆分：用户一次提出多个问题时，核心先进行分类分组，用户确认后按组创建
// 子会话（沿用主会话的工作区与分支）或复用已有工作；子会话不新建 worktree。
// 这里的 schema 与校验规则同时供 core 和 desktop 使用，界面不重复实现“计划是否合法”的判断。

export const SPLIT_TITLE_MAX = 40
export const SPLIT_MAX_QUESTIONS = 100
export const SPLIT_MAX_GROUPS = 20
export const SPLIT_MAX_BRIEF = 4000
export const SPLIT_MAX_QUESTION_TEXT = 100000
export const SPLIT_DONE_MEANS_MAX = 600
export const SPLIT_PROJECT_BRIEF_MAX = 4000
export const SPLIT_MAX_PROJECT_OPTIONS = 30
export const SPLIT_MAX_EXISTING_WORK = 50

// 拆分来源：已存在的普通会话，或新聊天草稿（草稿还没有会话，需要由 core 先建主会话）。
export const ConversationSplitSource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('conversation'), id: z.string().uuid() }),
  z.object({
    kind: z.literal('draft'),
    configuration: ConversationConfiguration,
    // 与 conversations.create 的 allowBypass 含义一致；是否真正放行仍由权限模式决定。
    allowBypass: z.boolean().optional()
  })
])
export type ConversationSplitSource = z.infer<typeof ConversationSplitSource>

export const SplitQuestion = z.object({
  id: z.string().min(1).max(100),
  text: z.string().trim().min(1).max(SPLIT_MAX_QUESTION_TEXT)
})
export type SplitQuestion = z.infer<typeof SplitQuestion>

// 可分给分组的目标项目；worktreeAvailable 由 core 依据来源权限和项目计算。
export const SplitProjectOption = z.object({
  path: z.string().trim().min(1).max(4096),
  name: z.string().trim().min(1).max(200),
  worktreeAvailable: z.boolean(),
  worktreeReason: z.string().nullable()
})
export type SplitProjectOption = z.infer<typeof SplitProjectOption>

// 已存在的工作/会话：供分类模型和预览选择复用，避免为同一工作重复开会话或建 worktree。
export const SplitExistingWork = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(['conversation', 'task', 'worktree']),
  title: z.string().max(300),
  projectPath: z.string().nullable(),
  workspacePath: z.string().nullable(),
  branch: z.string().nullable(),
  state: z.string().max(60),
  // 关联 PR（如 #123 (open)）；没有或未知为空。仅作提示，不参与执行。
  pr: z.string().max(200).nullable().optional(),
  // 可直接作为追问目标的普通会话；任务/群聊等没有此值，只能复用其工作区路径。
  conversationId: z.string().uuid().nullable()
})
export type SplitExistingWork = z.infer<typeof SplitExistingWork>

// 项目级长期背景：由用户明确保存，可带版本并发校验；不会自动由模型写入。
export const SplitProjectBrief = z.object({
  projectPath: z.string().trim().min(1).max(4096),
  text: z.string().max(SPLIT_PROJECT_BRIEF_MAX),
  version: z.number().int().positive(),
  updatedAt: z.number(),
  // 最近一次保存来源（如界面保存）；仅用于展示与审计。
  source: z.string().max(80).nullable().optional()
})
export type SplitProjectBrief = z.infer<typeof SplitProjectBrief>

export const SplitGroup = z.object({
  id: z.string().min(1).max(100),
  title: z.string().trim().min(1).max(SPLIT_TITLE_MAX),
  questionIds: z.array(z.string().min(1).max(100)).min(1),
  // main：发送到原会话/新建的主会话；new：新建/复用独立工作。
  destination: z.enum(['main', 'new']),
  // 是否预期修改项目文件；仅用于界面提示，不再决定新建 worktree。
  needsCodeChange: z.boolean(),
  // shared：共享项目/主会话工作区；existing：复用已有工作区路径；
  // worktree 仅为兼容旧计划保留，校验时拒绝新子会话新建 worktree。
  workspace: z.enum(['shared', 'worktree', 'existing']),
  // 目标项目仓库路径；没有项目的会话为空字符串。
  projectPath: z.string().trim().max(4096).default(''),
  // 追问/续作时直接发送到该已有会话，不新建会话。
  existingConversationId: z.string().uuid().nullable().default(null),
  // workspace === 'existing' 时复用的已有工作区路径（如任务 worktree）。
  existingWorktreePath: z.string().trim().min(1).max(4096).nullable().default(null),
  // 该组完成的验收标准，子会话首条消息和摘要都据此检查。
  doneMeans: z.string().trim().max(SPLIT_DONE_MEANS_MAX).default('')
})
export type SplitGroup = z.infer<typeof SplitGroup>

export const SplitPlan = z.object({
  questions: z.array(SplitQuestion).min(1).max(SPLIT_MAX_QUESTIONS),
  groups: z.array(SplitGroup).min(1).max(SPLIT_MAX_GROUPS),
  // 本次批次传给新会话的公共背景摘要，用户可在预览中编辑。
  sharedBrief: z.string().max(SPLIT_MAX_BRIEF),
  // 初始计划是否值得拆分；为 false 时客户端直接走普通发送。
  needsSplit: z.boolean(),
  // 来源默认项目的 worktree 可用性（兼容字段）；分组项目详情见 projects。
  worktree: z.object({ available: z.boolean(), reason: z.string().nullable() }),
  // 可选的目标项目与可复用的已有工作。
  projects: z.array(SplitProjectOption).max(SPLIT_MAX_PROJECT_OPTIONS).default([]),
  existingWork: z.array(SplitExistingWork).max(SPLIT_MAX_EXISTING_WORK).default([]),
  // 来源主项目当前保存的长期背景；apply 时 core 按每组项目实时读取最新内容。
  projectBrief: SplitProjectBrief.nullable().default(null),
  // 来源快照指纹：plan 与 apply 之间来源变化时拒绝陈旧计划。
  sourceRevision: z.string().min(1).max(200)
})
export type SplitPlan = z.infer<typeof SplitPlan>

export const SPLIT_CHILD_STATES = [
  'pending',
  // 已发送、正在运行
  'sent',
  // 等待用户审批/回答问题（需要你）
  'waiting_approval',
  'waiting_answer',
  // 等待用量额度恢复后自动继续
  'waiting_quota',
  // 暂时读不到会话状态：保守显示，不推断失败
  'unknown',
  'done',
  'failed'
] as const
export const ConversationSplitChildState = z.enum(SPLIT_CHILD_STATES)
export type ConversationSplitChildState = z.infer<typeof ConversationSplitChildState>

export const SplitPendingRequest = z.object({
  kind: z.enum(['approval', 'question']),
  title: z.string(),
  requestId: z.string()
})
export type SplitPendingRequest = z.infer<typeof SplitPendingRequest>

export const ConversationSplitChild = z.object({
  id: z.string().uuid(),
  groupId: z.string(),
  title: z.string(),
  conversationId: z.string().uuid().nullable(),
  // pending：尚未成功发送（error 有值时表示上次失败，可重试）；sent：已发送等待回合结束；
  // waiting_*：等待用户或额度；unknown：状态暂时无法确认；done：已收到摘要；failed：回合失败。
  state: ConversationSplitChildState,
  // 需要用户处理的审批/提问（来自子会话当前等待的请求）。
  pendingRequest: SplitPendingRequest.nullable().default(null),
  // 等待原因（等待额度/讨论暂停/状态无法确认等）。
  waitReason: z.string().nullable().default(null),
  summary: z.string().nullable(),
  error: z.string().nullable()
})
export type ConversationSplitChild = z.infer<typeof ConversationSplitChild>

// 一次已成功发给主会话的整合请求；signature 对应当时各子会话的状态与摘要，
// 用于所有子会话结束或追问后判断是否需要再次自动整合，并避免重复发送。
export const ConversationSplitIntegration = z.object({
  at: z.number(),
  auto: z.boolean(),
  signature: z.string()
})
export type ConversationSplitIntegration = z.infer<typeof ConversationSplitIntegration>

export const ConversationSplitBatch = z.object({
  id: z.string().uuid(),
  parentConversationId: z.string().uuid(),
  ref: z.string().uuid(),
  createdAt: z.number(),
  // 每次批次变更递增；客户端写操作用 expectedVersion 做乐观并发校验。
  version: z.number().int().positive().default(1),
  main: z.object({
    groupId: z.string().nullable(),
    sent: z.boolean(),
    error: z.string().nullable()
  }),
  children: z.array(ConversationSplitChild),
  integration: ConversationSplitIntegration.nullable().default(null)
})
export type ConversationSplitBatch = z.infer<typeof ConversationSplitBatch>

export const SPLIT_EVENT_KINDS = [
  'created',
  'main-sent',
  'main-failed',
  'child-created',
  'child-sent',
  'child-follow-up',
  'child-waiting',
  'child-done',
  'child-failed',
  'child-removed',
  'retry',
  'integrate'
] as const
export const ConversationSplitEventKind = z.enum(SPLIT_EVENT_KINDS)
export type ConversationSplitEventKind = z.infer<typeof ConversationSplitEventKind>

export const ConversationSplitEvent = z.object({
  id: z.number().int().positive(),
  batchId: z.string().uuid(),
  at: z.number(),
  kind: ConversationSplitEventKind,
  actor: z.enum(['user', 'system']),
  childId: z.string().uuid().nullable(),
  conversationId: z.string().uuid().nullable(),
  detail: z.string().nullable()
})
export type ConversationSplitEvent = z.infer<typeof ConversationSplitEvent>

export const SplitFollowUpRoute = z.object({
  batchId: z.string().uuid(),
  version: z.number().int().positive(),
  childId: z.string().uuid(),
  conversationId: z.string().uuid(),
  title: z.string(),
  confidence: z.enum(['high', 'low']),
  reason: z.string().nullable()
})
export type SplitFollowUpRoute = z.infer<typeof SplitFollowUpRoute>

export function isSplitChildNeedsYou(state: ConversationSplitChildState): boolean {
  return state === 'waiting_approval' || state === 'waiting_answer'
}

export function isSplitChildActive(state: ConversationSplitChildState): boolean {
  return (
    state === 'sent' ||
    state === 'pending' ||
    state === 'waiting_approval' ||
    state === 'waiting_answer' ||
    state === 'waiting_quota' ||
    state === 'unknown'
  )
}

// 确定性条目提取：编号/列表/空行分段。核心分类和客户端启发式共用，
// 避免“客户端觉得要多问、core 却拆不出条目”的口径差异。
const LIST_MARKER = /^\s*(?:(?:\d{1,3}[.)、．]|[（(]\d{1,3}[）)]|[一二三四五六七八九十]{1,3}[、.．)）])(?!\d)\s*|[-*+•]\s+|[A-Za-z][.)]\s+)/
const FENCE = /^\s*(?:```|~~~)/

export function extractSplitQuestions(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  // 先确认正文里有没有列表标记（忽略代码围栏内的行），有标记时标记前的引导语不算问题条目。
  let hasMarkers = false
  let fenced = false
  for (const line of lines) {
    if (FENCE.test(line)) {
      fenced = !fenced
      continue
    }
    if (!fenced && LIST_MARKER.test(line)) {
      hasMarkers = true
      break
    }
  }
  const items: string[] = []
  let current: string[] = []
  let inFence = false
  let started = !hasMarkers
  const flush = () => {
    const joined = current.join('\n').trim()
    if (joined) items.push(joined)
    current = []
  }
  for (const line of lines) {
    if (inFence) {
      if (started) current.push(line)
      if (FENCE.test(line)) inFence = false
      continue
    }
    if (FENCE.test(line)) {
      inFence = true
      if (started) current.push(line)
      continue
    }
    if (hasMarkers) {
      const marker = LIST_MARKER.exec(line)
      if (marker) {
        flush()
        started = true
        current.push(line.slice(marker[0].length))
        continue
      }
      if (!line.trim()) {
        flush()
        continue
      }
      // 标记列表开始前的内容是引导语，忽略；开始后无标记的行视为上一条的续行。
      if (started && current.length > 0) current.push(line)
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    current.push(line)
  }
  flush()

  // 没有列表标记、以单行问句换行排列的输入（例如每题一行），也按行拆成候选条目。
  const only = items[0]
  if (items.length === 1 && only) {
    const rows = only
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    if (rows.length >= 2 && rows.every(hasQuestionCue)) return rows
  }
  return items
}

export function hasQuestionCue(text: string): boolean {
  return /[?？]|吗|呢|怎么|如何|为什么|为何|是否|能否|可否|可不可以|什么|哪些|哪个|哪里|多少|有没有|是不是|请问|\b(?:how|what|why|when|where|which|who|whom|whose|can|could|should|would|is|are|was|were|do|does|did)\b/i.test(
    text
  )
}

// 发送入口的启发式：明显是清单（>=3 条）或两条以上都带问句特征时才请求 core 生成拆分计划。
export function looksLikeMultipleQuestions(text: string): boolean {
  const items = extractSplitQuestions(text)
  if (items.length >= 3) return true
  if (items.length >= 2 && items.filter((item) => hasQuestionCue(item)).length >= 2) return true
  return false
}

// 计划校验：返回 null 表示合法，否则返回可供界面/日志使用的错误码。
export function checkSplitPlan(plan: SplitPlan): string | null {
  const parsed = SplitPlan.safeParse(plan)
  if (!parsed.success) return parsed.error.issues[0]?.message ?? 'invalid-plan'
  const value = parsed.data
  if (value.groups.length === 0) return 'no-groups'
  const questionIds = new Set<string>()
  for (const question of value.questions) {
    if (questionIds.has(question.id)) return 'duplicate-question'
    questionIds.add(question.id)
  }
  const projectPaths = new Set(value.projects.map((project) => project.path))
  const existingConversations = new Set(
    value.existingWork.flatMap((work) => (work.conversationId ? [work.conversationId] : []))
  )
  const existingWorkspaces = new Set(
    value.existingWork.flatMap((work) => (work.kind !== 'conversation' && work.workspacePath ? [work.workspacePath] : []))
  )
  const groupIds = new Set<string>()
  const assigned = new Map<string, string>()
  let mainGroups = 0
  for (const group of value.groups) {
    if (groupIds.has(group.id)) return 'duplicate-group'
    groupIds.add(group.id)
    if (group.questionIds.length === 0) return 'empty-group'
    if (group.destination === 'main') mainGroups += 1
    if (value.projects.length > 0) {
      if (!group.projectPath || !projectPaths.has(group.projectPath)) return 'unknown-project'
    } else if (group.projectPath !== '') {
      return 'unknown-project'
    }
    if (group.destination === 'main') {
      if (group.existingConversationId !== null || group.existingWorktreePath !== null) {
        return 'main-group-has-target'
      }
      if (group.workspace !== 'shared') return 'worktree-on-main'
    }
    if (group.existingConversationId !== null) {
      if (group.destination !== 'new') return 'main-group-has-target'
      if (!existingConversations.has(group.existingConversationId)) return 'unknown-existing-work'
      if (group.workspace !== 'shared' || group.existingWorktreePath !== null) {
        return 'existing-conversation-conflict'
      }
    }
    if (group.workspace === 'existing') {
      if (group.destination !== 'new') return 'existing-work-on-main'
      if (group.existingWorktreePath === null) return 'missing-existing-worktree'
      if (!existingWorkspaces.has(group.existingWorktreePath)) return 'unknown-existing-work'
    }
    if (group.workspace === 'worktree') {
      if (group.destination !== 'new') return 'worktree-on-main'
      if (group.existingConversationId !== null || group.existingWorktreePath !== null) {
        return 'worktree-conflict'
      }
      // 子会话必须沿用主会话的工作区与分支，不能为拆分另建分支。
      return 'worktree-not-allowed'
    }
    for (const questionId of group.questionIds) {
      if (!questionIds.has(questionId)) return 'unknown-question'
      if (assigned.has(questionId)) return 'question-in-multiple-groups'
      assigned.set(questionId, group.id)
    }
  }
  if (mainGroups > 1) return 'multiple-main-groups'
  for (const question of value.questions) {
    if (!assigned.has(question.id)) return 'question-unassigned'
  }
  return null
}
