import { describe, expect, it } from 'vitest'
import type { ProjectHead } from '@antumi/protocol'
import { gitRepoGroups, repoActionBlocker, type RepoChangeView } from './multi-repo'
import { gitTargetFor } from './git-target'

// A project group's chat carries one project path per member repository. Source Control must keep
// those repositories apart: each file, commit and action targets the member it came from.
function head(path: string, extra: Partial<ProjectHead> = {}): ProjectHead {
  return { path, branch: 'main', detached: false, ...extra }
}

function change(path: string, files: string[], extra: Partial<RepoChangeView> = {}): RepoChangeView {
  return {
    path,
    branch: 'main',
    base: null,
    commits: [],
    files: files.map((file) => ({ path: file, oldPath: null, kind: 'modified', additions: 1, deletions: 0 })),
    ...extra
  }
}

describe('project group source control routing', () => {
  const changes = [
    change('/code/group/api', ['src/api.ts'], { commits: [{ sha: 'aaaa111', subject: 'api work' }] }),
    change('/code/group/web', ['src/web.tsx'])
  ]
  const branches = [head('/code/group/api', { ahead: 2 }), head('/code/group/web')]
  const groups = gitRepoGroups({ taskId: null, changes, branches })

  it('keeps each member repository separate, with its own files and commits', () => {
    expect(groups.map((group) => [group.path, group.files.map((file) => file.path), group.commits.length])).toEqual([
      ['/code/group/api', ['src/api.ts'], 1],
      ['/code/group/web', ['src/web.tsx'], 0]
    ])
  })

  it('routes every action to the member repository, never to the group root', () => {
    expect(groups.map((group) => gitTargetFor({ conversationId: 'chat-1', taskId: null }, group.path))).toEqual([
      { kind: 'conversation', id: 'chat-1', project: '/code/group/api' },
      { kind: 'conversation', id: 'chat-1', project: '/code/group/web' }
    ])
  })

  it('uses the task target for a group task, one repository at a time', () => {
    const taskGroups = gitRepoGroups({
      taskId: 'task-1',
      taskRepos: [
        { path: '/code/group/api', branch: 'antumi/task', worktreePath: '/wt/api', reference: false },
        { path: '/code/group/web', branch: 'antumi/task', worktreePath: '/wt/web', reference: false }
      ],
      changes,
      branches
    })
    expect(taskGroups.map((group) => gitTargetFor({ conversationId: 'chat-1', taskId: 'task-1' }, group.path))).toEqual([
      { kind: 'task', id: 'task-1', project: '/code/group/api' },
      { kind: 'task', id: 'task-1', project: '/code/group/web' }
    ])
  })

  it('blocks a commit in the repository that lacks a message, without blocking the other', () => {
    expect(repoActionBlocker(groups[0], 'commit', { message: 'api fix' })).toBeNull()
    expect(repoActionBlocker(groups[1], 'commit', { message: '' })).toBe('请填写这个仓库的提交信息。')
  })
})
