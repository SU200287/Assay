import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { applyChatDeltas } from './chat-deltas'

const assistant = (id: string, text = ''): ChatItem => ({
  kind: 'assistant',
  id,
  stageId: 'stage-1',
  revision: 1,
  at: 1,
  text,
  streaming: true
})

const user = (): ChatItem => ({
  kind: 'user',
  id: 'u-1',
  stageId: 'stage-1',
  revision: 1,
  at: 0,
  text: '问题',
  images: []
})

describe('applyChatDeltas', () => {
  it('merges deltas for the same item in arrival order', () => {
    const input = { chat: [user(), assistant('a-1', 'A')] }
    const next = applyChatDeltas(input, [
      { conversationId: 'chat', itemId: 'a-1', append: 'B' },
      { conversationId: 'chat', itemId: 'a-1', append: 'C' }
    ])
    expect(next?.chat?.[1]).toMatchObject({ id: 'a-1', text: 'ABC' })
    expect(input.chat[1]).toMatchObject({ text: 'A' })
  })

  it('only appends to loaded assistant and reasoning items', () => {
    const reasoning: ChatItem = {
      kind: 'reasoning',
      id: 'r-1',
      stageId: 'stage-1',
      revision: 1,
      at: 0,
      text: '想',
      streaming: true
    }
    const next = applyChatDeltas(
      { chat: [user(), reasoning] },
      [
        { conversationId: 'chat', itemId: 'u-1', append: 'x' },
        { conversationId: 'chat', itemId: 'r-1', append: '法' },
        { conversationId: 'missing', itemId: 'a-1', append: 'y' }
      ]
    )
    expect(next?.chat?.map((item) => ('text' in item ? item.text : ''))).toEqual(['问题', '想法'])
    expect(next).not.toHaveProperty('missing')
  })

  it('returns null when nothing changes so the caller can skip a render', () => {
    expect(applyChatDeltas({ chat: [user()] }, [
      { conversationId: 'chat', itemId: 'u-1', append: 'x' },
      { conversationId: 'other', itemId: 'a-1', append: 'y' }
    ])).toBeNull()
    expect(applyChatDeltas({ chat: [assistant('a-1')] }, [])).toBeNull()
  })
})
