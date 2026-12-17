import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_WORKTREE_CLEAN_DAYS,
  WORKTREE_CLEAN_DAYS,
  type ChatSettings,
  type ManagedWorktree
} from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from '../app/store'
import { confirmAction } from '../ui/confirm'
import { focusTerminal, keepTerminal } from './terminal-focus'
import { openWithAppsOf, worktreeConversationId } from './worktree-actions'
import { cleanOneByOne, cleanedCount, type CleanProgress } from './worktree-cleaning'
import {
  blockerText,
  cleanPlan,
  formatBytes,
  groupWorktrees,
  rowState,
  timeAgo,
  WORKTREE_GROUP_LABEL,
  worktreeRows,
  worktreeSummary,
  type WorktreeRow
} from './worktree-groups'
import './worktrees.css'

const TASK_STATUS_LABEL: Record<string, string> = {
  pending: '待开始',
  running: '进行中',
  review: '待验收',
  done: '已完成',
  abandoned: '已放弃'
}

// Where a row stands in a clean under way: queued, going now, or gone.
type RowCleaning = 'waiting' | 'current' | 'removed'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function failureText(reason: string): string {
  return blockerText(reason) ?? reason
}

function cleaningOf(progress: CleanProgress | null, path: string): RowCleaning | undefined {
  if (!progress) return undefined
  if (progress.removed.has(path)) return 'removed'
  if (progress.current === path) return 'current'
  // A failed row is shown by its failure, not by its progress.
  return progress.failed.has(path) ? undefined : 'waiting'
}

function rowTitle(row: WorktreeRow): string {
  if (row.task) return row.task.title
  if (row.conversation?.title) return row.conversation.title
  if (row.worktree.agentCall) return '子 Agent 工作树'
  if (row.worktree.planning) return '规划检出'
  return '任务或会话已删除'
}

function rowMeta(row: WorktreeRow, now: number): string {
  const { worktree } = row
  const parts = [
    row.task ? TASK_STATUS_LABEL[row.task.status] : null,
    worktree.agentCall ? (worktree.agentCall.open ? '子 Agent 使用中' : '子 Agent 已结束') : null,
    !worktree.agentCall && worktree.conversationArchived ? '会话已归档' : null,
    worktree.planning ? '规划检出' : null,
    `最近活动 ${timeAgo(worktree.touchedAt, now)}`
  ]
  return parts.filter(Boolean).join(' · ')
}

function RowStatus({ row, cleaning, failure }: { row: WorktreeRow; cleaning?: RowCleaning; failure?: string }) {
  if (cleaning === 'current') return <span className="wt-state tone-run">正在清理…</span>
  if (cleaning === 'removed') return <span className="wt-state tone-ok">已清理</span>
  if (failure) {
    const text = `未清理：${failureText(failure)}`
    return (
      <span className="wt-state tone-bad" title={text}>
        {text}
      </span>
    )
  }
  const state = rowState(row)
  return (
    <span className={`wt-state tone-${state.tone}`} title={state.text}>
      {state.text}
    </span>
  )
}

function WorktreeRowView({
  row,
  now,
  checked,
  busy,
  cleaning,
  failure,
  reveal,
  apps,
  onOpen,
  onTerminal,
  onCopyPath,
  onOpenWith,
  onToggle,
  onClean
}: {
  row: WorktreeRow
  now: number
  checked: boolean
  busy: boolean
  cleaning?: RowCleaning
  failure?: string
  reveal: ((path: string) => void) | null
  apps: readonly { id: string; name: string }[]
  onOpen: () => void
  onTerminal: () => void
  onCopyPath: () => void
  onOpenWith: (app: string) => void
  onToggle: () => void
  onClean: () => void
}) {
  const title = rowTitle(row)
  const state = rowState(row)
  const canOpen = Boolean(
    row.conversation ||
    row.task ||
    row.worktree.conversationId ||
    row.worktree.agentCall
  )
  return (
    <li className={`wt-row${cleaning === 'removed' ? ' is-removed' : ''}`}>
      <span className="wt-check">
        {row.lossless ? (
          <input
            type="checkbox"
            checked={checked}
            disabled={busy}
            onChange={onToggle}
            aria-label={`清理 ${title}`}
          />
        ) : (
          <span className="wt-blocked-mark" title={state.text} aria-label={state.text}>
            —
          </span>
        )}
      </span>
      <span className="wt-main">
        <span className="wt-title" title={title}>
          {title}
        </span>
        <span className="wt-meta">{rowMeta(row, now)}</span>
        <span className="wt-path mono" title={row.worktree.path}>
          {row.worktree.path}
        </span>
      </span>
      <span className="wt-side">
        <span className="wt-branch mono" title={row.worktree.path}>
          {row.worktree.branch ?? '无分支'}
        </span>
        <span className="wt-size">{row.worktree.size === null ? '统计中…' : formatBytes(row.worktree.size)}</span>
        <RowStatus row={row} {...(cleaning ? { cleaning } : {})} {...(failure ? { failure } : {})} />
        <span className="wt-actions">
          <span className={`chip ${row.lossless ? 'ok' : 'state-wait'}`}>{row.lossless ? '可无损删除' : '需处理'}</span>
          <button
            type="button"
            className="btn small ghost"
            disabled={busy || !canOpen}
            onClick={onOpen}
            title={canOpen ? '打开任务或会话' : '这个工作树还没有可打开的会话'}
          >
            打开
          </button>
          <button type="button" className="btn small ghost" disabled={busy} onClick={onTerminal} title="在这个工作树里打开终端">
            终端
          </button>
          <button type="button" className="btn small ghost" disabled={busy} onClick={onCopyPath} title="复制工作树路径">
            路径
          </button>
          {apps.length ? (
            <select
              className="wt-app-select"
              value=""
              disabled={busy}
              aria-label="用应用打开工作树"
              title="用已安装的编辑器或应用打开"
              onChange={(event) => {
                const app = event.target.value
                event.target.value = ''
                if (app) onOpenWith(app)
              }}
            >
              <option value="">打开方式…</option>
              {apps.map((app) => (
                <option key={app.id} value={app.id}>
                  {app.name}
                </option>
              ))}
            </select>
          ) : null}
          {reveal ? (
            <button
              type="button"
              className="btn small ghost"
              disabled={busy}
              onClick={() => reveal(row.worktree.path)}
              title="在文件管理器中显示"
            >
              显示
            </button>
          ) : null}
          <button
            type="button"
            className="btn small ghost"
            disabled={busy || !row.lossless || cleaning === 'removed'}
            title={row.lossless ? '只删除工作树目录，分支保留' : state.text}
            onClick={onClean}
          >
            {cleaning === 'current' ? '清理中…' : cleaning === 'removed' ? '已清理' : '清理'}
          </button>
        </span>
      </span>
    </li>
  )
}

// Worktrees Antumi laid out for tasks, conversations, delegations and planning. The panel groups
// them by what can be done, pre-selects only what loses nothing, and sends removals one at a time
// so every row can report its own outcome. Core re-checks each worktree as it stands; a branch is
// never deleted, and a worktree holding changes, a lock or a commit no ref holds is refused.
export function WorktreesPanel() {
  const rpc = useCore((state) => state.rpc)
  const tasks = useCore((state) => state.tasks)
  const conversations = useCore((state) => state.conversations)
  const notify = useShell((state) => state.notify)
  const supported = Boolean(rpc?.features.includes('worktrees'))
  const revealFile = window.antumi?.revealFile
  const [apps, setApps] = useState<{ id: string; name: string }[]>([])

  const [worktrees, setWorktrees] = useState<ManagedWorktree[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [unpicked, setUnpicked] = useState<ReadonlySet<string>>(new Set())
  const [progress, setProgress] = useState<CleanProgress | null>(null)
  const [frozenRows, setFrozenRows] = useState<readonly WorktreeRow[] | null>(null)
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map())
  const [freed, setFreed] = useState<number | null>(null)
  const [showActive, setShowActive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [settings, setSettings] = useState<ChatSettings | null>(null)
  const [settingsKnown, setSettingsKnown] = useState(false)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [rootBusy, setRootBusy] = useState(false)
  const [rootError, setRootError] = useState<string | null>(null)
  const cleaning = useRef(false)
  const seenTasks = useRef(tasks)

  const load = useCallback(async () => {
    if (!rpc) return
    if (!supported) {
      setWorktrees([])
      return
    }
    setLoading(true)
    try {
      setWorktrees(await rpc.call('worktrees.list', {}))
      setProblem(null)
    } catch (error) {
      setProblem(messageOf(error))
    } finally {
      setLoading(false)
    }
  }, [rpc, supported])

  useEffect(() => {
    if (!rpc) return
    void load()
    // Sizes arrive after the list, and a clean or a core sweep changes it too.
    const off = rpc.on('worktrees.changed', () => {
      if (!cleaning.current) void load()
    })
    const onFocus = () => {
      if (!cleaning.current) void load()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      off()
      window.removeEventListener('focus', onFocus)
    }
  }, [rpc, load])

  // A task moving to done or being deleted changes what can be cleaned. The first run is the same
  // list load the effect above starts.
  useEffect(() => {
    if (seenTasks.current === tasks) return
    seenTasks.current = tasks
    if (!rpc) return
    const timer = window.setTimeout(() => {
      if (!cleaning.current) void load()
    }, 400)
    return () => window.clearTimeout(timer)
  }, [rpc, tasks, load])

  useEffect(() => {
    if (!rpc) return
    let live = true
    void rpc.call('system.chatSettings', {}).then(
      (found) => {
        if (!live) return
        setSettings(found)
        setSettingsKnown(true)
      },
      () => {
        if (!live) return
        setSettings(null)
        setSettingsKnown(true)
        setSettingsError('无法读取设置')
      }
    )
    const off = rpc.on('system.chatSettingsChanged', ({ settings: next }) => {
      if (!live) return
      setSettings(next)
      setSettingsKnown(true)
    })
    return () => {
      live = false
      off()
    }
  }, [rpc])

  useEffect(() => {
    if (freed === null) return
    const timer = window.setTimeout(() => setFreed(null), 6_000)
    return () => window.clearTimeout(timer)
  }, [freed])

  const liveRows = useMemo(
    () => (worktrees ? worktreeRows(worktrees, tasks, conversations) : []),
    [worktrees, tasks, conversations]
  )
  const rows = frozenRows ?? liveRows
  const groups = useMemo(() => groupWorktrees(rows), [rows])
  const remaining = progress ? rows.filter((row) => !progress.removed.has(row.worktree.path)) : rows
  const summary = worktreeSummary(remaining)
  const selected = liveRows
    .filter((row) => row.lossless && !unpicked.has(row.worktree.path))
    .map((row) => row.worktree.path)
  const now = Date.now()

  const toggle = (path: string) =>
    setUnpicked((current) => {
      const next = new Set(current)
      if (!next.delete(path)) next.add(path)
      return next
    })

  const runClean = async (wanted: readonly string[]) => {
    if (!rpc || busy || cleaning.current) return
    const plan = cleanPlan(liveRows, wanted)
    if (plan.allowed.length === 0) {
      if (plan.refused.length > 0) {
        setProblem(`所选工作树现在不能清理：${plan.refused.map((each) => failureText(each.reason)).join('、')}`)
      }
      return
    }
    const rowsByPath = new Map(liveRows.map((row) => [row.worktree.path, row]))
    const bytes = plan.allowed.reduce((sum, path) => sum + (rowsByPath.get(path)?.worktree.size ?? 0), 0)
    const subject = plan.allowed.length === 1 ? '这个工作树' : `${plan.allowed.length} 个工作树`
    cleaning.current = true
    setBusy(true)
    setProblem(null)
    try {
      const confirmed = await confirmAction({
        title: `清理${subject}？`,
        description: `只删除工作树目录，分支和提交保留${bytes > 0 ? `，预计释放 ${formatBytes(bytes)}` : ''}。有未提交改动、文件被锁定或提交只存在于此工作树时会拒绝，并说明原因。`,
        confirmLabel: '清理',
        danger: true
      })
      if (!confirmed) return
      // Hold the rows the clean started from so each one can fold away as it goes, even while the
      // list is read again without it.
      const startRows = liveRows
      const refused = new Map(plan.refused.map((each) => [each.path, each.reason]))
      setFrozenRows(startRows)
      setFailures(new Map())
      setFreed(null)
      setProgress({ total: plan.allowed.length, current: null, removed: new Set(), failed: new Map() })
      const done = await cleanOneByOne(
        plan.allowed,
        (path) => rpc.call('worktrees.clean', { paths: [path] }),
        setProgress
      )
      // What core confirmed gone stays gone even if reading the list again fails.
      setWorktrees((current) =>
        current ? current.filter((worktree) => !done.removed.has(worktree.path)) : current
      )
      await load()
      setFrozenRows(null)
      setProgress(null)
      setFailures(new Map([...refused, ...done.failed]))
      const freedBytes = startRows.reduce(
        (sum, row) => sum + (done.removed.has(row.worktree.path) ? row.worktree.size ?? 0 : 0),
        0
      )
      if (freedBytes > 0) setFreed(freedBytes)
    } catch (error) {
      setProblem(messageOf(error))
    } finally {
      cleaning.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    const loadApps = window.antumi?.openWithApps
    if (!loadApps) return
    let live = true
    void loadApps().then(
      (list) => {
        if (live) setApps(openWithAppsOf(list))
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [])

  const reveal = (path: string) => {
    if (!revealFile) return
    void revealFile([path]).then(
      (shown) => {
        if (shown === null) setProblem(`无法在文件管理器中显示：${path}`)
      },
      (error: unknown) => setProblem(messageOf(error))
    )
  }

  const openRow = async (row: WorktreeRow) => {
    const conversationId = worktreeConversationId(row)
    if (!conversationId) {
      if (row.task) {
        useShell.getState().setBoardOpen(true)
        return
      }
      notify('这个工作树还没有可打开的会话')
      return
    }
    useShell.getState().openChat(conversationId)
    try {
      await useCore.getState().select(conversationId)
    } catch (error) {
      notify(`无法打开会话：${messageOf(error)}`)
    }
  }

  const openTerminal = async (row: WorktreeRow) => {
    if (!rpc) return
    try {
      const opened = await rpc.call('terminals.open', { cwd: row.worktree.path })
      keepTerminal(opened.id)
      focusTerminal(opened.id)
      useShell.getState().setDockTab('terminal')
    } catch (error) {
      notify(`无法打开终端：${messageOf(error)}`)
    }
  }

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path)
      notify('已复制工作树路径')
    } catch (error) {
      notify(`复制失败：${messageOf(error)}`)
    }
  }

  const openWithApp = async (path: string, app: string) => {
    const bridge = window.antumi?.openWith
    if (!bridge) return
    try {
      const result = await bridge(path, app)
      if (typeof result === 'string' && result) notify(result)
    } catch (error) {
      notify(`打开失败：${messageOf(error)}`)
    }
  }

  const updateAutoClean = async (days: number | null) => {
    if (!rpc || settingsBusy) return
    setSettingsBusy(true)
    setSettingsError(null)
    try {
      setSettings(await rpc.call('system.setChatSettings', { worktreeCleanDays: days }))
    } catch (error) {
      setSettingsError(messageOf(error))
    } finally {
      setSettingsBusy(false)
    }
  }

  const setWorktreeRoot = async (root: string | null) => {
    if (!rpc || rootBusy) return
    setRootBusy(true)
    setRootError(null)
    try {
      setSettings(await rpc.call('system.setChatSettings', { worktreeRoot: root }))
    } catch (error) {
      setRootError(messageOf(error))
    } finally {
      setRootBusy(false)
    }
  }

  const chooseWorktreeRoot = async () => {
    const pick = window.antumi?.pickFolder
    if (!pick) {
      notify('当前桌面端不支持选择文件夹')
      return
    }
    try {
      const picked = await pick(settings?.worktreeRoot ?? undefined, '选择工作树根目录')
      if (typeof picked === 'string' && picked) await setWorktreeRoot(picked)
    } catch (error) {
      setRootError(messageOf(error))
    }
  }

  const days = settings?.worktreeCleanDays

  return (
    <div className="panel worktrees-panel" data-active="true">
      <div className="section-label">
        工作树
        {worktrees !== null && rows.length > 0 ? (
          <span className="right">
            共 {summary.count} 个 · {formatBytes(summary.bytes)}
            {summary.counting ? ' · 统计中…' : ''} · {summary.lossless} 个可无损清理
          </span>
        ) : null}
      </div>

      {problem ? <div className="note real-error">{problem}</div> : null}

      {!rpc ? (
        <div className="note dock-empty">core 未连接，无法读取工作树。</div>
      ) : !supported ? (
        <div className="note dock-empty">当前 core 不支持工作树管理。</div>
      ) : worktrees === null ? (
        <div className="note dock-empty">{loading || !problem ? '正在读取工作树…' : '无法读取工作树。'}</div>
      ) : rows.length === 0 ? (
        <div className="note dock-empty">没有受管工作树。</div>
      ) : (
        <>
          <div className="wt-toolbar">
            <button
              type="button"
              className="btn primary small"
              disabled={busy || selected.length === 0}
              onClick={() => void runClean(selected)}
            >
              {progress ? `正在清理 ${cleanedCount(progress)}/${progress.total}` : `清理所选 ${selected.length}`}
            </button>
            <button
              type="button"
              className="btn small ghost"
              disabled={busy || liveRows.every((row) => !row.lossless)}
              onClick={() => setUnpicked(new Set<string>())}
            >
              全选可清理
            </button>
            <button type="button" className="btn small ghost right" disabled={busy || loading} onClick={() => void load()}>
              刷新
            </button>
          </div>
          {freed !== null ? (
            <div className="note wt-freed" role="status">
              已释放 {formatBytes(freed)}
            </div>
          ) : null}
          {failures.size > 0 && !progress ? (
            <div className="note wt-failed">上次有 {failures.size} 个工作树未清理，原因见各行。</div>
          ) : null}
          <div className="wt-groups">
            {groups.map((group) => {
              const collapsed = group.id === 'active' && !showActive
              const count = group.rows.filter((row) => !progress?.removed.has(row.worktree.path)).length
              const label = WORKTREE_GROUP_LABEL[group.id]
              return (
                <section className="wt-group" key={group.id} aria-label={label.title}>
                  <div className="wt-group-head">
                    <span className="wt-group-title">{label.title}</span>
                    <span className="wt-group-count">{count}</span>
                    <span className="wt-group-note">{label.note}</span>
                    {group.id === 'active' ? (
                      <button
                        type="button"
                        className="btn small ghost"
                        aria-expanded={!collapsed}
                        onClick={() => setShowActive(!showActive)}
                      >
                        {collapsed ? '展开' : '收起'}
                      </button>
                    ) : null}
                  </div>
                  {!collapsed ? (
                    <ul className="wt-list">
                      {group.rows.map((row) => {
                        const rowCleaning = cleaningOf(progress, row.worktree.path)
                        const failure = progress?.failed.get(row.worktree.path) ?? (progress ? undefined : failures.get(row.worktree.path))
                        return (
                          <WorktreeRowView
                            key={row.worktree.path}
                            row={row}
                            now={now}
                            checked={row.lossless && !unpicked.has(row.worktree.path)}
                            busy={busy}
                            {...(rowCleaning ? { cleaning: rowCleaning } : {})}
                            {...(failure ? { failure } : {})}
                            reveal={revealFile ? reveal : null}
                            apps={apps}
                            onOpen={() => void openRow(row)}
                            onTerminal={() => void openTerminal(row)}
                            onCopyPath={() => void copyPath(row.worktree.path)}
                            onOpenWith={(app) => void openWithApp(row.worktree.path, app)}
                            onToggle={() => toggle(row.worktree.path)}
                            onClean={() => void runClean([row.worktree.path])}
                          />
                        )
                      })}
                    </ul>
                  ) : null}
                </section>
              )
            })}
          </div>
          <p className="note">清理只删除工作树目录；分支和提交保留，core 会在删除前按当前状态再次拒绝有风险的项。</p>
        </>
      )}

      <details className="wt-auto">
        <summary>工作树位置</summary>
        <div className="wt-auto-body">
          {!rpc?.features.includes('worktree-root') ? (
            <p className="note">当前 core 不支持自定义工作树根目录。</p>
          ) : !settingsKnown ? (
            <p className="note">正在读取工作树位置…</p>
          ) : settings ? (
            <>
              <p className="wt-root-path" title={settings.worktreeRoot ?? ''}>
                新工作树放在：{settings.worktreeRoot ?? '项目旁的默认位置'}
              </p>
              <div className="wt-root-actions">
                <button
                  type="button"
                  className="btn small"
                  disabled={rootBusy || !window.antumi?.pickFolder}
                  onClick={() => void chooseWorktreeRoot()}
                >
                  {rootBusy ? '保存中…' : '选择文件夹'}
                </button>
                {settings.worktreeRoot ? (
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={rootBusy}
                    onClick={() => void setWorktreeRoot(null)}
                  >
                    恢复默认
                  </button>
                ) : null}
              </div>
              <p className="note">只影响之后创建的工作树；已有工作树不会被移动。</p>
              {rootError ? <p className="note real-error">{rootError}</p> : null}
            </>
          ) : (
            <p className="note">无法读取工作树位置。</p>
          )}
        </div>
      </details>

      <details className="wt-auto">
        <summary>自动清理</summary>
        <div className="wt-auto-body">
          {!rpc ? (
            <p className="note">core 未连接，无法读取自动清理设置。</p>
          ) : !supported ? (
            <p className="note">当前 core 不支持工作树管理，无法设置自动清理。</p>
          ) : !settingsKnown ? (
            <p className="note">正在读取自动清理设置…</p>
          ) : settings !== null && days !== undefined ? (
            <>
              <label className="wt-auto-toggle">
                <input
                  type="checkbox"
                  checked={days !== null}
                  disabled={settingsBusy}
                  onChange={() => void updateAutoClean(days === null ? DEFAULT_WORKTREE_CLEAN_DAYS : null)}
                />
                <span>闲置后自动清理</span>
              </label>
              <div className="wt-auto-age">
                <span>闲置超过</span>
                <select
                  aria-label="自动清理闲置天数"
                  value={days ?? DEFAULT_WORKTREE_CLEAN_DAYS}
                  disabled={days === null || settingsBusy}
                  onChange={(event) => void updateAutoClean(Number(event.target.value))}
                >
                  {WORKTREE_CLEAN_DAYS.map((each) => (
                    <option key={each} value={each}>
                      {each} 天
                    </option>
                  ))}
                </select>
                <span>后清理已归档会话和已删除任务、会话的工作树</span>
              </div>
              <p className="note">每小时检查一次；只清理没有未提交改动、锁或独占提交的工作树，分支和提交保留。</p>
            </>
          ) : (
            <p className="note wt-auto-unsupported">
              {settingsError
                ? `无法读取自动清理设置：${settingsError}`
                : '当前 core 不支持按闲置时间自动清理工作树；可以继续手动清理。'}
            </p>
          )}
          {settingsError && supported && settings !== null && days !== undefined ? (
            <p className="note real-error">{settingsError}</p>
          ) : null}
        </div>
      </details>
    </div>
  )
}
