import { describe, expect, it } from 'vitest'
import type { WorktreeCleanResult } from '@antumi/protocol'
import { cleanedCount, cleanOneByOne, type CleanProgress } from './worktree-cleaning'

function removed(path: string): WorktreeCleanResult {
  return { path, removed: true, reason: null }
}

describe('one-at-a-time worktree cleaning', () => {
  it('walks the paths in order and reports which one is going', async () => {
    const order: string[] = []
    const seen: string[] = []
    const progress = await cleanOneByOne(
      ['/wt/a', '/wt/b'],
      async (path) => {
        order.push(path)
        return [removed(path)]
      },
      (each) => {
        if (each.current) seen.push(each.current)
      }
    )
    expect(order).toEqual(['/wt/a', '/wt/b'])
    expect(seen).toEqual(['/wt/a', '/wt/b'])
    expect([...progress.removed]).toEqual(['/wt/a', '/wt/b'])
    expect(progress.failed.size).toBe(0)
    expect(progress.current).toBeNull()
  })

  it('keeps each refusal on its own path and goes on to the next', async () => {
    const results: WorktreeCleanResult[] = [
      removed('/wt/a'),
      { path: '/wt/b', removed: false, reason: 'worktree-dirty' },
      removed('/wt/c')
    ]
    const progress = await cleanOneByOne(['/wt/a', '/wt/b', '/wt/c'], async (path) => {
      const result = results.find((each) => each.path === path)
      return result ? [result] : null
    })
    expect([...progress.removed]).toEqual(['/wt/a', '/wt/c'])
    expect([...progress.failed]).toEqual([['/wt/b', 'worktree-dirty']])
    expect(cleanedCount(progress)).toBe(3)
  })

  it('turns an unreachable core into a per-row failure instead of stopping the run', async () => {
    const progress = await cleanOneByOne(['/wt/a', '/wt/b'], async (path) => {
      if (path === '/wt/a') throw new Error('connection closed')
      return [removed(path)]
    })
    expect([...progress.failed]).toEqual([['/wt/a', 'connection closed']])
    expect([...progress.removed]).toEqual(['/wt/b'])
  })

  it('reports a missing answer as a failure too', async () => {
    const progress = await cleanOneByOne(['/wt/a'], async () => null)
    expect([...progress.failed]).toEqual([['/wt/a', 'worktree-failed']])
  })

  it('publishes a final snapshot with no current path', async () => {
    const snapshots: CleanProgress[] = []
    await cleanOneByOne(['/wt/a'], async (path) => [removed(path)], (each) => snapshots.push(each))
    const last = snapshots.at(-1)
    expect(last).toMatchObject({ total: 1, current: null })
    expect(last && [...last.removed]).toEqual(['/wt/a'])
  })
})
