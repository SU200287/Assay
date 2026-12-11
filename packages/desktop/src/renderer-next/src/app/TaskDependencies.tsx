import { useMemo, useState, type KeyboardEvent } from 'react'
import {
  checkAutoRun,
  checkDependencies,
  createsCycle,
  shortTaskId,
  type Task,
  type TaskStatus
} from '@antumi/protocol'
import { autoRunBlockerText, taskStatusLabel, waitingOn } from './task-board'

type TaskDependenciesProps = {
  task: Task
  tasks: readonly Task[]
  saving: boolean
  error: string | null
  // 核心能力与保存状态分开传入，依赖编辑本身不因自动运行开关而失效。
  autoRunSupported: boolean
  autoRunSaving: boolean
  onChange: (dependsOn: string[]) => void
  onToggleAutoRun: (autoRun: boolean) => void
  onClose: () => void
}

type ChainRow = { key: string; title: string; status: TaskStatus | null; depth: number }

// 只有共享至少一个项目的任务才可以互相等待，避免跨项目产生不相关的启动顺序。
function sharesProject(task: Task, other: Task): boolean {
  return task.repos.some((repo) => other.repos.some((candidate) => candidate.path === repo.path))
}

function statusTone(status: TaskStatus): string {
  if (status === 'running') return 'run'
  if (status === 'review') return 'warn'
  if (status === 'done') return 'ok'
  return ''
}

// 把直接依赖及其下游依赖摊平成一条等待链；历史数据若残留环路，seen 会让遍历停下。
function dependencyChain(task: Task, byId: Record<string, Task>): ChainRow[] {
  const rows: ChainRow[] = []
  const seen = new Set<string>()
  const walk = (ids: readonly string[], depth: number) => {
    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      const dependency = byId[id]
      if (!dependency) {
        rows.push({ key: id, title: '已不存在的任务', status: null, depth })
        continue
      }
      rows.push({ key: dependency.id, title: dependency.title, status: dependency.status, depth })
      walk(dependency.dependsOn, depth + 1)
    }
  }
  walk(task.dependsOn, 0)
  return rows
}

// 任务看板里的依赖编辑器：查看已设置的依赖与等待链，并从同项目任务中增删依赖。
export function TaskDependenciesEditor({
  task,
  tasks,
  saving,
  error,
  autoRunSupported,
  autoRunSaving,
  onChange,
  onToggleAutoRun,
  onClose
}: TaskDependenciesProps) {
  const [query, setQuery] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)

  // 是否允许开启自动运行由协议判断；已经开启时始终允许关闭，避免被新出现的阻止项锁死。
  const autoRunBlocker = checkAutoRun(task)
  const autoRunDisabled = autoRunSaving || saving || (!task.autoRun && autoRunBlocker !== null)
  const autoRunHint = task.autoRun
    ? '依赖全部完成后会自动启动一次；完成前可以在这里关闭。'
    : autoRunBlocker
      ? autoRunBlockerText(autoRunBlocker)
      : '依赖全部完成后自动启动，适合把多个任务串起来。'

  const byId = useMemo(() => {
    const map: Record<string, Task> = {}
    for (const other of tasks) map[other.id] = other
    return map
  }, [tasks])

  const lookup = (id: string) => byId[id]?.dependsOn ?? []

  // 已放弃的任务永远不会完成，不能成为有用的依赖；会形成环的任务也不作为候选。
  const candidates = useMemo(() => {
    const others = tasks
      .filter(
        (other) =>
          other.id !== task.id &&
          other.status !== 'abandoned' &&
          sharesProject(task, other) &&
          !task.dependsOn.includes(other.id)
      )
      .filter((other) => !createsCycle(lookup, task.id, other.id))
    const rank: Record<TaskStatus, number> = { pending: 0, running: 1, review: 2, done: 3, abandoned: 4 }
    return others.sort((a, b) => rank[a.status] - rank[b.status] || a.title.localeCompare(b.title))
  }, [tasks, task, byId])

  const needle = query.trim().toLowerCase()
  const shown = needle
    ? candidates.filter((other) => other.title.toLowerCase().includes(needle) || other.id.startsWith(needle))
    : candidates
  const chain = dependencyChain(task, byId)

  const add = (id: string) => {
    if (task.dependsOn.includes(id)) return
    const next = [...task.dependsOn, id]
    // 协议负责依赖环判定；这里再挡一次，防止界面拿到过期数据后提交环。
    if (checkDependencies(lookup, task.id, next) !== null) {
      setLocalError('加入后依赖会形成环，已取消')
      return
    }
    setLocalError(null)
    onChange(next)
  }

  const remove = (id: string) => {
    setLocalError(null)
    onChange(task.dependsOn.filter((current) => current !== id))
  }

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const first = shown[0]
    // 回车添加第一个匹配项，和旧壳的依赖选择一致。
    if (event.key === 'Enter' && first) {
      event.preventDefault()
      add(first.id)
    }
  }

  const emptyCandidates = task.repos.length === 0
    ? '该任务没有项目，无法选择同项目任务。'
    : candidates.length === 0
      ? '没有同项目的其他任务可以等待。'
      : '没有匹配的任务。'

  return (
    <div className="deps-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="deps-panel"
        role="dialog"
        aria-modal="true"
        aria-label="编辑任务依赖"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="deps-head">
          <div className="deps-head-text">
            <strong>任务依赖</strong>
            <span className="deps-task-title" title={task.title}>{task.title}</span>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭依赖编辑" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="deps-body">
          <section className="deps-section">
            <h3>
              当前依赖
              <span className="deps-count">{task.dependsOn.length}</span>
            </h3>
            <div className="deps-chips">
              {task.dependsOn.length === 0 ? (
                <p className="deps-note">尚未设置依赖，任务可以直接启动。</p>
              ) : (
                task.dependsOn.map((id) => {
                  const dependency = byId[id]
                  const waiting = dependency ? waitingOn(dependency, byId) : 0
                  return (
                    <span className="deps-chip" key={id}>
                      {dependency ? <span className={`state-dot ${statusTone(dependency.status)}`} /> : null}
                      <span className="deps-chip-title" title={dependency?.title}>
                        {dependency?.title ?? '已不存在的任务'}
                      </span>
                      <span className="deps-chip-status">
                        {dependency
                          ? `${taskStatusLabel[dependency.status]}${waiting > 0 ? ` · 等 ${waiting} 个` : ''}`
                          : '已删除'}
                      </span>
                      <button
                        type="button"
                        className="deps-chip-remove"
                        aria-label={`移除依赖：${dependency?.title ?? id}`}
                        disabled={saving}
                        onClick={() => remove(id)}
                      >
                        ×
                      </button>
                    </span>
                  )
                })
              )}
            </div>
            <p className="deps-hint">依赖全部完成后才能启动任务；只能选择同一项目的任务。</p>
          </section>

          <section className="deps-section">
            <h3>自动运行</h3>
            {autoRunSupported ? (
              <label className={`auto-run-row${autoRunDisabled ? ' disabled' : ''}`}>
                <span className="auto-run-copy">
                  <span className="auto-run-title">依赖完成后自动运行</span>
                  <span className="auto-run-hint">{autoRunHint}</span>
                </span>
                <span className="auto-run-switch">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={task.autoRun ?? false}
                    disabled={autoRunDisabled}
                    aria-label="依赖完成后自动运行"
                    onChange={(event) => onToggleAutoRun(event.target.checked)}
                  />
                  <span className="auto-run-switch-track" aria-hidden="true" />
                </span>
              </label>
            ) : (
              <p className="deps-note">当前 core 不支持自动运行，升级后再使用。</p>
            )}
          </section>

          <section className="deps-section">
            <h3>等待链</h3>
            {chain.length === 0 ? (
              <p className="deps-note">没有需要等待的任务。</p>
            ) : (
              <ul className="deps-chain">
                {chain.map((row) => (
                  <li
                    className="deps-chain-row"
                    key={row.key}
                    style={{ paddingLeft: row.depth * 14 }}
                  >
                    {row.status ? <span className={`state-dot ${statusTone(row.status)}`} /> : null}
                    {row.depth > 0 ? <span className="deps-chain-arrow">↳</span> : null}
                    <span className="deps-chain-title" title={row.title}>{row.title}</span>
                    <span className="deps-chain-status">
                      {row.status ? taskStatusLabel[row.status] : '已删除'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="deps-section">
            <h3>添加依赖</h3>
            <input
              className="real-input deps-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onSearchKey}
              placeholder="搜索同项目任务的标题或 id"
              aria-label="搜索同项目任务"
            />
            {shown.length === 0 ? (
              <p className="deps-note">{emptyCandidates}</p>
            ) : (
              <ul className="deps-candidates">
                {shown.map((other) => (
                  <li key={other.id}>
                    <button
                      type="button"
                      className="deps-candidate"
                      disabled={saving}
                      onClick={() => add(other.id)}
                    >
                      <span className={`state-dot ${statusTone(other.status)}`} />
                      <span className="deps-candidate-title" title={other.title}>{other.title}</span>
                      <span className="deps-candidate-meta">
                        {taskStatusLabel[other.status]} · {shortTaskId(other.id)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {saving ? <p className="deps-note">正在保存依赖…</p> : null}
          </section>

          {localError || error ? <p className="deps-error">{localError ?? error}</p> : null}
        </div>
      </section>
    </div>
  )
}
