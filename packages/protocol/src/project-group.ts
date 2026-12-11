import { z } from 'zod'

// A project folder that holds several repositories is one project group: one sidebar project whose
// chats and tasks span every repository inside it. A folder that is itself a repository (or a plain
// folder with fewer than two repositories) is never a group, so single-repo projects stay unchanged.
//
// Scanning is bounded on purpose: a stray `~/code` pick must not walk a whole disk, and a folder is
// only reported as a group from real `.git` markers found under it, never from guesses.

export const PROJECT_GROUP_MAX_DEPTH = 3
export const PROJECT_GROUP_MAX_REPOS = 100

export const ProjectGroupScanOptions = z.object({
  // How many folders below the project root to inspect; the root itself is depth 0.
  maxDepth: z.number().int().min(1).max(8).optional(),
  // How many repositories one scan may report; stops a folder full of checkouts stalling core.
  maxRepos: z.number().int().min(1).max(500).optional()
})
export type ProjectGroupScanOptions = z.infer<typeof ProjectGroupScanOptions>

// One repository found inside a project folder, with what its checkout reports right now.
export const ProjectGroupRepo = z.object({
  // Absolute path of the repository's top level (a linked worktree is not listed: it belongs to a
  // repository that is already here, and listing both would make two worktrees for one repo).
  path: z.string(),
  // Folder name, and its path inside the group root with `/` separators.
  name: z.string(),
  relative: z.string(),
  // 1 for a repository directly inside the root.
  depth: z.number().int().positive(),
  // The branch checked out there, or the short commit when detached.
  branch: z.string().nullable(),
  detached: z.boolean(),
  // Uncommitted entries, tracked and untracked; 0 for a clean checkout.
  changes: z.number().int().nonnegative(),
  // How far the branch is ahead of and behind its upstream; both 0 without one.
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative()
})
export type ProjectGroupRepo = z.infer<typeof ProjectGroupRepo>

export const ProjectGroupInfo = z.object({
  // The folder the user picked and the id the sidebar groups its chats under.
  root: z.string(),
  name: z.string(),
  // The root itself is a Git repository, so it stays one project and nothing below is scanned.
  rootIsRepo: z.boolean(),
  // Two or more repositories: a new chat or task in this project uses every one of them.
  group: z.boolean(),
  repos: z.array(ProjectGroupRepo),
  // The scan stopped at maxDepth or maxRepos: repos holds what it found before that.
  truncated: z.boolean(),
  // The scan spent its time budget (or was cancelled) before finishing.
  timedOut: z.boolean()
})
export type ProjectGroupInfo = z.infer<typeof ProjectGroupInfo>
