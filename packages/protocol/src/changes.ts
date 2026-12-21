import { z } from 'zod'

export const CHANGE_KINDS = ['added', 'modified', 'deleted', 'renamed', 'untracked'] as const

// A file the task's agent changed, from where its branch started to the worktree as it is now.
export const ChangedFile = z.object({
  path: z.string(),
  // Where a renamed file came from.
  oldPath: z.string().nullable(),
  kind: z.enum(CHANGE_KINDS),
  // null for a binary file, or an untracked one git has not counted.
  additions: z.number().int().nullable(),
  deletions: z.number().int().nullable(),
  // 工作区改动是否已暂存到 index（相对 HEAD）；旧 core 与提交历史比较不返回这两个字段。
  staged: z.boolean().optional(),
  // 工作区是否有未暂存改动（含未跟踪文件）；任务里只存在于提交中的文件两者都为 false。
  unstaged: z.boolean().optional()
})
export type ChangedFile = z.infer<typeof ChangedFile>

export const Commit = z.object({ sha: z.string(), subject: z.string() })
export type Commit = z.infer<typeof Commit>

export const RepoChanges = z.object({
  // The repo as the user picked it; the changes themselves are in its worktree.
  path: z.string(),
  branch: z.string().nullable(),
  // Short id of the commit the branch started from; null without a worktree to compare.
  base: z.string().nullable(),
  commits: z.array(Commit),
  files: z.array(ChangedFile)
})
export type RepoChanges = z.infer<typeof RepoChanges>

// A conversation's project folder, which it shares with the user: no branch of its own to compare.
export const FolderChanges = z.object({
  path: z.string(),
  branch: z.string().nullable(),
  // Short id of HEAD; null when the folder is not in a git repo, or the repo has no commit yet.
  head: z.string().nullable(),
  // Commits since the conversation started; null when it began before Antumi recorded where.
  commits: z.array(Commit).nullable(),
  // Uncommitted against HEAD, untracked included; the user's own edits land here too.
  files: z.array(ChangedFile)
})
export type FolderChanges = z.infer<typeof FolderChanges>

export const FileDiff = z.object({
  diff: z.string(),
  truncated: z.boolean(),
  // diff 为空时说明原因：identical 表示本地与服务器内容一致（如仅签出未修改），binary 表示二进制文件。
  emptyReason: z.enum(['identical', 'binary']).optional()
})
export type FileDiff = z.infer<typeof FileDiff>

// 本轮开始到结束时工作区实际变化的文件（对比 Git 工作区改动或 TFVC 挂起更改）。
// path 相对 root，统一用 / 分隔；root 是实际读取的工作区根目录（任务 worktree 或会话项目目录）。
export const TurnWorkspaceFile = z.object({
  path: z.string(),
  root: z.string(),
  change: z.enum(['add', 'update', 'delete']),
  // 0 表示没有统计到（例如 TFVC 修改文件或二进制文件）。
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative()
})
export type TurnWorkspaceFile = z.infer<typeof TurnWorkspaceFile>

// core 按轮记录的整个工作区改动；测试文件由界面过滤，不在记录层丢弃。
export const TurnWorkspaceChange = z.object({
  // 与聊天里的 turn 项同一个 id。
  turnId: z.string(),
  stageId: z.string(),
  settledAt: z.number(),
  files: z.array(TurnWorkspaceFile)
})
export type TurnWorkspaceChange = z.infer<typeof TurnWorkspaceChange>
