import { randomUUID } from 'node:crypto'
import {
  Workflow,
  WorkflowFields,
  WorkflowRun,
  agentCallOpen,
  workflowStageDependencies,
  type AgentCall,
  type AgentCallWorkspace,
  type DirectAgentCall,
  type WorkflowRunStatus,
  type WorkflowStage,
  type WorkflowStageRun,
  type WorkflowStageStatus
} from '@antumi/protocol'
import { Rejection } from './rejection'
import { WorkflowStore } from './workflow-store'

// 工作流执行复用的 Agent 能力：只要有这三个方法就足够，rpc-handlers 直接传入
// AgentProfileService（结构匹配）。这样工作流不会自己启动 Agent 进程，也不会绕过
// core 现有的权限、只读和并发队列规则。
export type WorkflowAgentCalls = {
  // workspace 与 AgentProfileService.dispatch 的第 5 个参数一致；worktree 阶段靠它走既有的
  // worktree 布局、setup 和清理流程。
  dispatch(
    parentId: string,
    target: string | DirectAgentCall,
    instruction: string,
    ref?: string,
    workspace?: AgentCallWorkspace
  ): Promise<AgentCall>
  calls(parentId: string): AgentCall[]
  cancel(parentId: string, callId: string): Promise<AgentCall>
}

export type WorkflowServiceOptions = {
  file: string
  agents: WorkflowAgentCalls
  // 由 rpc-handlers 传入 ConversationService.get，启动前确认父会话存在。
  conversation?: (id: string) => void
  // 运行状态每次落库后回调；core 用它广播 workflows.changed。
  emit?: (run: WorkflowRun) => void
  now?: () => number
  // 等待 agentCalls 结束的轮询间隔；测试用更小的值。
  pollMs?: number
}

const failure = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const runEnded = (status: WorkflowRunStatus): boolean => status === 'completed' || status === 'failed' || status === 'cancelled'
const stageEnded = (status: WorkflowStageStatus): boolean => status === 'completed' || status === 'failed' || status === 'cancelled'

type CallOutcome =
  | { state: 'completed'; result: string | null; error: null }
  | { state: 'failed' | 'cancelled'; result: string | null; error: string }

// 依赖规则由 protocol 提供，core 与桌面编排图共用。保留这个别名兼容既有测试/调用方。
export const stageDependencies = workflowStageDependencies

// 保存前校验阶段图：id 唯一、显式依赖存在且只能指向更早阶段（因此不会成环）。
function validateWorkflow(fields: Pick<Workflow, 'stages' | 'inputs'>): void {
  const seen = new Set<string>()
  const index = new Map<string, number>()
  fields.stages.forEach((stage, at) => {
    if (seen.has(stage.id)) throw new Rejection('workflow-invalid', `阶段 id 重复：${stage.id}`)
    seen.add(stage.id)
    index.set(stage.id, at)
  })
  fields.stages.forEach((stage, at) => {
    for (const dependency of stage.dependsOn) {
      const dependencyAt = index.get(dependency)
      if (dependencyAt === undefined) throw new Rejection('workflow-invalid', `阶段「${stage.name}」依赖不存在的阶段 ${dependency}`)
      if (dependencyAt >= at) throw new Rejection('workflow-invalid', `阶段「${stage.name}」只能依赖更早的阶段`)
    }
    // 直接调用时 worktree 必须可写；保存的智能体由 dispatch 按其 capability 再校验。
    if (!stage.profileId && stage.workspace === 'worktree' && stage.permission === 'readOnly') {
      throw new Rejection('workflow-invalid', `阶段「${stage.name}」使用 worktree 时需要可修改权限`)
    }
  })
  const inputKeys = new Set<string>()
  for (const input of fields.inputs) {
    if (inputKeys.has(input.key)) throw new Rejection('workflow-invalid', `输入项重复：${input.key}`)
    inputKeys.add(input.key)
  }
}

// 启动时把输入项默认值填入；必填项为空则拒绝启动。
function resolveInputs(workflow: Workflow, provided: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = {}
  for (const input of workflow.inputs) {
    const value = provided[input.key] ?? input.default
    if (input.required && value.trim() === '') {
      throw new Rejection('workflow-input-missing', `请填写工作流输入「${input.label || input.key}」`)
    }
    values[input.key] = value
  }
  return values
}

function stageTarget(stage: WorkflowStage): string | DirectAgentCall {
  // 指定已保存智能体时交给 dispatch 按 profileId 校验；否则按 agent 直接调用。
  // modelProvider 为 null 表示使用该 agent 自己的账号，因此这里转成 undefined 交给 dispatch 判断。
  return stage.profileId ?? {
    agent: stage.agent,
    model: stage.model ?? undefined,
    effort: stage.effort ?? undefined,
    modelProvider: stage.modelProvider ?? undefined,
    capability: stage.permission
  }
}

// 首次派发沿用旧引用格式；重试带 attempt，避免 dispatch 复用上一次已结束的委派。
function stageRef(runId: string, stageId: string, attempt: number): string {
  return attempt > 0 ? `workflow:${runId}:${stageId}#${attempt}` : `workflow:${runId}:${stageId}`
}

export class WorkflowService {
  private readonly store: WorkflowStore
  private readonly agents: WorkflowAgentCalls
  private readonly conversation: ((id: string) => void) | undefined
  private readonly emit: (run: WorkflowRun) => void
  private readonly now: () => number
  private readonly pollMs: number
  private readonly executing = new Set<string>()
  // 执行器仍在收尾时又收到 retry/resume：等它退出后立即再跑一轮，避免新状态没人推进。
  private readonly rerun = new Set<string>()
  // runId -> stageId -> callId，仅用于失败或取消时停止仍在执行的阶段。
  private readonly inFlight = new Map<string, Map<string, string>>()
  private closed = false

  constructor(options: WorkflowServiceOptions) {
    this.store = new WorkflowStore(options.file)
    this.agents = options.agents
    this.conversation = options.conversation
    this.emit = options.emit ?? (() => {})
    this.now = options.now ?? Date.now
    this.pollMs = options.pollMs ?? 1000
    this.recoverRuns()
  }

  close(): void {
    this.closed = true
    this.store.close()
  }

  list(): Workflow[] {
    return this.store.list()
  }

  save(fields: WorkflowFields, id?: string): Workflow {
    const parsed = WorkflowFields.parse(fields)
    validateWorkflow(parsed)
    const at = this.now()
    const workflow = Workflow.parse({
      ...(id ? this.store.workflow(id) : { id: randomUUID(), createdAt: at }),
      ...parsed,
      updatedAt: at
    })
    return this.store.save(workflow)
  }

  remove(id: string): void {
    // 先确认存在，避免删除不存在的 id 时静默成功。
    this.store.workflow(id)
    this.store.remove(id)
  }

  runs(filter: { workflowId?: string | null; conversationId?: string | null; limit?: number }): WorkflowRun[] {
    return this.store.runs({
      workflowId: filter.workflowId ?? null,
      conversationId: filter.conversationId ?? null,
      limit: filter.limit ?? 50
    })
  }

  start(workflowId: string, conversationId: string, provided: Record<string, string> = {}): WorkflowRun {
    const workflow = this.store.workflow(workflowId)
    // 父会话必须存在；是否允许委派仍由 agentCalls.dispatch 自己判断。
    this.conversation?.(conversationId)
    const inputs = resolveInputs(workflow, provided)
    const at = this.now()
    const run = WorkflowRun.parse({
      id: randomUUID(),
      workflowId: workflow.id,
      workflowName: workflow.name,
      conversationId,
      // 快照阶段定义，运行期间编辑或删除工作流都不影响本次运行。
      stages: workflow.stages,
      stageRuns: workflow.stages.map((stage): WorkflowStageRun => ({
        stageId: stage.id,
        name: stage.name,
        status: 'pending',
        approval: stage.approval,
        attempt: 0,
        callId: null,
        conversationId: null,
        approvedAt: null,
        result: null,
        error: null,
        startedAt: null,
        endedAt: null
      })),
      results: {},
      errors: [],
      inputs,
      status: 'running',
      error: null,
      startedAt: at,
      endedAt: null,
      updatedAt: at
    })
    this.store.saveRun(run)
    this.emit(run)
    this.execute(run.id)
    // execute 会在第一个 await 前同步推进审批暂停等状态；返回最新的持久化结果。
    return this.store.run(run.id)
  }

  approve(runId: string, stageId: string, decision: 'approve' | 'reject', note?: string): WorkflowRun {
    const run = this.store.run(runId)
    if (runEnded(run.status)) throw new Rejection('workflow-run-ended', '工作流运行已经结束')
    const stageRun = run.stageRuns.find((each) => each.stageId === stageId)
    if (!stageRun || stageRun.status !== 'waiting_approval') throw new Rejection('workflow-approval-not-pending', '这个阶段当前不在等待审批')

    if (decision === 'reject') {
      const message = note?.trim() || '用户拒绝了阶段'
      const at = this.now()
      // 拒绝会结束整次运行；其余未结束阶段一并记为取消，避免残留“等待审批”的按钮。
      const stageRuns = run.stageRuns.map((each) => {
        if (each.stageId === stageId) return { ...each, status: 'cancelled' as const, error: message, endedAt: at }
        return stageEnded(each.status)
          ? each
          : { ...each, status: 'cancelled' as const, error: '工作流已被拒绝', endedAt: each.endedAt ?? at }
      })
      const rejected = this.writeRun(run, { stageRuns, status: 'cancelled', error: message, endedAt: at })
      this.abortCalls(runId)
      return rejected
    }

    const stage = run.stages.find((each) => each.id === stageId)
    if (!stage) throw new Rejection('workflow-stage-not-found', '阶段不存在')
    if (stage.approval === 'before') {
      // before：批准后回到 pending，执行循环看到 approvedAt 才派发。
      this.patchStage(runId, stageId, { status: 'pending', approvedAt: this.now() })
    } else {
      // after：结果已经拿到，批准即视为该阶段完成。
      this.patchStage(runId, stageId, { status: 'completed', endedAt: this.now() })
    }
    this.setRunStatus(runId, 'running')
    this.execute(runId)
    return this.store.run(runId)
  }

  cancel(runId: string): WorkflowRun {
    const run = this.store.run(runId)
    if (runEnded(run.status)) return run
    const at = this.now()
    const stageRuns = run.stageRuns.map((each) => stageEnded(each.status)
      ? each
      : { ...each, status: 'cancelled' as const, error: each.error ?? '工作流已取消', endedAt: each.endedAt ?? at })
    const next = this.writeRun(run, { stageRuns, status: 'cancelled', error: '用户取消了工作流', endedAt: at })
    this.abortCalls(runId)
    return next
  }

  // 取消单个阶段：目标阶段和同一运行里仍未结束的阶段一起停止，运行记为已取消。
  // 已经完成的阶段和它们的结果保留；之后可以通过 resume 重新执行未完成部分。
  cancelStage(runId: string, stageId: string): WorkflowRun {
    const run = this.store.run(runId)
    if (runEnded(run.status)) throw new Rejection('workflow-run-ended', '工作流运行已经结束')
    const target = run.stageRuns.find((each) => each.stageId === stageId)
    if (!target) throw new Rejection('workflow-stage-not-found', '阶段不存在')
    if (target.status === 'completed') throw new Rejection('workflow-stage-ended', '阶段已经完成，不能取消')
    const at = this.now()
    const message = `用户取消了阶段「${target.name}」`
    const stageRuns = run.stageRuns.map((each) => stageEnded(each.status)
      ? each
      : { ...each, status: 'cancelled' as const, error: each.stageId === stageId ? message : '同一次运行已取消', endedAt: each.endedAt ?? at })
    const next = this.writeRun(run, { stageRuns, status: 'cancelled', error: message, endedAt: at })
    this.abortCalls(runId)
    return next
  }

  // 重试失败/取消的阶段，以及因并行失败被一起停下的兄弟阶段：保留已完成阶段，
  // 重新走审批并从第一个可执行阶段继续。waiting_approval(after) 也可重跑，用于不接受结果。
  retry(runId: string, stageId: string): WorkflowRun {
    const run = this.store.run(runId)
    if (run.status === 'completed') throw new Rejection('workflow-run-completed', '运行已经完成，不需要重试')
    const target = run.stageRuns.find((each) => each.stageId === stageId)
    if (!target) throw new Rejection('workflow-stage-not-found', '阶段不存在')
    const stage = run.stages.find((each) => each.id === stageId)
    if (!stage) throw new Rejection('workflow-stage-not-found', '阶段不存在')
    // before 审批暂停时还没有结果可以重跑；请直接批准或拒绝。
    if (target.status === 'waiting_approval' && stage.approval === 'before') {
      throw new Rejection('workflow-approval-not-retryable', '这个阶段在等待启动审批，请先批准或拒绝')
    }
    if (!['failed', 'cancelled', 'waiting_approval'].includes(target.status)) {
      throw new Rejection('workflow-stage-not-retryable', '这个阶段当前不能重试')
    }
    this.assertNoOpenStageCalls(run)

    // 失败会取消同组并行阶段；只重试失败阶段会让运行立刻再次结束，所以一并恢复。
    const stageRuns = run.stageRuns.map((each) => {
      if (each.status === 'failed' || each.status === 'cancelled') return this.resetStageRun(each)
      if (each.stageId === stageId) return this.resetStageRun(each)
      return each
    })
    const next = this.writeRun(run, { stageRuns, status: 'running', error: null, endedAt: null })
    this.execute(runId)
    return next
  }

  // 恢复失败或被取消的运行：已完成和正在等待审批的阶段保留，其余未完成阶段回到待执行。
  // 只允许没有仍在执行的阶段调用，避免同一阶段被派发两次。
  resume(runId: string): WorkflowRun {
    const run = this.store.run(runId)
    if (run.status !== 'failed' && run.status !== 'cancelled') {
      throw new Rejection('workflow-run-not-resumable', '只有失败或已取消的运行可以恢复')
    }
    this.assertNoOpenStageCalls(run)
    const stageRuns = run.stageRuns.map((each) => {
      if (each.status === 'failed' || each.status === 'cancelled') return this.resetStageRun(each)
      return each
    })
    const next = this.writeRun(run, { stageRuns, status: 'running', error: null, endedAt: null })
    this.execute(runId)
    return next
  }

  // 重启恢复：running 阶段如果已经有 callId，就继续等待原委派（可能仍由 daemon 在跑，
  // 也可能被 core 的 reconcile 收尾），绝不重复派发；没有 callId 的阶段说明派发过程被
  // 中断，标记失败并交给用户重试。只有可安全推进的运行才重新启动执行器。
  private recoverRuns(): void {
    for (const run of this.store.runs({ limit: 1000 })) {
      if (run.status !== 'running') continue
      const at = this.now()
      const stageRuns = run.stageRuns.map((each) => each.status === 'running' && !each.callId
        ? { ...each, status: 'failed' as const, error: 'core 重启时阶段还没拿到委派记录，可以重试', endedAt: at }
        : each)
      const failed = stageRuns.find((each) => each.status === 'failed' || each.status === 'cancelled')
      const waiting = stageRuns.some((each) => each.status === 'waiting_approval')
      const completed = stageRuns.every((each) => each.status === 'completed')
      if (failed) {
        this.writeRun(run, { stageRuns, status: 'failed', error: failed.error ?? '工作流阶段失败', endedAt: at })
        continue
      }
      if (completed) {
        this.writeRun(run, { stageRuns, status: 'completed', error: null, endedAt: at })
        continue
      }
      const saved = this.writeRun(run, { stageRuns, status: waiting ? 'awaiting_approval' : 'running' })
      if (waiting) continue
      // 执行器在当前 constructor 里还没启动；等调用栈退出后再派发，避免与 core 启动阶段争抢。
      setImmediate(() => {
        if (!this.closed) this.execute(saved.id)
      })
    }
  }

  private resetStageRun(stageRun: WorkflowStageRun): WorkflowStageRun {
    return {
      ...stageRun,
      // 有旧委派就递增 attempt，让重试使用新的 ref；从未派发过的阶段也递增一次，没有副作用。
      attempt: stageRun.attempt + (stageRun.callId ? 1 : 0),
      status: 'pending',
      callId: null,
      conversationId: null,
      approvedAt: null,
      result: null,
      error: null,
      startedAt: null,
      endedAt: null
    }
  }

  // 重试/恢复前确认没有阶段还在执行；否则新派发会与旧委派并行做同一件事。
  private assertNoOpenStageCalls(run: WorkflowRun): void {
    let calls: AgentCall[]
    try {
      calls = this.agents.calls(run.conversationId)
    } catch (error) {
      throw new Rejection('workflow-parent-gone', failure(error))
    }
    const open = run.stageRuns.find((stageRun) => stageRun.callId && calls.some((call) => call.id === stageRun.callId && agentCallOpen(call)))
    if (open) throw new Rejection('workflow-stage-running', `阶段「${open.name}」还在执行，请先取消或等待结束`)
  }

  private execute(runId: string): void {
    if (this.closed) return
    if (this.executing.has(runId)) {
      // retry/resume 可能正好撞上执行器收尾；记下来，等它退出后立即再跑，避免状态没人推进。
      this.rerun.add(runId)
      return
    }
    this.executing.add(runId)
    void this.loop(runId)
      .catch((error: unknown) => {
        // 意外异常也要写入可读状态，避免运行停在 running。
        try {
          if (!this.closed) this.finish(runId, 'failed', failure(error))
        } catch (writeError) {
          console.error('[antumi-core] recording workflow failure failed', writeError)
        }
      })
      .finally(() => {
        this.executing.delete(runId)
        if (this.rerun.delete(runId) && !this.closed) this.execute(runId)
      })
  }

  private async loop(runId: string): Promise<void> {
    while (!this.closed) {
      const run = this.store.run(runId)
      if (runEnded(run.status)) return

      const failed = run.stageRuns.find((each) => each.status === 'failed')
      if (failed) {
        this.finish(runId, 'failed', failed.error ?? '阶段失败')
        return
      }
      const cancelled = run.stageRuns.find((each) => each.status === 'cancelled')
      if (cancelled) {
        this.finish(runId, 'cancelled', cancelled.error ?? '阶段已取消')
        return
      }

      // core 重启后内存里的执行器没了，但阶段仍可能有未结束的委派。这里接管它们：
      // 只等待原 callId，绝不重新 dispatch，从而安全地恢复跨进程的执行。
      const running = run.stageRuns.filter((each) => each.status === 'running')
      if (running.length > 0) {
        await Promise.allSettled(running.map((each) => this.recoverStage(runId, each.stageId)))
        continue
      }

      const deps = stageDependencies(run.stages)
      const completed = new Set(run.stageRuns.filter((each) => each.status === 'completed').map((each) => each.stageId))
      const ready = run.stageRuns.filter((each) => each.status === 'pending'
        && (deps.get(each.stageId) ?? []).every((dependency) => completed.has(dependency)))
      const waiting = run.stageRuns.some((each) => each.status === 'waiting_approval')

      if (ready.length === 0) {
        if (waiting) {
          this.setRunStatus(runId, 'awaiting_approval')
          return
        }
        if (run.stageRuns.every((each) => each.status === 'completed')) {
          this.finish(runId, 'completed')
          return
        }
        this.finish(runId, 'failed', '工作流无法继续：阶段依赖未完成')
        return
      }

      // before 审批的阶段先进入 waiting_approval；同批其他可执行阶段照常派发。
      const gated = ready.filter((each) => {
        const stage = run.stages.find((candidate) => candidate.id === each.stageId)
        return stage?.approval === 'before' && each.approvedAt === null
      })
      const gatedIds = new Set(gated.map((each) => each.stageId))
      for (const each of gated) this.patchStage(runId, each.stageId, { status: 'waiting_approval' })
      const dispatchable = ready.filter((each) => !gatedIds.has(each.stageId))
      if (dispatchable.length === 0) {
        this.setRunStatus(runId, 'awaiting_approval')
        return
      }
      this.setRunStatus(runId, 'running')
      // 同组并行阶段一起派发；allSettled 等它们全部落定后再判断下一步。
      await Promise.allSettled(dispatchable.map((each) => this.runStage(runId, each.stageId)))
    }
  }

  private async runStage(runId: string, stageId: string): Promise<void> {
    const initial = this.store.run(runId)
    if (runEnded(initial.status)) return
    const stage = initial.stages.find((each) => each.id === stageId)
    const stageRun = initial.stageRuns.find((each) => each.stageId === stageId)
    if (!stage || !stageRun || stageRun.status !== 'pending') return

    this.patchStage(runId, stageId, { status: 'running', startedAt: this.now() })
    let call: AgentCall
    try {
      // ref 让首次派发可去重；attempt 让重试用新委派，而不是命中已结束的旧记录。
      call = await this.agents.dispatch(
        initial.conversationId,
        stageTarget(stage),
        this.renderPrompt(stage, initial),
        stageRef(runId, stageId, stageRun.attempt),
        stage.workspace
      )
    } catch (error) {
      if (this.closed) return
      // core 规定同一父会话最多 2 个并行委派：超出时回到 pending，等本批其他委派
      // 结束后重试。这样并行阶段不会因为排队上限直接失败，也没有绕过 core 的队列规则。
      if (error instanceof Rejection && error.reason === 'agent-call-limit') {
        this.patchStage(runId, stageId, { status: 'pending', startedAt: null })
        await delay(this.pollMs)
        return
      }
      this.patchStage(runId, stageId, { status: 'failed', error: failure(error), endedAt: this.now() })
      this.abortSiblings(runId, stageId)
      return
    }
    if (this.closed) return

    // dispatch 可能等待权限/队列检查；期间运行若已取消，启动出来的委派要立刻收回。
    const afterDispatch = this.store.run(runId)
    if (runEnded(afterDispatch.status)) {
      void this.agents.cancel(afterDispatch.conversationId, call.id).catch(() => {})
      return
    }

    this.patchStage(runId, stageId, { callId: call.id, conversationId: call.conversationId })
    this.track(runId, stageId, call.id)
    try {
      const outcome = await this.waitForCall(runId, call.id)
      if (this.closed) return
      this.settleStage(runId, stageId, call.id, outcome)
    } finally {
      this.untrack(runId, stageId)
    }
  }

  // 重启后接管一个仍在 running 的阶段：只等原 callId，不重新派发。
  private async recoverStage(runId: string, stageId: string): Promise<void> {
    const run = this.store.run(runId)
    if (runEnded(run.status)) return
    const stageRun = run.stageRuns.find((each) => each.stageId === stageId)
    if (!stageRun || stageRun.status !== 'running') return
    if (!stageRun.callId) {
      this.patchStage(runId, stageId, {
        status: 'failed',
        error: 'core 重启时阶段还没拿到委派记录，可以重试',
        endedAt: this.now()
      })
      return
    }
    this.track(runId, stageId, stageRun.callId)
    try {
      const outcome = await this.waitForCall(runId, stageRun.callId)
      if (this.closed) return
      this.settleStage(runId, stageId, stageRun.callId, outcome)
    } finally {
      this.untrack(runId, stageId)
    }
  }

  // 阶段落定的唯一入口：完成结果为空按失败处理，绝不把“没有输出”记成成功。
  private settleStage(runId: string, stageId: string, callId: string, outcome: CallOutcome): void {
    const run = this.store.run(runId)
    // 用户取消或拒绝已经把整次运行和所有未结束阶段定稿，不再用委派结果覆盖。
    if (runEnded(run.status)) return
    const current = run.stageRuns.find((each) => each.stageId === stageId)
    // retry/resume 可能已经把这个阶段重置并派发了新委派；旧委派的结果不能再写回。
    if (!current || current.status !== 'running' || current.callId !== callId) return
    const stage = run.stages.find((each) => each.id === stageId)
    const at = this.now()
    if (outcome.state === 'completed') {
      if (!outcome.result || outcome.result.trim() === '') {
        this.patchStage(runId, stageId, {
          status: 'failed',
          result: null,
          error: '阶段完成但没有返回结果',
          endedAt: at
        })
        this.abortSiblings(runId, stageId)
        return
      }
      const gateAfter = stage?.approval === 'after'
      this.patchStage(runId, stageId, {
        status: gateAfter ? 'waiting_approval' : 'completed',
        result: outcome.result,
        error: null,
        endedAt: gateAfter ? null : at
      })
      return
    }
    // cancelled 可能来自用户取消或并行兄弟失败；最终运行状态由执行循环判断。
    this.patchStage(runId, stageId, { status: outcome.state, result: outcome.result, error: outcome.error, endedAt: at })
    if (outcome.state === 'failed') this.abortSiblings(runId, stageId)
  }

  // 轮询 agentCalls 的公开状态，直到委派结束。这样不依赖 AgentProfileService 的事件，
  // 也不需要把工作流逻辑塞进 core 的进程调度里。
  private async waitForCall(runId: string, callId: string): Promise<CallOutcome> {
    while (!this.closed) {
      const run = this.store.run(runId)
      if (run.status === 'cancelled') return { state: 'cancelled', result: null, error: '工作流已取消' }
      // 运行已因别的阶段结束（失败/完成）时停止等待；结果不再写回。
      if (runEnded(run.status)) return { state: 'cancelled', result: null, error: '工作流已停止' }
      let calls: AgentCall[]
      try {
        calls = this.agents.calls(run.conversationId)
      } catch (error) {
        // 父会话可能已被删除：把这次阶段记为失败，让运行以可读状态停止。
        return { state: 'failed', result: null, error: failure(error) }
      }
      const call = calls.find((each) => each.id === callId)
      if (!call) return { state: 'failed', result: null, error: '委派记录不存在' }
      if (!agentCallOpen(call)) {
        if (call.state === 'completed') return { state: 'completed', result: call.result, error: null }
        return {
          state: call.state === 'cancelled' ? 'cancelled' : 'failed',
          result: call.result,
          error: call.error ?? `委派${call.state}`
        }
      }
      await delay(this.pollMs)
    }
    return { state: 'cancelled', result: null, error: '工作流已停止' }
  }

  private renderPrompt(stage: WorkflowStage, run: WorkflowRun): string {
    return stage.promptTemplate.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (whole, token: string) => {
      const inputKey = token.startsWith('input.') ? token.slice('input.'.length) : token
      const input = run.inputs[inputKey]
      if (input !== undefined) return input
      if (token.startsWith('stage.')) {
        const rest = token.slice('stage.'.length)
        const stageId = rest.endsWith('.result') ? rest.slice(0, -'.result'.length) : rest
        return run.results[stageId] ?? ''
      }
      // 未知占位符原样保留，避免静默删除用户写错的内容。
      return whole
    })
  }

  private track(runId: string, stageId: string, callId: string): void {
    const calls = this.inFlight.get(runId) ?? new Map<string, string>()
    calls.set(stageId, callId)
    this.inFlight.set(runId, calls)
  }

  private untrack(runId: string, stageId: string): void {
    const calls = this.inFlight.get(runId)
    if (!calls) return
    calls.delete(stageId)
    if (calls.size === 0) this.inFlight.delete(runId)
  }

  private abortSiblings(runId: string, keepStageId: string): void {
    this.abortCallIds(runId, keepStageId)
  }

  private abortCalls(runId: string): void {
    this.abortCallIds(runId)
  }

  // inFlight 覆盖本次进程派发的阶段；持久化的 callId 覆盖重启后接管的阶段。
  // 两边合并去重，避免同一委派被取消两次。
  private abortCallIds(runId: string, keepStageId?: string): void {
    let run: WorkflowRun
    try {
      run = this.store.run(runId)
    } catch {
      return
    }
    const callIds = new Set<string>()
    for (const [stageId, callId] of this.inFlight.get(runId) ?? []) {
      if (stageId !== keepStageId) callIds.add(callId)
    }
    for (const each of run.stageRuns) {
      if (each.stageId === keepStageId || !each.callId) continue
      callIds.add(each.callId)
    }
    for (const callId of callIds) void this.agents.cancel(run.conversationId, callId).catch(() => {})
  }

  private patchStage(runId: string, stageId: string, patch: Partial<WorkflowStageRun>): WorkflowRun {
    const run = this.store.run(runId)
    const stageRuns = run.stageRuns.map((each) => (each.stageId === stageId ? { ...each, ...patch } : each))
    return this.writeRun(run, { stageRuns })
  }

  private setRunStatus(runId: string, status: WorkflowRunStatus): WorkflowRun {
    const run = this.store.run(runId)
    if (runEnded(run.status) || run.status === status) return run
    return this.writeRun(run, { status })
  }

  private finish(runId: string, status: 'completed' | 'failed' | 'cancelled', error: string | null = null): WorkflowRun {
    const run = this.store.run(runId)
    if (runEnded(run.status)) return run
    return this.writeRun(run, { status, error: error ?? run.error, endedAt: this.now() })
  }

  // 所有阶段更新都经过这里：results 和 errors 始终从 stageRuns 派生，避免两份数据漂移。
  private writeRun(run: WorkflowRun, changes: {
    stageRuns?: WorkflowStageRun[]
    status?: WorkflowRunStatus
    error?: string | null
    endedAt?: number | null
  }): WorkflowRun {
    const stageRuns = changes.stageRuns ?? run.stageRuns
    const results: Record<string, string> = {}
    const errors: WorkflowRun['errors'] = []
    for (const each of stageRuns) {
      if (each.result !== null) results[each.stageId] = each.result
      if ((each.status === 'failed' || each.status === 'cancelled') && each.error) {
        errors.push({ stageId: each.stageId, message: each.error })
      }
    }
    const saved = this.store.saveRun(WorkflowRun.parse({
      ...run,
      stageRuns,
      results,
      errors,
      status: changes.status ?? run.status,
      error: changes.error === undefined ? run.error : changes.error,
      endedAt: changes.endedAt === undefined ? run.endedAt : changes.endedAt,
      updatedAt: this.now()
    }))
    this.emit(saved)
    return saved
  }
}
