import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChatTurnActivity, Conversation, Goal } from '@antumi/protocol'
import { ConversationStore } from './conversation-store'
import { TaskStore } from './task-store'
import { GoalService, type GoalConversations } from './goal-service'
import { Rejection } from './rejection'

const ID = '00000000-0000-4000-8000-0000000000a1'

describe('GoalService', () => {
  let root: string
  let file: string
  let clock: number
  let tasks: TaskStore
  let store: ConversationStore
  let goals: GoalService
  let chat: { turn: ChatTurnActivity; request?: null; betweenTurns?: boolean }
  let live: boolean
  let sent: Array<{ text: string; ref?: string }>
  let continued: string[]
  let events: Array<Goal | null>
  let conversations: GoalConversations

  const view = (id: string): Conversation => {
    const found = store.get(id)
    if (!found) throw new Rejection('conversation-not-found')
    return { ...found, sessionId: live ? 'sess-1' : null, starting: false, chat: { ...chat } } as Conversation
  }

  const makeGoals = () => new GoalService({
    store,
    conversations,
    emit: (_id, goal) => { events.push(goal) },
    now: () => clock
  })

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-goals-'))
    file = path.join(root, 'antumi.db')
    clock = 1000
    tasks = new TaskStore(file)
    store = new ConversationStore(file, () => clock)
    store.create('claude', root, [], ID)
    chat = { turn: 'idle' }
    live = true
    sent = []
    continued = []
    events = []
    conversations = {
      get: (id: string) => view(id),
      continue: async (id: string) => { continued.push(id); return view(id) },
      send: async (_id: string, text: string, _images: readonly string[], _queue: boolean, _steer: boolean, ref?: string) => { sent.push({ text, ref }); chat = { turn: 'running' } },
      turnOver: () => live && chat.turn === 'idle'
    } as unknown as GoalConversations
    goals = makeGoals()
  })

  afterEach(() => {
    goals.dispose()
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('creates a persistent active goal with default rounds and rejects a second one', () => {
    const goal = goals.create({ conversationId: ID, objective: '  把迁移做完  ' })
    expect(goal).toMatchObject({ conversationId: ID, objective: '把迁移做完', phase: 'active', revision: 1, maxGoalRounds: 256, roundsStarted: 0, blocker: null })
    expect(goals.get(ID)?.id).toBe(goal.id)
    expect(() => goals.create({ conversationId: ID, objective: '另一个' })).toThrow('已有进行中的目标')
    expect(goals.isArmed(ID)).toBe(true)
    // Durable: a fresh store reading the same database sees the goal.
    const reopened = new TaskStore(file)
    const reopenedStore = new ConversationStore(file)
    expect(reopenedStore.getGoal(ID)?.objective).toBe('把迁移做完')
    reopenedStore.close()
    reopened.close()
  })

  it('creates a new goal over a completed one and validates revisions', () => {
    const first = goals.create({ conversationId: ID, objective: '第一件事', maxGoalRounds: 3 })
    const completed = goals.update({ conversationId: ID, goalId: first.id, revision: 1, action: 'complete' })!
    expect(completed.phase).toBe('complete')
    const second = goals.create({ conversationId: ID, objective: '第二件事' })
    expect(second.id).not.toBe(first.id)
    expect(() => goals.update({ conversationId: ID, goalId: second.id, revision: 99, action: 'pause' })).toThrow('revision')
    expect(goals.get(ID)?.id).toBe(second.id)
  })

  it('sends continuation rounds when idle and stops at the round cap', async () => {
    const goal = goals.create({ conversationId: ID, objective: '反复验证直到通过', maxGoalRounds: 2 })
    await goals.check(ID)
    expect(continued).toEqual([ID])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.ref).toBe(`goal:${goal.id}:round:1`)
    expect(sent[0]?.text).toContain('反复验证直到通过')
    expect(sent[0]?.text).toContain('第 1/2 轮')
    expect(goals.get(ID)).toMatchObject({ roundsStarted: 1, revision: 2 })
    expect(goals.isAutomaticRound(ID)).toBe(true)

    // While the automatic round runs nothing new is sent.
    await goals.check(ID)
    expect(sent).toHaveLength(1)

    // Round ends with the goal still active: next round starts.
    chat = { turn: 'idle' }
    await goals.check(ID)
    expect(goals.isAutomaticRound(ID)).toBe(true)
    expect(sent).toHaveLength(2)
    expect(sent[1]?.ref).toBe(`goal:${goal.id}:round:2`)
    expect(goals.get(ID)).toMatchObject({ roundsStarted: 2 })

    // Cap reached after the second round settles: goal is blocked with round-limit.
    chat = { turn: 'idle' }
    await goals.check(ID)
    expect(sent).toHaveLength(2)
    const capped = goals.get(ID)!
    expect(capped.phase).toBe('blocked')
    expect(capped.blocker?.code).toBe('round-limit')
    expect(goals.isArmed(ID)).toBe(false)
    expect(events.at(-1)?.blocker?.code).toBe('round-limit')
  })

  it('waits while busy, waiting on the user, or not attached', async () => {
    goals.create({ conversationId: ID, objective: '等忙完再做' })
    chat = { turn: 'running' }
    await goals.check(ID)
    expect(sent).toHaveLength(0)
    chat = { turn: 'idle', request: null, betweenTurns: true }
    await goals.check(ID)
    expect(sent).toHaveLength(0)
    chat = { turn: 'idle' }
    live = false
    await goals.check(ID)
    expect(sent).toHaveLength(0)
    live = true
    await goals.check(ID)
    expect(sent).toHaveLength(1)
  })

  it('enforces direct-human authority during automatic rounds and allows complete/block', async () => {
    const goal = goals.create({ conversationId: ID, objective: '自动轮次里的规则' })
    await goals.check(ID)
    expect(goals.isAutomaticRound(ID)).toBe(true)
    expect(() => goals.create({ conversationId: ID, objective: 'x', asAgent: true })).toThrow('用户的直接请求')
    const current = goals.get(ID)!
    expect(() => goals.update({ conversationId: ID, goalId: goal.id, revision: current.revision, action: 'pause', asAgent: true })).toThrow('用户的直接请求')
    expect(() => goals.update({ conversationId: ID, goalId: goal.id, revision: current.revision, action: 'resume', asAgent: true })).toThrow('用户的直接请求')
    // Blocking needs three started rounds and a concrete reason.
    expect(() => goals.update({ conversationId: ID, goalId: goal.id, revision: current.revision, action: 'block', asAgent: true })).toThrow('blockedReason')
    expect(() => goals.update({ conversationId: ID, goalId: goal.id, revision: current.revision, action: 'block', blockedReason: '缺权限', asAgent: true })).toThrow('至少持续 3 轮')
    const done = goals.update({ conversationId: ID, goalId: goal.id, revision: current.revision, action: 'complete', asAgent: true })!
    expect(done.phase).toBe('complete')
    // After completion the driver does not send anything else once idle.
    chat = { turn: 'idle' }
    await goals.check(ID)
    expect(sent).toHaveLength(1)
  })

  it('blocks after three rounds when an agent reports a persistent blocker', async () => {
    const goal = goals.create({ conversationId: ID, objective: '三轮后报阻碍', maxGoalRounds: 10 })
    for (let round = 1; round <= 3; round++) {
      chat = { turn: 'idle' }
      await goals.check(ID)
      expect(goals.get(ID)?.roundsStarted).toBe(round)
      expect(goals.isAutomaticRound(ID)).toBe(true)
      const current = goals.get(ID)!
      if (round < 3) {
        expect(() => goals.update({ conversationId: ID, goalId: goal.id, revision: current.revision, action: 'block', blockedReason: '卡住', asAgent: true })).toThrow('至少持续 3 轮')
      } else {
        const blocked = goals.update({ conversationId: ID, goalId: goal.id, revision: current.revision, action: 'block', blockedReason: '环境缺少依赖', asAgent: true })!
        expect(blocked.phase).toBe('blocked')
        expect(blocked.blocker).toEqual({ code: 'model-reported', message: '环境缺少依赖' })
      }
    }
    expect(sent).toHaveLength(3)
    chat = { turn: 'idle' }
    await goals.check(ID)
    expect(sent).toHaveLength(3)
  })

  it('lets the user pause and resume, and keeps agent resume of a paused goal forbidden', async () => {
    const goal = goals.create({ conversationId: ID, objective: '用户控制暂停恢复' })
    const paused = goals.update({ conversationId: ID, goalId: goal.id, revision: 1, action: 'pause' })!
    expect(paused.phase).toBe('paused')
    expect(() => goals.update({ conversationId: ID, goalId: goal.id, revision: 2, action: 'resume', asAgent: true })).toThrow('只能由用户')
    chat = { turn: 'idle' }
    await goals.check(ID)
    expect(sent).toHaveLength(0)
    const resumed = goals.update({ conversationId: ID, goalId: goal.id, revision: 2, action: 'resume' })!
    expect(resumed.phase).toBe('active')
    expect(resumed.blocker).toBeNull()
    await goals.check(ID)
    expect(sent).toHaveLength(1)
  })

  it('disarms after a restart until a user message or resume arms it again', async () => {
    const goal = goals.create({ conversationId: ID, objective: '重启后等待用户' })
    goals.dispose()
    goals = makeGoals()
    expect(goals.isArmed(ID)).toBe(false)
    chat = { turn: 'idle' }
    await goals.check(ID)
    expect(sent).toHaveLength(0)
    goals.onUserMessage(ID)
    expect(goals.isArmed(ID)).toBe(true)
    await goals.check(ID)
    expect(sent).toHaveLength(1)
    // The round just started by the check carries automatic-round authority for its turn.
    expect(goals.isAutomaticRound(ID)).toBe(true)
    expect(goal.id).toBe(goals.get(ID)?.id)
  })

  it('clears a goal for the user, and refuses clear from an agent', () => {
    const goal = goals.create({ conversationId: ID, objective: '可清除' })
    expect(() => goals.update({ conversationId: ID, goalId: goal.id, revision: 1, action: 'clear', asAgent: true })).toThrow('只能由用户')
    expect(goals.update({ conversationId: ID, goalId: goal.id, revision: 1, action: 'clear' })).toBeNull()
    expect(goals.get(ID)).toBeNull()
    expect(events.at(-1)).toBeNull()
  })

  it('rejects goals on conversations that are not plain free chats', () => {
    const taskConversationId = '00000000-0000-4000-8000-0000000000b2'
    store.create('claude', root, [], taskConversationId, {}, { id: 'task-1', title: '任务' })
    expect(() => goals.create({ conversationId: taskConversationId, objective: 'x' })).toThrow('普通聊天会话')
  })

  it('blocks the goal when a round cannot be started and reverts nothing else', async () => {
    goals.create({ conversationId: ID, objective: '发送失败的场景' })
    conversations.send = async () => { throw new Error('agent 不在线') }
    await goals.check(ID)
    const failed = goals.get(ID)!
    expect(failed.phase).toBe('blocked')
    expect(failed.blocker).toMatchObject({ code: 'driver-error' })
    expect(failed.blocker?.message).toContain('agent 不在线')
    expect(goals.isAutomaticRound(ID)).toBe(false)
    expect(goals.isArmed(ID)).toBe(false)
  })
})
