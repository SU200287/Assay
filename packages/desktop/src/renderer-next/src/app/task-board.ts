import {
  AGENT_KINDS,
  checkMove,
  checkStart,
  shortTaskId,
  type AgentKind,
  type AutoRunBlocker,
  type Task,
  type TaskStatus
} from '@antumi/protocol'

export type TaskSort = 'recent' | 'created' | 'title'

// What the board is narrowed to; null shows every project or agent.
export type BoardFilter = { query: string; project: string | null; agent: AgentKind | null }

export type BoardColumn = { status: TaskStatus; tasks: Task[]; total: number }

// The board's filters, sort and done expansion outlive the modal, and a reload finds the board as
// it was left. Kept out of the shell store so the board owns its own view.
export type BoardView = { filter: BoardFilter; sort: TaskSort; allDone: boolean }

// The board and the dependency editor label statuses the same way.
export const taskStatusLabel: Record<TaskStatus, string> = {
  pending: '待开始',
  running: '进行中',
  review: '待验收',
  done: '已完成',
  abandoned: '已放弃'
}

const BOARD_VIEW_KEY = 'wb-board-view'

const defaultBoardView = (): BoardView => ({
  filter: { query: '', project: null, agent: null },
  sort: 'recent',
  allDone: false
})

export function loadBoardView(): BoardView {
  try {
    const params = new URLSearchParams(localStorage.getItem(BOARD_VIEW_KEY) ?? '')
    const sort = params.get('sort')
    const agent = params.get('agent')
    return {
      filter: {
        query: params.get('query') ?? '',
        project: params.get('project') || null,
        agent: AGENT_KINDS.find((kind) => kind === agent) ?? null
      },
      // Unknown values fall back instead of narrowing the board to nothing.
      sort: sort === 'created' || sort === 'title' ? sort : 'recent',
      allDone: params.get('done') === '1'
    }
  } catch {
    // A private window or a cleared store is fine: the board starts fresh.
    return defaultBoardView()
  }
}

export function saveBoardView(view: BoardView): void {
  try {
    const params = new URLSearchParams()
    params.set('query', view.filter.query)
    if (view.filter.project !== null) params.set('project', view.filter.project)
    if (view.filter.agent !== null) params.set('agent', view.filter.agent)
    params.set('sort', view.sort)
    params.set('done', view.allDone ? '1' : '0')
    localStorage.setItem(BOARD_VIEW_KEY, params.toString())
  } catch {
    // Not remembering the choice is harmless.
  }
}

const COLUMNS: readonly TaskStatus[] = ['pending', 'running', 'review', 'done']
export const DONE_SHOWN = 10

const COMPARE: Record<TaskSort, (a: Task, b: Task) => number> = {
  recent: (a, b) => b.updatedAt - a.updatedAt,
  created: (a, b) => b.createdAt - a.createdAt,
  title: (a, b) => a.title.localeCompare(b.title)
}

// The board asks protocol rather than encoding the status transitions a second time.
export function canDropOn(tasks: Readonly<Record<string, Task>>, id: string, target: TaskStatus): boolean {
  const task = tasks[id]
  return task !== undefined && checkMove(task, target) === null
}

export function matchesFilter(task: Task, filter: BoardFilter): boolean {
  const needle = filter.query.trim().toLowerCase()
  return (
    (!needle || [task.title, task.source?.key ?? '', shortTaskId(task.id)].some((text) => text.toLowerCase().includes(needle))) &&
    (filter.project === null || task.repos.some((repo) => repo.path === filter.project)) &&
    (filter.agent === null || task.agent === filter.agent)
  )
}

export function boardColumns(
  tasks: readonly Task[],
  filter: BoardFilter,
  sort: TaskSort,
  options: { abandoned: boolean; allDone: boolean }
): BoardColumn[] {
  const shown = tasks.filter((task) => matchesFilter(task, filter)).sort(COMPARE[sort])
  const statuses = options.abandoned ? [...COLUMNS, 'abandoned' as const] : COLUMNS
  return statuses.map((status) => {
    const all = shown.filter((task) => task.status === status)
    const cut = status === 'done' && !options.allDone
    return { status, tasks: cut ? all.slice(0, DONE_SHOWN) : all, total: all.length }
  })
}

export function boardProjects(tasks: readonly Task[]): string[] {
  const counts = new Map<string, number>()
  for (const task of tasks) for (const repo of task.repos) counts.set(repo.path, (counts.get(repo.path) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([path]) => path)
}

// Only an accepted dependency stops a pending task from starting.
export function waitingOn(task: Task, tasks: Readonly<Record<string, Task>>): number {
  if (task.status !== 'pending') return 0
  return task.dependsOn.filter((id) => {
    const dependency = tasks[id]
    return dependency !== undefined && dependency.status !== 'done'
  }).length
}

// 批量启动的候选：依赖已接受，且协议认为这个 pending 任务可以启动。
// 状态规则仍由 checkStart 决定，看板只负责筛掉还在等待依赖的任务。
export function readyToStart(tasks: readonly Task[]): Task[] {
  const byId = Object.fromEntries(tasks.map((task) => [task.id, task]))
  return tasks.filter((task) => {
    if (task.status !== 'pending' || waitingOn(task, byId) > 0) return false
    const dependencies = task.dependsOn.flatMap((id) => (byId[id] ? [byId[id]] : []))
    return checkStart(task, dependencies) === null
  })
}

// 自动运行的拒绝原因来自 protocol 的 AutoRunBlocker，界面只做可读翻译。
export function autoRunBlockerText(blocker: AutoRunBlocker): string {
  switch (blocker) {
    case 'missing-dependencies':
      return '先添加至少一个依赖任务，才能开启自动运行。'
    case 'missing-repo':
      return '任务没有项目，自动运行无法开始。'
    case 'missing-agent':
      return '先为任务选择 Agent，才能开启自动运行。'
    case 'not-pending':
      return '只有待开始的任务可以开启自动运行。'
    case 'agent-unattended-unsupported':
      return '当前 Agent 不支持无人值守运行。'
    case 'squad-schedule-unsupported':
      return '团队任务暂不支持自动运行。'
    case 'dependencies-unfinished':
    case 'planning':
      return '依赖尚未完成，只能先规划，不能无人值守执行。'
    default:
      return '当前任务暂不能开启自动运行。'
  }
}
