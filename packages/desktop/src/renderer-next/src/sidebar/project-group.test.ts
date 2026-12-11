import { describe, expect, it } from 'vitest'
import type { ProjectGroupInfo, TaskRepo } from '@antumi/protocol'
import { groupRootForConversation, groupRootsByMember, isNestedMember } from './project-group'

function repo(path: string): TaskRepo {
  return { path, worktreePath: `${path}-worktree`, branch: 'antumi/task', startRef: null, start: null }
}

function info(root: string, members: string[], group = true): ProjectGroupInfo {
  return {
    root,
    name: root.split('/').at(-1) ?? root,
    rootIsRepo: false,
    group,
    repos: members.map((path) => ({
      path,
      name: path.split('/').at(-1) ?? path,
      relative: path.slice(root.length + 1),
      depth: 1,
      branch: 'main',
      detached: false,
      changes: 0,
      ahead: 0,
      behind: 0
    })),
    truncated: false,
    timedOut: false
  }
}

describe('project group member mapping', () => {
  it('maps only real group members to their root', () => {
    const roots = groupRootsByMember([
      info('/code/group', ['/code/group/api', '/code/group/web']),
      info('/code/single', ['/code/single/only'], false)
    ])
    expect([...roots]).toEqual([
      ['/code/group/api', '/code/group'],
      ['/code/group/web', '/code/group']
    ])
    expect(isNestedMember('/code/group/api', roots)).toBe(true)
    expect(isNestedMember('/code/single/only', roots)).toBe(false)
  })

  it('puts a task chat under the root when every repo is in the same group', () => {
    const roots = groupRootsByMember([info('/code/group', ['/code/group/api', '/code/group/web'])])
    const tasks = [{ id: 'task-1', repos: [repo('/code/group/api'), repo('/code/group/web')] }]
    expect(groupRootForConversation({ taskId: 'task-1' }, tasks, roots)).toBe('/code/group')
    // A worktree path is not a member, but the task still names the user-picked repositories.
    expect(tasks[0]?.repos[0]?.worktreePath).toContain('-worktree')
  })

  it('ignores read-only reference repositories when deciding the group', () => {
    const roots = groupRootsByMember([info('/code/one', ['/code/one/api', '/code/one/web'])])
    const tasks = [{
      id: 'task-4',
      repos: [repo('/code/one/api'), repo('/code/one/web'), { ...repo('/code/docs'), reference: true }]
    }]
    expect(groupRootForConversation({ taskId: 'task-4' }, tasks, roots)).toBe('/code/one')
  })

  it('leaves a free chat, a one-repo task and a task spanning two groups where they are', () => {
    const roots = groupRootsByMember([
      info('/code/one', ['/code/one/api', '/code/one/web']),
      info('/code/two', ['/code/two/api', '/code/two/web'])
    ])
    expect(groupRootForConversation({ taskId: null }, [], roots)).toBeNull()
    expect(
      groupRootForConversation({ taskId: 'task-1' }, [{ id: 'task-1', repos: [repo('/code/one/api')] }], roots)
    ).toBeNull()
    expect(
      groupRootForConversation(
        { taskId: 'task-2' },
        [{ id: 'task-2', repos: [repo('/code/one/api'), repo('/code/two/api')] }],
        roots
      )
    ).toBeNull()
    expect(
      groupRootForConversation(
        { taskId: 'task-3' },
        [{ id: 'task-3', repos: [repo('/code/one/api'), repo('/code/outside')] }],
        roots
      )
    ).toBeNull()
  })
})
