import { checkStartMode, type Task } from '@antumi/protocol'

/** Which repo start refs the launch dialog should save before starting. */
export function startRefUpdates(
  repos: readonly Pick<Task['repos'][number], 'path' | 'reference' | 'branch' | 'startRef'>[],
  starts: Readonly<Record<string, string | null>>
): { path: string; ref: string | null }[] {
  return repos.flatMap((repo) => {
    if (repo.reference || repo.branch) return []
    const next = starts[repo.path] ?? null
    return next === repo.startRef ? [] : [{ path: repo.path, ref: next }]
  })
}

/** Unfinished dependencies let a start only plan, whatever mode was picked. */
export function startModeFor(
  mode: string,
  dependencies: readonly Pick<Task, 'status'>[]
): { mode: string; planOnly: boolean } {
  const planOnly = checkStartMode(dependencies, mode) !== null
  return { mode: planOnly ? 'plan' : mode, planOnly }
}
