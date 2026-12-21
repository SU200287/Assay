import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { CACHED_CONVERSATIONS, CACHED_CONVERSATION_BYTES, keepCachedConversation } from './core'

function stateWith(conversationIds: string[], text: string) {
  const itemsByConversation: Record<string, ChatItem[]> = {}
  for (const id of conversationIds) {
    itemsByConversation[id] = [{
      id: `assistant:${id}`,
      stageId: 'stage',
      at: 0,
      revision: 0,
      kind: 'assistant',
      text,
      streaming: false
    } as ChatItem]
  }
  return {
    activeId: conversationIds[0] ?? null,
    cacheOrder: [...conversationIds],
    itemsByConversation,
    pages: {}
  }
}

describe('renderer conversation cache budget', () => {
  it('keeps the most recent conversations within the count limit', () => {
    const ids = ['current', 'a', 'b', 'c', 'd', 'e']
    const state = stateWith(ids, 'short')
    const kept = keepCachedConversation(state as never, 'current')
    expect(kept.cacheOrder).toEqual(['b', 'c', 'd', 'e', 'current'])
    expect(Object.keys(kept.itemsByConversation)).toHaveLength(CACHED_CONVERSATIONS)
    expect(kept.itemsByConversation.current).toBeDefined()
  })

  it('evicts oldest idle conversations until the byte budget is met', () => {
    const ids = ['current', 'a', 'b', 'c', 'd', 'e']
    // 每条约 4M 个字符 → 估算约 8MB（另有固定开销）；6 个会话超出 bytes 预算，需要淘汰最久未用的非当前会话。
    const state = stateWith(ids, 'x'.repeat(4 * 1024 * 1024))
    const kept = keepCachedConversation(state as never, 'current')
    expect(CACHED_CONVERSATION_BYTES).toBe(32 * 1024 * 1024)
    expect(kept.cacheOrder).toEqual(['d', 'e', 'current'])
    expect(kept.itemsByConversation.a).toBeUndefined()
    expect(kept.itemsByConversation.b).toBeUndefined()
    expect(kept.itemsByConversation.current).toBeDefined()
  })

  it('never evicts the current or active conversation even when it is over budget alone', () => {
    const ids = ['current', 'a']
    const state = stateWith(ids, 'x'.repeat(20 * 1024 * 1024))
    const kept = keepCachedConversation(state as never, 'current')
    expect(kept.cacheOrder).toEqual(['current'])
    expect(kept.itemsByConversation.current).toBeDefined()
  })
})
