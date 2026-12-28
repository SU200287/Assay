import type { TfsDetection, TfsStatus } from '@antumi/protocol'
import { execFileAsync } from './hidden-exec'
import { gitOrNull } from './git-changes'
import { checkoutKey } from './git-repository'
import { Rejection } from './rejection'
import { fetchBranch, originDefault } from './task-start'

// Pull the project's latest code before an automatic task starts its chat. TFVC sessions run in
// the shared mapping, so `tf get` updates the working copy itself; Git tasks start from a fresh
// worktree, so fetching the remote default/upstream branch is what makes its start commit current.

type TfsSync = {
  detect(project: string, fresh?: boolean): Promise<TfsDetection>
  get(project: string): Promise<TfsStatus>
}

export type ProjectSyncResult = 'tfs' | 'git' | 'none'

const GIT_FETCH_TIMEOUT_MS = 20_000

export async function syncProjectLatest(project: string, options: { tfs?: TfsSync } = {}): Promise<ProjectSyncResult> {
  if (options.tfs) {
    // fresh: a mapping may have been added after an earlier short-lived miss was cached.
    const detection = await options.tfs.detect(project, true)
    if (detection.tfs) {
      const status = await options.tfs.get(project)
      const conflicts = status.changes.filter((change) => change.conflict)
      if (conflicts.length > 0) {
        const names = conflicts.slice(0, 3).map((change) => change.path).join('、')
        const more = conflicts.length > 3 ? ` 等 ${conflicts.length} 个` : ''
        throw new Rejection('project-sync-conflict', `拉取最新代码后仍有冲突，请先在 TFS 面板解决：${names}${more}`)
      }
      return 'tfs'
    }
  }
  const dir = await checkoutKey(project)
  if (!dir) return 'none'
  const remotes = (await gitOrNull(dir, ['remote']))?.split('\n').map((name) => name.trim()).filter(Boolean) ?? []
  if (remotes.length === 0) return 'none'
  let ref = await originDefault(dir)
  if (!ref) {
    const upstream = await gitOrNull(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
    const [remote, ...rest] = upstream?.trim().split('/') ?? []
    if (remote && rest.length > 0 && remotes.includes(remote)) ref = `refs/remotes/${remote}/${rest.join('/')}`
  }
  if (ref) {
    if (await fetchBranch(dir, ref)) return 'git'
    throw new Rejection('git-pull-failed', `拉取最新代码失败：${ref.replace(/^refs\/remotes\//, '')}`)
  }
  // No default or upstream branch is known: fetch the main remote's refs so the repo is current.
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]!
  try {
    await execFileAsync('git', ['-C', dir, 'fetch', '--no-tags', '--quiet', '--', remote], {
      timeout: GIT_FETCH_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
  } catch (error) {
    const detail = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : error instanceof Error ? error.message : String(error)
    throw new Rejection('git-pull-failed', `拉取最新代码失败：${detail || remote}`)
  }
  return 'git'
}
