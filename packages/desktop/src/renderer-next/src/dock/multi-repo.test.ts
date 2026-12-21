import { describe, expect, it } from 'vitest'
import type { ProjectHead, TaskRepo } from '@antumi/protocol'
import {
  canDiscardFile,
  commitActionTitle,
  fileStagingState,
  gitRepoGroups,
  repoActionBlocker,
  repoBranchLabel,
  stagedFileCount,
  type GitRepoGroup,
  type RepoChangeView
} from './multi-repo'
import { gitTargetFor } from './git-target'

function taskRepo(path: string, extra: Partial<TaskRepo> = {}): TaskRepo {
  return { path, worktreePath: `${path}-worktree`, branch: `antumi/${path.split('/').at(-1)}`, startRef: null, start: null, ...extra }
}

function head(path: string, extra: Partial<ProjectHead> = {}): ProjectHead {
  return { path, branch: 'main', detached: false, ...extra }
}

function change(path: string, extra: Partial<RepoChangeView> = {}): RepoChangeView {
  return {
    path,
    branch: `antumi/${path.split('/').at(-1)}`,
    base: 'abcdef1',
    commits: [],
    files: [{ path: 'file.txt', oldPath: null, kind: 'modified', additions: 1, deletions: 0 }],
    ...extra
  }
}

function group(extra: Partial<GitRepoGroup> = {}): GitRepoGroup {
  return {
    path: '/code/app',
    name: 'app',
    branch: 'antumi/app',
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    changes: 0,
    base: 'abcdef1',
    commits: [],
    files: [],
    hasWorktree: true,
    ...extra
  }
}

describe('multi-repo grouping', () => {
  it('keeps each task repo separate, in task order, with its own branch and files', () => {
    const groups = gitRepoGroups({
      taskId: 'task-1',
      taskRepos: [taskRepo('/code/api'), taskRepo('/code/web')],
      changes: [
        change('/code/web', { files: [{ path: 'web.tsx', oldPath: null, kind: 'modified', additions: 2, deletions: 1 }] }),
        change('/code/api', { files: [{ path: 'api.ts', oldPath: null, kind: 'added', additions: 3, deletions: 0 }] })
      ],
      branches: [head('/code/api', { upstream: 'origin/antumi/api', ahead: 2 }), head('/code/web')]
    })

    expect(groups.map((each) => [each.name, each.branch, each.files.map((file) => file.path)])).toEqual([
      ['api', 'antumi/api', ['api.ts']],
      ['web', 'antumi/web', ['web.tsx']]
    ])
    expect(groups[0]).toMatchObject({ upstream: 'origin/antumi/api', ahead: 2, hasWorktree: true })
    expect(groups[1]).toMatchObject({ upstream: null, ahead: 0, hasWorktree: true })
  })

  it('labels each repo branch with its repo, so two repos never read as the same branch', () => {
    const groups = gitRepoGroups({
      taskId: 'task-1',
      taskRepos: [taskRepo('/code/api'), taskRepo('/code/web')]
    })

    expect(groups.map(repoBranchLabel)).toEqual(['api · antumi/api', 'web · antumi/web'])
  })

  it('drops reference repos, which have no worktree and cannot be committed to', () => {
    const groups = gitRepoGroups({
      taskId: 'task-1',
      taskRepos: [taskRepo('/code/api'), taskRepo('/code/docs', { reference: true, worktreePath: null, branch: null })],
      changes: [change('/code/api'), change('/code/docs')],
      branches: [head('/code/api'), head('/code/docs', { branch: null })]
    })

    expect(groups.map((each) => each.path)).toEqual(['/code/api'])
  })

  it('still lists every repo from changes and branches before the task itself is read', () => {
    const groups = gitRepoGroups({
      taskId: 'task-1',
      taskRepos: null,
      changes: [change('/code/api', { branch: null })],
      branches: [head('/code/api', { branch: 'work/api' }), head('/code/web', { branch: 'work/web' })]
    })

    expect(groups.map((each) => [each.path, each.branch, each.hasWorktree])).toEqual([
      ['/code/api', 'work/api', true],
      ['/code/web', 'work/web', true]
    ])
  })

  it('treats an unstarted task repo as having no worktree, and a free conversation folder as writable', () => {
    const unstarted = gitRepoGroups({
      taskId: 'task-1',
      taskRepos: [taskRepo('/code/api', { worktreePath: null, branch: null })],
      changes: [change('/code/api', { branch: null, base: null, files: [] })],
      branches: [head('/code/api', { branch: null })]
    })
    expect(unstarted[0]).toMatchObject({ branch: null, hasWorktree: false, base: null, files: [] })

    const conversation = gitRepoGroups({
      taskId: null,
      changes: [change('/code/chat', { base: null, files: [] })],
      branches: []
    })
    expect(conversation[0]).toMatchObject({ path: '/code/chat', hasWorktree: true })
  })

  it('does not duplicate a path that appears in task repos, changes and branches', () => {
    const groups = gitRepoGroups({
      taskId: 'task-1',
      taskRepos: [taskRepo('/code/api')],
      changes: [change('/code/api')],
      branches: [head('/code/api')]
    })

    expect(groups).toHaveLength(1)
  })
})

describe('multi-repo action blockers', () => {
  it('blocks a repo without a worktree before any write', () => {
    expect(repoActionBlocker(group({ hasWorktree: false }), 'commit', { message: 'msg' })).toBe('任务还没有 worktree，请先开始执行任务。')
    expect(repoActionBlocker(group({ hasWorktree: false }), 'fetch')).toBe('任务还没有 worktree，请先开始执行任务。')
  })

  it('allows fetch and staging without a branch, but not commit, push or pull', () => {
    const detached = group({ branch: null })
    expect(repoActionBlocker(detached, 'fetch')).toBeNull()
    expect(repoActionBlocker(detached, 'stage')).toBeNull()
    expect(repoActionBlocker(detached, 'discard')).toBeNull()
    expect(repoActionBlocker(detached, 'commit', { message: 'msg' })).toBe('仓库没有可用分支，请先完成 worktree 准备。')
    expect(repoActionBlocker(detached, 'push')).toBe('仓库没有可用分支，请先完成 worktree 准备。')
    expect(repoActionBlocker(detached, 'pull')).toBe('仓库没有可用分支，请先完成 worktree 准备。')
  })

  it('requires a per-repo commit message and an upstream for pull', () => {
    expect(repoActionBlocker(group(), 'commit')).toBe('请填写这个仓库的提交信息。')
    expect(repoActionBlocker(group(), 'commit', { message: '   ' })).toBe('请填写这个仓库的提交信息。')
    expect(repoActionBlocker(group(), 'commit', { message: 'fix api' })).toBeNull()
    expect(repoActionBlocker(group(), 'pull')).toBe('当前分支没有 upstream，请先推送建立跟踪。')
    expect(repoActionBlocker(group({ upstream: 'origin/antumi/app' }), 'pull')).toBeNull()
  })
})

describe('changed file staging state', () => {
  it('offers stage or unstage according to what the core reports', () => {
    expect(fileStagingState({ staged: false, unstaged: true })).toEqual({ staged: false, canStage: true, canUnstage: false })
    expect(fileStagingState({ staged: true, unstaged: false })).toEqual({ staged: true, canStage: false, canUnstage: true })
    expect(fileStagingState({ staged: true, unstaged: true })).toEqual({ staged: true, canStage: true, canUnstage: true })
    // 任务里只存在于提交中的文件既不在暂存区也不在工作区改动里，不给无效按钮。
    expect(fileStagingState({ staged: false, unstaged: false })).toEqual({ staged: false, canStage: false, canUnstage: false })
  })

  it('keeps both actions for an older core that does not report staging state', () => {
    expect(fileStagingState({})).toEqual({ staged: false, canStage: true, canUnstage: true })
  })

  it('offers discard only for files with uncommitted work, keeping it for an older core', () => {
    expect(canDiscardFile({ staged: false, unstaged: true })).toBe(true)
    expect(canDiscardFile({ staged: true, unstaged: false })).toBe(true)
    expect(canDiscardFile({ staged: false, unstaged: false })).toBe(false)
    expect(canDiscardFile({})).toBe(true)
  })

  it('tells what a commit will include from the staged files', () => {
    const files = [{ staged: true }, { staged: false }]
    expect(stagedFileCount(files)).toBe(1)
    expect(commitActionTitle('app', files)).toBe('只提交已暂存的 1 个文件到「app」')
    expect(commitActionTitle('app', [{ staged: true }])).toBe('提交已暂存的 1 个文件到「app」')
    expect(commitActionTitle('app', [{ staged: false }])).toBe('提交全部 1 个改动到「app」')
    expect(commitActionTitle('app', [])).toBe('提交到「app」')
  })
})

describe('multi-repo targets', () => {
  it('routes each group to its own task repo target', () => {
    const groups = gitRepoGroups({
      taskId: 'task-1',
      taskRepos: [taskRepo('/code/api'), taskRepo('/code/web')]
    })

    expect(groups.map((each) => gitTargetFor({ conversationId: 'chat-1', taskId: 'task-1' }, each.path))).toEqual([
      { kind: 'task', id: 'task-1', project: '/code/api' },
      { kind: 'task', id: 'task-1', project: '/code/web' }
    ])
  })
})
