import { describe, expect, it } from 'vitest'
import type { TaskRepo } from '@antumi/protocol'
import { gitRepoPathFor, gitTargetFor } from './git-target'

function repo(path: string, extra: Partial<TaskRepo> = {}): TaskRepo {
  return { path, worktreePath: `${path}-worktree`, branch: 'antumi/task', startRef: null, start: null, ...extra }
}

describe('git target routing', () => {
  it('targets the task when the conversation runs one', () => {
    expect(gitTargetFor({ conversationId: 'chat-1', taskId: 'task-1' }, '/code/app')).toEqual({
      kind: 'task',
      id: 'task-1',
      project: '/code/app'
    })
  })

  it('keeps a free conversation as its own target', () => {
    expect(gitTargetFor({ conversationId: 'chat-1', taskId: null }, '/code/app')).toEqual({
      kind: 'conversation',
      id: 'chat-1',
      project: '/code/app'
    })
  })
})

describe('git repo path selection', () => {
  it('uses the picked repo, never the worktree the agent edits', () => {
    expect(
      gitRepoPathFor({
        taskId: 'task-1',
        task: { repos: [repo('/code/app')] },
        branches: [{ path: '/code/app-worktree' }],
        changes: [{ path: '/code/app-worktree' }],
        workspacePath: '/code/app-worktree'
      })
    ).toBe('/code/app')
  })

  it('prefers the primary non-reference repo', () => {
    expect(
      gitRepoPathFor({
        taskId: 'task-1',
        task: { repos: [repo('/code/app'), repo('/code/docs', { reference: true })] },
        branches: null,
        changes: null,
        workspacePath: null
      })
    ).toBe('/code/app')
  })

  it('falls back to the task RPCs that already answer with repo paths', () => {
    expect(
      gitRepoPathFor({
        taskId: 'task-1',
        task: null,
        branches: [{ path: '/code/app' }],
        changes: null,
        workspacePath: '/code/app-worktree'
      })
    ).toBe('/code/app')
  })

  it('does not leak a worktree path when an unread task has no listed repo', () => {
    expect(
      gitRepoPathFor({
        taskId: 'task-1',
        task: null,
        branches: null,
        changes: null,
        workspacePath: '/code/app-worktree'
      })
    ).toBe('')
  })

  it('lets a free conversation use its own workspace', () => {
    expect(
      gitRepoPathFor({
        taskId: null,
        task: null,
        branches: null,
        changes: null,
        workspacePath: '/code/chat'
      })
    ).toBe('/code/chat')
  })
})
