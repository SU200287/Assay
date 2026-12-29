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
  turnUsageLabel,
  workspaceTurnFileChanges
} from './turn-delivery'
import type { TurnWorkspaceChange } from '@antumi/protocol'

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

  it('scopes a turn to its own items when one stage runs several turns', () => {
    // 同一 CLI 会话（stage）连续多轮时，上一轮的文件和截图不能算进下一轮。
    const laterEdit = {
      ...firstEdit,
      id: 'tool:later',
      at: 50,
      diffs: [{ path: 'src/b.ts', change: 'add' as const, patch: '@@\n+added' }]
    } satisfies ChatItem
    const laterShot = { ...browserShot, id: 'tool:later-shot', at: 51, images: [{ id: 'image-d', width: 10, height: 10 }] } satisfies ChatItem
    const laterTurn = { ...latest, id: 'turn:later', at: 60 } satisfies ChatItem
    const all = [...items, laterEdit, laterShot, laterTurn]
    const earlier = requireTurn(all.slice(0, -3))
    expect(turnFileChanges(all, earlier, '/repo').map((file) => file.path)).toEqual(['src/a.ts'])
    expect(turnFileChanges(all, laterTurn, '/repo').map((file) => file.path)).toEqual(['src/b.ts'])
    expect(turnBrowserEvidence(all, earlier).map((image) => image.id)).toEqual(['image-a', 'image-b'])
    expect(turnBrowserEvidence(all, laterTurn).map((image) => image.id)).toEqual(['image-d'])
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

  it('leaves cache hits out of the shown input tokens', () => {
    expect(
      turnUsageLabel({
        ...latest,
        usage: { input: 4_205_234, output: 9_932, cacheRead: 4_193_536 },
        metering: {
          // Claude Code 的 modelUsage 是 session 累计，比本轮大，不能拿来相减。
          models: [{ model: 'deepseek-flash', input: 15_809_398, output: 36_444, cacheRead: 15_731_968, cacheWrite: 0, cacheWrite1h: 0, costUsd: null }],
          calls: 30,
          callsEstimated: false,
          reportedCostUsd: null
        }
      })
    ).toBe('↑11.7k ↓9.9k')
  })

  it('keeps compact labels readable at their boundaries', () => {
    expect(compactTokens(340)).toBe('340')
    expect(compactTokens(1200)).toBe('1.2k')
    expect(compactTokens(100_000)).toBe('100k')
    expect(compactTokens(4_200_000)).toBe('4.2M')
    expect(durationLabel(950)).toBe('<1s')
    expect(durationLabel(72_000)).toBe('1分12秒')
    expect(durationLabel(60_000)).toBe('1分0秒')
  })

  it('reports no latest turn for an empty conversation', () => {
    expect(latestTurn([])).toBeNull()
  })

  it('merges path variants and sorts files by display path', () => {
    const turn = requireTurn(items)
    const edits = {
      ...firstEdit,
      id: 'tool:variants',
      diffs: [
        { path: 'src\\z.ts', change: 'update' as const, patch: '@@\n+one' },
        { path: 'src/a.ts', change: 'add' as const, patch: '@@\n+two' },
        { path: 'src/z.ts', change: 'update' as const, patch: '@@\n+three' }
      ]
    } satisfies ChatItem
    const files = turnFileChanges([edits, turn], turn, '/repo')
    expect(files.map((file) => file.path)).toEqual(['src/a.ts', 'src\\z.ts'])
    expect(files[1]).toMatchObject({ additions: 2, change: 'update' })
  })

  it('hides test files from the turn delivery file list', () => {
    const turn = latestTurn(items)!
    const mixed = {
      ...firstEdit,
      id: 'tool:mixed',
      diffs: [
        { path: 'Scripts/2026-12-17/delivery.sql', change: 'add' as const, patch: '@@\n+one' },
        { path: 'Code/Tests/Regression/20261217/seed.sql', change: 'add' as const, patch: '@@\n+seed' },
        { path: 'src/panel.test.tsx', change: 'add' as const, patch: '@@\n+test' }
      ]
    } satisfies ChatItem
    const files = turnFileChanges([mixed, turn], turn, '/repo')
    expect(files.map((file) => file.path)).toEqual(['Scripts/2026-12-17/delivery.sql'])
  })
})

describe('workspace turn files', () => {
  const repos = [repo('/code/app', '/wt/app'), repo('/code/docs', '/wt/docs')]

  function change(files: TurnWorkspaceChange['files']): TurnWorkspaceChange {
    return { turnId: 'turn:1', stageId: 'stage-1', settledAt: 10, files }
  }

  it('routes workspace files through task repos and strips the worktree root for display', () => {
    const files = workspaceTurnFileChanges(
      change([
        { path: 'Scripts/2026-12-17/delivery.sql', root: '/wt/app', change: 'add', additions: 2, deletions: 0 },
        { path: 'Code/Tests/Regression/seed.sql', root: '/wt/app', change: 'add', additions: 4, deletions: 0 }
      ]),
      '/wt/app',
      repos
    )
    expect(files).toEqual([
      {
        path: '/wt/app/Scripts/2026-12-17/delivery.sql',
        displayPath: 'Scripts/2026-12-17/delivery.sql',
        project: '/code/app',
        root: '/wt/app',
        change: 'add',
        additions: 2,
        deletions: 0
      }
    ])
  })

  it('maps a secondary repo worktree to its own project root', () => {
    const files = workspaceTurnFileChanges(
      change([{ path: 'src/a.ts', root: 'C:\\Code\\WT\\docs', change: 'update', additions: 1, deletions: 1 }]),
      'C:\\Code\\WT\\docs',
      [repo('C:\\Code\\app', 'C:\\Code\\WT\\app'), repo('C:\\Code\\docs', 'C:\\Code\\WT\\docs')]
    )
    expect(files[0]).toMatchObject({
      displayPath: 'src/a.ts',
      project: 'C:\\Code\\docs',
      root: 'C:\\Code\\WT\\docs'
    })
  })

  it('sorts workspace files by display path regardless of snapshot order', () => {
    const files = workspaceTurnFileChanges(
      change([
        { path: 'Scripts/z.sql', root: '/wt/app', change: 'add', additions: 1, deletions: 0 },
        { path: 'Scripts/a.sql', root: '/wt/app', change: 'add', additions: 1, deletions: 0 }
      ]),
      '/wt/app'
    )
    expect(files.map((file) => file.displayPath)).toEqual(['Scripts/a.sql', 'Scripts/z.sql'])
  })

  it('uses the workspace root for free chats and keeps script-generated SQL', () => {
    const files = workspaceTurnFileChanges(
      change([
        { path: 'Scripts/2026-12-17/delivery.sql', root: 'E:\\Project', change: 'add', additions: 2, deletions: 0 }
      ]),
      'E:\\Project'
    )
    expect(files[0]).toMatchObject({
      displayPath: 'Scripts/2026-12-17/delivery.sql',
      project: 'E:\\Project',
      root: 'E:\\Project',
      change: 'add'
    })
  })

  it('strips the opened project folder from workspace files outside the session workspace', () => {
    const project = 'E:\\Projects\\SKTME100\\SKTMOM_ZJLJC_9_1_0'
    const files = workspaceTurnFileChanges(
      change([
        {
          path: 'SKTMOM_Libraries/PartsRepairRepository.cs',
          root: `${project}\\net core\\04-Libraries`,
          change: 'update',
          additions: 1,
          deletions: 1
        }
      ]),
      'C:\\Users\\jing.su\\.workbench\\worktrees\\task-1\\SKTMOM_ZJLJC_9_1_0',
      null,
      [project]
    )
    expect(files[0]?.displayPath).toBe('net core/04-Libraries/SKTMOM_Libraries/PartsRepairRepository.cs')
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
    expect(files[0]).toMatchObject({ path: '/wt/docs/readme.md', project: '/code/docs', root: '/wt/docs' })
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
      project: 'C:\\Code\\docs',
      root: 'C:\\Code\\WT\\docs'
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

  it('shows files relative to the opened folder when the workspace lives elsewhere', () => {
    const latest = requireTurn(items)
    const project = 'E:\\Projects\\SKTME100\\SKTMOM_ZJLJC_9_1_0'
    const editInProject = {
      ...firstEdit,
      diffs: [
        {
          path: `${project}\\net core\\04-Libraries\\SKTMOM_Libraries\\PartsRepairRepository.cs`,
          change: 'update' as const,
          patch: '@@\n+one'
        }
      ]
    } satisfies ChatItem
    const inside = turnFileChanges(
      [editInProject, latest],
      latest,
      'C:\\Users\\jing.su\\.workbench\\worktrees\\task-1\\SKTMOM_ZJLJC_9_1_0',
      null,
      [project]
    )
    expect(inside[0]?.displayPath).toBe('net core/04-Libraries/SKTMOM_Libraries/PartsRepairRepository.cs')

    // 不在打开的文件夹下时才保留完整路径。
    const outsideEdit = {
      ...firstEdit,
      diffs: [{ path: 'D:\\other\\b.ts', change: 'update' as const, patch: '@@\n+one' }]
    } satisfies ChatItem
    const outside = turnFileChanges(
      [outsideEdit, latest],
      latest,
      'C:\\Users\\jing.su\\.workbench\\worktrees\\task-1\\SKTMOM_ZJLJC_9_1_0',
      null,
      [project]
    )
    expect(outside[0]?.displayPath).toBe('D:/other/b.ts')
  })
})
