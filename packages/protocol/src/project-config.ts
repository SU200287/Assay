import { z } from 'zod'

// A project's own `.workbench/project.json` (older checkouts kept `.antumi/project.json`), read
// from the project root rather than a worktree, so an agent editing its copy changes nothing that
// runs. The root is the git top level when there is one, else the project folder itself.
// copy: files the user names, from the project into each new worktree; nothing is copied by
// default, since what git ignores also holds caches, builds and local credentials.
// setup: runs once in a worktree just made; check: runs before a task goes for review.
// pullRequest: what the project's pull requests are opened with by default; base is the branch as
// the host names it (`main`), taking over from where the task's branch started. Runs nothing, so
// trusting the config does not cover it.
export const ProjectCommand = z.string().trim().min(1).max(4000)
export const ProjectPullRequestDefaults = z.object({
  base: z.string().trim().min(1).max(500).optional(),
  draft: z.boolean().optional()
})
export type ProjectPullRequestDefaults = z.infer<typeof ProjectPullRequestDefaults>
export const ProjectConfig = z.object({
  copy: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  setup: ProjectCommand.optional(),
  check: ProjectCommand.optional(),
  // How the app runs for the agent and the user: the command, the page it serves, how to know it
  // is ready, and extra environment. Optional so older project files keep working. Without `dev`,
  // `url` names an already running page (IIS, a deployed site) that core only probes and opens.
  dev: ProjectCommand.optional(),
  url: z.string().trim().min(1).max(2000).optional(),
  ready: z.string().trim().min(1).max(500).optional(),
  env: z.record(z.string(), z.string()).optional(),
  pullRequest: ProjectPullRequestDefaults.optional()
})
export type ProjectConfig = z.infer<typeof ProjectConfig>

export const PROJECT_CONFIG_FILE = 'project.json'

// path: the project root the config was read from (git top level, or the folder itself).
// hash: what trusting it trusts, so a change asks again.
export const ProjectConfigInfo = z.object({
  path: z.string(),
  config: ProjectConfig,
  hash: z.string(),
  trusted: z.boolean()
})
export type ProjectConfigInfo = z.infer<typeof ProjectConfigInfo>

// The config as written: blank lines and entries dropped, and a field left with nothing omitted.
export function tidyProjectConfig(config: ProjectConfig): ProjectConfig {
  const copy = [...new Set((config.copy ?? []).map((entry) => entry.trim()).filter(Boolean))]
  const setup = config.setup?.trim()
  const check = config.check?.trim()
  const dev = config.dev?.trim()
  const url = config.url?.trim()
  const ready = config.ready?.trim()
  const env = config.env && Object.keys(config.env).length > 0 ? config.env : undefined
  const base = config.pullRequest?.base?.trim()
  const pullRequest = { ...(base ? { base } : {}), ...(config.pullRequest?.draft === undefined ? {} : { draft: config.pullRequest.draft }) }
  return {
    ...(copy.length > 0 ? { copy } : {}),
    ...(setup ? { setup } : {}),
    ...(check ? { check } : {}),
    ...(dev ? { dev } : {}),
    ...(url ? { url } : {}),
    ...(ready ? { ready } : {}),
    ...(env ? { env } : {}),
    ...(Object.keys(pullRequest).length > 0 ? { pullRequest } : {})
  }
}

// Whether the config runs anything, which is what the user has to trust; copying alone does not.
export function projectRunsCommands(config: ProjectConfig): boolean {
  return Boolean(config.setup || config.check || config.dev)
}
