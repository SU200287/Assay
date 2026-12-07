import { describe, expect, it } from 'vitest'
import { newChatProject } from './NewChatEntry'

describe('newChatProject', () => {
  it('uses the conversation group path when projectPaths is empty', () => {
    expect(newChatProject({
      section: 'conversations',
      selectedConversationId: 'c1',
      conversations: { c1: { projectGroupPath: '/repo', projectPaths: [], workspacePath: '/repo' } },
      selectedId: null,
      tasks: {}
    })).toBe('/repo')
  })

  it('falls back to a scratch conversation workspace', () => {
    expect(newChatProject({
      section: 'conversations',
      selectedConversationId: 'c2',
      conversations: { c2: { projectPaths: [], workspacePath: '/scratch' } },
      selectedId: null,
      tasks: {}
    })).toBe('/scratch')
  })

  it('uses the task source project rather than its worktree', () => {
    expect(newChatProject({
      section: 'tasks',
      selectedConversationId: null,
      conversations: {},
      selectedId: 't1',
      tasks: { t1: { repos: [{ path: '/repo' }] } }
    })).toBe('/repo')
  })

  it('returns null when nothing is open', () => {
    expect(newChatProject({
      section: 'conversations',
      selectedConversationId: null,
      conversations: {},
      selectedId: null,
      tasks: {}
    })).toBeNull()
  })
})
