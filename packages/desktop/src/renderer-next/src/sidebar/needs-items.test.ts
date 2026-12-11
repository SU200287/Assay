import { describe, expect, it } from 'vitest'
import { buildNeedItems, type NeedConversation, type NeedTask } from './needs-items'

function conversation(overrides: Partial<NeedConversation> & Pick<NeedConversation, 'id'>): NeedConversation {
  return {
    title: `会话 ${overrides.id}`,
    updatedAt: 100,
    projectPaths: ['E:/work/api'],
    workspacePath: 'E:/work/api',
    chat: { turn: 'idle' },
    lastTurn: null,
    ...overrides
  }
}

function task(overrides: Partial<NeedTask> & Pick<NeedTask, 'id'>): NeedTask {
  return {
    title: `任务 ${overrides.id}`,
    status: 'running',
    awaitingInput: false,
    conversationId: `conversation-${overrides.id}`,
    updatedAt: 100,
    repos: [],
    ...overrides
  }
}

describe('buildNeedItems', () => {
  it('classifies waiting, failed and unread conversations', () => {
    const items = buildNeedItems({
      conversations: [
        conversation({ id: 'waiting', chat: { turn: 'awaiting' }, updatedAt: 3 }),
        conversation({ id: 'failed', lastTurn: { stageId: 's', id: 't', state: 'failed' }, updatedAt: 2 }),
        conversation({ id: 'unread', chat: { turn: 'idle' }, updatedAt: 1 })
      ],
      tasks: [],
      unread: ['unread']
    })

    expect(items.map((item) => [item.key, item.category])).toEqual([
      ['chat:waiting', 'wait'],
      ['chat:failed', 'failed'],
      ['chat:unread', 'done']
    ])
  })

  it('shows a waiting task once and keeps its chat out of the list', () => {
    const items = buildNeedItems({
      conversations: [
        conversation({ id: 'conversation-1', chat: { turn: 'awaiting' } }),
        conversation({ id: 'conversation-2', chat: { turn: 'awaiting' } })
      ],
      tasks: [task({ id: '1', awaitingInput: true, updatedAt: 50 })],
      unread: []
    })

    expect(items.map((item) => item.key)).toEqual(['task:1', 'chat:conversation-2'])
    expect(items[0]?.category).toBe('wait')
  })

  it('marks a review task as completed and names its action', () => {
    const [item] = buildNeedItems({
      conversations: [conversation({ id: 'conversation-1' })],
      tasks: [task({ id: '1', status: 'review' })],
      unread: []
    })

    expect(item).toMatchObject({
      key: 'task:1',
      category: 'done',
      dot: 'ok',
      action: '查看结果',
      project: '未归属项目'
    })
  })

  it('describes an approval request in the waiting row', () => {
    const [item] = buildNeedItems({
      conversations: [
        conversation({
          id: 'approval',
          chat: {
            turn: 'awaiting',
            request: {
              requestId: 'request-1',
              kind: 'approval',
              tool: 'Bash',
              title: 'pnpm test',
              decisions: ['allow', 'deny'],
              open: 1
            }
          }
        })
      ],
      tasks: [],
      unread: []
    })

    expect(item).toMatchObject({ request: 'pnpm test', action: '去批准', label: '等待批准' })
    expect(item?.meta).toContain('等待批准')
  })

  it('skips a task with no conversation to return to', () => {
    const items = buildNeedItems({
      conversations: [],
      tasks: [task({ id: '1', status: 'review', conversationId: null })],
      unread: []
    })

    expect(items).toEqual([])
  })

  it('lists a waiting task whose conversation is not loaded yet, still pointing at it', () => {
    const [item] = buildNeedItems({
      conversations: [],
      tasks: [task({ id: '1', awaitingInput: true, conversationId: 'conversation-1' })],
      unread: []
    })

    expect(item).toMatchObject({
      key: 'task:1',
      category: 'wait',
      request: null,
      action: '去回答',
      conversationId: 'conversation-1'
    })
  })

  it('carries title, category, project, age and action for a review task', () => {
    const [item] = buildNeedItems({
      conversations: [conversation({ id: 'conversation-1' })],
      tasks: [
        task({
          id: '1',
          title: '补齐接口测试',
          status: 'review',
          updatedAt: 42,
          repos: [{ path: 'E:/work/api' }]
        })
      ],
      unread: []
    })

    expect(item).toMatchObject({
      title: '补齐接口测试',
      category: 'done',
      label: '待验收',
      project: 'api',
      at: 42,
      request: null,
      action: '查看结果',
      dot: 'ok',
      conversationId: 'conversation-1'
    })
  })

  it('uses the task project and the approval request for a waiting task', () => {
    const [item] = buildNeedItems({
      conversations: [
        conversation({
          id: 'conversation-1',
          projectGroupPath: 'E:/work/web',
          chat: {
            turn: 'awaiting',
            request: {
              requestId: 'request-1',
              kind: 'approval',
              tool: 'Bash',
              title: 'pnpm build',
              decisions: ['allow', 'deny'],
              open: 1
            }
          }
        })
      ],
      tasks: [task({ id: '1', awaitingInput: true, repos: [{ path: 'E:/work/web' }] })],
      unread: []
    })

    expect(item).toMatchObject({
      project: 'web',
      request: 'pnpm build',
      label: '等待批准',
      action: '去批准'
    })
  })

  it('describes a question request and its action', () => {
    const [item] = buildNeedItems({
      conversations: [
        conversation({
          id: 'question',
          chat: {
            turn: 'awaiting',
            request: {
              requestId: 'request-1',
              kind: 'question',
              tool: null,
              title: '要用哪个数据库？',
              decisions: [],
              open: 1
            }
          }
        })
      ],
      tasks: [],
      unread: []
    })

    expect(item).toMatchObject({
      request: '要用哪个数据库？',
      label: '等待回答',
      action: '去回答'
    })
  })

  it('keeps a failed chat ahead of its unread state', () => {
    const [item] = buildNeedItems({
      conversations: [
        conversation({ id: 'failed', lastTurn: { stageId: 's', id: 't', state: 'failed' } })
      ],
      tasks: [],
      unread: ['failed']
    })

    expect(item).toMatchObject({ key: 'chat:failed', category: 'failed', label: '失败', dot: 'bad' })
  })

  it('keeps an awaiting chat in wait even when it is unread', () => {
    const [item] = buildNeedItems({
      conversations: [conversation({ id: 'waiting', chat: { turn: 'awaiting' } })],
      tasks: [],
      unread: ['waiting']
    })

    expect(item).toMatchObject({ key: 'chat:waiting', category: 'wait', label: '等待回答' })
  })

  it('leaves a read idle chat out of the inbox', () => {
    const items = buildNeedItems({
      conversations: [conversation({ id: 'idle', chat: { turn: 'idle' } })],
      tasks: [],
      unread: []
    })

    expect(items).toEqual([])
  })

  it('dedupes a review task and its unread chat into one row', () => {
    const items = buildNeedItems({
      conversations: [conversation({ id: 'conversation-1', chat: { turn: 'idle' } })],
      tasks: [task({ id: '1', status: 'review' })],
      unread: ['conversation-1']
    })

    expect(items.map((item) => item.key)).toEqual(['task:1'])
  })

  it('ignores tasks outside running-awaiting and review', () => {
    const items = buildNeedItems({
      conversations: [],
      tasks: [
        task({ id: 'pending', status: 'pending' }),
        task({ id: 'done', status: 'done' }),
        task({ id: 'abandoned', status: 'abandoned' }),
        task({ id: 'running', status: 'running', awaitingInput: false })
      ],
      unread: []
    })

    expect(items).toEqual([])
  })

  it('falls back to a clear project name for a chat without a path', () => {
    const [item] = buildNeedItems({
      conversations: [
        conversation({
          id: 'draft',
          projectPaths: [],
          workspacePath: '',
          chat: { turn: 'awaiting' }
        })
      ],
      tasks: [],
      unread: []
    })

    expect(item?.project).toBe('未归属项目')
  })

  it('orders waiting first, then failed, then done, oldest first within a category', () => {
    const items = buildNeedItems({
      conversations: [
        conversation({ id: 'done', updatedAt: 5, chat: { turn: 'idle' } }),
        conversation({ id: 'failed', updatedAt: 5, lastTurn: { stageId: 's', id: 't', state: 'failed' } }),
        conversation({ id: 'wait-new', updatedAt: 300, chat: { turn: 'awaiting' } }),
        conversation({ id: 'wait-old', updatedAt: 100, chat: { turn: 'awaiting' } })
      ],
      tasks: [],
      unread: ['done']
    })

    expect(items.map((item) => item.key)).toEqual([
      'chat:wait-old',
      'chat:wait-new',
      'chat:failed',
      'chat:done'
    ])
  })
})
