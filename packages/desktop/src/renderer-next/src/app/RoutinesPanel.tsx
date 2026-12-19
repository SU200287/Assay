import { useEffect, useState, type FormEvent } from 'react'
import {
  AGENT_KINDS,
  HOURLY_EVERY,
  MAX_TASK_REPOS,
  RoutineAgent,
  agentDescriptor,
  isValidSchedule,
  nextOccurrence,
  type Routine,
  type RoutineFields,
  type RoutineSchedule
} from '@antumi/protocol'
import type { RpcConnection } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import './routines.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

// 自动运行要求 Agent 支持无人值守；不支持时仍可由 core 拒绝，界面只提供可用项。
const UNATTENDED_AGENTS = AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.unattended)

// 周一开始读，和旧壳一致；0 是周日。
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const
const WEEKDAY_LABELS: Record<number, string> = {
  0: '日',
  1: '一',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
  6: '六'
}

const KIND_OPTIONS: ReadonlyArray<{ value: RoutineSchedule['kind']; label: string }> = [
  { value: 'daily', label: '每天' },
  { value: 'weekdays', label: '工作日' },
  { value: 'weekly', label: '每周' },
  { value: 'hourly', label: '每小时' },
  { value: 'manual', label: '手动' }
]

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatDateTime(ms: number): string {
  const date = new Date(ms)
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function agentLabel(agent: Routine['target']['agent']): string {
  return agent === 'auto' ? '自动 Agent' : agentDescriptor(agent).label
}

function scheduleText(schedule: RoutineSchedule): string {
  switch (schedule.kind) {
    case 'hourly':
      return schedule.every === 1 ? '每小时' : `每 ${schedule.every} 小时`
    case 'daily':
      return `每天 ${schedule.time}`
    case 'weekdays':
      return `工作日 ${schedule.time}`
    case 'weekly': {
      const days = [...schedule.days]
        .sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b))
        .map((day) => WEEKDAY_LABELS[day] ?? '')
        .join('、')
      return `每周${days} ${schedule.time}`
    }
    case 'manual':
      return '仅手动'
  }
}

function nextRunText(routine: Routine): string {
  if (routine.schedule.kind === 'manual') return '仅手动运行'
  if (!routine.enabled) return '已暂停'
  const next = routine.nextRunAt ?? nextOccurrence(routine.schedule, Date.now())
  return next === null ? '没有下一次运行' : `下次 ${formatDateTime(next)}`
}

function lastRunText(run: Routine['lastRun']): string | null {
  if (!run) return null
  switch (run.status) {
    case 'waiting':
      return '上次运行等待中'
    case 'starting':
      return '上次运行启动中'
    case 'failed':
      return run.error ? `上次无法启动：${run.error}` : '上次无法启动'
    case 'cancelled':
      return '上次运行已取消'
    case 'started':
      if (run.finishedAt === null || run.finishedAt === undefined) return '上次运行进行中'
      switch (run.outcome) {
        case 'completed':
          return '上次运行完成'
        case 'failed':
          return run.error ? `上次运行失败：${run.error}` : '上次运行失败'
        case 'interrupted':
          return '上次运行中断'
        case 'awaiting':
          return '上次运行等待回答'
        default:
          return '上次运行已开始'
      }
  }
}

function scheduleFrom(kind: RoutineSchedule['kind'], time: string, days: readonly number[], every: number): RoutineSchedule {
  switch (kind) {
    case 'daily':
      return { kind, time }
    case 'weekdays':
      return { kind, time }
    case 'weekly':
      return { kind, days: [...days], time }
    case 'hourly':
      return { kind, every }
    case 'manual':
      return { kind }
  }
}

function RoutineEditor({
  routine,
  recentProjects,
  rpc,
  onCancel,
  onSaved
}: {
  routine: Routine | null
  recentProjects: string[]
  rpc: RpcConnection
  onCancel: () => void
  onSaved: (saved: Routine) => void
}) {
  const initial = routine?.schedule
  const [title, setTitle] = useState(routine?.title ?? '')
  const [text, setText] = useState(routine?.target.text ?? '')
  const [agent, setAgent] = useState<Routine['target']['agent']>(routine?.target.agent ?? UNATTENDED_AGENTS[0] ?? 'auto')
  const [projectPaths, setProjectPaths] = useState<string[]>(
    routine?.target.projectPaths ?? (recentProjects[0] ? [recentProjects[0]] : [])
  )
  const [kind, setKind] = useState<RoutineSchedule['kind']>(initial?.kind ?? 'daily')
  const [time, setTime] = useState(
    initial && (initial.kind === 'daily' || initial.kind === 'weekdays' || initial.kind === 'weekly')
      ? initial.time
      : '09:00'
  )
  const [days, setDays] = useState<number[]>(initial?.kind === 'weekly' ? initial.days : [1])
  const [every, setEvery] = useState(initial?.kind === 'hourly' ? initial.every : 1)
  const [enabled, setEnabled] = useState(routine?.enabled ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 编辑时保留界面没有展示的可选字段，避免一次改名丢掉图片、模型等既有设置。
  const previous = routine && routine.target.agent === agent ? routine.target : null

  const schedule = scheduleFrom(kind, time, days, every)
  const next = nextOccurrence(schedule, Date.now())
  const needsTime = kind === 'daily' || kind === 'weekdays' || kind === 'weekly'
  // 和 core 用同一套计划校验：时间格式、星期和每小时间隔都由协议判定。
  const canSave = !busy && text.trim() !== '' && isValidSchedule(schedule)

  // 最近项目之外，也保留例程原有的项目，避免编辑时丢失。
  const projectOptions = Array.from(new Set([...(routine?.target.projectPaths ?? []), ...recentProjects]))
  // 描述文件变更后，旧例程的 Agent 可能已不在无人值守列表里；仍保留它，别让编辑框变成空值。
  const agentOptions =
    routine && routine.target.agent !== 'auto' && !UNATTENDED_AGENTS.includes(routine.target.agent)
      ? [...UNATTENDED_AGENTS, routine.target.agent]
      : UNATTENDED_AGENTS

  const toggleProject = (path: string) => {
    setProjectPaths((current) => {
      if (current.includes(path)) return current.filter((each) => each !== path)
      if (current.length >= MAX_TASK_REPOS) return current
      return [...current, path]
    })
  }

  const toggleDay = (day: number) => {
    setDays((current) => (current.includes(day) ? current.filter((each) => each !== day) : [...current, day]))
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSave) return
    setBusy(true)
    setError(null)
    const target: RoutineFields['target'] = {
      kind: 'new',
      agent,
      projectPaths,
      text: text.trim(),
      // 图片与 Agent 无关，换 Agent 也保留；模型/Provider/effort 只在同一 Agent 下继续使用。
      ...(routine?.target.images?.length ? { images: routine.target.images } : {}),
      ...(agent !== 'auto' && previous?.modelProvider ? { modelProvider: previous.modelProvider } : {}),
      ...(agent !== 'auto' && previous?.model ? { model: previous.model } : {}),
      ...(agent !== 'auto' && previous?.effort ? { effort: previous.effort } : {})
    }
    const fields: RoutineFields = {
      title: title.trim() || text.trim().split('\n')[0]?.slice(0, 40) || '未命名例程',
      schedule,
      target,
      // 手动例程不自动运行，编辑时保持原来的启停状态，不额外改动。
      enabled: kind === 'manual' ? (routine?.enabled ?? true) : enabled
    }
    try {
      const saved = routine
        ? await rpc.call('routines.update', { id: routine.id, ...fields })
        : await rpc.call('routines.create', fields)
      onSaved(saved)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="routine-form" onSubmit={(event) => void submit(event)}>
      <div className="routine-form-head">
        <strong>{routine ? '编辑例程' : '新建例程'}</strong>
        <button type="button" className="tool-btn" onClick={onCancel}>
          关闭
        </button>
      </div>

      <label className="routine-field">
        <span className="routine-label">名称</span>
        <input
          className="real-input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="例如：每日代码检查"
          maxLength={200}
          autoFocus
        />
      </label>

      <label className="routine-field">
        <span className="routine-label">提示词</span>
        <AutoGrowTextarea
          className="real-input routine-prompt"
          maxHeight={320}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="每次运行要 Agent 做什么"
          maxLength={100000}
        />
      </label>

      <label className="routine-field">
        <span className="routine-label">Agent</span>
        <select
          className="real-input"
          value={agent}
          disabled={busy}
          onChange={(event) => {
            const picked = RoutineAgent.safeParse(event.target.value)
            if (picked.success) setAgent(picked.data)
          }}
        >
          {agentOptions.map((each) => (
            <option key={each} value={each}>
              {agentDescriptor(each).label}
            </option>
          ))}
          <option value="auto">自动（有可用额度的 Agent）</option>
        </select>
      </label>

      <div className="routine-field">
        <span className="routine-label">项目</span>
        {projectOptions.length ? (
          <div className="routine-projects" role="group" aria-label="例程运行的项目">
            {projectOptions.map((path) => (
              <button
                key={path}
                type="button"
                className="routine-project"
                aria-pressed={projectPaths.includes(path)}
                title={path}
                disabled={busy || (!projectPaths.includes(path) && projectPaths.length >= MAX_TASK_REPOS)}
                onClick={() => toggleProject(path)}
              >
                {basename(path)}
              </button>
            ))}
          </div>
        ) : (
          <span className="routine-note">还没有最近项目；可先在聊天里打开项目，再回来选择。</span>
        )}
      </div>

      <div className="routine-field">
        <span className="routine-label">时间</span>
        <div className="routine-kinds" role="group" aria-label="触发方式">
          {KIND_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className="routine-kind"
              aria-pressed={kind === option.value}
              disabled={busy}
              onClick={() => setKind(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="routine-when-row">
          {needsTime ? (
            <input
              type="time"
              className="real-input routine-time"
              aria-label="运行时间"
              value={time}
              disabled={busy}
              onChange={(event) => setTime(event.target.value)}
            />
          ) : null}
          {kind === 'weekly' ? (
            <div className="routine-days" role="group" aria-label="星期">
              {WEEK.map((day) => (
                <button
                  key={day}
                  type="button"
                  className="routine-day"
                  role="checkbox"
                  aria-checked={days.includes(day)}
                  disabled={busy}
                  onClick={() => toggleDay(day)}
                >
                  {WEEKDAY_LABELS[day] ?? ''}
                </button>
              ))}
            </div>
          ) : null}
          {kind === 'hourly' ? (
            <label className="routine-every">
              每
              <select
                className="real-input"
                value={every}
                disabled={busy}
                onChange={(event) => setEvery(Number(event.target.value))}
              >
                {HOURLY_EVERY.map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </select>
              小时
            </label>
          ) : null}
          {kind !== 'manual' ? (
            <label className="routine-switch">
              <input
                type="checkbox"
                checked={enabled}
                disabled={busy}
                onChange={(event) => setEnabled(event.currentTarget.checked)}
              />
              自动运行
            </label>
          ) : null}
        </div>
        <span className="routine-note">
          {kind === 'manual'
            ? '只在你点击「立即运行」时执行。'
            : next === null
              ? '这个计划没有可执行的时间。'
              : `下次 ${formatDateTime(next)}（本机时间）`}
        </span>
      </div>

      <p className="routine-note">
        运行时由 core 新建会话并发送上面的提示词；不受本面板关闭或当前聊天影响。自动运行按 core 的无人值守设置执行。
      </p>

      {error ? (
        <p className="routine-form-error" role="alert">
          {error}
        </p>
      ) : null}

      <footer className="routine-form-foot">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button type="submit" className="btn primary" disabled={!canSave}>
          {busy ? '保存中…' : routine ? '保存' : '创建'}
        </button>
      </footer>
    </form>
  )
}

// 例程面板：列出 core 里显式创建的例程，可改名称、提示词、触发方式，并启停、立即运行或删除。
// 不做自动合并、自动修复等无人值守策略；这些仍由 core 的调度与权限设置决定。
export function RoutinesPanel({ rpc, onClose }: { rpc: RpcConnection; onClose: () => void }) {
  const recentProjects = useCore((state) => state.recentProjects)
  const [routines, setRoutines] = useState<Routine[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ routine: Routine | null } | null>(null)

  useEffect(() => {
    let disposed = false
    setLoading(true)
    void rpc
      .call('routines.list', {})
      .then((list) => {
        if (disposed) return
        setRoutines(list)
        setError(null)
      })
      .catch((reason: unknown) => {
        if (!disposed) setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed) setLoading(false)
      })
    // 面板打开期间跟随 core 推送；运行状态和未读数会一起刷新。
    const off = rpc.on('routines.changed', ({ routines: next }) => {
      if (disposed) return
      setRoutines(next)
      setLoading(false)
    })
    return () => {
      disposed = true
      off()
    }
  }, [rpc])

  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(null), 4000)
    return () => clearTimeout(timer)
  }, [status])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Escape 先退出编辑，再关闭面板，避免误关一整页内容。
      if (editing) setEditing(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing, onClose])

  const toggle = async (routine: Routine, enabled: boolean) => {
    setBusyId(routine.id)
    setError(null)
    setStatus(null)
    try {
      const updated = await rpc.call('routines.update', { id: routine.id, enabled })
      setRoutines((current) => current.map((each) => (each.id === updated.id ? updated : each)))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusyId(null)
    }
  }

  const runNow = async (routine: Routine) => {
    setBusyId(routine.id)
    setError(null)
    setStatus(null)
    try {
      await rpc.call('routines.runNow', { id: routine.id })
      setStatus(`已开始运行「${routine.title}」`)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusyId(null)
    }
  }

  const remove = async (routine: Routine) => {
    setBusyId(routine.id)
    setError(null)
    setStatus(null)
    try {
      await rpc.call('routines.delete', { id: routine.id })
      setRoutines((current) => current.filter((each) => each.id !== routine.id))
      setConfirming(null)
      if (editing?.routine?.id === routine.id) setEditing(null)
      setStatus(`已删除例程「${routine.title}」`)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div
      className="routines-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="routines-card" role="dialog" aria-modal="true" aria-labelledby="routines-heading">
        <header className="routines-head">
          <div className="routines-head-copy">
            <strong id="routines-heading">例程</strong>
            <span>按计划自动开启新会话并执行提示词</span>
          </div>
          <div className="routines-head-actions">
            <button type="button" className="btn small" onClick={() => setEditing({ routine: null })}>
              <Icon name="plus" size={12} />
              新建例程
            </button>
            <button type="button" className="icon-btn" title="关闭" aria-label="关闭例程面板" onClick={onClose}>
              ×
            </button>
          </div>
        </header>

        <div className={`routines-body${editing ? ' has-editor' : ''}`}>
          <div className="routines-list-pane">
            {status ? (
              <p className="routines-status" role="status">
                {status}
              </p>
            ) : null}
            {error ? (
              <p className="routines-notice" role="alert">
                {error}
              </p>
            ) : null}
            {loading ? (
              <p className="routines-empty">正在读取例程…</p>
            ) : routines.length === 0 && !error && !editing ? (
              <div className="routines-empty">
                <span>还没有例程。新建一个，让 Agent 按计划在项目里执行同一段提示词。</span>
                <button type="button" className="btn primary small" onClick={() => setEditing({ routine: null })}>
                  新建例程
                </button>
              </div>
            ) : (
              <ul className="routine-list">
                {routines.map((routine) => {
                  const last = lastRunText(routine.lastRun)
                  const manual = routine.schedule.kind === 'manual'
                  const preview = (routine.target.text.split('\n')[0] ?? '').slice(0, 120)
                  return (
                    <li
                      key={routine.id}
                      className="routine-list-row"
                      data-paused={(!manual && !routine.enabled) || undefined}
                    >
                      <div className="routine-list-main">
                        <div className="routine-list-title-line">
                          <button
                            type="button"
                            className="routine-list-title"
                            title={`编辑 ${routine.title}`}
                            onClick={() => setEditing({ routine })}
                          >
                            {routine.title}
                          </button>
                          <span className={`routine-badge${manual ? '' : routine.enabled ? ' on' : ' off'}`}>
                            {manual ? '手动' : routine.enabled ? '已启用' : '已暂停'}
                          </span>
                          {routine.unread > 0 ? (
                            <span className="routine-unread" title={`${routine.unread} 条未读运行`}>
                              {routine.unread}
                            </span>
                          ) : null}
                        </div>
                        <div className="routine-list-meta">
                          <span>{scheduleText(routine.schedule)}</span>
                          <span className="routine-meta-sep">·</span>
                          <span>{agentLabel(routine.target.agent)}</span>
                          {routine.target.projectPaths.length ? (
                            <>
                              <span className="routine-meta-sep">·</span>
                              <span className="routine-mono" title={routine.target.projectPaths.join('\n')}>
                                {routine.target.projectPaths.map(basename).join('、')}
                              </span>
                            </>
                          ) : null}
                        </div>
                        <div className="routine-list-sub">
                          <span>{nextRunText(routine)}</span>
                          {last ? (
                            <>
                              <span className="routine-meta-sep">·</span>
                              <span>{last}</span>
                            </>
                          ) : null}
                        </div>
                        {preview ? (
                          <span className="routine-preview" title={preview}>
                            {preview}
                          </span>
                        ) : null}
                      </div>

                      <div className="routine-list-actions">
                        {manual ? null : (
                          <label className="routine-switch" title="自动按计划运行">
                            <input
                              type="checkbox"
                              checked={routine.enabled}
                              disabled={busyId !== null}
                              onChange={(event) => void toggle(routine, event.currentTarget.checked)}
                            />
                            自动
                          </label>
                        )}
                        <button
                          type="button"
                          className="tool-btn"
                          title="立即运行"
                          aria-label={`立即运行 ${routine.title}`}
                          disabled={busyId !== null}
                          onClick={() => void runNow(routine)}
                        >
                          <Icon name="play" size={12} />
                        </button>
                        <button
                          type="button"
                          className="tool-btn"
                          title="编辑"
                          aria-label={`编辑 ${routine.title}`}
                          disabled={busyId !== null}
                          onClick={() => setEditing({ routine })}
                        >
                          <Icon name="pencil" size={12} />
                        </button>
                        {confirming === routine.id ? (
                          <>
                            <button
                              type="button"
                              className="tool-btn routine-danger"
                              disabled={busyId !== null}
                              onClick={() => void remove(routine)}
                            >
                              确认删除
                            </button>
                            <button type="button" className="tool-btn" onClick={() => setConfirming(null)}>
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="tool-btn routine-danger"
                            disabled={busyId !== null}
                            onClick={() => setConfirming(routine.id)}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {editing ? (
            <div className="routine-editor-pane">
              <RoutineEditor
                key={editing.routine?.id ?? 'new'}
                routine={editing.routine}
                recentProjects={recentProjects}
                rpc={rpc}
                onCancel={() => setEditing(null)}
                onSaved={(saved) => {
                  setRoutines((current) => {
                    const exists = current.some((each) => each.id === saved.id)
                    return exists ? current.map((each) => (each.id === saved.id ? saved : each)) : [...current, saved]
                  })
                  setEditing(null)
                  setStatus(editing.routine ? `已保存例程「${saved.title}」` : `已创建例程「${saved.title}」`)
                }}
              />
            </div>
          ) : null}
        </div>
      </section>
    </div>
  )
}
