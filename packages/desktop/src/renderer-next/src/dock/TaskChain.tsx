import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ChangedFile,
  ManagedWorktree,
  PullRequestCheck,
  PullRequestLink,
  RepoChanges,
  RpcConnection,
  Task,
  TaskCheck
} from '@antumi/protocol'
import './task-chain.css'

const taskStatusLabel: Record<Task['status'], string> = {
  pending: '待开始',
  running: '进行中',
  review: '待验收',
  done: '已完成',
  abandoned: '已放弃'
}

const taskStatusTone: Record<Task['status'], string> = {
  pending: '',
  running: 'run',
  review: 'warn',
  done: 'ok',
  abandoned: 'bad'
}

const checkLabel: Record<TaskCheck['status'], string> = {
  passed: '通过',
  failed: '失败',
  stopped: '已停止',
  stale: '已过期'
}

const checkTone: Record<TaskCheck['status'], string> = {
  passed: 'ok',
  failed: 'bad',
  stopped: 'warn',
  stale: 'warn'
}

const pullRequestStateLabel: Record<'open' | 'merged' | 'closed', string> = {
  open: '开放',
  merged: '已合并',
  closed: '已关闭'
}

// PR 检查状态沿用现有状态色点；跳过和中性不额外强调。
const pullRequestCheckTone: Record<PullRequestCheck['state'], string> = {
  queued: 'warn',
  running: 'warn',
  success: 'ok',
  failure: 'bad',
  skipped: '',
  neutral: ''
}

const changeLabel: Record<ChangedFile['kind'], string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
  untracked: '未跟踪'
}

type TaskChainProps = {
  rpc: RpcConnection
  taskId: string
  // 点击改动文件时复用交付页现有的 diff 打开行为。
  onOpenFile: (project: string, file: string) => void
  // 点击 PR 时复用拉取请求面板的浏览器打开行为。
  onOpenPr: (url: string) => void
}

// 任务 → 依赖 → 工作树 → PR → 检查的交付链。只读 RPC：能否开始、能否验收等规则留在 core，
// 这里只把 core 给出的状态如实串起来，便于在交付页一眼看清整条链路。
export function TaskChain({ rpc, taskId, onOpenFile, onOpenPr }: TaskChainProps) {
  const [task, setTask] = useState<Task | null>(null)
  const [allTasks, setAllTasks] = useState<Task[]>([])
  const [checks, setChecks] = useState<TaskCheck[]>([])
  const [worktrees, setWorktrees] = useState<ManagedWorktree[]>([])
  const [pullRequests, setPullRequests] = useState<PullRequestLink[]>([])
  const [changes, setChanges] = useState<RepoChanges[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // 只采纳最后一次读取的结果，避免刷新和首次加载交错时旧数据覆盖新数据。
  const requestId = useRef(0)
  const pullRequestsSupported = rpc.features.includes('pull-requests')
  const worktreesSupported = rpc.features.includes('worktrees')

  const load = useCallback(async () => {
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const [nextTask, nextTaskList, nextChecks, nextWorktrees, nextPullRequests, nextChanges] = await Promise.all([
        rpc.call('tasks.get', { id: taskId }),
        rpc.call('tasks.list', {}).catch(() => []),
        rpc.call('tasks.checks', { id: taskId }).catch(() => []),
        worktreesSupported ? rpc.call('worktrees.list', {}).catch(() => []) : Promise.resolve([]),
        // 旧核心没有 PR 接口时直接跳过，避免每次刷新都产生一条注定失败的请求。
        pullRequestsSupported ? rpc.call('pullRequests.list', { taskId }).catch(() => []) : Promise.resolve([]),
        rpc.call('tasks.changes', { id: taskId }).catch(() => [])
      ])
      if (id !== requestId.current) return
      setTask(nextTask)
      setAllTasks(nextTaskList)
      setChecks(nextChecks)
      setWorktrees(nextWorktrees)
      setPullRequests(nextPullRequests)
      setChanges(nextChanges)
    } catch (reason) {
      if (id !== requestId.current) return
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [rpc, taskId, pullRequestsSupported, worktreesSupported])

  useEffect(() => {
    void load()
  }, [load])

  if (!task) {
    return (
      <div className="panel" data-active="true">
        <div className="section-label">
          任务链
          <button type="button" className="btn small ghost task-chain-right" disabled={loading} onClick={() => void load()}>
            刷新
          </button>
        </div>
        <div className="note dock-empty">
          {loading ? '正在读取任务链…' : error ? `读取任务失败：${error}` : '没有找到这个任务。'}
        </div>
      </div>
    )
  }

  const dependencyRows = task.dependsOn.map((dependencyId) => ({
    id: dependencyId,
    task: allTasks.find((each) => each.id === dependencyId) ?? null
  }))
  const finishedDependencies = dependencyRows.filter((row) => row.task?.status === 'done').length
  const waitingDependencies = dependencyRows.length - finishedDependencies
  const taskWorktrees = worktrees.filter((worktree) => worktree.taskId === taskId)
  const changedFiles = changes.flatMap((folder) =>
    folder.files.map((file) => ({ ...file, project: folder.path }))
  )
  const latestCheck = checks[0]

  return (
    <div className="panel task-chain" data-active="true">
      <div className="section-label">
        任务链
        <span className="task-chain-right">
          <button type="button" className="btn small ghost" disabled={loading} onClick={() => void load()}>
            {loading ? '读取中…' : '刷新'}
          </button>
        </span>
      </div>

      <div className="task-chain-summary">
        <span className={`state-dot ${taskStatusTone[task.status]}`} aria-hidden="true" />
        <strong className="task-chain-title" title={task.title}>{task.title}</strong>
        <span className="task-chain-row-meta">{taskStatusLabel[task.status]}</span>
      </div>
      {error ? <div className="note real-error">读取任务链失败：{error}</div> : null}

      <section className="task-chain-node" aria-label="依赖">
        <div className="task-chain-node-head">
          <span className="task-chain-step">依赖</span>
          <strong>{dependencyRows.length ? `${finishedDependencies}/${dependencyRows.length} 完成` : '无依赖'}</strong>
          {waitingDependencies ? (
            <span className="status warn task-chain-right">{waitingDependencies} 个等待</span>
          ) : dependencyRows.length ? (
            <span className="status ok task-chain-right">全部完成</span>
          ) : null}
        </div>
        {dependencyRows.length ? (
          <div className="task-chain-list">
            {dependencyRows.map((row) => (
              <div className="task-chain-row" key={row.id}>
                <span
                  className={`state-dot ${row.task ? taskStatusTone[row.task.status] : 'bad'}`}
                  aria-hidden="true"
                />
                <span className="task-chain-row-title" title={row.task?.title}>
                  {row.task?.title ?? `任务 ${row.id.slice(0, 8)}`}
                </span>
                <span className="task-chain-row-meta task-chain-right">
                  {row.task ? taskStatusLabel[row.task.status] : '依赖已不存在'}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="note dock-empty">没有依赖，可以独立开始。</div>
        )}
      </section>

      <section className="task-chain-node" aria-label="工作树">
        <div className="task-chain-node-head">
          <span className="task-chain-step">工作树</span>
          <strong>{taskWorktrees.length ? `${taskWorktrees.length} 个` : '未创建'}</strong>
        </div>
        {!worktreesSupported ? (
          <div className="note dock-empty">这个核心版本不支持工作树。</div>
        ) : taskWorktrees.length ? (
          <div className="task-chain-list">
            {taskWorktrees.map((worktree) => (
              <div className="task-chain-worktree" key={worktree.path}>
                <div className="task-chain-row">
                  <span className="task-chain-row-title mono">
                    {worktree.branch ?? worktree.path.split(/[\\/]/).filter(Boolean).at(-1) ?? worktree.path}
                  </span>
                  <span className={`status task-chain-right ${worktree.inUse ? 'warn' : 'neutral'}`}>
                    {worktree.inUse ? '占用中' : '空闲'}
                  </span>
                </div>
                <div className="task-chain-path mono" title={worktree.path}>{worktree.path}</div>
                <div className="task-chain-row-meta">
                  {worktree.changes === null ? '改动未知' : `${worktree.changes} 个改动`}
                  {worktree.planning ? ' · 规划' : ''}
                  {worktree.pullRequest ? ` · PR #${worktree.pullRequest.number}` : ''}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="note dock-empty">任务还没有工作树。</div>
        )}
        {changedFiles.length ? (
          <div className="task-chain-files">
            {changedFiles.slice(0, 8).map((file) => (
              <button
                key={`${file.project}:${file.path}`}
                type="button"
                className="task-chain-file"
                title={`打开 ${file.path} 的 diff`}
                onClick={() => onOpenFile(file.project, file.path)}
              >
                <span className="mono task-chain-file-path">{file.path}</span>
                <span className="task-chain-row-meta">
                  {changeLabel[file.kind]}
                  {file.additions !== null ? ` +${file.additions}` : ''}
                  {file.deletions !== null ? ` −${file.deletions}` : ''}
                </span>
              </button>
            ))}
            {changedFiles.length > 8 ? (
              <div className="note">还有 {changedFiles.length - 8} 个改动文件，可在「文件」页查看。</div>
            ) : null}
          </div>
        ) : (
          <div className="note">还没有改动文件。</div>
        )}
      </section>

      <section className="task-chain-node" aria-label="拉取请求">
        <div className="task-chain-node-head">
          <span className="task-chain-step">PR</span>
          <strong>{pullRequests.length ? `${pullRequests.length} 个` : '未关联'}</strong>
        </div>
        {!pullRequestsSupported ? (
          <div className="note dock-empty">这个核心版本不支持 PR。</div>
        ) : pullRequests.length ? (
          <div className="task-chain-list">
            {pullRequests.map((link) => {
              const prChecks = link.status?.checks ?? []
              const passedChecks = prChecks.filter((check) => check.state === 'success').length
              const failedChecks = prChecks.filter((check) => check.state === 'failure').length
              const state = link.status?.state ?? null
              return (
                <div className="task-chain-pr" key={`${link.repoPath}:${link.number}`}>
                  <div className="task-chain-row">
                    <span className={`status ${state === 'merged' ? 'ok' : state === 'closed' ? 'neutral' : state === 'open' ? 'warn' : 'neutral'}`}>
                      {state ? pullRequestStateLabel[state] : '未知'}
                    </span>
                    <strong className="task-chain-row-title" title={link.status?.title ?? link.headBranch}>
                      #{link.number} {link.status?.title ?? link.headBranch}
                    </strong>
                    <button type="button" className="btn small ghost task-chain-right" onClick={() => onOpenPr(link.url)}>
                      打开
                    </button>
                  </div>
                  <div className="task-chain-row-meta mono">{link.headBranch} → {link.base}</div>
                  <div className="task-chain-row-meta">
                    {prChecks.length
                      ? `${passedChecks} 项检查通过 · ${failedChecks} 项失败`
                      : link.status
                        ? '主机还没有检查结果'
                        : '主机还没有返回状态'}
                    {link.problem ? ` · ${link.problem.message}` : ''}
                  </div>
                  {prChecks.length ? (
                    <div className="task-chain-checks">
                      {prChecks.slice(0, 8).map((check) => (
                        <span
                          key={check.id}
                          className={`task-chain-check ${pullRequestCheckTone[check.state]}`}
                          title={check.name}
                        >
                          <span className="state-dot" aria-hidden="true" />
                          {check.name}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="note dock-empty">这个任务还没有关联 PR。</div>
        )}
      </section>

      <section className="task-chain-node" aria-label="检查">
        <div className="task-chain-node-head">
          <span className="task-chain-step">检查</span>
          <strong>{checks.length ? `${checks.length} 次` : '未运行'}</strong>
          {latestCheck ? (
            <span className={`status task-chain-right ${checkTone[latestCheck.status]}`}>
              {checkLabel[latestCheck.status]}
            </span>
          ) : null}
        </div>
        {latestCheck ? (
          <div className="task-chain-check-detail">
            <div className="task-chain-row">
              <code className="task-chain-code">{latestCheck.command}</code>
              <span className="task-chain-row-meta task-chain-right">
                {latestCheck.exitCode === null ? '无退出码' : `exit ${latestCheck.exitCode}`}
              </span>
            </div>
            <div className="task-chain-row">
              <span className="task-chain-row-meta">HEAD</span>
              <code className="task-chain-code" title={latestCheck.head ?? undefined}>
                {latestCheck.head ?? '未记录'}
              </code>
            </div>
            <div className="task-chain-row">
              <span className="task-chain-row-meta">Diff</span>
              <code className="task-chain-code" title={latestCheck.diffHash ?? undefined}>
                {latestCheck.diffHash ?? '未记录'}
              </code>
            </div>
            {latestCheck.status === 'stale' ? (
              <div className="note">工作区在检查后发生了变化，这条结果已过期。</div>
            ) : null}
          </div>
        ) : (
          <div className="note dock-empty">{loading ? '正在读取检查…' : '还没有检查结果。'}</div>
        )}
      </section>
    </div>
  )
}
