import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { contextTitle, requestContextFor } from './request-context'

const base = { stageId: 'stage-1', revision: 1, at: 0 }

const user = (id: string, text: string): ChatItem => ({
  ...base,
  id,
  kind: 'user',
  text,
  images: []
})

const assistant = (id: string, text: string): ChatItem => ({
  ...base,
  id,
  kind: 'assistant',
  text,
  streaming: false
})

const question = (id: string): ChatItem => ({
  ...base,
  id,
  kind: 'question',
  requestId: `request-${id}`,
  questions: [
    {
      id: 'confirm',
      header: '设计确认',
      question: '是否按上述设计开始实施？',
      options: [{ id: 'yes', label: '确认', description: null }],
      multiSelect: false
    }
  ],
  answers: null,
  resolution: null
})

const turn = (id: string): ChatItem => ({
  ...base,
  id,
  kind: 'turn',
  state: 'completed',
  error: null,
  durationMs: 1000
})

describe('contextTitle', () => {
  it('takes the first heading outside fenced code', () => {
    const text = '```bash\n# not a title\n```\n\n## 设计检验（先确认，确认后再动手）\n\n正文'
    expect(contextTitle(text)).toBe('设计检验（先确认，确认后再动手）')
  })

  it('returns null when the text has no heading', () => {
    expect(contextTitle('先确认两件事：\n\n1. 范围\n2. 时间')).toBeNull()
  })
})

describe('requestContextFor', () => {
  it('collects the assistant reply since the last user message before the question', () => {
    const items = [user('u1', '实现这个'), assistant('a1', '## 设计检验\n\n1. 改页面\n2. 改存储过程'), question('q1')]
    const context = requestContextFor(items, 'q1')
    expect(context).toMatchObject({
      title: '设计检验',
      substantial: true,
      markdown: '## 设计检验\n\n1. 改页面\n2. 改存储过程'
    })
  })

  it('stops at the user message and does not leak the previous turn', () => {
    const items = [
      assistant('a0', '## 上一轮结论\n\n这是上一次的正文'),
      user('u1', '新的要求'),
      assistant('a1', '需要确认一下'),
      question('q1')
    ]
    const context = requestContextFor(items, 'q1')
    expect(context?.markdown).toBe('需要确认一下')
    expect(context?.substantial).toBe(false)
  })

  it('stops at the end of the previous turn when no user message follows it', () => {
    const items = [assistant('a0', '上一轮的正文'), turn('t1'), question('q1')]
    expect(requestContextFor(items, 'q1')).toBeNull()
  })

  it('joins several assistant messages in order', () => {
    const items = [user('u1', '继续'), assistant('a1', '先看现状'), assistant('a2', '## 方案\n\n只改一处'), question('q1')]
    expect(requestContextFor(items, 'q1')?.markdown).toBe('先看现状\n\n## 方案\n\n只改一处')
  })

  it('returns null without an assistant reply or an unknown request', () => {
    expect(requestContextFor([user('u1', '你好'), question('q1')], 'q1')).toBeNull()
    expect(requestContextFor([assistant('a1', '## 方案\n\n正文'), question('q1')], 'missing')).toBeNull()
  })
})
