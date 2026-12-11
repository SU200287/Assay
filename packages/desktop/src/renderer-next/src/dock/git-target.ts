import type { GitTarget, ProjectHead, TaskRepo } from '@antumi/protocol'

// Git 调用属于哪个对象：任务的 worktree，还是自由会话自己的项目目录。
// taskId 存在时 core 只接受 task 目标；用 conversation 目标会被 git-service 直接拒绝。
export type GitOwner = {
  conversationId: string
  taskId: string | null | undefined
}

export function gitTargetFor(owner: GitOwner, project: string): GitTarget {
  return owner.taskId
    ? { kind: 'task', id: owner.taskId, project }
    : { kind: 'conversation', id: owner.conversationId, project }
}

// Git 动作要写的是用户选择的仓库路径，而不是 agent 编辑的 worktree 路径。
// tasks.branches / tasks.changes 返回的已经是仓库路径，所以任务尚未读到时也能给出正确目标。
export function gitRepoPathFor(input: {
  taskId: string | null | undefined
  task: { repos: readonly TaskRepo[] } | null | undefined
  branches: readonly Pick<ProjectHead, 'path'>[] | null | undefined
  changes: readonly { path: string }[] | null | undefined
  workspacePath: string | null | undefined
}): string {
  const { taskId, task, branches, changes, workspacePath } = input
  if (taskId) {
    // 第一个非 reference 仓库就是任务主仓库；reference 只读，不能作为 Git 目标。
    const primary = task?.repos.find((repo) => !repo.reference) ?? task?.repos[0]
    // 任务没读到时不能退回 workspacePath，那通常是 worktree，core 会按 repo-not-found 拒绝。
    return primary?.path ?? branches?.[0]?.path ?? changes?.[0]?.path ?? ''
  }
  return branches?.[0]?.path ?? changes?.[0]?.path ?? workspacePath ?? ''
}
