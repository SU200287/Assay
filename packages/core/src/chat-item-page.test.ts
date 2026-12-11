import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import {
  decodeChatItemCursor,
  encodeChatItemCursor,
  takeChatItemPage,
  type ChatStageItems
} from './chat-item-page'

let sequence = 0
const base = (stageId: string) => ({ stageId, revision: 1, at: ++sequence })

function user(stageId: string, id: string): ChatItem {
  return { ...base(stageId), kind: 'user', id, text: 'question', images: [] }
}

function assistant(stageId: string, id: string): ChatItem {
  return { ...base(stageId), kind: 'assistant', id, text: 'answer', streaming: false }
}

function tool(stageId: string, id: string): ChatItem {
  return {
    ...base(stageId),
    kind: 'tool',
    id,
    name: 'Bash',
    title: 'pnpm test',
    input: null,
    status: 'done',
    output: 'ok',
    diffs: []
  }
}

function stages(items: ChatItem[][]): { count: number; read: (index: number) => ChatStageItems } {
  const pages = items.map((each, index) => ({ id: `stage-${index}`, items: each }))
  return { count: pages.length, read: (index) => pages[index]! }
}

describe('chat item cursor', () => {
  it('round-trips a stage and item id', () => {
    const cursor = encodeChatItemCursor('stage-1', 'u:ref:1')
    expect(decodeChatItemCursor(cursor)).toEqual({ stageId: 'stage-1', itemId: 'u:ref:1' })
  })

  it('rejects a cursor that is not a pair of ids', () => {
    expect(decodeChatItemCursor('not-base64')).toBeNull()
    expect(decodeChatItemCursor(Buffer.from('["stage"]').toString('base64url'))).toBeNull()
  })
})

describe('takeChatItemPage', () => {
  it('keeps the latest user message on a tail page and resumes exactly before it', () => {
    const read = stages([
      [assistant('stage-0', 'a0')],
      [user('stage-1', 'u1'), assistant('stage-1', 'a1'), tool('stage-1', 't1'), tool('stage-1', 't2')]
    ])
    const tail = takeChatItemPage(read.count, read.read, { limit: 2, tail: true })
    expect(tail.items.map((item) => item.id)).toEqual(['u1', 'a1', 't1', 't2'])
    expect(tail.cursor).not.toBeNull()
    expect(tail.exhausted).toBe(false)

    const older = takeChatItemPage(read.count, read.read, {
      limit: 2,
      end: { stageIndex: 1, itemIndex: 0 }
    })
    expect(older.items.map((item) => item.id)).toEqual(['a0'])
    expect(older.cursor).toBeNull()
    expect(older.exhausted).toBe(true)
  })

  it('pages across stages without repeating or losing an item', () => {
    const read = stages([
      [user('stage-0', 'u0'), assistant('stage-0', 'a0')],
      [user('stage-1', 'u1'), tool('stage-1', 't1')],
      [user('stage-2', 'u2'), assistant('stage-2', 'a2')]
    ])
    const seen: string[] = []
    let page = takeChatItemPage(read.count, read.read, { limit: 2, tail: true })
    seen.unshift(...page.items.map((item) => item.id))
    while (page.cursor) {
      const decoded = decodeChatItemCursor(page.cursor)!
      const stageIndex = Number(decoded.stageId.slice('stage-'.length))
      const items = read.read(stageIndex).items
      const itemIndex = items.findIndex((item) => item.id === decoded.itemId)
      page = takeChatItemPage(read.count, read.read, { limit: 2, end: { stageIndex, itemIndex } })
      seen.unshift(...page.items.map((item) => item.id))
    }
    expect(seen).toEqual(['u0', 'a0', 'u1', 't1', 'u2', 'a2'])
  })

  it('returns the whole conversation when the newest turn has no user message', () => {
    const read = stages([[assistant('stage-0', 'a0'), tool('stage-0', 't0')]])
    const page = takeChatItemPage(read.count, read.read, { limit: 1, tail: true })
    expect(page.items.map((item) => item.id)).toEqual(['a0', 't0'])
    expect(page.cursor).toBeNull()
    expect(page.exhausted).toBe(true)
  })
})
