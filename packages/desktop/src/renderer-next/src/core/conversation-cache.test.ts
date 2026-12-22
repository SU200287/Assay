import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { parseCachedConversation } from './conversation-cache'

const item: ChatItem = {
  id: 'u:1',
  stageId: 'stage-1',
  revision: 1,
  at: 1,
  kind: 'user',
  text: 'hello',
  images: []
}

describe('parseCachedConversation', () => {
  it('drops legacy snapshots whose page token may disagree with their items', () => {
    const legacy = {
      items: [item],
      page: { before: null, cursor: null },
      savedAt: Date.now()
    }

    expect(parseCachedConversation(legacy)).toBeNull()
  })

  it('accepts snapshots written with the current format', () => {
    const record = {
      items: [item],
      page: { before: 'stage-1', cursor: 'cursor-1' },
      savedAt: Date.now(),
      format: 2
    }

    expect(parseCachedConversation(record)).toMatchObject({
      items: [item],
      page: { before: 'stage-1', cursor: 'cursor-1' },
      format: 2
    })
  })
})
