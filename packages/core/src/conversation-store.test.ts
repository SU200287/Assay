import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConversationStore } from './conversation-store'
import { TaskStore } from './task-store'

const ID = '00000000-0000-4000-8000-000000000001'

describe('ConversationStore lifecycle', () => {
  let root: string
  let file: string
  let clock: number
  let tasks: TaskStore
  let store: ConversationStore

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-conversation-store-'))
    file = path.join(root, 'antumi.db')
    clock = 1000
    tasks = new TaskStore(file)
    store = new ConversationStore(file, () => clock)
  })

  afterEach(() => {
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('adds the lifecycle columns to an existing database without losing its conversations', () => {
    // A database as an older core left it: TaskStore's schema, no lifecycle columns.
    const legacyFile = path.join(root, 'legacy.db')
    const legacyTasks = new TaskStore(legacyFile)
    const raw = new DatabaseSync(legacyFile)
    raw.prepare(`INSERT INTO conversations
      (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(ID, '旧会话', 1, 'claude', root, 0, 5, 6)
    raw.close()
    legacyTasks.close()

    const migrated = new ConversationStore(legacyFile, () => clock)
    try {
      expect(migrated.get(ID)).toMatchObject({
        title: '旧会话',
        createdAt: 5,
        updatedAt: 6,
        settledAt: null,
        snoozedUntil: null,
        autoSettleDisabled: false
      })
    } finally {
      migrated.close()
    }
  })

  it('settles, snoozes and wakes without counting as activity', () => {
    const created = store.create('claude', root, [])
    store.setPinned(created.id, true)
    store.snooze(created.id, 9000)

    const settled = store.settle(created.id)
    expect(settled).toMatchObject({ settledAt: 1000, pinnedAt: null, snoozedUntil: null })
    expect(settled.updatedAt).toBe(created.updatedAt)

    expect(store.unsettle(created.id).settledAt).toBeNull()
    expect(store.snooze(created.id, 9000).snoozedUntil).toBe(9000)
    expect(store.wake(created.id).snoozedUntil).toBeNull()
    expect(store.activate(store.settle(created.id).id)).toMatchObject({ settledAt: null, snoozedUntil: null })

    expect(store.setAutoSettleDisabled(created.id, true).autoSettleDisabled).toBe(true)
    expect(store.setAutoSettleDisabled(created.id, false).autoSettleDisabled).toBe(false)
  })

  it('records the agent process attaching and exiting without counting as activity', () => {
    const created = store.create('claude', root, [])
    clock = 2000
    expect(store.setSession(created.id, 'pipe-1')).toMatchObject({ sessionId: 'pipe-1', updatedAt: created.updatedAt })
    clock = 3000
    expect(store.setSession(created.id, null, 'codex')).toMatchObject({
      sessionId: null,
      agent: 'codex',
      updatedAt: created.updatedAt
    })
  })
})
