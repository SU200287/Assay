import { describe, expect, it, beforeEach } from 'vitest'
import { ConversationSplitBatch } from '@antumi/protocol'
import {
  clearSplitCache,
  hasSplitChildren,
  rememberSplitBatches,
  upsertSplitBatch
} from './split-cache'

function batch(parent: string, conversationId: string | null): ReturnType<typeof ConversationSplitBatch.parse> {
  return ConversationSplitBatch.parse({
    id: crypto.randomUUID(),
    parentConversationId: parent,
    ref: crypto.randomUUID(),
    createdAt: 1,
    main: { groupId: null, sent: true, error: null },
    children: [
      {
        id: crypto.randomUUID(),
        groupId: 'g1',
        title: '子会话',
        conversationId,
        state: conversationId ? 'sent' : 'pending',
        summary: null,
        error: null
      }
    ]
  })
}

beforeEach(() => clearSplitCache())

describe('split cache', () => {
  it('tracks which parent conversations have child conversations', () => {
    const parent = crypto.randomUUID()
    expect(hasSplitChildren(parent)).toBe(false)
    rememberSplitBatches(parent, [batch(parent, crypto.randomUUID())])
    expect(hasSplitChildren(parent)).toBe(true)
  })

  it('ignores batches without child conversations (e.g. rooms/pending-only)', () => {
    const parent = crypto.randomUUID()
    rememberSplitBatches(parent, [batch(parent, null)])
    expect(hasSplitChildren(parent)).toBe(false)
  })

  it('upserts a batch and drops the parent when its last child conversation is removed', () => {
    const parent = crypto.randomUUID()
    const first = batch(parent, crypto.randomUUID())
    rememberSplitBatches(parent, [first])
    const updated = { ...first, version: 2 }
    upsertSplitBatch(updated)
    expect(hasSplitChildren(parent)).toBe(true)
    const removed = { ...first, version: 3, children: [] }
    upsertSplitBatch(removed)
    expect(hasSplitChildren(parent)).toBe(false)
  })
})
