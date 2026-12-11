import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkStart, type Task, type TaskRepo, type TaskStatus } from '@antumi/protocol'
import {
  boardColumns,
  canDropOn,
  DONE_SHOWN,
  loadBoardView,
  matchesFilter,
  saveBoardView,
  waitingOn,
  type BoardFilter,
  type BoardView,
  type TaskSort
} from './task-board'

const EMPTY_FILTER: BoardFilter = { query: '', project: null, agent: null }

function repo(path: string): TaskRepo {
  return { path, worktreePath: null, branch: null, startRef: null, start: null }
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '00000000-0000-4000-8000-000000000000',
    title: 'Refactor login',
    details: '',
    status: 'pending',
    repos: [],
    dependsOn: [],
    agent: null,
    slug: null,
    derivedFrom: null,
    abandonReason: null,
    attempts: [],
    source: null,
    sourceSnapshot: null,
    images: [],
    awaitingInput: false,
    conversationId: null,
    plan: null,
    launch: {},
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function pendingIds(tasks: readonly Task[], sort: TaskSort): string[] {
  const column = boardColumns(tasks, EMPTY_FILTER, sort, { abandoned: false, allDone: false }).find(
    (each) => each.status === 'pending'
  )
  return column?.tasks.map((each) => each.id) ?? []
}

describe('matchesFilter', () => {
  it('narrows by title, source key or the short id, ignoring case and padding', () => {
    const imported = task({
      id: 'abcdef12-0000-4000-8000-000000000000',
      title: 'Fix the Login flow',
      source: {
        provider: 'github',
        instance: 'default',
        name: 'GitHub',
        key: 'ANT-42',
        url: 'https://example.test/ANT-42'
      }
    })

    expect(matchesFilter(imported, { ...EMPTY_FILTER, query: ' LOGIN ' })).toBe(true)
    expect(matchesFilter(imported, { ...EMPTY_FILTER, query: 'ant-42' })).toBe(true)
    expect(matchesFilter(imported, { ...EMPTY_FILTER, query: 'abcdef12' })).toBe(true)
    expect(matchesFilter(imported, { ...EMPTY_FILTER, query: 'missing' })).toBe(false)
  })

  it('narrows by project and by agent, both of which may be null', () => {
    const selected = task({ repos: [repo('/repo/app')], agent: 'claude' })

    expect(matchesFilter(selected, { ...EMPTY_FILTER, project: '/repo/app' })).toBe(true)
    expect(matchesFilter(selected, { ...EMPTY_FILTER, project: '/repo/docs' })).toBe(false)
    expect(matchesFilter(selected, { ...EMPTY_FILTER, agent: 'claude' })).toBe(true)
    expect(matchesFilter(selected, { ...EMPTY_FILTER, agent: 'codex' })).toBe(false)
    expect(matchesFilter(selected, EMPTY_FILTER)).toBe(true)
  })
})

describe('boardColumns', () => {
  it('sorts each column by the chosen order', () => {
    const tasks = [
      task({ id: 'zeta', title: 'Zeta', updatedAt: 10, createdAt: 3 }),
      task({ id: 'alpha', title: 'Alpha', updatedAt: 30, createdAt: 1 }),
      task({ id: 'beta', title: 'Beta', updatedAt: 20, createdAt: 2 })
    ]

    expect(pendingIds(tasks, 'recent')).toEqual(['alpha', 'beta', 'zeta'])
    expect(pendingIds(tasks, 'created')).toEqual(['zeta', 'beta', 'alpha'])
    expect(pendingIds(tasks, 'title')).toEqual(['alpha', 'beta', 'zeta'])
  })

  it(`shows only the first ${DONE_SHOWN} done tasks until all are asked for`, () => {
    const done = Array.from({ length: DONE_SHOWN + 2 }, (_, index) =>
      task({ id: `done-${index}`, status: 'done', updatedAt: index })
    )
    const columns = (allDone: boolean) =>
      boardColumns(done, EMPTY_FILTER, 'recent', { abandoned: false, allDone }).find(
        (each) => each.status === 'done'
      )

    expect(columns(false)?.tasks).toHaveLength(DONE_SHOWN)
    expect(columns(false)?.total).toBe(DONE_SHOWN + 2)
    expect(columns(true)?.tasks).toHaveLength(DONE_SHOWN + 2)
    expect(columns(true)?.total).toBe(DONE_SHOWN + 2)
  })

  it('adds the abandoned column only when asked for', () => {
    const abandoned = task({ id: 'gone', status: 'abandoned' })
    const statuses = (showAbandoned: boolean) =>
      boardColumns([abandoned], EMPTY_FILTER, 'recent', { abandoned: showAbandoned, allDone: false }).map(
        (each) => each.status
      )

    expect(statuses(false)).toEqual(['pending', 'running', 'review', 'done'])
    expect(statuses(true)).toEqual(['pending', 'running', 'review', 'done', 'abandoned'])
  })
})

describe('waitingOn', () => {
  it('counts dependencies that are not accepted yet, ignoring unknown ids', () => {
    const tasks: Record<string, Task> = {
      accepted: task({ id: 'accepted', status: 'done' }),
      underReview: task({ id: 'underReview', status: 'review' })
    }
    const subject = task({ id: 'subject', status: 'pending', dependsOn: ['accepted', 'underReview', 'unknown'] })

    expect(waitingOn(subject, tasks)).toBe(1)
  })

  it('has nothing waiting once the task is no longer pending', () => {
    const tasks: Record<string, Task> = { underReview: task({ id: 'underReview', status: 'review' }) }
    const statuses: TaskStatus[] = ['running', 'review', 'done', 'abandoned']
    for (const status of statuses) {
      const subject = task({ id: 'subject', status, dependsOn: ['underReview'] })
      expect(waitingOn(subject, tasks)).toBe(0)
    }
  })

  // checkStart 是协议层的规则，board 只负责把未完成的依赖数显示出来。
  it('lets a pending task plan, but not run, while a dependency is unfinished', () => {
    const dependency = task({ id: 'dependency', status: 'review' })
    const subject = task({
      id: 'subject',
      status: 'pending',
      repos: [repo('/repo/app')],
      agent: 'claude',
      conversationId: 'conversation',
      dependsOn: ['dependency']
    })

    expect(waitingOn(subject, { dependency })).toBe(1)
    expect(checkStart(subject, [dependency])).toBe('planning')
    expect(checkStart(subject, [task({ id: 'dependency', status: 'done' })])).toBeNull()
  })
})

describe('canDropOn', () => {
  it('follows the protocol moves and rejects unknown tasks', () => {
    const tasks: Record<string, Task> = {
      pending: task({ id: 'pending', status: 'pending' }),
      done: task({ id: 'done', status: 'done' }),
      running: task({ id: 'running', status: 'running' })
    }

    expect(canDropOn(tasks, 'pending', 'done')).toBe(true)
    expect(canDropOn(tasks, 'running', 'done')).toBe(true)
    expect(canDropOn(tasks, 'done', 'pending')).toBe(false)
    // running 只由启动/继续进入，不能靠拖拽。
    expect(canDropOn(tasks, 'pending', 'running')).toBe(false)
    expect(canDropOn(tasks, 'missing', 'done')).toBe(false)
  })
})

describe('board view persistence', () => {
  const storage = new Map<string, string>()

  beforeEach(() => {
    storage.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value)
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it('round-trips the filters, sort and done expansion', () => {
    const view: BoardView = {
      filter: { query: 'login flow', project: '/repo/app', agent: 'claude' },
      sort: 'title',
      allDone: true
    }

    saveBoardView(view)

    expect(loadBoardView()).toEqual(view)
  })

  it('falls back for unknown values instead of narrowing the board to nothing', () => {
    localStorage.setItem('wb-board-view', 'query=&project=&agent=not-an-agent&sort=unknown&done=1')

    expect(loadBoardView()).toEqual({
      filter: { query: '', project: null, agent: null },
      sort: 'recent',
      allDone: true
    })
  })
})
