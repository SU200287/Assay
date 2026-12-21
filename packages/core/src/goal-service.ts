import { randomUUID } from 'node:crypto'
import {
  GOAL_BLOCKED_AFTER_ROUNDS,
  GOAL_DEFAULT_MAX_ROUNDS,
  canReuseConversation,
  type Conversation,
  type Goal,
  type GoalCreateParams,
  type GoalUpdateParams
} from '@antumi/protocol'
import type { ConversationService } from './conversation-service'
import type { ConversationStore } from './conversation-store'
import { Rejection } from './rejection'

// Long-running goals for a conversation. The goal row lives in ConversationStore; this service
// owns the state machine, the authority rules (only a direct human turn may create/edit/pause/
// resume; an automatic round may only complete or block), and the driver that sends the next
// continuation round once the conversation is idle again.
//
// Activation and "this turn is an automatic round" are process-local on purpose: after a restart an
// active goal is disarmed until a human message or resume arms it again, so no goal starts working
// by itself right after core restarts.

const GOAL_ROUND_PREFIX = 'goal:'

export type GoalConversations = Pick<ConversationService, 'get' | 'continue' | 'send' | 'turnOver'>

export type GoalServiceOptions = {
  store: ConversationStore
  conversations: GoalConversations
  // Called after every durable goal change (including driver-driven ones), for UI clients.
  emit: (conversationId: string, goal: Goal | null) => void
  now?: () => number
}

function goalRoundPrompt(goal: Goal, round: number): string {
  return [
    `[长期目标续行] 当前目标：${goal.objective}`,
    `这是第 ${round}/${goal.maxGoalRounds} 轮自主续行。请根据已有上下文继续推进目标并实际完成工作；如果目标已经完成，先调用 goal_get 取得 id 与 revision，再用 goal_update（action: complete）标记完成；如果同一阻碍已连续至少 ${GOAL_BLOCKED_AFTER_ROUNDS} 轮没有进展，用 goal_update（action: block）并写明具体阻碍（blockedReason）；否则继续做下一步并简短汇报进展。`,
    '创建、编辑、暂停或恢复目标需要用户的直接请求，自动续行里不要做这些改动。'
  ].join('\n')
}

export class GoalService {
  private readonly store: ConversationStore
  private readonly conversations: GoalConversations
  private readonly emit: (conversationId: string, goal: Goal | null) => void
  private readonly now: () => number
  private readonly armed = new Set<string>()
  private readonly autoRounds = new Set<string>()
  private readonly pending = new Map<string, NodeJS.Timeout>()
  private readonly driving = new Set<string>()

  constructor(options: GoalServiceOptions) {
    this.store = options.store
    this.conversations = options.conversations
    this.emit = options.emit
    this.now = options.now ?? (() => Date.now())
  }

  dispose(): void {
    for (const timer of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
  }

  get(conversationId: string): Goal | null {
    return this.store.getGoal(conversationId)
  }

  /** Whether a goal's automatic continuation is currently armed (process-local). */
  isArmed(conversationId: string): boolean {
    return this.armed.has(conversationId)
  }

  /** Whether the conversation's current turn was started by a goal continuation round. */
  isAutomaticRound(conversationId: string): boolean {
    return this.autoRounds.has(conversationId)
  }

  create(input: GoalCreateParams): Goal {
    const conversation = this.conversations.get(input.conversationId)
    this.requireSupported(conversation)
    if (input.asAgent === true) this.requireDirectHuman(input.conversationId)
    const existing = this.store.getGoal(input.conversationId)
    if (existing && existing.phase !== 'complete') {
      throw new Rejection('goal-already-exists', `这个会话已有进行中的目标（${existing.id}）；先完成或清除它，或先读取再更新它`)
    }
    const now = this.now()
    const goal: Goal = {
      id: randomUUID(),
      conversationId: input.conversationId,
      objective: input.objective.trim(),
      phase: 'active',
      blocker: null,
      revision: 1,
      maxGoalRounds: input.maxGoalRounds ?? GOAL_DEFAULT_MAX_ROUNDS,
      roundsStarted: 0,
      createdAt: now,
      updatedAt: now
    }
    this.store.saveGoal(goal)
    this.armed.add(goal.conversationId)
    this.emit(goal.conversationId, goal)
    this.scheduleCheck(goal.conversationId)
    return goal
  }

  update(input: GoalUpdateParams): Goal | null {
    const conversation = this.conversations.get(input.conversationId)
    this.requireSupported(conversation)
    const current = this.store.getGoal(input.conversationId)
    if (!current || current.id !== input.goalId) {
      throw new Rejection('goal-not-found', '会话当前没有这个目标；先调用 goal_get 读取最新的 id 和 revision')
    }
    if (current.revision !== input.revision) {
      throw new Rejection('goal-stale-revision', `目标已被更新（当前 revision 为 ${current.revision}）；先用 goal_get 重新读取，再用新的 revision 更新`)
    }
    const asAgent = input.asAgent === true
    const now = this.now()
    const advance = (patch: Partial<Goal>): Goal => {
      const next: Goal = { ...current, ...patch, revision: current.revision + 1, updatedAt: now }
      this.store.saveGoal(next)
      this.emit(input.conversationId, next)
      return next
    }

    switch (input.action) {
      case 'edit': {
        if (asAgent) this.requireDirectHuman(input.conversationId)
        if (current.phase === 'complete') throw new Rejection('goal-invalid-transition', '已完成的目标不能编辑；需要继续时先创建新目标')
        if (input.objective === undefined && input.maxGoalRounds === undefined) {
          throw new Rejection('goal-invalid-edit', 'edit 需要给出新的 objective 或 maxGoalRounds')
        }
        return advance({
          ...(input.objective !== undefined ? { objective: input.objective.trim() } : {}),
          ...(input.maxGoalRounds !== undefined ? { maxGoalRounds: input.maxGoalRounds } : {})
        })
      }
      case 'pause': {
        if (asAgent) this.requireDirectHuman(input.conversationId)
        if (current.phase !== 'active') throw new Rejection('goal-invalid-transition', '只有进行中的目标可以暂停')
        this.armed.delete(input.conversationId)
        return advance({ phase: 'paused', blocker: null })
      }
      case 'resume': {
        if (current.phase === 'complete') throw new Rejection('goal-invalid-transition', '已完成的目标不能恢复；需要继续时创建新目标')
        if (asAgent) {
          this.requireDirectHuman(input.conversationId)
          if (current.phase === 'paused') {
            throw new Rejection('goal-paused-by-user', '暂停中的目标只能由用户在界面上恢复，Agent 不能自行恢复')
          }
        }
        this.armed.add(input.conversationId)
        const next = advance({ phase: 'active', blocker: null })
        this.scheduleCheck(input.conversationId)
        return next
      }
      case 'complete': {
        if (current.phase === 'complete') throw new Rejection('goal-invalid-transition', '目标已经完成')
        this.armed.delete(input.conversationId)
        this.autoRounds.delete(input.conversationId)
        return advance({ phase: 'complete', blocker: null })
      }
      case 'block': {
        if (current.phase === 'complete') throw new Rejection('goal-invalid-transition', '目标已经完成，不需要标记受阻')
        const reason = input.blockedReason?.trim()
        if (!reason) throw new Rejection('goal-invalid-block-reason', 'block 需要写清具体阻碍（blockedReason）')
        if (asAgent && this.autoRounds.has(input.conversationId) && current.roundsStarted < GOAL_BLOCKED_AFTER_ROUNDS) {
          throw new Rejection('goal-block-threshold', `同一阻碍至少持续 ${GOAL_BLOCKED_AFTER_ROUNDS} 轮（当前是第 ${current.roundsStarted} 轮）后才能标记 blocked`)
        }
        this.armed.delete(input.conversationId)
        this.autoRounds.delete(input.conversationId)
        return advance({ phase: 'blocked', blocker: { code: 'model-reported', message: reason } })
      }
      case 'clear': {
        if (asAgent) throw new Rejection('goal-clear-not-allowed', '清除目标只能由用户执行')
        this.armed.delete(input.conversationId)
        this.autoRounds.delete(input.conversationId)
        this.store.deleteGoal(input.conversationId)
        this.emit(input.conversationId, null)
        return null
      }
      default:
        throw new Rejection('goal-invalid-transition', `未知的目标操作：${String((input as { action?: unknown }).action)}`)
    }
  }

  /** The conversation's chat activity changed; after settling, maybe start the next round. */
  onActivity(conversationId: string): void {
    // Ordinary conversations (no goal, or a goal that is not armed) pay nothing here: no timer,
    // no driver pass, no extra message. Creation/resume arms the goal and schedules its own check.
    if (!this.armed.has(conversationId)) return
    this.scheduleCheck(conversationId)
  }

  /** A human sent a message: re-arm an active goal and treat the coming turn as human-driven. */
  onUserMessage(conversationId: string): void {
    this.autoRounds.delete(conversationId)
    const goal = this.store.getGoal(conversationId)
    if (goal && goal.phase === 'active') this.armed.add(conversationId)
  }

  scheduleCheck(conversationId: string, delayMs = 0): void {
    if (this.pending.has(conversationId)) return
    const timer = setTimeout(() => {
      this.pending.delete(conversationId)
      void this.check(conversationId).catch((error: unknown) => {
        console.warn('[antumi-core] goal round check failed:', error instanceof Error ? error.message : String(error))
      })
    }, delayMs)
    timer.unref?.()
    this.pending.set(conversationId, timer)
  }

  /**
   * One driver pass for a conversation. Starts the next continuation round when the goal is
   * active, armed, the conversation is idle and nothing waits on the user; blocks the goal when
   * the round cap is used up or the round cannot be started.
   */
  async check(conversationId: string): Promise<void> {
    if (this.driving.has(conversationId)) return
    let conversation: Conversation
    try {
      conversation = this.conversations.get(conversationId)
    } catch {
      return
    }
    const goal = this.store.getGoal(conversationId)
    if (!goal) {
      this.armed.delete(conversationId)
      this.autoRounds.delete(conversationId)
      return
    }
    if (goal.phase !== 'active') return
    if (this.isBusy(conversation)) return
    // The conversation is idle now, so an automatic round that was running has ended.
    this.autoRounds.delete(conversationId)
    if (!this.armed.has(conversationId)) return
    if (!this.conversations.turnOver(conversationId)) return
    if (!canReuseConversation(conversation) || conversation.surface === 'terminal') return

    this.driving.add(conversationId)
    try {
      if (goal.roundsStarted >= goal.maxGoalRounds) {
        const blocked: Goal = {
          ...goal,
          phase: 'blocked',
          blocker: { code: 'round-limit', message: `已达到最大自动续行轮数（${goal.maxGoalRounds} 轮）` },
          revision: goal.revision + 1,
          updatedAt: this.now()
        }
        this.armed.delete(conversationId)
        this.store.saveGoal(blocked)
        this.emit(conversationId, blocked)
        return
      }
      const round = goal.roundsStarted + 1
      const started: Goal = { ...goal, roundsStarted: round, revision: goal.revision + 1, updatedAt: this.now() }
      this.store.saveGoal(started)
      this.emit(conversationId, started)
      this.autoRounds.add(conversationId)
      try {
        await this.conversations.continue(conversationId)
        await this.conversations.send(conversationId, goalRoundPrompt(started, round), [], false, false, `${GOAL_ROUND_PREFIX}${goal.id}:round:${round}`, undefined, false)
      } catch (error) {
        this.autoRounds.delete(conversationId)
        this.armed.delete(conversationId)
        const latest = this.store.getGoal(conversationId)
        if (latest && latest.revision === started.revision) {
          const failed: Goal = {
            ...latest,
            phase: 'blocked',
            blocker: { code: 'driver-error', message: `自动续行没能开始：${error instanceof Error ? error.message : String(error)}` },
            revision: latest.revision + 1,
            updatedAt: this.now()
          }
          this.store.saveGoal(failed)
          this.emit(conversationId, failed)
        }
      }
    } finally {
      this.driving.delete(conversationId)
    }
  }

  private isBusy(conversation: Conversation): boolean {
    if (conversation.starting) return true
    const chat = conversation.chat
    if (!chat) return true
    if (chat.turn !== 'idle') return true
    if (chat.request) return true
    if (chat.betweenTurns) return true
    return false
  }

  private requireSupported(conversation: Conversation): void {
    if (!canReuseConversation(conversation) || conversation.surface === 'terminal') {
      throw new Rejection('goal-unsupported-conversation', '长期目标只用于普通聊天会话（任务、群聊、委派成员、渠道会话和终端会话不支持）')
    }
  }

  private requireDirectHuman(conversationId: string): void {
    if (this.autoRounds.has(conversationId)) {
      throw new Rejection('goal-needs-direct-human', '创建、编辑、暂停或恢复目标需要用户的直接请求；自动续行轮次里只能 complete 或 block')
    }
  }
}
