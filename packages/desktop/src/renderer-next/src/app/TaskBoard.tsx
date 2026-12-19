import { useEffect, useMemo, useState } from 'react'
import { AGENT_KINDS, agentDescriptor, RpcError, type Task } from '@antumi/protocol'
import { useCore } from '../core/core'
import { displayNameOf, useProjectDisplay } from '../core/project-display'
import { useShell } from './store'
import { confirmAction } from '../ui/confirm'
import { promptAction } from '../ui/prompt'
import {
  boardColumns,
  boardProjects,
  canDropOn,
  loadBoardView,
  readyToStart,
  saveBoardView,
  taskStatusLabel,
  waitingOn,
  type BoardFilter,
  type TaskSort
} from './task-board'
import { TaskDependenciesEditor } from './TaskDependencies'
import { quickTaskProject } from './task-board-quick'
import { TaskEditDialog } from './TaskEditDialog'
import { TaskLaunchDialog } from './TaskLaunchDialog'
import './task-dependencies.css'
import './task-automation.css'

// RPC 拒绝时 reason 是稳定的机器码，能作为逐条失败原因展示；没有时退回消息本身。
function describeError(error: unknown): string {
  if (error instanceof RpcError) return error.reason ?? error.message
  return error instanceof Error ? error.message : String(error)
}

const statusTone: Record<string, string> = {
  pending: '',
  running: 'run',
  review: 'warn',
  done: 'ok',
  abandoned: ''
}

const sortLabel: Record<TaskSort, string> = {
  recent: '最近活动',
  created: '创建时间',
  title: '标题'
}

// Every task in one board, grouped by the move that is possible next: start, watch, accept, done.
export function TaskBoard() {
  const open = useShell((state) => state.boardOpen)
  const setOpen = useShell((state) => state.setBoardOpen)
  const openChat = useShell((state) => state.openChat)
  const setDockTab = useShell((state) => state.setDockTab)
  const notify = useShell((state) => state.notify)
  const tasks = useCore((state) => state.tasks)
  const recentProjects = useCore((state) => state.recentProjects)
  const projectNames = useProjectDisplay((state) => state.names)
  const rpc = useCore((state) => state.rpc)
  const select = useCore((state) => state.select)
  const moveTask = useCore((state) => state.moveTask)
  // The view is read once, then every change is written back, so closing the board or reloading
  // the window finds the same filters, sort and done expansion.
  const [initialView] = useState(() => loadBoardView())
  const [filter, setFilter] = useState<BoardFilter>(initialView.filter)
  const [sort, setSort] = useState<TaskSort>(initialView.sort)
  const [allDone, setAllDone] = useState(initialView.allDone)
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [dependencyId, setDependencyId] = useState<string | null>(null)
  const [launchTaskId, setLaunchTaskId] = useState<string | null>(null)
  const [editTaskId, setEditTaskId] = useState<string | null>(null)
  const [dependencySaving, setDependencySaving] = useState(false)
  const [dependencyError, setDependencyError] = useState<string | null>(null)
  const [autoRunSaving, setAutoRunSaving] = useState(false)
  // 批量操作同一时间只跑一种，完成后把逐个失败原因留在看板里，而不是被单条 toast 覆盖。
  const [batchBusy, setBatchBusy] = useState<'start' | 'stop' | null>(null)
  const [batchReport, setBatchReport] = useState<string[]>([])

  const byId = useMemo(() => Object.fromEntries(tasks.map((task) => [task.id, task])), [tasks])
  const columns = useMemo(
    () => boardColumns(tasks, filter, sort, { abandoned: false, allDone }),
    [tasks, filter, sort, allDone]
  )
  const projects = useMemo(() => boardProjects(tasks), [tasks])
  const readyTasks = useMemo(() => readyToStart(tasks), [tasks])
  const runningTasks = useMemo(() => tasks.filter((task) => task.status === 'running'), [tasks])
  const cancelSupported = rpc?.features.includes('task-cancel') ?? false
  const autoRunSupported = rpc?.features.includes('task-auto-run') ?? false
  const dependencyTask = dependencyId === null ? undefined : byId[dependencyId]
  const narrowed = filter.query.trim() !== '' || filter.project !== null || filter.agent !== null
  const totalShown = columns.reduce((count, column) => count + column.total, 0)

  useEffect(() => {
    saveBoardView({ filter, sort, allDone })
  }, [filter, sort, allDone])

  useEffect(() => {
    if (open) return
    // 看板关闭时收起依赖面板，避免下次打开时残留上次的选择或批量结果。
    setDependencyId(null)
    setDependencyError(null)
    setBatchReport([])
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 依赖面板打开时，Esc 先关面板，避免一次把整个看板也关掉。
      if (dependencyId !== null) {
        setDependencyId(null)
        setDependencyError(null)
        return
      }
      setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen, dependencyId])

  if (!open) return null

  const openDependencies = (task: Task) => {
    setDependencyId(task.id)
    setDependencyError(null)
  }

  // 看板快速加一条待启动任务：只问标题，项目取当前筛选或最近使用；Agent 在启动时再选。
  const quickAddTask = async () => {
    if (!rpc) return
    const project = quickTaskProject(filter.project, projects, recentProjects)
    if (!project) {
      notify('先选择一个项目，或从新任务页面创建')
      return
    }
    const title = await promptAction({
      title: '新建任务',
      label: '标题',
      placeholder: '例如 修复登录错误',
      maxLength: 200,
      confirmLabel: '创建'
    })
    if (title === null) return
    const value = title.trim()
    if (!value) return
    try {
      const task = await rpc.call('tasks.create', { title: value, repos: [project] })
      useCore.setState((state) => ({
        tasks: [task, ...state.tasks.filter((each) => each.id !== task.id)]
      }))
      notify(`已创建任务：${task.title}`)
    } catch (error) {
      notify(`创建任务失败：${describeError(error)}`)
    }
  }

  const saveDependencies = async (taskId: string, dependsOn: string[]) => {
    if (!rpc) return
    setDependencySaving(true)
    setDependencyError(null)
    try {
      // core 更新后广播 tasks.changed，看板和编辑器随之拿到新的依赖列表。
      await rpc.call('tasks.update', { id: taskId, dependsOn })
    } catch (error) {
      setDependencyError(`保存依赖失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setDependencySaving(false)
    }
  }

  const saveAutoRun = async (taskId: string, autoRun: boolean) => {
    if (!rpc || !autoRunSupported) return
    setAutoRunSaving(true)
    setDependencyError(null)
    try {
      // 与依赖保存分开提交，避免切换自动运行时把尚未确认的依赖列表一起写回。
      await rpc.call('tasks.update', { id: taskId, autoRun })
    } catch (error) {
      setDependencyError(`保存自动运行设置失败：${describeError(error)}`)
    } finally {
      setAutoRunSaving(false)
    }
  }

  // 逐个启动，失败只影响当前任务；完成后再一次性汇报，避免并发启动把机器压满。
  const startReadyTasks = async () => {
    if (!rpc || batchBusy !== null) return
    const targets = readyTasks
    if (targets.length === 0) return
    const confirmed = await confirmAction({
      title: `启动 ${targets.length} 个任务？`,
      description: '每个任务按它保存的 Agent、模型和权限模式启动；需要逐项调整时请单独启动。',
      details: targets
        .map((task) => `${task.title} · ${task.agent ? agentDescriptor(task.agent).label : '未指定 Agent'}`)
        .join('\n'),
      confirmLabel: '启动'
    })
    if (!confirmed) return
    setBatchBusy('start')
    setBatchReport([])
    const failures: string[] = []
    let started = 0
    for (const task of targets) {
      try {
        const mode = task.launch.permissionMode
        const launchOptions = rpc.features.includes('task-launch-options')
          ? {
              ...(mode ? { permissionMode: mode } : {}),
              ...(task.launch.model !== undefined ? { model: task.launch.model } : {}),
              ...(task.launch.effort !== undefined ? { effort: task.launch.effort } : {}),
              ...(task.launch.modelProvider !== undefined
                ? { modelProvider: task.launch.modelProvider }
                : {})
            }
          : {}
        await rpc.call('tasks.start', {
          id: task.id,
          allowBypass: mode === 'bypass',
          ...launchOptions
        })
        started += 1
      } catch (error) {
        failures.push(`${task.title}：${describeError(error)}`)
      }
    }
    setBatchBusy(null)
    setBatchReport(
      failures.length === 0
        ? [`已启动 ${started} 个任务。`]
        : [`已启动 ${started} 个任务，${failures.length} 个失败：`, ...failures]
    )
  }

  // 停止运行中的任务即取消任务：agent 停止、状态转为已放弃，聊天和工作树都会保留，可重新打开。
  const stopRunningTasks = async () => {
    if (!rpc || !cancelSupported || batchBusy !== null) return
    const targets = runningTasks
    if (targets.length === 0) return
    const confirmed = await confirmAction({
      title: `停止并放弃 ${targets.length} 个进行中的任务？`,
      description: '正在运行的 Agent 会停止，任务转为已放弃；聊天和 worktree 会保留，之后可以在看板重新打开。',
      confirmLabel: '停止并放弃',
      danger: true
    })
    if (!confirmed) return
    setBatchBusy('stop')
    setBatchReport([])
    const failures: string[] = []
    let stopped = 0
    for (const task of targets) {
      try {
        await rpc.call('tasks.cancel', { id: task.id, reason: '批量停止' })
        stopped += 1
      } catch (error) {
        failures.push(`${task.title}：${describeError(error)}`)
      }
    }
    setBatchBusy(null)
    setBatchReport(
      failures.length === 0
        ? [`已停止并放弃 ${stopped} 个任务。`]
        : [`已停止并放弃 ${stopped} 个任务，${failures.length} 个失败：`, ...failures]
    )
  }

  const start = async (task: Task) => {
    if (!rpc) return
    // 依赖未完成时不允许启动；改为打开依赖编辑器，让人先处理等待链。
    if (waitingOn(task, byId) > 0) {
      openDependencies(task)
      return
    }
    // 启动前确认分支起点、权限模式和 Agent/模型；启动失败仍保留该任务，可重试。
    setLaunchTaskId(task.id)
  }

  const openTask = async (task: Task) => {
    if (task.conversationId) {
      openChat(task.conversationId)
      await select(task.conversationId)
      if (task.status === 'review') setDockTab('accept')
      setOpen(false)
    } else if (task.status === 'pending') {
      // 有未完成依赖时点击卡片只进入依赖编辑，不能直接启动。
      if (waitingOn(task, byId) > 0) {
        openDependencies(task)
        return
      }
      await start(task)
    }
  }

  return (
    <div className="board-backdrop" role="presentation" onMouseDown={() => setOpen(false)}>
      <div className="board" role="dialog" aria-modal="true" aria-label="任务看板" onMouseDown={(event) => event.stopPropagation()}>
        <header className="board-head">
          <div>
            <strong>任务看板</strong>
            <span>{narrowed ? `${totalShown} 个匹配` : `${tasks.filter((task) => task.status !== 'abandoned').length} 个任务`}</span>
          </div>
          <div className="board-head-actions">
            <button type="button" className="btn small" onClick={() => void quickAddTask()}>
              新建任务
            </button>
            <button type="button" className="icon-btn" aria-label="关闭看板" onClick={() => setOpen(false)}>
              ×
            </button>
          </div>
        </header>

        <div className="board-filters">
          <input
            className="real-input"
            value={filter.query}
            onChange={(event) => setFilter((current) => ({ ...current, query: event.target.value }))}
            placeholder="搜索标题、来源或任务 id"
            aria-label="搜索任务"
          />
          <select
            value={filter.project ?? ''}
            onChange={(event) => setFilter((current) => ({ ...current, project: event.target.value || null }))}
            aria-label="按项目筛选"
          >
            <option value="">全部项目</option>
            {projects.map((path) => (
              <option key={path} value={path}>{displayNameOf(projectNames, path)}</option>
            ))}
          </select>
          <select
            value={filter.agent ?? ''}
            onChange={(event) => {
              const agent = AGENT_KINDS.find((kind) => kind === event.target.value) ?? null
              setFilter((current) => ({ ...current, agent }))
            }}
            aria-label="按 Agent 筛选"
          >
            <option value="">全部 Agent</option>
            {AGENT_KINDS.map((agent) => (
              <option key={agent} value={agent}>{agentDescriptor(agent).label}</option>
            ))}
          </select>
          <select value={sort} onChange={(event) => setSort(event.target.value === 'created' || event.target.value === 'title' ? event.target.value : 'recent')} aria-label="排序">
            {(Object.keys(sortLabel) as TaskSort[]).map((key) => (
              <option key={key} value={key}>{sortLabel[key]}</option>
            ))}
          </select>
          <label className="board-filter-check">
            <input type="checkbox" checked={allDone} onChange={(event) => setAllDone(event.target.checked)} />
            显示全部已完成
          </label>
        </div>

        <div className="board-batch">
          <span className="board-batch-status">
            {batchBusy === 'start'
              ? '正在逐个启动…'
              : batchBusy === 'stop'
                ? '正在逐个停止…'
                : `${readyTasks.length} 个待开始任务的依赖已满足 · ${runningTasks.length} 个进行中`}
          </span>
          <button
            type="button"
            className="btn small"
            disabled={batchBusy !== null || readyTasks.length === 0}
            onClick={() => void startReadyTasks()}
          >
            启动就绪任务{readyTasks.length > 0 ? ` (${readyTasks.length})` : ''}
          </button>
          <button
            type="button"
            className="btn small ghost"
            disabled={batchBusy !== null || runningTasks.length === 0 || !cancelSupported}
            title={cancelSupported ? '停止并放弃进行中的任务；聊天和工作树保留，可在看板重新打开' : '当前 core 不支持取消任务'}
            onClick={() => void stopRunningTasks()}
          >
            停止并放弃{runningTasks.length > 0 ? ` (${runningTasks.length})` : ''}
          </button>
        </div>

        {batchReport.length > 0 ? (
          <div className="board-batch-report" role="status">
            {batchReport.map((line, index) => (
              // 批量结果按行保留，失败原因不会被下一条提示覆盖。
              <p key={`${index}:${line}`}>{line}</p>
            ))}
          </div>
        ) : null}

        {totalShown === 0 ? (
          // Nothing to drag or open: explain instead of four blank columns.
          <div className="board-empty" style={{ padding: '40px 16px' }}>
            {narrowed
              ? '没有匹配的任务。清除搜索或筛选后再看。'
              : tasks.some((task) => task.status === 'abandoned')
                ? '没有进行中的任务；已放弃的任务默认不显示。'
                : '还没有任务。'}
          </div>
        ) : (
          <div className="board-columns">
            {columns.map((column) => (
              <section
                className={`board-column${over === column.status ? ' drop-target' : ''}`}
                key={column.status}
                onDragOver={(event) => {
                  if (dragging !== null && canDropOn(byId, dragging, column.status)) {
                    event.preventDefault()
                    setOver(column.status)
                  }
                }}
                onDragLeave={() => setOver((current) => (current === column.status ? null : current))}
                onDrop={(event) => {
                  const id = dragging
                  event.preventDefault()
                  setDragging(null)
                  setOver(null)
                  if (id === null || !canDropOn(byId, id, column.status)) return
                  void moveTask(id, column.status).catch((error: unknown) =>
                    notify(`移动失败：${error instanceof Error ? error.message : String(error)}`)
                  )
                }}
              >
                <div className="board-column-head">
                  <span className={`state-dot ${statusTone[column.status]}`} />
                  {taskStatusLabel[column.status] ?? column.status}
                  <span className="board-count">
                    {column.tasks.length < column.total ? `${column.tasks.length}/${column.total}` : column.total}
                  </span>
                </div>
                <div className="board-cards">
                  {column.tasks.map((task) => {
                    const waiting = waitingOn(task, byId)
                    return (
                      <div
                        className="board-card"
                        key={task.id}
                        draggable
                        onDragStart={() => setDragging(task.id)}
                        onDragEnd={() => {
                          setDragging(null)
                          setOver(null)
                        }}
                      >
                        <button type="button" className="board-card-main" onClick={() => void openTask(task)}>
                          <span className="board-card-title">{task.title}</span>
                          <span className="board-card-meta">
                            {task.agent ? agentDescriptor(task.agent).label : '未指定 Agent'}
                            {task.repos.length > 1 ? ` · ${task.repos.length} 个仓库` : ''}
                            {waiting ? ` · 等 ${waiting} 个依赖` : ''}
                            {task.status === 'running' && task.awaitingInput ? ' · 等你处理' : ''}
                          </span>
                          <span className="board-card-action">
                            {task.status === 'pending'
                              ? task.autoRun
                                ? (waiting ? '等待依赖后自动启动' : '自动启动就绪')
                                : waiting ? '等待依赖' : '点击启动'
                              : task.status === 'review' ? '打开验收' : task.status === 'done' ? '查看' : '打开'}
                          </span>
                        </button>
                        <div className="board-card-foot">
                          <button
                            type="button"
                            className="board-card-deps"
                            aria-label={`编辑依赖：${task.title}`}
                            onClick={() => openDependencies(task)}
                          >
                            {task.dependsOn.length > 0 ? `依赖 ${task.dependsOn.length}` : '依赖'}
                          </button>
                          <button
                            type="button"
                            className="board-card-deps"
                            aria-label={`编辑任务：${task.title}`}
                            onClick={() => setEditTaskId(task.id)}
                          >
                            编辑
                          </button>
                          {task.autoRun ? (
                            <span className="board-card-auto" title="依赖全部完成后会自动启动一次">
                              自动运行
                            </span>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                  {column.tasks.length < column.total ? (
                    // Done only grows; the rest is one click away, as in the old board.
                    <button type="button" className="btn small ghost" onClick={() => setAllDone(true)}>
                      显示更早的 {column.total - column.tasks.length} 个
                    </button>
                  ) : null}
                  {!column.tasks.length ? <div className="board-empty">{narrowed ? '没有匹配的任务' : '没有任务'}</div> : null}
                </div>
              </section>
            ))}
          </div>
        )}

        {dependencyTask ? (
          <TaskDependenciesEditor
            task={dependencyTask}
            tasks={tasks}
            saving={dependencySaving || autoRunSaving}
            error={dependencyError}
            autoRunSupported={autoRunSupported}
            autoRunSaving={autoRunSaving}
            onChange={(dependsOn) => void saveDependencies(dependencyTask.id, dependsOn)}
            onToggleAutoRun={(autoRun) => void saveAutoRun(dependencyTask.id, autoRun)}
            onClose={() => {
              setDependencyId(null)
              setDependencyError(null)
            }}
          />
        ) : null}
        {launchTaskId ? (
          <TaskLaunchDialog
            taskId={launchTaskId}
            onClose={() => setLaunchTaskId(null)}
            onStarted={() => {
              setLaunchTaskId(null)
              setOpen(false)
            }}
          />
        ) : null}
        {editTaskId
          ? (() => {
              const editing = tasks.find((task) => task.id === editTaskId)
              return editing ? <TaskEditDialog task={editing} onClose={() => setEditTaskId(null)} /> : null
            })()
          : null}
      </div>
    </div>
  )
}
