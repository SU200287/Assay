import { describe, expect, it } from 'vitest'
import { Task, type Conversation, type ManagedWorktree } from '@antumi/protocol'
import {
  cleanPlan,
  formatBytes,
  groupWorktrees,
  rowState,
  timeAgo,
  worktreeRows,
  worktreeSummary,
  type WorktreeRow
} from './worktree-groups'

function tree(path: string, overrides: Partial<ManagedWorktree> = {}): ManagedWorktree {
  return {
    path,
    repo: '/repo',
    branch: `antumi/${path.slice(1)}`,
    taskId: null,
    conversationId: null,
    conversationArchived: false,
    agentCall: null,
    planning: false,
    changes: 0,
    unmerged: { count: 0, into: 'origin/main' },
    pullRequest: null,
    alone: false,
    inUse: false,
    locked: false,
    touchedAt: 1_000,
    size: 1024,
    ...overrides
  }
}

function task(id: string, status: Task['status']): Task {
  return Task.parse({
    id,
    title: id,
    details: '',
    status,
    dependsOn: [],
    agent: 'claude',
    sessionId: null,
    createdAt: 0,
    updatedAt: 0,
    repos: []
  })
}

function conversation(id: string, archivedAt: number | null = null): Conversation {
  return {
    id,
    title: id,
    titleLocked: false,
    agent: 'claude',
    workspacePath: '/repo',
    projectPaths: ['/repo'],
    managedWorkspace: false,
    sessionId: null,
    createdAt: 0,
    updatedAt: 0,
    archivedAt
  }
}

function rowAt(rows: readonly WorktreeRow[], path: string): WorktreeRow {
  const row = rows.find((each) => each.worktree.path === path)
  if (!row) throw new Error(`no row for ${path}`)
  return row
}

describe('worktree grouping', () => {
  it('groups a finished task\'s clean worktree as cleanable and lossless', () => {
    const rows = worktreeRows([tree('/wt/done', { taskId: 'done' })], [task('done', 'done')])
    expect(rows[0]).toMatchObject({ group: 'cleanable', lossless: true, taskUnknown: false })
    expect(groupWorktrees(rows).map((group) => group.id)).toEqual(['cleanable'])
  })

  it('separates deleted owners from owners under way', () => {
    const rows = worktreeRows(
      [
        tree('/wt/orphan'),
        tree('/wt/running', { taskId: 'run' }),
        tree('/wt/open', { conversationId: 'open' }),
        tree('/wt/busy', { taskId: 'done', inUse: true })
      ],
      [task('run', 'running'), task('done', 'done')],
      [conversation('open')]
    )
    const byPath = new Map(rows.map((row) => [row.worktree.path, row]))
    expect(byPath.get('/wt/orphan')?.group).toBe('orphaned')
    expect(byPath.get('/wt/running')?.group).toBe('active')
    expect(byPath.get('/wt/open')?.group).toBe('active')
    expect(byPath.get('/wt/busy')).toMatchObject({ group: 'active', lossless: false })
  })

  it('treats commits on a branch as safe because the branch stays', () => {
    const rows = worktreeRows([tree('/wt/branch', { unmerged: { count: 3, into: 'origin/main' } })], [])
    expect(rows[0]).toMatchObject({ lossless: true, group: 'orphaned' })
    expect(rowState(rowAt(rows, '/wt/branch')).text).toContain('分支保留')
  })

  it('puts what would lose work under attention with a reason', () => {
    const rows = worktreeRows(
      [
        tree('/wt/dirty', { taskId: 'done', changes: 2 }),
        tree('/wt/alone', { alone: true }),
        tree('/wt/locked', { locked: true }),
        tree('/wt/unreadable', { changes: null }),
        tree('/wt/unknown', { taskId: 'missing' })
      ],
      [task('done', 'done')]
    )
    const byPath = new Map(rows.map((row) => [row.worktree.path, row]))
    expect(byPath.get('/wt/dirty')).toMatchObject({ group: 'attention', lossless: false })
    expect(byPath.get('/wt/alone')).toMatchObject({ group: 'attention', lossless: false })
    expect(byPath.get('/wt/locked')).toMatchObject({ group: 'attention', lossless: false })
    expect(byPath.get('/wt/unreadable')).toMatchObject({ group: 'attention', lossless: false })
    expect(byPath.get('/wt/unknown')).toMatchObject({ group: 'attention', lossless: false, taskUnknown: true })
    expect(rowState(rowAt(rows, '/wt/dirty')).text).toBe('还有未提交改动')
    expect(rowState(rowAt(rows, '/wt/alone')).text).toContain('只存在于此工作树')
    expect(rowState(rowAt(rows, '/wt/unknown')).text).toContain('尚未加载')
  })

  it('lets an archived conversation, a closed delegation and a finished planning checkout go', () => {
    const rows = worktreeRows(
      [
        tree('/wt/archived', { conversationId: 'archived' }),
        tree('/wt/call', { agentCall: { id: 'call', parentId: 'parent', open: false } }),
        tree('/wt/planning', { planning: true, branch: null })
      ],
      [],
      [conversation('archived', 5)]
    )
    for (const row of rows) expect(row).toMatchObject({ lossless: true })
    expect(rows.map((row) => row.group)).toEqual(['cleanable', 'cleanable', 'orphaned'])
  })

  it('reads an archive the client knows even when core listed it before it was put away', () => {
    const rows = worktreeRows(
      [tree('/wt/archived', { conversationId: 'archived', conversationArchived: false })],
      [],
      [conversation('archived', 10)]
    )
    expect(rows[0]).toMatchObject({ blocker: null, lossless: true, group: 'cleanable' })
  })

  it('keeps the worktree list\'s archive flag when an older conversation lacks archivedAt', () => {
    const rows = worktreeRows(
      [tree('/wt/archived', { conversationId: 'archived', conversationArchived: true })],
      [],
      [{ id: 'archived', title: 'archived' }]
    )
    expect(rows[0]).toMatchObject({ blocker: null, lossless: true, group: 'cleanable' })
  })

  it('keeps a live delegated worktree active, and its blocking reason', () => {
    const rows = worktreeRows(
      [tree('/wt/call', { agentCall: { id: 'call', parentId: 'parent', open: true } })],
      []
    )
    expect(rows[0]).toMatchObject({ group: 'active', lossless: false, blocker: 'delegation-open' })
    const first = rows[0]
    if (!first) throw new Error('no row')
    expect(rowState(first)).toEqual({ text: '子 Agent 仍在使用', tone: 'warn' })
  })

  it('orders groups and each group oldest first', () => {
    const rows = worktreeRows(
      [
        tree('/wt/new', { taskId: 'done', touchedAt: 9_000 }),
        tree('/wt/orphan', { touchedAt: 2_000 }),
        tree('/wt/old', { taskId: 'done', touchedAt: 1_000 }),
        tree('/wt/dirty', { taskId: 'done', changes: 1, touchedAt: 3_000 })
      ],
      [task('done', 'done')]
    )
    expect(groupWorktrees(rows).map((group) => [group.id, group.rows.map((row) => row.worktree.path)])).toEqual([
      ['cleanable', ['/wt/old', '/wt/new']],
      ['orphaned', ['/wt/orphan']],
      ['attention', ['/wt/dirty']]
    ])
  })
})

describe('clean plan', () => {
  it('allows only lossless worktrees and says why the rest are refused', () => {
    const rows = worktreeRows(
      [
        tree('/wt/done', { taskId: 'done' }),
        tree('/wt/dirty', { taskId: 'done', changes: 2 }),
        tree('/wt/alone', { alone: true }),
        tree('/wt/open', { conversationId: 'open' })
      ],
      [task('done', 'done')],
      [conversation('open')]
    )
    const plan = cleanPlan(rows, ['/wt/done', '/wt/dirty', '/wt/alone', '/wt/open'])
    expect(plan.allowed).toEqual(['/wt/done'])
    expect(plan.refused).toEqual([
      { path: '/wt/dirty', reason: 'worktree-dirty' },
      { path: '/wt/alone', reason: 'worktree-alone' },
      { path: '/wt/open', reason: 'conversation-open' }
    ])
  })

  it('defaults to every lossless row, as the panel pre-selects', () => {
    const rows = worktreeRows(
      [tree('/wt/a'), tree('/wt/b', { taskId: 'done' }), tree('/wt/c', { changes: 1 })],
      [task('done', 'done')]
    )
    expect(cleanPlan(rows)).toEqual({ allowed: ['/wt/a', '/wt/b'], refused: [] })
  })

  it('refuses a task the client cannot see rather than treating it as ownerless', () => {
    const rows = worktreeRows([tree('/wt/t', { taskId: 'missing' })], [])
    expect(cleanPlan(rows, ['/wt/t'])).toEqual({
      allowed: [],
      refused: [{ path: '/wt/t', reason: 'task-unknown' }]
    })
  })
})

describe('worktree summary and formatting', () => {
  it('counts bytes, pending sizes and what may go', () => {
    const rows = worktreeRows(
      [
        tree('/wt/a', { size: 2048 }),
        tree('/wt/b', { size: null, changes: 1 }),
        tree('/wt/c', { size: 4096 })
      ],
      []
    )
    expect(worktreeSummary(rows)).toEqual({ count: 3, bytes: 6144, counting: true, lossless: 2, blocked: 1 })
  })

  it('formats sizes and relative times for the panel', () => {
    expect(formatBytes(0)).toBe('0 KB')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(5 * 1024 ** 2)).toBe('5 MB')
    const now = 1_000_000_000
    expect(timeAgo(now, now)).toBe('刚刚')
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5 分钟前')
    expect(timeAgo(now - 3 * 60 * 60_000, now)).toBe('3 小时前')
    expect(timeAgo(now - 2 * 24 * 60 * 60_000, now)).toBe('2 天前')
  })
})
