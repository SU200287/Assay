import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentUsage, Conversation, Task } from '@antumi/protocol'
import { ShiftService, onDutyShift } from './shift-service'

const task = (id: string, patch: Partial<Task> = {}): Task => Task.parse({
  id,
  title: `任务-${id}`,
  details: '',
  status: 'pending',
  repos: [],
  dependsOn: [],
  agent: 'claude',
  createdAt: 1,
  updatedAt: 1,
  ...patch
})

const conversation = (id: string, chat: Conversation['chat']): Conversation => Conversation.parse({
  id,
  title: `会话-${id}`,
  titleLocked: false,
  agent: 'claude',
  workspacePath: '/work',
  projectPaths: ['/work'],
  managedWorkspace: false,
  sessionId: null,
  createdAt: 1,
  updatedAt: 1,
  chat
})

const usage = (agent: AgentUsage['agent'], usedPercent: number, extra: Partial<AgentUsage> = {}): AgentUsage => AgentUsage.parse({
  agent,
  status: 'ok',
  windows: [{ kind: 'weekly', model: null, usedPercent, windowMinutes: 10_080, resetsAt: 9_999_999_999_999 }],
  plan: null,
  error: null,
  updatedAt: 1,
  ...extra
})

describe('ShiftService', () => {
  let root: string
  let file: string
  let clock: number

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-shift-'))
    file = path.join(root, 'shift.db')
    clock = new Date(2026, 11, 17, 10, 0).getTime()
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('checks duty windows including overnight shifts', () => {
    expect(onDutyShift({ enabled: false, startMinute: 9 * 60, endMinute: 18 * 60 }, clock)).toBe(false)
    expect(onDutyShift({ enabled: true, startMinute: 9 * 60, endMinute: 18 * 60 }, clock)).toBe(true)
    expect(onDutyShift({ enabled: true, startMinute: 22 * 60, endMinute: 6 * 60 }, new Date(2026, 11, 17, 23, 30).getTime())).toBe(true)
    expect(onDutyShift({ enabled: true, startMinute: 22 * 60, endMinute: 6 * 60 }, new Date(2026, 11, 17, 5, 30).getTime())).toBe(true)
    expect(onDutyShift({ enabled: true, startMinute: 22 * 60, endMinute: 6 * 60 }, new Date(2026, 11, 17, 12, 0).getTime())).toBe(false)
  })

  it('summarises tasks, conversations and quota-aware agent order', () => {
    const tasks = [
      task('run', { status: 'running', awaitingInput: true }),
      task('review', { status: 'review' }),
      task('done', { status: 'done', updatedAt: clock }),
      task('old-done', { status: 'done', updatedAt: clock - 60_000 })
    ]
    const conversations = [
      conversation('11111111-1111-4111-8111-111111111111', { turn: 'running' }),
      conversation('22222222-2222-4222-8222-222222222222', {
        turn: 'awaiting',
        request: { requestId: 'r1', kind: 'approval', tool: 'Bash', title: 'npm test', decisions: ['allow', 'deny'], open: 1 }
      })
    ]
    const usages = [usage('claude', 100, { updatedAt: clock }), usage('codex', 30, { updatedAt: clock })]
    const service = new ShiftService(file, { tasks: { list: () => tasks }, conversations: { list: () => conversations }, usage: { list: () => usages } }, () => clock)
    try {
      const digest = service.update({ enabled: true, startMinute: 9 * 60, endMinute: 18 * 60, markSeen: true })
      expect(digest.active).toBe(true)
      expect(digest.since).toBe(clock)
      expect(digest.tasks).toMatchObject({ running: 1, review: 1, awaiting: 1, doneSince: 1, abandonedSince: 0 })
      expect(digest.conversations).toEqual({ running: 1, awaiting: 1 })
      expect(digest.quota.map((entry) => entry.agent)).toEqual(['codex', 'claude'])
      expect(digest.recommendedAgent).toBe('codex')
      expect(digest.actions.map((entry) => `${entry.kind}:${entry.id}:${entry.reason}`)).toEqual([
        'task:review:待验收',
        'task:run:等待你回答',
        'conversation:22222222-2222-4222-8222-222222222222:等待批准'
      ])
      expect(digest.summary).toContain('当前值班中')
      expect(digest.summary).toContain('建议优先使用：Codex')
      expect(digest.summary).toContain('任务完成 1')

      clock += 60_000
      const next = service.update({ markSeen: true })
      expect(next.since).toBe(clock)
      expect(next.tasks.doneSince).toBe(0)
    } finally {
      service.close()
    }
  })

  it('keeps shift settings across a restart and tolerates unreadable data', () => {
    const first = new ShiftService(file, { tasks: { list: () => [] }, conversations: { list: () => [] }, usage: { list: () => [] } }, () => clock)
    first.update({ enabled: true, startMinute: 8 * 60, endMinute: 20 * 60 })
    first.close()
    const second = new ShiftService(file, { tasks: { list: () => [] }, conversations: { list: () => [] }, usage: { list: () => [] } }, () => clock)
    try {
      expect(second.settings()).toMatchObject({ enabled: true, startMinute: 8 * 60, endMinute: 20 * 60 })
      expect(second.update({ enabled: false }).active).toBe(false)
    } finally {
      second.close()
    }
  })
})
