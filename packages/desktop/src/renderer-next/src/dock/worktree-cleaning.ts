import type { WorktreeCleanResult } from '@antumi/protocol'

// How far a clean has got: the worktree going now, and how each one before it went. Failures keep
// the reason core gave (or the error that stopped the call) so the row can say why.
export type CleanProgress = {
  total: number
  current: string | null
  removed: ReadonlySet<string>
  failed: ReadonlyMap<string, string>
}

export function cleanedCount(progress: CleanProgress): number {
  return progress.removed.size + progress.failed.size
}

// One at a time, so the panel can say which one is going and fold each away as it goes. Core takes
// a repository lock for each removal anyway, so sending them together would only queue them.
export async function cleanOneByOne(
  paths: readonly string[],
  clean: (path: string) => Promise<WorktreeCleanResult[] | null>,
  onProgress?: (progress: CleanProgress) => void
): Promise<CleanProgress> {
  const removed = new Set<string>()
  const failed = new Map<string, string>()
  const snapshot = (current: string | null): CleanProgress => ({
    total: paths.length,
    current,
    removed: new Set(removed),
    failed: new Map(failed)
  })
  for (const path of paths) {
    onProgress?.(snapshot(path))
    try {
      // No answer at all (core unreachable) is a failure too.
      const result = (await clean(path))?.[0]
      if (result?.removed) removed.add(path)
      else failed.set(path, result?.reason ?? 'worktree-failed')
    } catch (error) {
      failed.set(path, error instanceof Error ? error.message : String(error))
    }
  }
  const done = snapshot(null)
  onProgress?.(done)
  return done
}
