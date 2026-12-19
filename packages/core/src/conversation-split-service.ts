import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  SPLIT_MAX_EXISTING_WORK,
  SPLIT_MAX_PROJECT_OPTIONS,
  canReuseConversation,
  checkSplitPlan,
  extractSplitQuestions,
  type AgentKind,
  type AgentProfile,
  type ChatItem,
  type Conversation,
  type ConversationConfiguration,
  type ConversationSplitBatch,
  type ConversationSplitChild,
  type ConversationSplitChildState,
  type ConversationSplitEvent,
  type ConversationSplitEventKind,
  type ConversationSplitSource,
  type SplitExistingWork,
  type SplitFollowUpRoute,
  type SplitGroup,
  type SplitPendingRequest,
  type SplitPlan,
  type SplitProjectBrief,
  type SplitProjectOption
} from '@antumi/protocol'
import {
  SPLIT_FALLBACK_TITLE,
  cleanSplitSummary,
  codePointSlice,
  composeGroupPrompt,
  composeSplitMessage,
  defaultDoneMeans,
  fallbackSplitPlan,
  followUpClassificationPrompt,
  parseFollowUpRoute,
  parseSplitPlan,
  splitClassificationPrompt,
  splitIntegratePrompt,
  splitSummaryExcerpt,
  splitSummaryPrompt,
  type SplitPlanContext
} from './conversation-split'
import type { ConversationSplitStore, SplitEventInput, StoredConversationSplit } from './conversation-split-store'
import { Rejection } from './rejection'

// 批量问题拆分服务：分类计划、目标项目/已有工作选择、幂等创建/发送、追问路由、
// 等待/需要你状态同步、批次事件时间线与摘要回传。
// 具体创建会话和发送消息由 rpc-handlers 注入，复用现有权限、队列、worktree 和启动逻辑。

type SplitChats = {
  get(id: string): Conversation
  configuration(id: string): ConversationConfiguration
  allowsBypass(id: string): boolean
  stageChatItems(id: string, stageId: string): ChatItem[]
  latestStageId?(id: string): string | null
}

type SplitProfiles = { get(id: string): AgentProfile | undefined }

// 拆分出的主/子会话都沿用来源配置的工作区，不提供新建 worktree 选项。
export type CreateSplitConversation = (input: {
  configuration: ConversationConfiguration
  allowBypass: boolean
  title?: string
}) => Promise<Conversation>

export type SendSplitMessage = (input: { id: string; text: string; ref: string; queue: boolean }) => Promise<void>

export type AskSplitQuick = (input: {
  agent: AgentKind
  prompt: string
  conversationId: string | null
  providerId: string | null
}) => Promise<string>

export type ConversationSplitDeps = {
  store: ConversationSplitStore
  chats: SplitChats
  profiles?: SplitProfiles
  ask: AskSplitQuick
  createConversation: CreateSplitConversation
  sendMessage: SendSplitMessage
  changed: (batch: ConversationSplitBatch) => void
  // 已登记/最近项目，用于给分组选择其他项目。
  registeredProjects?: () => readonly string[]
  // 已有工作/会话目录（普通会话、任务 worktree 等），用于复用而不是重复创建。
  existingWork?: () => readonly SplitExistingWork[]
  now?: () => number
}

type ResolvedSource = {
  kind: 'conversation' | 'draft'
  agent: AgentKind
  configuration: ConversationConfiguration
  profile?: AgentProfile
  conversationId: string | null
  providerId: string | null
  allowBypass: boolean
  readOnlyWorkspace: boolean
}

type EventSpec = Omit<SplitEventInput, 'at'>

const SPLIT_LIST_EVENT_LIMIT = 200

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// 由批次和组生成稳定的发送 ref，重试时 core 的发送去重可以识别同一条消息。
function stableRef(...parts: string[]): string {
  const hex = createHash('sha256').update(parts.join('\n')).digest('hex')
  const variant = ((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function questionTexts(plan: SplitPlan, group: SplitGroup): string[] {
  const byId = new Map(plan.questions.map((question) => [question.id, question.text]))
  return group.questionIds.flatMap((id) => {
    const text = byId.get(id)
    return text ? [text] : []
  })
}

function questionSignature(plan: SplitPlan, group: SplitGroup): string {
  return questionTexts(plan, group)
    .map((text) => text.replace(/\s+/g, ' ').trim().toLowerCase())
    .sort()
    .join('\n')
}

function splittable(conversation: Conversation): boolean {
  return (
    canReuseConversation(conversation) &&
    conversation.surface !== 'terminal' &&
    conversation.archivedAt == null &&
    conversation.source == null &&
    conversation.autoInvestigationId == null &&
    conversation.preparing == null
  )
}

function worktreeAvailabilityFor(
  resolved: Pick<ResolvedSource, 'profile' | 'readOnlyWorkspace' | 'configuration'>,
  hasProject: boolean
): { available: boolean; reason: string | null } {
  if (!hasProject) return { available: false, reason: '没有项目，无法创建 worktree' }
  if (resolved.profile?.capability === 'readOnly' || resolved.readOnlyWorkspace) {
    return { available: false, reason: '当前会话是只读模式，不能创建 worktree' }
  }
  const mode = resolved.configuration.permissionMode
  if (mode === 'plan' || mode === 'readOnly') {
    return { available: false, reason: '当前权限模式只读，不能创建 worktree' }
  }
  return { available: true, reason: null }
}

function sourceRevisionOf(resolved: ResolvedSource): string {
  const config = resolved.configuration
  return createHash('sha256')
    .update(
      JSON.stringify({
        kind: resolved.kind,
        conversationId: resolved.conversationId,
        agent: resolved.agent,
        configuration: {
          agent: config.agent,
          projectPaths: [...config.projectPaths],
          modelProvider: config.modelProvider ?? null,
          profileId: config.profileId ?? null,
          account: config.account ?? null,
          permissionMode: config.permissionMode ?? null,
          model: config.model ?? null,
          effort: config.effort ?? null
        },
        allowBypass: resolved.allowBypass,
        readOnlyWorkspace: resolved.readOnlyWorkspace
      })
    )
    .digest('hex')
    .slice(0, 40)
}

function lastAssistantText(items: readonly ChatItem[]): string {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.kind === 'assistant' && item.text.trim()) return item.text
  }
  return ''
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

export class ConversationSplitService {
  private readonly now: () => number
  // 正在生成摘要的子会话，避免重复事件并发触发两次摘要请求。
  private readonly observing = new Set<string>()
  // 每个批次同一时间只跑一个后台创建/发送流程，避免重复建会话或并发写版本。
  private readonly fulfilling = new Map<string, Promise<StoredConversationSplit>>()
  // 每个批次同一时间只发送一条整合请求，自动与手动整合不会并发重复。
  private readonly integrating = new Map<string, Promise<void>>()

  constructor(private readonly deps: ConversationSplitDeps) {
    this.now = deps.now ?? Date.now
  }

  async sourceRevision(source: ConversationSplitSource): Promise<string> {
    return sourceRevisionOf(this.resolveSource(source))
  }

  async plan(source: ConversationSplitSource, text: string): Promise<SplitPlan> {
    const resolved = this.resolveSource(source)
    const catalog = this.buildCatalog(resolved)
    const items = extractSplitQuestions(text)
    const usableItems = items.length >= 2 ? items : null
    const primary = catalog.projects[0]
    const worktree = primary
      ? { available: primary.worktreeAvailable, reason: primary.worktreeReason }
      : { available: false, reason: '没有项目，无法创建 worktree' }
    const primaryPath = resolved.configuration.projectPaths[0] ?? ''
    const projectBrief = primaryPath ? this.deps.store.getBrief(primaryPath) : null
    const context: SplitPlanContext = {
      sourceKind: resolved.kind,
      originalText: text,
      worktree,
      items: usableItems,
      projects: catalog.projects,
      existingWork: catalog.existingWork,
      projectBrief,
      sourceRevision: sourceRevisionOf(resolved),
      defaultProjectPath: primaryPath
    }
    const prompt = splitClassificationPrompt({
      text,
      items: usableItems,
      sourceKind: resolved.kind,
      projects: catalog.projects,
      existingWork: catalog.existingWork,
      projectBrief
    })
    try {
      const raw = await this.deps.ask({
        agent: resolved.agent,
        prompt,
        conversationId: resolved.conversationId,
        providerId: resolved.providerId
      })
      return parseSplitPlan(raw, context)
    } catch (error) {
      if (
        error instanceof Rejection &&
        ['quick-unsupported', 'model-provider-small-jobs-off', 'model-provider-unavailable'].includes(error.reason)
      ) {
        throw error
      }
      return fallbackSplitPlan(context)
    }
  }

  async apply(input: {
    ref: string
    source: ConversationSplitSource
    plan: SplitPlan
  }): Promise<ConversationSplitBatch> {
    const existing = this.deps.store.byRef(input.ref)
    if (existing) return this.continueExisting(existing)

    const resolved = this.resolveSource(input.source)
    const revision = sourceRevisionOf(resolved)
    if (input.plan.sourceRevision !== revision) {
      throw new Rejection('split-plan-stale', '会话或配置已变化，请重新生成分组预览')
    }
    const catalog = this.buildCatalog(resolved)
    const primaryPath = resolved.configuration.projectPaths[0] ?? ''
    const projectBrief = primaryPath ? this.deps.store.getBrief(primaryPath) : null
    const primary = catalog.projects[0]
    const worktree = primary
      ? { available: primary.worktreeAvailable, reason: primary.worktreeReason }
      : { available: false, reason: '没有项目，无法创建 worktree' }
    const normalized = this.normalizePlanForApply(
      input.plan,
      resolved,
      { ...catalog, projectBrief },
      worktree,
      revision
    )
    const invalid = checkSplitPlan(normalized)
    if (invalid) throw new Rejection('split-plan-invalid', invalid)
    const parentSourceId = resolved.conversationId
    this.assertNoDuplicateGroups(normalized, parentSourceId)
    const mainGroup = normalized.groups.find((group) => group.destination === 'main') ?? null

    let parentId: string
    if (resolved.kind === 'conversation') {
      if (!parentSourceId) throw new Rejection('split-unsupported', '这个会话不支持拆分')
      parentId = parentSourceId
    } else {
      const created = await this.deps.createConversation({
        configuration: resolved.configuration,
        allowBypass: resolved.allowBypass,
        title: mainGroup?.title ?? SPLIT_FALLBACK_TITLE
      })
      parentId = created.id
      // 以建好的主会话配置为准，确保子会话继承的是最终落库的权限、模型和项目。
      const configuration = this.deps.chats.configuration(parentId)
      const profile = configuration.profileId ? this.deps.profiles?.get(configuration.profileId) : undefined
      resolved.configuration = configuration
      resolved.profile = profile
      resolved.conversationId = parentId
      resolved.providerId = configuration.modelProvider ?? null
      resolved.allowBypass = this.deps.chats.allowsBypass(parentId)
    }

    const batch: ConversationSplitBatch = {
      id: randomUUID(),
      parentConversationId: parentId,
      ref: input.ref,
      createdAt: this.now(),
      version: 1,
      main: { groupId: mainGroup?.id ?? null, sent: mainGroup === null, error: null },
      children: normalized.groups
        .filter((group) => group.destination === 'new')
        .map((group) => ({
          id: randomUUID(),
          groupId: group.id,
          title: group.title,
          conversationId: group.existingConversationId,
          state: 'pending',
          pendingRequest: null,
          waitReason: null,
          summary: null,
          error: null
        })),
      integration: null
    }
    const record: StoredConversationSplit = { batch, plan: normalized }
    this.deps.store.save(record)
    this.deps.store.addEvent(batch.id, {
      at: this.now(),
      kind: 'created',
      actor: 'user',
      detail: `${normalized.groups.length} 个分组，${batch.children.length} 个新子任务`
    })
    this.deps.changed(batch)
    // 创建会话和启动 Agent 可能耗时数十秒；先返回批次，让界面关闭预览并显示进度，
    // 后续每步状态与错误通过 changed 通知和 splitList 持续同步。
    this.startFulfill(record)
    return batch
  }

  list(parentId: string): ConversationSplitBatch[] {
    this.deps.chats.get(parentId)
    const batches = this.deps.store.listByParent(parentId)
    for (const record of batches) {
      for (const child of record.batch.children) {
        if (!child.conversationId) continue
        if (child.state === 'pending' && child.error !== null) continue
        try {
          this.syncFromConversation(this.deps.chats.get(child.conversationId))
        } catch {
          this.markUnknown(record.batch.id, child.id, '状态无法确认，稍后重试')
        }
      }
      this.backfillLegacyIntegration(record.batch.id)
    }
    return this.deps.store.listByParent(parentId).map((record) => record.batch)
  }

  events(batchId: string): ConversationSplitEvent[] {
    if (!this.deps.store.get(batchId)) throw new Rejection('split-batch-not-found', '拆分记录不存在')
    return this.deps.store.events(batchId, SPLIT_LIST_EVENT_LIMIT)
  }

  briefGet(projectPath: string): SplitProjectBrief | null {
    return this.deps.store.getBrief(projectPath.trim())
  }

  briefSave(
    projectPath: string,
    text: string,
    expectedVersion: number | null | undefined,
    source?: string
  ): SplitProjectBrief {
    return this.deps.store.saveBrief(projectPath.trim(), text, expectedVersion, source ?? null)
  }

  // 面板上的“重试未发送”：只续传失败/未发送的组，已成功的组不重复创建或发送。
  async retry(ref: string, expectedVersion?: number): Promise<ConversationSplitBatch> {
    const existing = this.deps.store.byRef(ref)
    if (!existing) throw new Rejection('split-batch-not-found', '拆分记录不存在')
    if (expectedVersion !== undefined && existing.batch.version !== expectedVersion) {
      throw new Rejection('split-batch-stale', '拆分状态已更新，请刷新面板后重试')
    }
    const pending =
      existing.batch.children.some((child) => child.state === 'pending') ||
      (existing.batch.main.groupId !== null && !existing.batch.main.sent)
    if (!pending) return existing.batch
    if (this.fulfilling.has(existing.batch.id)) return existing.batch
    const recorded =
      this.recordOnly(existing.batch.id, [{ kind: 'retry', actor: 'user', detail: '重试未发送的组' }]) ?? existing
    // 重试同样在后台执行，界面立即回到批次面板显示每个子会话的进度。
    this.startFulfill(recorded)
    return recorded.batch
  }

  private continueExisting(record: StoredConversationSplit): ConversationSplitBatch {
    const latest = this.deps.store.get(record.batch.id) ?? record
    const pending =
      latest.batch.children.some((child) => child.state === 'pending') ||
      (latest.batch.main.groupId !== null && !latest.batch.main.sent)
    if (pending) this.startFulfill(latest)
    return latest.batch
  }

  // 等待当前进行中的后台创建/发送与整合结束；指定批次时只等该批次。
  async whenIdle(batchId?: string): Promise<void> {
    if (batchId) {
      while (true) {
        const running = [this.fulfilling.get(batchId), this.integrating.get(batchId)].filter(Boolean)
        if (running.length === 0) return
        await Promise.allSettled(running)
      }
    }
    while (this.fulfilling.size > 0 || this.integrating.size > 0) {
      await Promise.allSettled([...this.fulfilling.values(), ...this.integrating.values()])
    }
  }

  // 判断新消息是否应作为已有拆分子会话的追问：只读，不发送。
  async followUpPlan(parentId: string, text: string): Promise<SplitFollowUpRoute | null> {
    const conversation = this.deps.chats.get(parentId)
    if (conversation.channel || conversation.surface === 'terminal') return null
    const candidates: Array<{
      batchId: string
      version: number
      child: ConversationSplitChild
      group: SplitGroup | undefined
      plan: SplitPlan
    }> = []
    const seen = new Set<string>()
    for (const record of this.deps.store.listByParent(parentId)) {
      for (const child of record.batch.children) {
        if (!child.conversationId || seen.has(child.conversationId)) continue
        if (child.state === 'pending' && child.error !== null) continue
        seen.add(child.conversationId)
        candidates.push({
          batchId: record.batch.id,
          version: record.batch.version,
          child,
          group: record.plan.groups.find((group) => group.id === child.groupId),
          plan: record.plan
        })
        if (candidates.length >= 20) break
      }
      if (candidates.length >= 20) break
    }
    if (candidates.length === 0) return null
    const prompt = followUpClassificationPrompt(
      text,
      candidates.map(({ child, group, plan }) => ({
        title: child.title,
        questions: group ? questionTexts(plan, group) : [],
        doneMeans: group?.doneMeans ?? '',
        state: child.state,
        summary: child.state === 'done' ? child.summary : null
      }))
    )
    let raw: string
    try {
      raw = await this.deps.ask({
        agent: conversation.agent,
        prompt,
        conversationId: parentId,
        providerId: conversation.modelProvider ?? null
      })
    } catch {
      return null
    }
    const parsed = parseFollowUpRoute(raw, candidates.length)
    if (!parsed) return null
    const target = candidates[parsed.index]
    if (!target?.child.conversationId) return null
    return {
      batchId: target.batchId,
      version: target.version,
      childId: target.child.id,
      conversationId: target.child.conversationId,
      title: target.child.title,
      confidence: parsed.confidence,
      reason: parsed.reason
    }
  }

  // 把追问发送到指定子会话，并恢复其进行中状态以便下一轮完成后重新摘要。
  async followUpSend(input: {
    parentId: string
    childId: string
    text: string
    ref?: string
    expectedVersion?: number
  }): Promise<ConversationSplitBatch> {
    const parent = this.deps.chats.get(input.parentId)
    if (parent.channel || parent.surface === 'terminal') {
      throw new Rejection('split-unsupported', '这个会话不支持追问路由')
    }
    const batches = this.deps.store.listByParent(input.parentId)
    const found = batches
      .map((record) => ({
        record,
        child: record.batch.children.find((child) => child.id === input.childId)
      }))
      .find((entry) => entry.child)
    if (!found?.child) throw new Rejection('split-child-not-found', '找不到对应的子会话')
    if (input.expectedVersion !== undefined && found.record.batch.version !== input.expectedVersion) {
      throw new Rejection('split-batch-stale', '拆分状态已更新，请刷新面板后重试')
    }
    const conversationId = found.child.conversationId
    if (!conversationId) throw new Rejection('split-child-not-found', '该子项没有可追问的会话')
    try {
      this.deps.chats.get(conversationId)
    } catch {
      throw new Rejection('split-child-missing', '子会话已不存在')
    }
    const ref = input.ref ?? randomUUID()
    await this.deps.sendMessage({ id: conversationId, text: input.text, ref, queue: true })
    const preview = codePointSlice(input.text.replace(/\s+/g, ' ').trim(), 120)
    this.patchChild(
      found.record.batch.id,
      input.childId,
      { state: 'sent', error: null, pendingRequest: null, waitReason: null },
      () => [{ kind: 'child-follow-up', actor: 'user', detail: preview }]
    )
    return this.deps.store.get(found.record.batch.id)?.batch ?? found.record.batch
  }

  // 从会话事件同步子会话的等待状态（审批/提问/额度）与运行状态。
  observeConversation(conversation: Conversation): void {
    this.syncFromConversation(conversation)
  }

  private syncFromConversation(conversation: Conversation): void {
    const record = this.deps.store.byChildConversation(conversation.id)
    if (!record) return
    const child = record.batch.children.find((each) => each.conversationId === conversation.id)
    if (!child) return
    if (child.state === 'pending') return
    const wait = this.waitingStatusOf(conversation)
    if (wait) {
      if (
        child.state === wait.state &&
        isDeepStrictEqual(child.pendingRequest, wait.pendingRequest) &&
        child.waitReason === wait.waitReason
      ) {
        return
      }
      this.patchChild(
        record.batch.id,
        child.id,
        {
          state: wait.state,
          pendingRequest: wait.pendingRequest,
          waitReason: wait.waitReason,
          error: null
        },
        (_child, next) => [
          {
            kind: 'child-waiting',
            actor: 'system',
            detail: wait.pendingRequest?.title ?? wait.waitReason ?? next.state
          }
        ]
      )
      return
    }
    if (child.state === 'unknown') {
      if (conversation.lastTurn) {
        this.observeTurn(conversation.id, conversation.lastTurn.stageId, conversation.lastTurn.state)
      } else if (conversation.chat?.turn !== 'running' && conversation.starting !== true) {
        this.patchChild(
          record.batch.id,
          child.id,
          { state: 'sent', pendingRequest: null, waitReason: null, error: null },
          () => [{ kind: 'child-sent', actor: 'system', detail: '恢复可读' }]
        )
      }
      return
    }
    const active = conversation.starting === true || conversation.chat?.turn === 'running'
    if (active && child.state !== 'sent') {
      this.patchChild(
        record.batch.id,
        child.id,
        { state: 'sent', pendingRequest: null, waitReason: null, error: null },
        () => [{ kind: 'child-sent', actor: 'system', detail: '恢复运行' }]
      )
    }
  }

  private waitingStatusOf(
    conversation: Conversation
  ): { state: ConversationSplitChildState; pendingRequest: SplitPendingRequest | null; waitReason: string | null } | null {
    const request = conversation.chat?.request
    if (request) {
      const kind = request.kind === 'approval' ? 'approval' : 'question'
      return {
        state: kind === 'approval' ? 'waiting_approval' : 'waiting_answer',
        pendingRequest: { kind, title: request.title, requestId: request.requestId },
        waitReason: null
      }
    }
    const active = conversation.starting === true || conversation.chat?.turn === 'running'
    const stageId = conversation.lastTurn?.stageId ?? this.deps.chats.latestStageId?.(conversation.id) ?? null
    if (!active && stageId) {
      const items = this.deps.chats.stageChatItems(conversation.id, stageId)
      for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index]
        if (item?.kind !== 'usageLimit') continue
        if (item.status === 'waiting' || item.status === 'retrying') {
          return {
            state: 'waiting_quota',
            pendingRequest: null,
            waitReason: item.message?.trim() || '等待用量额度恢复后继续'
          }
        }
        break
      }
    }
    if (conversation.chat?.turn === 'awaiting' && !request) {
      return { state: 'waiting_answer', pendingRequest: null, waitReason: '等待你的回复' }
    }
    return null
  }

  private markUnknown(batchId: string, childId: string, reason: string): void {
    const latest = this.deps.store.get(batchId)
    const child = latest?.batch.children.find((each) => each.id === childId)
    if (!child || child.state === 'done' || child.state === 'failed' || child.state === 'unknown') return
    this.patchChild(batchId, childId, { state: 'unknown', waitReason: reason }, () => [
      { kind: 'child-waiting', actor: 'system', detail: reason }
    ])
  }

  // 子会话首轮/后续回合结束（由 main 的 chatItems 事件调用）；每个新回合完成后更新摘要。
  observeTurn(conversationId: string, stageId: string, state: 'completed' | 'interrupted' | 'failed'): void {
    if (this.observing.has(conversationId)) return
    const record = this.deps.store.byChildConversation(conversationId)
    if (!record) return
    const child = record.batch.children.find((each) => each.conversationId === conversationId)
    if (!child) return
    if (child.state === 'done' || child.state === 'failed') return
    if (state !== 'completed') {
      let conversation: Conversation | null = null
      try {
        conversation = this.deps.chats.get(conversationId)
      } catch {
        conversation = null
      }
      const wait = conversation ? this.waitingStatusOf(conversation) : null
      if (wait) {
        this.patchChild(
          record.batch.id,
          child.id,
          { state: wait.state, pendingRequest: wait.pendingRequest, waitReason: wait.waitReason, error: null },
          () => [{ kind: 'child-waiting', actor: 'system', detail: wait.pendingRequest?.title ?? wait.waitReason ?? wait.state }]
        )
        return
      }
      if (!conversation) {
        this.markUnknown(record.batch.id, child.id, '状态无法确认，稍后重试')
        return
      }
      const error = `子会话回合结束：${state}`
      this.patchChild(record.batch.id, child.id, { state: 'failed', error, pendingRequest: null, waitReason: null }, () => [
        { kind: 'child-failed', actor: 'system', detail: error }
      ])
      this.maybeAutoIntegrate(record.batch.id)
      return
    }
    this.observing.add(conversationId)
    void this.summarizeChild(record.batch.id, child.id, conversationId, stageId).finally(() => {
      this.observing.delete(conversationId)
    })
  }

  private async summarizeChild(batchId: string, childId: string, conversationId: string, stageId: string): Promise<void> {
    const record = this.deps.store.get(batchId)
    if (!record) return
    const child = record.batch.children.find((each) => each.id === childId)
    if (!child) return
    let conversation: Conversation
    try {
      conversation = this.deps.chats.get(conversationId)
    } catch {
      this.markUnknown(batchId, childId, '状态无法确认，稍后重试')
      return
    }
    const answer = lastAssistantText(this.deps.chats.stageChatItems(conversationId, stageId))
    if (!answer.trim()) {
      const error = '子会话没有返回内容'
      this.patchChild(batchId, childId, { state: 'failed', error, pendingRequest: null, waitReason: null }, () => [
        { kind: 'child-failed', actor: 'system', detail: error }
      ])
      this.maybeAutoIntegrate(batchId)
      return
    }
    const group = record.plan.groups.find((each) => each.id === child.groupId)
    let summary: string | null = null
    try {
      const raw = await this.deps.ask({
        agent: conversation.agent,
        prompt: splitSummaryPrompt(child.title, answer, group?.doneMeans ?? ''),
        conversationId,
        providerId: conversation.modelProvider ?? null
      })
      summary = cleanSplitSummary(raw)
    } catch {
      summary = null
    }
    if (!summary) summary = splitSummaryExcerpt(answer)
    if (!summary) {
      const error = '子会话没有可用的结论摘要'
      this.patchChild(batchId, childId, { state: 'failed', error }, () => [
        { kind: 'child-failed', actor: 'system', detail: error }
      ])
      this.maybeAutoIntegrate(batchId)
      return
    }
    const latest = this.deps.store.byChildConversation(conversationId)
    if (!latest) return
    const current = latest.batch.children.find((each) => each.id === childId)
    if (!current) return
    this.patchChild(
      batchId,
      childId,
      { state: 'done', summary, error: null, pendingRequest: null, waitReason: null },
      () => [{ kind: 'child-done', actor: 'system', detail: codePointSlice(summary, 120) }]
    )
    this.maybeAutoIntegrate(batchId)
  }

  private integrationEntries(record: StoredConversationSplit): {
    title: string
    state: ConversationSplitChildState
    summary: string | null
    error: string | null
  }[] {
    return record.batch.children.map((child) => {
      const group = record.plan.groups.find((each) => each.id === child.groupId)
      return {
        title: group ? `${child.title}（${questionTexts(record.plan, group).join(' / ')}）` : child.title,
        state: child.state,
        summary: child.state === 'done' ? child.summary : null,
        error: child.error
      }
    })
  }

  private integrationSignature(batch: ConversationSplitBatch): string {
    return createHash('sha256')
      .update(
        JSON.stringify(
          batch.children.map((child) => ({
            id: child.id,
            state: child.state,
            summary: child.summary,
            error: child.error
          }))
        )
      )
      .digest('hex')
  }

  private allChildrenSettled(batch: ConversationSplitBatch): boolean {
    return (
      batch.children.length > 0 &&
      batch.children.every((child) => child.state === 'done' || child.state === 'failed')
    )
  }

  // 旧批次没有 integration 字段时，从事件顺序找最后一次结果之后的整合请求。
  private legacyIntegratedEvent(batchId: string): ConversationSplitEvent | null {
    let lastIntegrate: ConversationSplitEvent | null = null
    let lastResult = 0
    for (const event of this.deps.store.events(batchId, 200)) {
      if (event.kind === 'integrate') lastIntegrate = event
      else if (
        event.kind === 'child-done' ||
        event.kind === 'child-failed' ||
        event.kind === 'child-removed'
      ) {
        lastResult = event.id
      }
    }
    return lastIntegrate && lastIntegrate.id > lastResult ? lastIntegrate : null
  }

  // 升级前已手动整合过的批次补写 integration，避免面板继续显示手动按钮或再次整合。
  private backfillLegacyIntegration(batchId: string): void {
    const record = this.deps.store.get(batchId)
    if (!record || record.batch.integration !== null) return
    if (!this.allChildrenSettled(record.batch)) return
    if (!record.batch.children.some((child) => child.state === 'done' && child.summary)) return
    const event = this.legacyIntegratedEvent(batchId)
    if (!event) return
    this.mutate(batchId, (latest) => {
      if (latest.batch.integration !== null) return null
      return {
        record: {
          ...latest,
          batch: {
            ...latest.batch,
            integration: {
              at: event.at,
              auto: event.actor === 'system',
              signature: this.integrationSignature(latest.batch)
            }
          }
        },
        events: []
      }
    })
  }

  private needsAutoIntegration(record: StoredConversationSplit): boolean {
    const { batch } = record
    if (!this.allChildrenSettled(batch)) return false
    if (!batch.children.some((child) => child.state === 'done' && child.summary)) return false
    // 每个批次只自动整合首次全部结束的结果；之后用户直接在子会话里继续对话，
    // 即使再次完成也不能自动唤醒主会话，避免打断用户在子会话中的独立交流。
    if (batch.integration !== null) return false
    if (this.legacyIntegratedEvent(batch.id)) return false
    return true
  }

  private maybeAutoIntegrate(batchId: string): void {
    const record = this.deps.store.get(batchId)
    if (!record || !this.needsAutoIntegration(record)) return
    if (this.integrating.has(batchId)) return
    const parentId = record.batch.parentConversationId
    let conversation: Conversation
    try {
      conversation = this.deps.chats.get(parentId)
    } catch {
      return
    }
    if (conversation.channel || conversation.archivedAt != null || conversation.surface === 'terminal') return
    const entries = this.integrationEntries(record)
    const done = entries.filter((entry) => entry.state === 'done' && entry.summary)
    if (done.length === 0) return
    void this.sendIntegration(record, parentId, entries, done.length, true).catch((error) => {
      console.error('[antumi-core] auto integrate split conversation failed', batchId, error)
    })
  }

  private async sendIntegration(
    record: StoredConversationSplit,
    parentId: string,
    entries: ReturnType<ConversationSplitService['integrationEntries']>,
    doneCount: number,
    auto: boolean
  ): Promise<void> {
    const batchId = record.batch.id
    const signature = this.integrationSignature(record.batch)
    const task = (async () => {
      await this.deps.sendMessage({
        id: parentId,
        text: splitIntegratePrompt(entries),
        ref: stableRef('split', batchId, 'integrate', signature),
        queue: true
      })
      this.mutate(batchId, (latest) => ({
        record: {
          ...latest,
          batch: {
            ...latest.batch,
            integration: { at: this.now(), auto, signature }
          }
        },
        events: [
          {
            kind: 'integrate',
            actor: auto ? 'system' : 'user',
            detail: auto
              ? `子会话都结束后自动整合 ${doneCount} 条摘要`
              : `已请求整合 ${doneCount} 条子会话摘要`
          }
        ]
      }))
    })()
    this.integrating.set(batchId, task)
    try {
      await task
    } finally {
      if (this.integrating.get(batchId) === task) this.integrating.delete(batchId)
    }
    // 发送期间可能又有子会话完成；成功后再按最新批次判断一次是否需要自动整合。
    this.maybeAutoIntegrate(batchId)
  }

  async integrate(parentId: string, batchId: string, expectedVersion?: number): Promise<void> {
    const conversation = this.deps.chats.get(parentId)
    if (conversation.channel || conversation.archivedAt != null || conversation.surface === 'terminal') {
      throw new Rejection('split-unsupported', '这个会话不支持整合')
    }
    const record = this.deps.store.get(batchId)
    if (!record || record.batch.parentConversationId !== parentId) {
      throw new Rejection('split-batch-not-found', '拆分记录不存在')
    }
    if (expectedVersion !== undefined && record.batch.version !== expectedVersion) {
      throw new Rejection('split-batch-stale', '拆分状态已更新，请刷新面板后重试')
    }
    const running = this.integrating.get(batchId)
    if (running) {
      await running.catch(() => {})
      const latest = this.deps.store.get(batchId)
      if (!latest) throw new Rejection('split-batch-not-found', '拆分记录不存在')
      if (latest.batch.integration?.signature === this.integrationSignature(latest.batch)) return
      const latestEntries = this.integrationEntries(latest)
      const latestDone = latestEntries.filter((entry) => entry.state === 'done' && entry.summary)
      if (latestDone.length === 0) {
        throw new Rejection('split-no-results', '还没有已完成的子会话摘要')
      }
      await this.sendIntegration(latest, parentId, latestEntries, latestDone.length, false)
      return
    }
    const entries = this.integrationEntries(record)
    const done = entries.filter((entry) => entry.state === 'done' && entry.summary)
    if (done.length === 0) {
      throw new Rejection('split-no-results', '还没有已完成的子会话摘要')
    }
    await this.sendIntegration(record, parentId, entries, done.length, false)
  }

  // core 重启或重新连接后，续传未完成的创建/发送，并补上停摆期间已结束子会话的摘要。
  async resumePending(): Promise<void> {
    for (const record of this.deps.store.listPending()) {
      try {
        await this.startFulfill(record)
      } catch (error) {
        console.error('[antumi-core] resuming conversation split failed', record.batch.id, error)
      }
    }
    for (const record of this.deps.store.listAll()) {
      for (const child of record.batch.children) {
        if (!child.conversationId) continue
        const group = record.plan.groups.find((each) => each.id === child.groupId)
        let conversation: Conversation
        try {
          conversation = this.deps.chats.get(child.conversationId)
        } catch {
          if (child.state !== 'done' && child.state !== 'failed') {
            this.markUnknown(record.batch.id, child.id, '状态无法确认，稍后重试')
          }
          continue
        }
        this.syncFromConversation(conversation)
        // 复用了已有会话的追问，其 lastTurn 可能是旧的，不能据此提前摘要。
        if (child.state === 'sent' && group?.existingConversationId === null && conversation.lastTurn) {
          this.observeTurn(child.conversationId, conversation.lastTurn.stageId, conversation.lastTurn.state)
        }
      }
      // 离线期间已经全部结束但尚未整合的批次，恢复连接后补发一次自动整合。
      this.backfillLegacyIntegration(record.batch.id)
      this.maybeAutoIntegrate(record.batch.id)
    }
  }

  conversationDeleted(conversationId: string): void {
    this.deps.store.deleteParent(conversationId)
    const before = this.deps.store.byChildConversation(conversationId)
    const child = before?.batch.children.find((each) => each.conversationId === conversationId)
    const updated = this.deps.store.removeChildConversation(conversationId)
    if (!updated) return
    const latest = this.deps.store.get(updated.batch.id) ?? updated
    const bumped: StoredConversationSplit = {
      ...latest,
      batch: { ...latest.batch, version: latest.batch.version + 1 }
    }
    this.deps.store.save(bumped)
    this.deps.store.addEvent(bumped.batch.id, {
      at: this.now(),
      kind: 'child-removed',
      actor: 'system',
      childId: child?.id ?? null,
      conversationId,
      detail: child?.title ?? null
    })
    this.deps.changed(bumped.batch)
    this.maybeAutoIntegrate(bumped.batch.id)
  }

  private resolveSource(source: ConversationSplitSource): ResolvedSource {
    if (source.kind === 'conversation') {
      const conversation = this.deps.chats.get(source.id)
      if (!splittable(conversation)) throw new Rejection('split-unsupported', '这个会话不支持拆分')
      const configuration = this.deps.chats.configuration(source.id)
      const profile = configuration.profileId ? this.deps.profiles?.get(configuration.profileId) : undefined
      return {
        kind: 'conversation',
        agent: conversation.agent,
        configuration,
        ...(profile ? { profile } : {}),
        conversationId: conversation.id,
        providerId: conversation.modelProvider ?? configuration.modelProvider ?? null,
        allowBypass: this.deps.chats.allowsBypass(conversation.id),
        readOnlyWorkspace: conversation.workspaceReadOnly === true
      }
    }
    const configuration = source.configuration
    const profile = configuration.profileId ? this.deps.profiles?.get(configuration.profileId) : undefined
    if (profile && profile.agent !== configuration.agent) {
      throw new Rejection('invalid-params', '智能体配置与会话不匹配')
    }
    return {
      kind: 'draft',
      agent: configuration.agent,
      configuration,
      ...(profile ? { profile } : {}),
      conversationId: null,
      providerId: configuration.modelProvider ?? null,
      allowBypass: source.allowBypass ?? configuration.permissionMode === 'bypass',
      readOnlyWorkspace: false
    }
  }

  private buildCatalog(resolved: ResolvedSource): { projects: SplitProjectOption[]; existingWork: SplitExistingWork[] } {
    const paths: string[] = []
    const add = (path: string) => {
      const trimmed = path.trim()
      if (trimmed && !paths.includes(trimmed)) paths.push(trimmed)
    }
    for (const path of resolved.configuration.projectPaths) add(path)
    for (const path of this.deps.registeredProjects?.() ?? []) add(path)
    const projects: SplitProjectOption[] = paths.slice(0, SPLIT_MAX_PROJECT_OPTIONS).map((path) => {
      const availability = worktreeAvailabilityFor(resolved, true)
      return {
        path,
        name: baseName(path),
        worktreeAvailable: availability.available,
        worktreeReason: availability.reason
      }
    })
    const allowedProjects = new Set(projects.map((project) => project.path))
    const existingWork: SplitExistingWork[] = []
    for (const work of this.deps.existingWork?.() ?? []) {
      if (existingWork.length >= SPLIT_MAX_EXISTING_WORK) break
      if (work.conversationId) {
        if (work.conversationId === resolved.conversationId) continue
        // 拆分产生的子会话通过专门的追问路由处理，不在这里作为新分组目标。
        if (this.deps.store.byChildConversation(work.conversationId)) continue
      }
      if (work.projectPath && allowedProjects.size > 0 && !allowedProjects.has(work.projectPath)) continue
      if (work.kind === 'conversation' && !work.conversationId) continue
      if (work.kind !== 'conversation' && !work.workspacePath) continue
      existingWork.push(work)
    }
    return { projects, existingWork }
  }

  private normalizePlanForApply(
    plan: SplitPlan,
    resolved: ResolvedSource,
    catalog: {
      projects: SplitProjectOption[]
      existingWork: SplitExistingWork[]
      projectBrief: SplitProjectBrief | null
    },
    worktree: { available: boolean; reason: string | null },
    revision: string
  ): SplitPlan {
    const primaryPath = resolved.configuration.projectPaths[0] ?? catalog.projects[0]?.path ?? ''
    const projectPaths = new Set(catalog.projects.map((project) => project.path))
    const conversations = new Map(
      catalog.existingWork.flatMap((work) => (work.conversationId ? [[work.conversationId, work] as const] : []))
    )
    const workspaces = new Map(
      catalog.existingWork.flatMap((work) =>
        work.kind !== 'conversation' && work.workspacePath ? [[work.workspacePath, work] as const] : []
      )
    )
    const groups = plan.groups.map((group): SplitGroup => {
      let projectPath = group.projectPath || primaryPath
      let workspace = group.workspace
      let existingConversationId = group.existingConversationId
      let existingWorktreePath = group.existingWorktreePath
      if (group.destination === 'main') {
        workspace = 'shared'
        existingConversationId = null
        existingWorktreePath = null
        if (!projectPath || !projectPaths.has(projectPath)) projectPath = primaryPath
      } else if (existingConversationId) {
        const work = conversations.get(existingConversationId)
        if (!work) throw new Rejection('split-plan-invalid', 'unknown-existing-work')
        workspace = 'shared'
        existingWorktreePath = null
        if (work.projectPath && projectPaths.has(work.projectPath)) projectPath = work.projectPath
      } else if (workspace === 'existing' || existingWorktreePath) {
        const work = existingWorktreePath ? workspaces.get(existingWorktreePath) : undefined
        if (!work?.workspacePath) throw new Rejection('split-plan-invalid', 'unknown-existing-work')
        workspace = 'existing'
        existingConversationId = null
        existingWorktreePath = work.workspacePath
        if (work.projectPath && projectPaths.has(work.projectPath)) projectPath = work.projectPath
      } else {
        workspace = group.workspace === 'worktree' ? 'worktree' : 'shared'
        existingConversationId = null
        existingWorktreePath = null
      }
      if (!projectPath || !projectPaths.has(projectPath)) {
        // 无项目来源允许空路径。
        projectPath = catalog.projects.length === 0 ? '' : projectPath
      }
      return {
        ...group,
        projectPath,
        workspace,
        existingConversationId,
        existingWorktreePath
      }
    })
    return {
      ...plan,
      groups,
      worktree,
      projects: catalog.projects,
      existingWork: catalog.existingWork,
      projectBrief: catalog.projectBrief,
      sourceRevision: revision
    }
  }

  private assertNoDuplicateGroups(plan: SplitPlan, parentId: string | null): void {
    if (!parentId) return
    const existing = new Map<string, string>()
    for (const record of this.deps.store.listByParent(parentId)) {
      for (const child of record.batch.children) {
        if (!child.conversationId) continue
        const group = record.plan.groups.find((each) => each.id === child.groupId)
        if (!group) continue
        existing.set(questionSignature(record.plan, group), child.title)
      }
    }
    for (const group of plan.groups) {
      if (group.destination !== 'new' || group.existingConversationId) continue
      const signature = questionSignature(plan, group)
      const title = existing.get(signature)
      if (title) {
        throw new Rejection('split-duplicate-existing', `子会话「${title}」已在处理相同问题，请直接向它追问或修改问题`)
      }
    }
  }

  // 启动或复用同批次后台流程；意外异常转为可见的失败状态，避免界面永久停在待处理。
  private startFulfill(record: StoredConversationSplit): Promise<StoredConversationSplit> {
    const batchId = record.batch.id
    const running = this.fulfilling.get(batchId)
    if (running) return running
    const run = this.fulfill(record)
      .catch((error) => {
        console.error('[antumi-core] conversation split background fulfillment failed', batchId, error)
        return this.markUnfinished(batchId, errorMessage(error)) ?? record
      })
      .finally(() => {
        if (this.fulfilling.get(batchId) === run) this.fulfilling.delete(batchId)
      })
    this.fulfilling.set(batchId, run)
    return run
  }

  private markUnfinished(batchId: string, message: string): StoredConversationSplit | null {
    const latest = this.deps.store.get(batchId)
    if (!latest) return null
    for (const child of latest.batch.children) {
      if (child.state !== 'pending' || child.error !== null) continue
      this.patchChild(batchId, child.id, { error: message }, () => [
        { kind: 'child-failed', actor: 'system', detail: message }
      ])
    }
    const afterChildren = this.deps.store.get(batchId)
    if (afterChildren?.batch.main.groupId && !afterChildren.batch.main.sent && afterChildren.batch.main.error === null) {
      this.patchMain(batchId, { error: message }, () => [
        { kind: 'main-failed', actor: 'system', detail: message }
      ])
    }
    return this.deps.store.get(batchId)
  }

  // 按持久化记录继续未完成的创建和发送；每一步都重新读取最新记录，避免覆盖并发写入的摘要。
  private async fulfill(record: StoredConversationSplit): Promise<StoredConversationSplit> {
    const batchId = record.batch.id
    const parentId = record.batch.parentConversationId
    // 主会话被删除或来源已不可用时不再续传。
    const parent = this.deps.chats.get(parentId)
    const configuration = this.deps.chats.configuration(parentId)
    const allowBypass = this.deps.chats.allowsBypass(parentId)
    const sharedBrief = record.plan.sharedBrief

    const initial = this.deps.store.get(batchId) ?? record
    if (initial.batch.main.groupId && !initial.batch.main.sent) {
      const group = initial.plan.groups.find((each) => each.id === initial.batch.main.groupId)
      if (group && parent) {
        const base = composeSplitMessage(questionTexts(initial.plan, group), sharedBrief)
        const doneMeans = group.doneMeans.trim()
        const text = doneMeans ? `${base}\n\n完成标准：${doneMeans}` : base
        try {
          await this.deps.sendMessage({
            id: parentId,
            text,
            ref: stableRef('split', batchId, 'main', group.id),
            queue: true
          })
          this.patchMain(batchId, { sent: true, error: null }, () => [
            { kind: 'main-sent', actor: 'system', detail: group.title }
          ])
        } catch (error) {
          const message = errorMessage(error)
          this.patchMain(batchId, { error: message }, () => [
            { kind: 'main-failed', actor: 'system', detail: message }
          ])
        }
      }
    }

    for (const listed of initial.batch.children) {
      const latestRecord = this.deps.store.get(batchId)
      if (!latestRecord) break
      const child = latestRecord.batch.children.find((each) => each.id === listed.id)
      if (!child || child.state !== 'pending') continue
      const group = latestRecord.plan.groups.find((each) => each.id === child.groupId)
      if (!group) {
        this.patchChild(
          batchId,
          child.id,
          { state: 'failed', error: '分组信息缺失' },
          () => [{ kind: 'child-failed', actor: 'system', detail: '分组信息缺失' }]
        )
        continue
      }
      const childId = child.id
      const projectBrief = group.projectPath ? this.deps.store.getBrief(group.projectPath)?.text ?? '' : ''
      let conversationId = child.conversationId
      if (!group.existingConversationId && !conversationId) {
        const projectPaths =
          group.workspace === 'existing' && group.existingWorktreePath
            ? [group.existingWorktreePath]
            : group.projectPath
              ? group.projectPath === configuration.projectPaths[0] && configuration.projectPaths.length > 0
                ? configuration.projectPaths
                : [group.projectPath]
              : configuration.projectPaths
        try {
          // 子会话复用主会话/目标项目现有工作区和分支，不新建 worktree 或分支；
          // 旧版本落库的 worktree 分组也按共享目录继续，避免升级后续传再建分支。
          const created = await this.deps.createConversation({
            configuration: { ...configuration, projectPaths },
            allowBypass,
            title: child.title
          })
          conversationId = created.id
          this.patchChild(
            batchId,
            childId,
            { conversationId },
            () => [
              {
                kind: 'child-created',
                actor: 'system',
                conversationId,
                detail: group.workspace === 'existing' ? '复用已有工作区' : '共享目录'
              }
            ]
          )
        } catch (error) {
          const message = errorMessage(error)
          this.patchChild(batchId, childId, { error: message }, () => [
            { kind: 'child-failed', actor: 'system', detail: message }
          ])
          continue
        }
      }
      if (!conversationId) continue
      const text = composeGroupPrompt(
        latestRecord.plan,
        group,
        questionTexts(latestRecord.plan, group),
        projectBrief,
        group.existingConversationId ? 'plain' : 'structured'
      )
      try {
        await this.deps.sendMessage({
          id: conversationId,
          text,
          ref: stableRef('split', batchId, 'child', group.id),
          queue: true
        })
        const latestAfterSend = this.deps.store.get(batchId)?.batch.children.find((each) => each.id === childId)
        if (latestAfterSend?.state === 'pending') {
          this.patchChild(
            batchId,
            childId,
            { state: 'sent', error: null, pendingRequest: null, waitReason: null },
            () => [
              {
                kind: group.existingConversationId ? 'child-follow-up' : 'child-sent',
                actor: 'system',
                detail: group.existingConversationId ? '发送到已有会话' : child.title
              }
            ]
          )
        }
      } catch (error) {
        const message = errorMessage(error)
        this.patchChild(batchId, childId, { error: message }, () => [
          { kind: 'child-failed', actor: 'system', detail: message }
        ])
      }
    }
    return this.deps.store.get(batchId) ?? record
  }

  private patchMain(
    batchId: string,
    patch: Partial<ConversationSplitBatch['main']>,
    events?: (current: ConversationSplitBatch['main'], next: ConversationSplitBatch['main']) => EventSpec[]
  ): StoredConversationSplit | null {
    return this.mutate(batchId, (latest) => {
      const nextMain = { ...latest.batch.main, ...patch }
      if (isDeepStrictEqual(latest.batch.main, nextMain)) return null
      return {
        record: { ...latest, batch: { ...latest.batch, main: nextMain } },
        events: events ? events(latest.batch.main, nextMain) : []
      }
    })
  }

  private patchChild(
    batchId: string,
    childId: string,
    patch: Partial<ConversationSplitChild>,
    events?: (current: ConversationSplitChild, next: ConversationSplitChild) => EventSpec[]
  ): StoredConversationSplit | null {
    return this.mutate(batchId, (latest) => {
      const child = latest.batch.children.find((each) => each.id === childId)
      if (!child) return null
      const nextChild = { ...child, ...patch }
      const unchanged = isDeepStrictEqual(child, nextChild)
      const specs = events ? events(child, nextChild) : []
      if (unchanged && specs.length === 0) return null
      return {
        record: unchanged
          ? latest
          : {
              ...latest,
              batch: {
                ...latest.batch,
                children: latest.batch.children.map((each) => (each.id === childId ? nextChild : each))
              }
            },
        events: specs.map((event) => ({
          ...event,
          childId: event.childId ?? childId,
          conversationId: event.conversationId === undefined ? nextChild.conversationId : event.conversationId
        }))
      }
    })
  }

  private mutate(
    batchId: string,
    change: (latest: StoredConversationSplit) => { record: StoredConversationSplit; events: EventSpec[] } | null
  ): StoredConversationSplit | null {
    const latest = this.deps.store.get(batchId)
    if (!latest) return null
    const result = change(latest)
    if (!result) return latest
    const next: StoredConversationSplit = {
      ...result.record,
      batch: { ...result.record.batch, version: latest.batch.version + 1 }
    }
    this.deps.store.save(next)
    for (const event of result.events) {
      this.deps.store.addEvent(batchId, { ...event, at: this.now() })
    }
    this.deps.changed(next.batch)
    return next
  }

  private recordOnly(batchId: string, specs: EventSpec[]): StoredConversationSplit | null {
    return this.mutate(batchId, (latest) => ({ record: latest, events: specs }))
  }
}

