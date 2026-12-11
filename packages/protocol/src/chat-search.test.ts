import { describe, expect, it } from 'vitest'
import { chatItemSearchTexts, textMatches } from './chat-search'
import type { ChatItem } from './chat'

const base = (stageId = '00000000-0000-4000-8000-000000000001') => ({ stageId, revision: 1, at: 1 })

function user(text: string): ChatItem {
  return { ...base(), kind: 'user', id: 'u:1', text, images: [] }
}

function tool(output: string, diffPath = 'src/a.ts'): ChatItem {
  return {
    ...base(),
    kind: 'tool',
    id: 't:1',
    name: 'Bash',
    title: 'pnpm test',
    description: null,
    input: null,
    status: 'done',
    output,
    diffs: [{ path: diffPath, change: 'update', patch: '' }]
  }
}

describe('chat search text', () => {
  it('searches structured fields, not only visible message text', () => {
    const item = tool('error in parser', 'src/parser.ts')
    expect(chatItemSearchTexts(item)).toEqual(['pnpm test', '', 'error in parser', 'src/parser.ts'])
  })

  it('matches literally and ignores case, including CJK', () => {
    expect(textMatches('AaA', 'a')).toHaveLength(3)
    expect(textMatches('会话历史加载', '历史')).toEqual([{ start: 2, end: 4 }])
  })

  it('does not search the client gap notice', () => {
    const gap: ChatItem = {
      ...base(),
      kind: 'notice',
      id: 'gap:u:1',
      level: 'info',
      text: '已跳到较早的消息；中间未加载的历史已省略。'
    }
    expect(chatItemSearchTexts(gap)).toEqual([])
  })
})
