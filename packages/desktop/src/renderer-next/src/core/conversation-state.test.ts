import { describe, expect, it } from 'vitest'
import { Task, type Conversation } from '@antumi/protocol'
import {
  UNREAD_LIMIT,
  addUnread,
  archivedChats,
  groupConversations,
  reconcileUnread,
  removeUnread,
  sourceAutoFromTask,
  sourceAutoInfo,
  unreadAfterChange
} from './core'

function conversation(
  overrides: Partial<Conversation> & Pick<Conversation, 'id'>
): Conversation {
  return {
    title: `会话 ${overrides.id}`,
    titleLocked: false,
    agent: 'claude',
    workspacePath: 'E:/work/api',
    projectPaths: ['E:/work/api'],
    managedWorkspace: false,
    sessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('automatic source badges', () => {
  const source = { provider: 'zentao', instance: 'default', name: '禅道', key: 'task-1', url: 'https://zentao.test/task-1' }
  const automaticTask = Task.parse({
    id: 'task', title: '自动任务', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude',
    source, sourceAutomation: { mode: 'direct', at: 123 }, createdAt: 1, updatedAt: 2
  })

  it('carries the stored automation provenance into the sidebar row', () => {
    expect(sourceAutoFromTask(automaticTask)).toEqual({
      provider: 'zentao', name: '禅道', key: 'task-1', url: 'https://zentao.test/task-1', mode: 'direct', at: 123
    })
    const groups = groupConversations([conversation({ id: 'chat', taskId: 'task', source })], [automaticTask])
    expect(groups[0]?.chats[0]?.autoSource).toEqual({
      provider: 'zentao', name: '禅道', key: 'task-1', url: 'https://zentao.test/task-1', mode: 'direct', at: 123
    })
    expect(archivedChats([conversation({ id: 'archived', taskId: 'task', source, archivedAt: 9 })], [automaticTask])[0]?.autoSource)
      .toMatchObject({ provider: 'zentao', key: 'task-1', mode: 'direct' })
  })

  it('does not mark manually imported or started source tasks, but keeps existing automatic analyses marked', () => {
    const manualTask = Task.parse({
      id: 'manual', title: '手动任务', details: '', status: 'pending', repos: [], dependsOn: [], agent: 'claude',
      source, createdAt: 1, updatedAt: 2
    })
    expect(sourceAutoFromTask(manualTask)).toBeNull()
    expect(sourceAutoInfo(conversation({ id: 'manual-chat', taskId: 'manual', source }), manualTask)).toBeNull()
    const autoAnalysis = conversation({ id: 'analysis', source, autoInvestigationId: 'a1', createdAt: 7 })
    expect(sourceAutoInfo(autoAnalysis)).toEqual({
      provider: 'zentao', name: '禅道', key: 'task-1', url: 'https://zentao.test/task-1', mode: 'investigate', at: 7
    })
  })
})

describe('archived chats', () => {
  it('derives the archive list from archivedAt, newest first', () => {
    const conversations = [
      conversation({ id: 'old', archivedAt: 10 }),
      conversation({ id: 'active' }),
      conversation({ id: 'new', archivedAt: 20 })
    ]

    expect(archivedChats(conversations).map((entry) => entry.id)).toEqual(['new', 'old'])
  })

  it('treats a conversation without archivedAt as active', () => {
    expect(archivedChats([conversation({ id: 'older-core' })])).toEqual([])
  })

  it('leaves archived chats out of active project groups', () => {
    const groups = groupConversations([
      conversation({ id: 'active' }),
      conversation({ id: 'archived', archivedAt: 5 })
    ])

    expect(groups.flatMap((group) => group.chats.map((chat) => chat.id))).toEqual(['active'])
  })
})

describe('unread transitions', () => {
  const running = conversation({ id: 'chat', chat: { turn: 'running' } })

  it('marks a settled turn unread only when its chat is not open', () => {
    const settled = conversation({ id: 'chat', chat: { turn: 'idle' } })

    expect(
      unreadAfterChange({ unread: [], conversationId: 'chat', previous: running, conversation: settled, activeId: null })
    ).toEqual(['chat'])
    expect(
      unreadAfterChange({ unread: [], conversationId: 'chat', previous: running, conversation: settled, activeId: 'chat' })
    ).toEqual([])
  })

  it('marks a waiting turn unread and clears it when the chat is opened', () => {
    const waiting = conversation({ id: 'chat', chat: { turn: 'awaiting' } })
    const unread = unreadAfterChange({
      unread: [],
      conversationId: 'chat',
      conversation: waiting,
      activeId: null
    })

    expect(unread).toEqual(['chat'])
    expect(
      unreadAfterChange({ unread, conversationId: 'chat', conversation: waiting, activeId: 'chat' })
    ).toEqual([])
  })

  it('does not mark an idle chat that was already idle', () => {
    const idle = conversation({ id: 'chat', chat: { turn: 'idle' } })

    expect(
      unreadAfterChange({ unread: [], conversationId: 'chat', previous: idle, conversation: idle, activeId: null })
    ).toEqual([])
  })

  it('drops unread state when a chat is archived', () => {
    const archived = conversation({ id: 'chat', archivedAt: 3, chat: { turn: 'idle' } })

    expect(
      unreadAfterChange({
        unread: ['chat', 'other'],
        conversationId: 'chat',
        conversation: archived,
        activeId: null
      })
    ).toEqual(['other'])
  })

  it('deduplicates ids and keeps the stored list bounded', () => {
    expect(addUnread(['chat'], 'chat')).toEqual(['chat'])

    const full = Array.from({ length: UNREAD_LIMIT + 2 }, (_, index) => `chat-${index}`)
    const bounded = addUnread(full, 'newest')
    expect(bounded).toHaveLength(UNREAD_LIMIT)
    expect(bounded.at(-1)).toBe('newest')
    expect(bounded).not.toContain('chat-0')
  })

  it('reconciles unread state against core after reconnect', () => {
    const conversations = [
      conversation({ id: 'live' }),
      conversation({ id: 'archived', archivedAt: 9 })
    ]

    expect(reconcileUnread(['live', 'archived', 'deleted'], conversations)).toEqual(['live'])
  })

  it('removes one conversation without disturbing the rest', () => {
    expect(removeUnread(['a', 'b'], 'a')).toEqual(['b'])
    expect(removeUnread(['b'], 'missing')).toEqual(['b'])
  })
})
