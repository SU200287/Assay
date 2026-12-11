import { describe, expect, it } from 'vitest'
import type { ChatItem, TaskRepo } from '@antumi/protocol'
import {
  compactTokens,
  durationLabel,
  latestTurn,
  taskRepoForFile,
  turnBrowserEvidence,
  turnDurationLabel,
  turnFileChanges,
  turnUsageLabel
} from './turn-delivery'

const earlierTool = {
  id: 'tool:earlier',
  stageId: 'stage-1',
  revision: 1,
  at: 10,
  kind: 'tool',
  name: 'Edit',
  title: 'old.ts',
  input: null,
  status: 'done',
  output: null,
  diffs: [{ path: 'src/old.ts', change: 'update', patch: '@@\n+old' }]
} satisfies ChatItem

const earlierTurn = {
  id: 'turn:earlier',
  stageId: 'stage-1',
  revision: 1,
  at: 20,
  kind: 'turn',
  state: 'completed',
  error: null,
  durationMs: 4000
} satisfies ChatItem

const firstEdit = {
  id: 'tool:edit-1',
  stageId: 'stage-2',
  revision: 1,
  at: 30,
  kind: 'tool',
  name: 'Edit',
  title: 'a.ts',
  input: null,
  status: 'done',
  output: null,
  diffs: [{ path: 'src/a.ts', change: 'update', patch: '@@\n+one\n+two\n-old' }]
} satisfies ChatItem

const secondEdit = {
  id: 'tool:edit-2',
  stageId: 'stage-2',
  revision: 1,
  at: 31,
  kind: 'tool',
  name: 'Edit',
  title: 'a.ts',
  input: null,
  status: 'done',
  output: null,
  diffs: [{ path: 'src/a.ts', change: 'update', patch: '@@\n+three\n-gone' }]
} satisfies ChatItem

const browserShot = {
  id: 'tool:shot',
  stageId: 'stage-2',
  revision: 1,
  at: 32,
  kind: 'tool',
  name: 'antumi.browser_screenshot',
  title: 'Screenshot',
  input: null,
  status: 'done',
  output: null,
  diffs: [],
  images: [
    { id: 'image-a', width: 800, height: 600 },
    { id: 'image-a', width: 800, height: 600 },
    { id: 'image-b', width: 800, height: 600 }
  ]
} satisfies ChatItem

const imageRead = {
  id: 'tool:read-image',
  stageId: 'stage-2',
  revision: 1,
  at: 33,
  kind: 'tool',
  name: 'Read',
  title: 'photo.png',
  input: null,
  status: 'done',
  output: null,
  diffs: [],
  images: [{ id: 'image-c', width: 100, height: 100 }]
} satisfies ChatItem

const latest = {
  id: 'turn:latest',
  stageId: 'stage-2',
  revision: 1,
  at: 40,
  kind: 'turn',
  state: 'completed',
  error: null,
  durationMs: 12_300,
  usage: { input: 1200, output: 340 }
} satisfies ChatItem

const items: ChatItem[] = [
  earlierTool,
  earlierTurn,
  firstEdit,
  secondEdit,
  browserShot,
  imageRead,
  latest
]

describe('turn delivery model', () => {
  it('uses only the latest turn stage and merges edits to the same file', () => {
    const turn = latestTurn(items)
    expect(turn?.id).toBe('turn:latest')
    const files = turn ? turnFileChanges(items, turn, '/repo') : []
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({
      path: 'src/a.ts',
      project: '/repo',
      change: 'update',
      additions: 3,
      deletions: 2
    })
  })

  it('collects only browser screenshot images in the latest stage, deduplicated', () => {
    const turn = latestTurn(items)
    const evidence = turn ? turnBrowserEvidence(items, turn) : []
    expect(evidence.map((image) => image.id)).toEqual(['image-a', 'image-b'])
  })

  it('formats turn duration and token usage compactly', () => {
    const turn = latestTurn(items)
    expect(turn ? turnDurationLabel(turn) : null).toBe('12s')
    expect(turn ? turnUsageLabel(turn) : null).toBe('↑1.2k ↓340')
  })

  it('falls back to total usage and metering when split usage is absent', () => {
    expect(turnUsageLabel({ ...latest, usage: { total: 1500 } })).toBe('共 1.5k tokens')
    expect(
      turnUsageLabel({
        ...latest,
        usage: null,
        metering: {
          models: [{ model: 'm', input: 900, output: 100, cacheRead: null, cacheWrite: null, cacheWrite1h: null, costUsd: null }],
          calls: null,
          callsEstimated: false,
          reportedCostUsd: null
        }
      })
    ).toBe('↑900 ↓100')
    expect(turnUsageLabel({ ...latest, usage: null })).toBeNull()
  })

  it('keeps compact labels readable at their boundaries', () => {
    expect(compactTokens(340)).toBe('340')
    expect(compactTokens(1200)).toBe('1.2k')
    expect(compactTokens(100_000)).toBe('100k')
    expect(durationLabel(950)).toBe('<1s')
    expect(durationLabel(72_000)).toBe('1m12s')
    expect(durationLabel(60_000)).toBe('1m')
  })

  it('reports no latest turn for an empty conversation', () => {
    expect(latestTurn([])).toBeNull()
  })
})

function repo(path: string, worktreePath: string, extra: Partial<TaskRepo> = {}): TaskRepo {
  return { path, worktreePath, branch: 'antumi/task', startRef: null, start: null, ...extra }
}

function requireTurn(list: readonly ChatItem[]) {
  const turn = latestTurn(list)
  if (!turn) throw new Error('test fixture has no turn')
  return turn
}

describe('task change repo routing', () => {
  const repos = [repo('/code/app', '/wt/app'), repo('/code/docs', '/wt/docs')]

  it('maps a relative tool path to the primary worktree repo', () => {
    expect(taskRepoForFile('src/a.ts', repos)).toBe('/code/app')
  })

  it('matches an absolute file by worktree prefix, not just the parent repo prefix', () => {
    expect(taskRepoForFile('/wt/docs/readme.md', repos)).toBe('/code/docs')
  })

  it('prefers the longest matching prefix', () => {
    const nested = [repo('/code/app', '/wt/app'), repo('/code/app/packages/web', '/wt/web')]
    expect(taskRepoForFile('/wt/web/src/page.tsx', nested)).toBe('/code/app/packages/web')
  })

  it('understands Windows separators and drive-letter case', () => {
    expect(taskRepoForFile('C:\\Code\\WT\\app\\src\\a.ts', [repo('C:\\Code\\app', 'C:\\Code\\WT\\app')])).toBe(
      'C:\\Code\\app'
    )
  })

  it('never guesses a repo for a file outside every task repo', () => {
    expect(taskRepoForFile('/elsewhere/file.ts', repos)).toBeNull()
  })

  it('stamps task turn files with the picked repo path', () => {
    const latest = requireTurn(items)
    const taskEdit = {
      ...firstEdit,
      diffs: [{ path: '/wt/docs/readme.md', change: 'update' as const, patch: '@@\n+one' }]
    } satisfies ChatItem
    const taskItems = [taskEdit, latest]
    const files = turnFileChanges(taskItems, latest, '/wt/app', repos)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ path: '/wt/docs/readme.md', project: '/code/docs' })
  })

  it('leaves a task file unmatched instead of using the worktree as a project', () => {
    const latest = requireTurn(items)
    const taskEdit = {
      ...firstEdit,
      diffs: [{ path: '/elsewhere/file.ts', change: 'update' as const, patch: '@@\n+one' }]
    } satisfies ChatItem
    const files = turnFileChanges([taskEdit, latest], latest, '/wt/app', repos)
    expect(files[0]?.project).toBeNull()
  })

  it('keeps using the conversation project for free chats', () => {
    const latest = requireTurn(items)
    const files = turnFileChanges(items, latest, '/repo')
    expect(files[0]?.project).toBe('/repo')
  })

  it('shows a task file relative to the worktree that holds it', () => {
    const latest = requireTurn(items)
    const windowsRepos = [
      repo('C:\\Code\\app', 'C:\\Code\\WT\\app'),
      repo('C:\\Code\\docs', 'C:\\Code\\WT\\docs')
    ]
    const taskEdit = {
      ...firstEdit,
      diffs: [
        { path: 'C:\\Code\\WT\\docs\\src\\a.ts', change: 'update' as const, patch: '@@\n+one' }
      ]
    } satisfies ChatItem
    const files = turnFileChanges([taskEdit, latest], latest, 'C:\\Code\\WT\\app', windowsRepos)
    expect(files[0]).toMatchObject({
      path: 'C:\\Code\\WT\\docs\\src\\a.ts',
      displayPath: 'src/a.ts',
      project: 'C:\\Code\\docs'
    })
  })

  it('strips a Windows workspace root for free chats and keeps outside files whole', () => {
    const latest = requireTurn(items)
    const insideEdit = {
      ...firstEdit,
      diffs: [
        {
          path: 'E:\\代码\\星际荣耀\\LeanMES_8_5_7_XJRY\\Script\\a.sql',
          change: 'update' as const,
          patch: '@@\n+one'
        }
      ]
    } satisfies ChatItem
    const inside = turnFileChanges([insideEdit, latest], latest, 'E:\\代码\\星际荣耀\\LeanMES_8_5_7_XJRY')
    expect(inside[0]?.displayPath).toBe('Script/a.sql')

    // 仓库外的绝对路径没有可剥的前缀，只统一分隔符，避免整条路径藏进文件名。
    const outsideEdit = {
      ...firstEdit,
      diffs: [{ path: 'D:\\other\\b.ts', change: 'update' as const, patch: '@@\n+one' }]
    } satisfies ChatItem
    const outside = turnFileChanges([outsideEdit, latest], latest, 'E:\\代码\\星际荣耀\\LeanMES_8_5_7_XJRY')
    expect(outside[0]?.displayPath).toBe('D:/other/b.ts')
  })
})
