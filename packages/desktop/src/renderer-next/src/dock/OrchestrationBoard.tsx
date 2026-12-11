import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  agentDescriptor,
  type AgentCall,
  type WorkflowRun,
  type WorkflowRunStatus,
  type WorkflowStage,
  type WorkflowStageStatus
} from '@antumi/protocol'
import { useCore } from '../core/core'
import { confirmAction } from '../ui/confirm'
import {
  buildCallTree,
  MAX_ORCHESTRATION_DEPTH,
  MAX_ORCHESTRATION_NODES,
  type CallTreeNode
} from './orchestration-tree'
import {
  workflowDependencyNames,
  workflowRunLive,
  workflowRunProgress,
  workflowStageAgent,
  workflowStageElapsed,
  workflowStageLayers,
  workflowStageModel,
  workflowStagePermission,
  workflowStageWorkspace
} from './workflow-board'
import './orchestration.css'

// 编排视图只读展示当前会话委派出去的 worker 树：父会话 → 子 Agent → 子 Agent 的下级 worker。
const STATE_LABEL: Record<AgentCall['state'], string> = {
  queued: '排队',
  starting: '启动中',
  running: '执行中',
  awaiting: '等待回答',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消'
}

const WAITING_LABEL: Record<string, string> = {
  parent: '等主 Agent 本轮结束',
  writer: '等同一目录的写入结束',
  capacity: '等空闲名额'
}

const RUN_STATUS_LABEL: Record<WorkflowRunStatus, string> = {
  running: '执行中',
  awaiting_approval: '等待审批',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

const STAGE_STATUS_LABEL: Record<WorkflowStageStatus, string> = {
  pending: '待执行',
  waiting_approval: '等待审批',
  running: '执行中',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消'
}

type WorkflowAction = 'approve' | 'reject' | 'retry' | 'cancel-stage' | 'cancel-run' | 'resume-run'

function stageTone(status: WorkflowStageStatus): 'run' | 'wait' | 'bad' | 'ok' {
  if (status === 'running') return 'run'
  if (status === 'waiting_approval') return 'wait'
  if (status === 'failed') return 'bad'
  return 'ok'
}

// shared：在调用方目录里工作；worktree：在独立 worktree 里工作。
const WORKSPACE_LABEL: Record<AgentCall['workspace'], string> = {
  shared: '共享目录',
  worktree: '独立 worktree'
}

// 这些状态仍会继续推进，耗时按当前时间实时计算。
const LIVE_STATES: ReadonlySet<AgentCall['state']> = new Set(['queued', 'starting', 'running', 'awaiting'])

function stateTone(state: AgentCall['state']): 'run' | 'wait' | 'bad' | 'ok' {
  if (state === 'running' || state === 'starting') return 'run'
  if (state === 'awaiting') return 'wait'
  if (state === 'failed') return 'bad'
  return 'ok'
}

// 把毫秒时长格式化成便于扫读的短文本；异常值直接显示占位符。
function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    const rest = seconds % 60
    return rest ? `${minutes}m ${rest}s` : `${minutes}m`
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

// 旧 core 可能没有 endedAt：仍在执行的调用按当前时间算，已结束的退回 updatedAt。
function callDuration(call: AgentCall, now: number): string {
  const live = call.endedAt === null && LIVE_STATES.has(call.state)
  const end = call.endedAt ?? (live ? now : call.updatedAt)
  return formatDuration(end - call.createdAt)
}

function worktreeLabel(worktree: NonNullable<AgentCall['worktree']>): string {
  if (worktree.removed) return 'worktree 已清理'
  // stage 为 setup 时 worktree 已建好、项目初始化还没跑完。
  return worktree.stage === 'setup' ? `${worktree.branch} · 准备中` : worktree.branch
}

function worktreeOutcome(worktree: NonNullable<AgentCall['worktree']>): string | null {
  const outcome = worktree.outcome
  if (!outcome) return null
  const parts: string[] = []
  if (outcome.commits !== null) parts.push(`${outcome.commits} 次提交`)
  if (outcome.changes !== null) parts.push(`${outcome.changes} 个文件改动`)
  return parts.length ? parts.join(' · ') : null
}

function flattenTree(nodes: readonly CallTreeNode[]): AgentCall[] {
  const calls: AgentCall[] = []
  for (const node of nodes) {
    calls.push(node.call, ...flattenTree(node.children))
  }
  return calls
}

function WorkerNode({ call, now }: { call: AgentCall; now: number }) {
  const [expanded, setExpanded] = useState(false)
  const live = call.endedAt === null && LIVE_STATES.has(call.state)
  const worktree = call.worktree
  const outcome = worktree ? worktreeOutcome(worktree) : null
  const scope = call.scope
  const waiting = call.waiting ? (WAITING_LABEL[call.waiting] ?? call.waiting) : null
  const toggle = () => setExpanded((value) => !value)

  return (
    <article
      className="orch-node"
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      aria-label={`${call.profile.name}，${STATE_LABEL[call.state]}，${expanded ? '收起结果' : '展开结果'}`}
      data-state={call.state}
      onClick={toggle}
      onKeyDown={(event) => {
        // 整个节点可点击展开；键盘等价于 Enter / 空格，避免只能靠鼠标。
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          toggle()
        }
      }}
    >
      <header className="orch-node-head">
        <span className={`state-dot ${stateTone(call.state)}`} aria-hidden="true" />
        <strong className="orch-node-name">{call.profile.name}</strong>
        <span className="orch-node-agent">{agentDescriptor(call.profile.agent).label}</span>
        <span className="orch-node-state">{STATE_LABEL[call.state]}</span>
      </header>
      <p className="orch-node-instruction" title={call.instruction}>
        {call.instruction}
      </p>
      <div className="orch-node-meta">
        <span className="orch-node-duration" title="从委派到结束的耗时">
          {callDuration(call, now)}
        </span>
        <span className="orch-node-tag">{WORKSPACE_LABEL[call.workspace]}</span>
        {worktree ? (
          <span className="orch-node-tag" title={worktree.dir}>
            {worktreeLabel(worktree)}
          </span>
        ) : null}
        {outcome ? <span className="orch-node-tag">{outcome}</span> : null}
        {scope ? (
          <span className="orch-node-tag" title={scope.join('\n')}>
            {scope.length} 个目录
          </span>
        ) : null}
        <span className="orch-node-expand">{expanded ? '收起结果' : '展开结果'}</span>
      </div>
      {waiting ? <div className="note">{waiting}</div> : null}
      {expanded ? (
        // 结果区域阻止冒泡：选中、复制结果文字时不应把节点收起。
        <div className="orch-node-detail" onClick={(event) => event.stopPropagation()}>
          {call.result ? <pre className="orch-node-result">{call.result}</pre> : null}
          {call.error ? <div className="note real-error">{call.error}</div> : null}
          {!call.result && !call.error ? (
            <div className="note">{live ? '还在执行，还没有结果。' : '没有返回结果。'}</div>
          ) : null}
          {worktree?.outcome?.error ? (
            <div className="note real-error">worktree 状态读取失败：{worktree.outcome.error}</div>
          ) : null}
          {scope ? (
            <div className="orch-node-scope">
              <span className="orch-node-scope-label">写入范围</span>
              <ul>
                {scope.map((dir, index) => (
                  <li key={dir + '-' + String(index)} title={dir}>
                    {dir}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

// 每个分支自己渲染下级 worker；缩进和连线由 .orch-children 的样式负责。
function CallBranch({ node, now }: { node: CallTreeNode; now: number }) {
  return (
    <div className="orch-branch">
      <WorkerNode call={node.call} now={now} />
      {node.children.length ? (
        <div className="orch-children">
          {node.children.map((child) => (
            <CallBranch key={child.call.id} node={child} now={now} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function WorkflowStageCard({
  run,
  stage,
  calls,
  now,
  busy,
  controls,
  onAction
}: {
  run: WorkflowRun
  stage: WorkflowStage
  calls: ReadonlyMap<string, AgentCall>
  now: number
  busy: string | null
  controls: boolean
  onAction: (action: WorkflowAction, run: WorkflowRun, stage?: WorkflowStage) => void
}) {
  const stageRun = run.stageRuns.find((each) => each.stageId === stage.id)
  if (!stageRun) return null
  const call = stageRun.callId ? calls.get(stageRun.callId) ?? null : null
  const elapsed = workflowStageElapsed(stageRun, call, now)
  const dependencies = workflowDependencyNames(run, stage.id)
  const callState = call ? STATE_LABEL[call.state] : null
  const waiting = call?.waiting ? (WAITING_LABEL[call.waiting] ?? call.waiting) : null
  // after 审批暂停时，用户可以不接受结果而重跑；before 审批只能先批准或拒绝。
  const retryable = controls && (
    stageRun.status === 'failed'
    || stageRun.status === 'cancelled'
    || (stageRun.status === 'waiting_approval' && stage.approval === 'after')
  )

  return (
    <article className="wf-stage" data-status={stageRun.status}>
      <header className="wf-stage-head">
        <span className={`state-dot ${stageTone(stageRun.status)}`} aria-hidden="true" />
        <strong className="wf-stage-name">{stage.name}</strong>
        <span className="wf-stage-mode">{stage.mode === 'parallel' ? '并行' : '顺序'}</span>
        {stageRun.attempt > 0 ? <span className="wf-stage-attempt">第 {stageRun.attempt + 1} 次</span> : null}
        <span className="wf-stage-status">{STAGE_STATUS_LABEL[stageRun.status]}</span>
      </header>

      <div className="wf-stage-meta">
        <span>{workflowStageAgent(stage, call)}</span>
        <span>{workflowStageModel(stage, call)}</span>
        <span>{workflowStagePermission(stage, call)}</span>
        <span>{workflowStageWorkspace(stage, call)}</span>
        <span className="wf-stage-elapsed" title="从阶段开始到当前/结束的耗时">{elapsed}</span>
        {callState && callState !== STAGE_STATUS_LABEL[stageRun.status] ? (
          <span className="wf-stage-call-state">委派：{callState}</span>
        ) : null}
      </div>

      <div className="wf-stage-deps">
        {dependencies.length === 0
          ? '起始阶段'
          : <>等待 {dependencies.map((name, index) => <span key={`${name}-${index}`} className="wf-dep-chip">{name}</span>)}</>}
      </div>

      {waiting ? <div className="note">{waiting}</div> : null}
      {stageRun.result ? (
        <details className="wf-stage-result">
          <summary>查看阶段结果</summary>
          <pre>{stageRun.result}</pre>
        </details>
      ) : null}
      {stageRun.error ? <div className="note real-error">{stageRun.error}</div> : null}

      <footer className="wf-stage-actions">
        {stageRun.status === 'waiting_approval' ? (
          <>
            <span className="wf-gate-label">{stage.approval === 'after' ? '完成审批' : '启动审批'}</span>
            <button type="button" className="btn small primary" disabled={busy !== null} onClick={() => onAction('approve', run, stage)}>
              批准
            </button>
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => onAction('reject', run, stage)}>
              拒绝
            </button>
          </>
        ) : null}
        {retryable ? (
          <button type="button" className="btn small" disabled={busy !== null} onClick={() => onAction('retry', run, stage)}>
            {stageRun.status === 'waiting_approval' ? '重跑' : '重试'}
          </button>
        ) : null}
        {controls && stageRun.status === 'running' ? (
          <button type="button" className="btn small" disabled={busy !== null} onClick={() => onAction('cancel-stage', run, stage)}>
            停止阶段
          </button>
        ) : null}
      </footer>
    </article>
  )
}

function WorkflowRunCard({
  run,
  calls,
  now,
  busy,
  controls,
  onAction
}: {
  run: WorkflowRun
  calls: ReadonlyMap<string, AgentCall>
  now: number
  busy: string | null
  controls: boolean
  onAction: (action: WorkflowAction, run: WorkflowRun, stage?: WorkflowStage) => void
}) {
  const progress = workflowRunProgress(run)
  const layers = workflowStageLayers(run.stages)
  const elapsed = formatDuration((run.endedAt ?? now) - run.startedAt)
  const live = workflowRunLive(run)

  return (
    <article className="wf-run" data-status={run.status}>
      <header className="wf-run-head">
        <span className={`state-dot ${run.status === 'failed' ? 'bad' : run.status === 'awaiting_approval' ? 'wait' : live ? 'run' : 'ok'}`} aria-hidden="true" />
        <strong>{run.workflowName}</strong>
        <span className="wf-run-status">{RUN_STATUS_LABEL[run.status]}</span>
        <span className="wf-run-progress">{progress.completed}/{progress.total} 阶段完成{progress.failed ? ` · ${progress.failed} 失败` : ''}</span>
        <span className="wf-run-elapsed" title="运行耗时">{elapsed}</span>
        <span className="wf-run-actions">
          {live ? (
            <button type="button" className="btn small" disabled={busy !== null} onClick={() => onAction('cancel-run', run)}>
              取消运行
            </button>
          ) : controls && (run.status === 'failed' || run.status === 'cancelled') ? (
            <button type="button" className="btn small primary" disabled={busy !== null} onClick={() => onAction('resume-run', run)}>
              恢复运行
            </button>
          ) : null}
        </span>
      </header>
      {run.error ? <div className="note real-error">{run.error}</div> : null}

      <div className="wf-flow">
        {layers.map((layer) => (
          <section className="wf-layer" key={layer.depth}>
            <div className="wf-layer-label">{layer.depth === 0 ? '起始层' : `依赖第 ${layer.depth} 层`}</div>
            <div className="wf-layer-cards">
              {layer.stages.map((stage) => (
                <WorkflowStageCard
                  key={stage.id}
                  run={run}
                  stage={stage}
                  calls={calls}
                  now={now}
                  busy={busy}
                  controls={controls}
                  onAction={onAction}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </article>
  )
}

export function OrchestrationBoard({ conversationId }: { conversationId: string }) {
  const rpc = useCore((state) => state.rpc)
  const [levels, setLevels] = useState<ReadonlyMap<string, AgentCall[]>>(() => new Map())
  const [rootError, setRootError] = useState(false)
  const [partialError, setPartialError] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [runs, setRuns] = useState<WorkflowRun[]>([])
  const [workflowError, setWorkflowError] = useState<string | null>(null)
  const [workflowBusy, setWorkflowBusy] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const workflowSupported = rpc?.features.includes('workflows') === true
  const workflowControls = rpc?.features.includes('workflow-stage-controls') === true

  const callsById = useMemo(() => {
    const calls = new Map<string, AgentCall>()
    for (const level of levels.values()) {
      for (const call of level) calls.set(call.id, call)
    }
    return calls
  }, [levels])

  // 工作流的阶段委派也挂在父会话下；非工作流 worker 树不再重复显示这些根节点。
  const genericLevels = useMemo(() => {
    if (runs.length === 0) return levels
    const root = levels.get(conversationId)
    if (!root) return levels
    const next = new Map(levels)
    next.set(conversationId, root.filter((call) => !call.ref?.startsWith('workflow:')))
    return next
  }, [levels, runs.length, conversationId])

  const tree = useMemo(() => buildCallTree(conversationId, genericLevels), [conversationId, genericLevels])
  const treeCalls = useMemo(() => flattenTree(tree.nodes), [tree])
  const hasLive = treeCalls.some((call) => call.endedAt === null && LIVE_STATES.has(call.state))
    || runs.some(workflowRunLive)

  // 有 worker 或工作流仍在执行时每秒刷新一次，让耗时和状态保持实时。
  useEffect(() => {
    if (!hasLive) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasLive])

  // 工作流运行是本会话自己的持久化记录；通知到达就替换，断线时重新进入面板会重读。
  useEffect(() => {
    if (!rpc || !workflowSupported) {
      setRuns([])
      return
    }
    let disposed = false
    void rpc
      .call('workflows.runs', { conversationId, limit: 20 })
      .then((next) => {
        if (!disposed) setRuns(next)
      })
      .catch((reason) => {
        if (!disposed) setWorkflowError(reason instanceof Error ? reason.message : String(reason))
      })
    const off = rpc.on('workflows.changed', ({ run }) => {
      if (disposed) return
      setRuns((current) => current.some((each) => each.id === run.id)
        ? current.map((each) => (each.id === run.id ? run : each))
        : run.conversationId === conversationId ? [run, ...current] : current)
    })
    return () => {
      disposed = true
      off()
    }
  }, [rpc, conversationId, workflowSupported])

  const act = useCallback(async (action: WorkflowAction, run: WorkflowRun, stage?: WorkflowStage) => {
    if (!rpc) return
    if (action === 'cancel-run') {
      const confirmed = await confirmAction({
        title: `取消工作流「${run.workflowName}」？`,
        description: '所有未结束的阶段都会停止，已完成阶段的结果保留；之后可以恢复运行。',
        confirmLabel: '取消运行',
        danger: true
      })
      if (!confirmed) return
    }
    if (action === 'cancel-stage' && stage) {
      const confirmed = await confirmAction({
        title: `停止阶段「${stage.name}」？`,
        description: '这个阶段和同一次运行里其他未结束的阶段都会停止；已完成的阶段保留，之后可以恢复运行。',
        confirmLabel: '停止阶段',
        danger: true
      })
      if (!confirmed) return
    }
    const key = stage ? `${run.id}:${stage.id}` : run.id
    setWorkflowBusy(key)
    setWorkflowError(null)
    try {
      let updated: WorkflowRun
      if (action === 'approve' || action === 'reject') {
        if (!stage) return
        updated = await rpc.call('workflows.approve', { runId: run.id, stageId: stage.id, decision: action })
      } else if (action === 'retry') {
        if (!stage) return
        updated = await rpc.call('workflows.retry', { runId: run.id, stageId: stage.id })
      } else if (action === 'cancel-stage') {
        if (!stage) return
        updated = await rpc.call('workflows.cancelStage', { runId: run.id, stageId: stage.id })
      } else if (action === 'resume-run') {
        updated = await rpc.call('workflows.resume', { runId: run.id })
      } else {
        updated = await rpc.call('workflows.cancel', { runId: run.id })
      }
      setRuns((current) => current.map((each) => (each.id === updated.id ? updated : each)))
    } catch (reason) {
      setWorkflowError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setWorkflowBusy(null)
    }
  }, [rpc])

  // 递归拉取每一层：父会话列表里的每个调用，用它自己的 conversationId 继续拉下级调用。
  // loaded 防止会话环导致无限递归；深度与节点数上限保证异常数据也不会拖垮面板。
  useEffect(() => {
    if (!rpc) return
    let disposed = false
    const loaded = new Set<string>()
    const depths = new Map<string, number>()
    const seenCalls = new Set<string>()
    const refreshing = new Set<string>()
    let nodeCount = 0
    let reachedLimit = false

    setLevels(new Map())
    setRootError(false)
    setPartialError(false)
    setTruncated(false)

    const markTruncated = () => {
      if (reachedLimit) return
      reachedLimit = true
      if (!disposed) setTruncated(true)
    }

    const store = (id: string, calls: AgentCall[]) => {
      for (const call of calls) {
        if (seenCalls.has(call.id)) continue
        seenCalls.add(call.id)
        nodeCount += 1
      }
      setLevels((current) => {
        const next = new Map(current)
        next.set(id, calls)
        return next
      })
    }

    const load = async (id: string, depth: number): Promise<void> => {
      if (disposed) return
      if (depth > MAX_ORCHESTRATION_DEPTH || nodeCount >= MAX_ORCHESTRATION_NODES) {
        markTruncated()
        return
      }
      // 已加载过说明这是重复引用或环，不再向下展开。
      if (loaded.has(id)) {
        markTruncated()
        return
      }
      loaded.add(id)
      depths.set(id, depth)
      let calls: AgentCall[]
      try {
        calls = await rpc.call('agentCalls.list', { id })
      } catch {
        // 子会话可能已归档或删除；只提示部分层级读取失败，保留其余树。
        if (!disposed) {
          if (depth === 1) setRootError(true)
          else setPartialError(true)
        }
        return
      }
      if (disposed) return
      store(id, calls)
      for (const call of calls) {
        if (nodeCount >= MAX_ORCHESTRATION_NODES) {
          markTruncated()
          break
        }
        await load(call.conversationId, depth + 1)
      }
    }

    // 某个层级有调用变化时只重拉这一层，再补拉它新出现的下级会话。
    const refresh = async (id: string): Promise<void> => {
      const depth = depths.get(id)
      if (disposed || depth === undefined || refreshing.has(id)) return
      refreshing.add(id)
      try {
        const calls = await rpc.call('agentCalls.list', { id })
        if (disposed) return
        store(id, calls)
        for (const call of calls) {
          if (loaded.has(call.conversationId)) continue
          if (nodeCount >= MAX_ORCHESTRATION_NODES) {
            markTruncated()
            break
          }
          await load(call.conversationId, depth + 1)
        }
      } catch {
        if (!disposed) setPartialError(true)
      } finally {
        refreshing.delete(id)
      }
    }

    const off = rpc.on('agentCalls.changed', ({ call }) => {
      if (disposed) return
      // 只刷新已经加载过的层级；还没加载的层会在父调用的递归里带上。
      if (!loaded.has(call.parentId)) return
      void refresh(call.parentId)
    })

    void load(conversationId, 1)

    return () => {
      disposed = true
      off()
    }
  }, [rpc, conversationId])

  if (!rpc) {
    return <div className="note">正在连接核心，连接后显示子 Agent 编排。</div>
  }

  if (levels.size === 0 && !rootError && runs.length === 0) {
    return <div className="note">正在读取子 Agent 编排…</div>
  }

  const liveCount = treeCalls.filter((call) => LIVE_STATES.has(call.state)).length
  const completedCount = treeCalls.filter((call) => call.state === 'completed').length
  const failedCount = treeCalls.filter((call) => call.state === 'failed').length
  const rootTone = liveCount ? 'run' : failedCount ? 'bad' : 'ok'
  const hasWorkflowSection = workflowSupported || runs.length > 0
  const hasWorkerTree = tree.nodes.length > 0

  return (
    <div className="agent-orchestration">
      {hasWorkflowSection ? (
        <section className="wf-board" aria-label="工作流运行">
          <header className="wf-board-head">
            <strong>工作流运行</strong>
            <span className="wf-board-count">{runs.length} 次</span>
          </header>
          {workflowError ? <div className="note real-error">{workflowError}</div> : null}
          {!workflowSupported ? (
            <div className="note">当前 core 不支持工作流。</div>
          ) : runs.length === 0 ? (
            <div className="note">这个会话还没有工作流运行。用「工作流」面板选择阶段并启动。</div>
          ) : (
            runs.map((run) => (
              <WorkflowRunCard
                key={run.id}
                run={run}
                calls={callsById}
                now={now}
                busy={workflowBusy}
                controls={workflowControls}
                onAction={act}
              />
            ))
          )}
        </section>
      ) : null}

      {hasWorkerTree ? (
        <section className="orch-workers" aria-label="其他子 Agent">
          <div className="orch-root">
            <span className={`state-dot ${rootTone}`} aria-hidden="true" />
            <strong>{hasWorkflowSection ? '其他子 Agent' : '当前会话'}</strong>
            <span className="orch-root-meta">
              共 {treeCalls.length} 个子 Agent · {completedCount} 完成
              {liveCount ? ` · ${liveCount} 进行中` : ''}
              {failedCount ? ` · ${failedCount} 失败` : ''}
            </span>
          </div>
          {rootError ? <div className="note real-error">顶层子 Agent 读取失败。</div> : null}
          {partialError ? <div className="note">部分子 Agent 的调用记录读取失败，可能已归档或删除。</div> : null}
          {tree.truncated || truncated ? (
            <div className="note">编排树已达到深度或节点上限，未展示全部层级。</div>
          ) : null}
          <div className="orch-tree">
            {tree.nodes.map((node) => (
              <CallBranch key={node.call.id} node={node} now={now} />
            ))}
          </div>
        </section>
      ) : !hasWorkflowSection ? (
        <div className="note">
          {rootError
            ? '子 Agent 调用记录读取失败。'
            : '这个会话还没有 worker。用上方的委派表单把任务交给子 Agent，节点会按委派顺序出现在这里。'}
        </div>
      ) : null}
    </div>
  )
}
