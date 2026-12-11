import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { findChatHits, nextFindIndex, textMatches } from './chat-find'
import { quoteBlockOf, withQuote } from './message-quote'

const base = { stageId: 'stage-1', revision: 1, at: 1 }

describe('findChatHits', () => {
  it('counts folded tool output along with visible messages, in message order', () => {
    const items: ChatItem[] = [
      { ...base, id: 'user-1', kind: 'user', text: 'hello world', images: [] },
      {
        ...base,
        id: 'tool-1',
        kind: 'tool',
        name: 'Bash',
        title: 'run tests',
        description: null,
        input: null,
        status: 'done',
        output: 'HELLO from folded output',
        diffs: []
      }
    ]
    expect(findChatHits(items, 'hello')).toEqual([
      { itemId: 'user-1', occurrence: 0 },
      { itemId: 'tool-1', occurrence: 0 }
    ])
  })

  it('finds plan text that is folded in the rendered details', () => {
    const items: ChatItem[] = [
      {
        ...base,
        id: 'plan-1',
        kind: 'approval',
        requestId: 'request-1',
        tool: 'ExitPlanMode',
        title: '计划',
        detail: '# 实现登录\n1. 新增登录页',
        toolItemId: null,
        decisions: ['allow', 'deny'],
        resolution: null
      }
    ]
    expect(findChatHits(items, '登录页')).toEqual([{ itemId: 'plan-1', occurrence: 0 }])
  })

  it('ignores an empty query and wraps navigation', () => {
    expect(findChatHits([], '   ')).toEqual([])
    expect(nextFindIndex(2, 1, 3)).toBe(0)
    expect(nextFindIndex(0, -1, 3)).toBe(2)
    expect(textMatches('aAa', 'a')).toHaveLength(3)
  })
})

describe('message quote', () => {
  it('compacts whitespace into one Markdown quote block', () => {
    expect(quoteBlockOf({ author: 'Claude', text: '  first\n second  ' })).toBe('> Claude：first second')
    expect(withQuote({ author: '你', text: '上下文' }, '继续')).toBe('> 你：上下文\n\n继续')
  })

  it('leaves the body untouched without a quote', () => {
    expect(withQuote(null, ' 继续 ')).toBe('继续')
  })
})
