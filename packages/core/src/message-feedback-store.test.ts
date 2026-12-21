import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConversationStore } from './conversation-store'
import { TaskStore } from './task-store'

const CONVERSATION = '00000000-0000-4000-8000-0000000000e5'

describe('message feedback storage', () => {
  let root: string
  let tasks: TaskStore
  let store: ConversationStore

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-feedback-'))
    const file = path.join(root, 'antumi.db')
    tasks = new TaskStore(file)
    store = new ConversationStore(file)
    store.create('claude', root, [], CONVERSATION)
  })

  afterEach(() => {
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('saves, updates and deletes one row per (conversation, stage, item)', () => {
    store.saveFeedback({
      conversationId: CONVERSATION,
      stageId: 'stage-1',
      itemId: 'a:1',
      rating: 'positive',
      category: null,
      note: null,
      createdAt: 100,
      updatedAt: 100
    })
    expect(store.listFeedback(CONVERSATION)).toHaveLength(1)
    expect(store.getFeedback(CONVERSATION, 'stage-1', 'a:1')).toMatchObject({ rating: 'positive', category: null, note: null })

    store.saveFeedback({
      conversationId: CONVERSATION,
      stageId: 'stage-1',
      itemId: 'a:1',
      rating: 'negative',
      category: 'task-result',
      note: '结果不对',
      createdAt: 999,
      updatedAt: 200
    })
    const updated = store.getFeedback(CONVERSATION, 'stage-1', 'a:1')
    expect(updated).toMatchObject({ rating: 'negative', category: 'task-result', note: '结果不对', createdAt: 100, updatedAt: 200 })
    expect(store.listFeedback(CONVERSATION)).toHaveLength(1)

    store.saveFeedback({
      conversationId: CONVERSATION,
      stageId: 'stage-2',
      itemId: 'a:1',
      rating: 'positive',
      category: null,
      note: null,
      createdAt: 300,
      updatedAt: 300
    })
    expect(store.listFeedback(CONVERSATION)).toHaveLength(2)

    store.deleteFeedback(CONVERSATION, 'stage-1', 'a:1')
    expect(store.getFeedback(CONVERSATION, 'stage-1', 'a:1')).toBeNull()
    expect(store.listFeedback(CONVERSATION)).toHaveLength(1)

    store.deleteConversationFeedback(CONVERSATION)
    expect(store.listFeedback(CONVERSATION)).toEqual([])
  })
})
