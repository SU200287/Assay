import type { ChangedFile, Commit, ProjectHead, TaskRepo } from '@antumi/protocol'

// 任务 Git 页按仓库展示：tasks.changes 已按仓库返回 RepoChanges[]
// （见 core/src/task-service.ts 的 changes），这里只负责把改动、分支和 worktree 状态合并成一行。
// 自由会话的 conversations.changes 返回的是项目文件夹改动，因此 base 可选。
export type RepoChangeView = {
  path: string
  branch: string | null
  // 任务改动有 base；自由会话的文件夹改动没有。
  base?: string | null
  commits: readonly Commit[]
  files: readonly ChangedFile[]
}

// 只取分组需要的任务仓库字段；reference 仓库只读，不进入提交界面。
export type RepoSource = Pick<TaskRepo, 'path' | 'branch' | 'worktreePath' | 'reference'>

export type GitRepoGroup = {
  path: string
  name: string
  // 任务绑定的分支优先，其次 worktree 当前分支；都没有时为 null。
  branch: string | null
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  // worktree 的未提交条目数；任务未读到时为 null。
  changes: number | null
  base: string | null
  commits: Commit[]
  files: ChangedFile[]
  // 没有 worktree（任务还未开始）时，Git 写操作不可用；参考项目在分组时已被剔除。
  hasWorktree: boolean
}

function repoName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

// 同一仓库可能同时出现在任务仓库、改动和分支里；按任务顺序去重，未读到的任务用改动/分支补齐。
export function gitRepoGroups(input: {
  taskId?: string | null
  taskRepos?: readonly RepoSource[] | null
  changes?: readonly RepoChangeView[] | null
  branches?: readonly ProjectHead[] | null
}): GitRepoGroup[] {
  const changes = input.changes ?? []
  const branches = input.branches ?? []
  const taskRepos = input.taskId ? (input.taskRepos ?? []) : []
  const writable = taskRepos.filter((repo) => !repo.reference)
  const referencePaths = new Set(taskRepos.filter((repo) => repo.reference).map((repo) => repo.path))
  const paths = [...new Set([
    ...writable.map((repo) => repo.path),
    ...changes.map((change) => change.path),
    ...branches.map((branch) => branch.path)
  ])].filter((path) => !referencePaths.has(path))
  const repoByPath = new Map(writable.map((repo) => [repo.path, repo]))

  return paths.map((path) => {
    const repo = repoByPath.get(path)
    const change = changes.find((each) => each.path === path)
    const head = branches.find((each) => each.path === path)
    return {
      path,
      name: repoName(path),
      branch: repo?.branch ?? change?.branch ?? head?.branch ?? null,
      detached: head?.detached ?? false,
      upstream: head?.upstream ?? null,
      ahead: head?.ahead ?? 0,
      behind: head?.behind ?? 0,
      changes: head?.changes ?? null,
      base: change?.base ?? null,
      commits: [...(change?.commits ?? [])],
      files: [...(change?.files ?? [])],
      // 任务已读到时以绑定的 worktree 为准；未读到时，有 base 或分支说明 worktree 已存在。
      // 自由会话本身就是可写的项目文件夹，没有 worktree 概念。
      hasWorktree: input.taskId
        ? repo
          ? repo.worktreePath !== null
          : Boolean(change?.base || change?.files.length || head?.branch)
        : true
    }
  })
}

// 多仓库时分支标签必须带仓库名，否则两个仓库各自的分支看起来像同一个。
export function repoBranchLabel(group: Pick<GitRepoGroup, 'name' | 'branch' | 'detached'>): string {
  const branch = group.detached ? 'detached' : (group.branch ?? '无分支')
  return `${group.name} · ${branch}`
}

export type RepoGitAction = 'commit' | 'generate' | 'push' | 'pull' | 'fetch' | 'stage' | 'unstage'

const REPO_GIT_ACTIONS: readonly string[] = ['commit', 'generate', 'push', 'pull', 'fetch', 'stage', 'unstage']

export function isRepoGitAction(value: string): value is RepoGitAction {
  return REPO_GIT_ACTIONS.some((action) => action === value)
}

// 返回 null 表示可以执行；否则是给用户看的原因，UI 直接用作禁用提示。
// busy 只影响按钮的即时反馈，阻塞原因仍以仓库状态为准。
export function repoActionBlocker(
  group: GitRepoGroup | undefined,
  action: RepoGitAction,
  options: { message?: string; busy?: boolean } = {}
): string | null {
  if (!group) return '没有找到这个仓库。'
  if (options.busy) return 'Git 操作进行中，请稍候。'
  if (!group.hasWorktree) return '任务还没有 worktree，请先开始执行任务。'
  // 只读操作和暂存不需要分支；提交、推送、拉取都需要一个可写的分支。
  if (action === 'fetch' || action === 'generate' || action === 'stage' || action === 'unstage') return null
  if (!group.branch) return '仓库没有可用分支，请先完成 worktree 准备。'
  if (action === 'pull' && !group.upstream) return '当前分支没有 upstream，请先推送建立跟踪。'
  if (action === 'commit' && !options.message?.trim()) return '请填写这个仓库的提交信息。'
  return null
}
