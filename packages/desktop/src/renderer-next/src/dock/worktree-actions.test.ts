import { describe, expect, it } from 'vitest'
import { openWithAppsOf, worktreeConversationId } from './worktree-actions'

describe('worktree actions', () => {
  it('opens the worktree conversation, task conversation, or delegated parent', () => {
    expect(
      worktreeConversationId({ conversation: { id: 'own' }, task: null, worktree: {} })
    ).toBe('own')
    expect(
      worktreeConversationId({
        conversation: null,
        task: { conversationId: 'task' },
        worktree: { conversationId: 'other' }
      })
    ).toBe('task')
    expect(
      worktreeConversationId({
        conversation: null,
        task: null,
        worktree: { agentCall: { parentId: 'parent' } }
      })
    ).toBe('parent')
    expect(
      worktreeConversationId({ conversation: null, task: null, worktree: {} })
    ).toBeNull()
  })

  it('keeps only well-formed apps from the preload', () => {
    expect(
      openWithAppsOf([
        { id: 'code', name: 'VS Code', icon: 'data:' },
        { id: 1, name: 'bad' },
        null,
        'text'
      ])
    ).toEqual([{ id: 'code', name: 'VS Code' }])
    expect(openWithAppsOf(undefined)).toEqual([])
  })
})
