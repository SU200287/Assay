import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AgentCall,
  AgentProfile,
  WorkflowStage,
  type AgentCall as AgentCallType,
  type DirectAgentCall,
  type WorkflowRun,
  type WorkflowStage as WorkflowStageType
} from '@antumi/protocol'
import { WorkflowService, stageDependencies, type WorkflowAgentCalls } from './workflow-service'
import { Rejection } from './rejection'

// 假 agentCalls：只记录 dispatch 并允许测试把调用推进到完成/失败/取消，
// 用来验证工作流的顺序、并行、审批与失败停止语义，不启动任何 Agent 进程。
class FakeAgents implements WorkflowAgentCalls {
  readonly dispatched: {
    parentId: string
    target: string | DirectAgentCall
    instruction: string
    ref: string | undefined
    workspace: AgentCallType['workspace']
  }[] = []
  readonly all: AgentCallType[] = []
  // 下一次 dispatch 拒绝的原因；用于模拟 core 的并发委派上限或提供方失败。
  rejectNext: string | null = null
  rejectMessage: string | null = null
  private readonly byParent = new Map<string, AgentCallType[]>()

  async dispatch(
    parentId: string,
    target: string | DirectAgentCall,
    instruction: string,
    ref?: string,
    workspace: AgentCallType['workspace'] = 'shared'
  ): Promise<AgentCallType> {
    if (this.rejectNext) {
      const reason = this.rejectNext
      const message = this.rejectMessage ?? reason
      this.rejectNext = null
      this.rejectMessage = null
      throw new Rejection(reason, message)
    }
    const at = Date.now()
    const call = AgentCall.parse({
      id: randomUUID(),
      parentId,
      conversationId: randomUUID(),
      profile: profileFor(target),
      instruction,
      ref: ref ?? null,
      permissionMode: 'ask',
      readOnly: false,
      workspace,
      state: 'running',
      result: null,
      error: null,
      delivered: false,
      createdAt: at,
      updatedAt: at
    })
    this.dispatched.push({ parentId, target, instruction, ref, workspace })
    this.all.push(call)
    const calls = this.byParent.get(parentId) ?? []
    calls.push(call)
    this.byParent.set(parentId, calls)
    return call
  }

  calls(parentId: string): AgentCallType[] {
    return this.byParent.get(parentId) ?? []
  }

  async cancel(parentId: string, callId: string): Promise<AgentCallType> {
    if (!this.calls(parentId).some((call) => call.id === callId)) throw new Error(`no call ${callId}`)
    return this.finish(callId, 'cancelled', null, '用户取消了委派')
  }

  finish(callId: string, state: 'completed' | 'failed' | 'cancelled', result: string | null = null, error: string | null = null): AgentCallType {
    for (const calls of this.byParent.values()) {
      const at = calls.findIndex((call) => call.id === callId)
      if (at < 0) continue
      const call = calls[at]
      if (!call) break
      const next = AgentCall.parse({ ...call, state, result, error, updatedAt: Date.now() })
      calls[at] = next
      return next
    }
    throw new Error(`no call ${callId}`)
  }

  lastCall(): AgentCallType {
    const call = this.all.at(-1)
    if (!call) throw new Error('no call dispatched')
    return call
  }
}

function profileFor(target: string | DirectAgentCall): AgentProfile {
  const agent = typeof target === 'string' ? 'claude' : target.agent
  return AgentProfile.parse({
    id: typeof target === 'string' ? target : randomUUID(),
    name: typeof target === 'string' ? 'Saved agent' : agent,
    agent,
    model: typeof target === 'string' ? null : target.model ?? null,
    effort: typeof target === 'string' ? null : target.effort ?? null,
    modelProvider: typeof target === 'string' ? null : target.modelProvider ?? null,
    capability: typeof target === 'string' ? 'readOnly' : target.capability ?? 'readOnly',
    archivedAt: null,
    createdAt: 0,
    updatedAt: 0
  })
}

const stage = (id: string, patch: Partial<WorkflowStageType> = {}): WorkflowStageType =>
  WorkflowStage.parse({ id, name: id, agent: 'claude', promptTemplate: `do ${id}`, ...patch })

describe('WorkflowService', () => {
  let root: string
  let file: string
  let agents: FakeAgents
  let service: WorkflowService
  let emitted: WorkflowRun[]

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-workflow-'))
    file = path.join(root, 'antumi.db')
    agents = new FakeAgents()
    emitted = []
    service = new WorkflowService({ file, agents, pollMs: 2, emit: (run) => emitted.push(run) })
  })

  afterEach(() => {
    // 个别用例会在中途关闭主实例并另开实例验证重启，这里容忍重复关闭。
    try {
      service.close()
    } catch {
      // 已关闭。
    }
    rmSync(root, { recursive: true, force: true })
  })

  const waitRun = async (id: string, status: WorkflowRun['status']): Promise<WorkflowRun> => {
    await expect.poll(() => service.runs({ limit: 200 }).find((run) => run.id === id)?.status, { timeout: 3000, interval: 5 }).toBe(status)
    const run = service.runs({ limit: 200 }).find((candidate) => candidate.id === id)
    if (!run) throw new Error(`no run ${id}`)
    return run
  }

  const waitDispatched = async (count: number): Promise<void> => {
    await expect.poll(() => agents.dispatched.length, { timeout: 3000, interval: 5 }).toBe(count)
  }

  it('saves and lists definitions, and reads them after a restart', () => {
    const saved = service.save({
      name: '发布检查',
      description: '先审查再测试',
      inputs: [{ key: 'topic', label: '主题', default: '登录', required: false }],
      stages: [stage('review', { promptTemplate: '审查 {{topic}}' }), stage('test')]
    })
    expect(saved).toMatchObject({ name: '发布检查', stages: [{ id: 'review' }, { id: 'test' }] })
    expect(service.list()).toHaveLength(1)
    expect(service.list()[0]?.inputs[0]?.key).toBe('topic')

    // 新实例读同一个库，证明定义跨重启可见。
    const reopened = new WorkflowService({ file, agents, pollMs: 2 })
    expect(reopened.list()).toHaveLength(1)
    reopened.close()

    service.remove(saved.id)
    expect(service.list()).toHaveLength(0)
  })

  it('rejects duplicate stage ids and forward dependencies', () => {
    expect(() => service.save({ name: 'bad', stages: [stage('same'), stage('same')] }))
      .toThrow(expect.objectContaining({ reason: 'workflow-invalid' }))
    expect(() => service.save({ name: 'bad', stages: [stage('first', { dependsOn: ['second'] }), stage('second')] }))
      .toThrow(expect.objectContaining({ reason: 'workflow-invalid' }))
  })

  it('runs sequential stages in order and renders inputs plus earlier results', async () => {
    const workflow = service.save({
      name: '顺序',
      inputs: [{ key: 'topic', default: '登录', required: false }],
      stages: [
        stage('first', { promptTemplate: '审查 {{topic}}' }),
        stage('second', { promptTemplate: '基于 {{stage.first}}' })
      ]
    })
    const conversationId = randomUUID()
    const started = service.start(workflow.id, conversationId, {})
    await waitDispatched(1)
    expect(agents.dispatched[0]?.instruction).toBe('审查 登录')

    agents.finish(agents.lastCall().id, 'completed', 'first-result')
    await waitDispatched(2)
    expect(agents.dispatched[1]?.instruction).toBe('基于 first-result')

    agents.finish(agents.lastCall().id, 'completed', 'second-result')
    const run = await waitRun(started.id, 'completed')
    expect(run.results).toEqual({ first: 'first-result', second: 'second-result' })
    expect(run.stageRuns.map((each) => each.status)).toEqual(['completed', 'completed'])
    // 每次落库都会通知：派发、阶段完成、整次完成都应在广播序列里。
    expect(emitted.some((each) => each.id === started.id && each.status === 'completed')).toBe(true)
    expect(emitted.some((each) => each.stageRuns.some((stage) => stage.status === 'running'))).toBe(true)

    // 运行记录也跨重启可读。
    const reopened = new WorkflowService({ file, agents, pollMs: 2 })
    expect(reopened.runs({ workflowId: workflow.id, limit: 10 })).toHaveLength(1)
    reopened.close()
  })

  it('runs a parallel group together, then the next sequential stage', async () => {
    const workflow = service.save({
      name: '并行',
      stages: [
        stage('a', { promptTemplate: 'a' }),
        stage('b', { mode: 'parallel', promptTemplate: 'b' }),
        stage('c', { mode: 'parallel', promptTemplate: 'c' }),
        stage('d', { promptTemplate: 'd' })
      ]
    })
    expect(stageDependencies(workflow.stages)).toEqual(new Map([
      ['a', []],
      ['b', []],
      ['c', []],
      ['d', ['a', 'b', 'c']]
    ]))

    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(3)
    // a、b、c 同组并发派发，d 还在等待。
    expect(agents.dispatched.map((each) => each.instruction)).toEqual(['a', 'b', 'c'])
    const calls = agents.all.slice()
    for (const call of calls) agents.finish(call.id, 'completed', `done-${call.id}`)

    await waitDispatched(4)
    expect(agents.dispatched[3]?.instruction).toBe('d')
    agents.finish(agents.lastCall().id, 'completed', 'done-d')
    const run = await waitRun(started.id, 'completed')
    expect(run.stageRuns.map((each) => each.status)).toEqual(['completed', 'completed', 'completed', 'completed'])
  })

  it('pauses before a stage until the user approves', async () => {
    const workflow = service.save({
      name: '先审批',
      stages: [stage('deploy', { approval: 'before', promptTemplate: '发布' })]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    const paused = await waitRun(started.id, 'awaiting_approval')
    expect(paused.stageRuns[0]?.status).toBe('waiting_approval')
    expect(agents.dispatched).toHaveLength(0)

    const approved = service.approve(started.id, 'deploy', 'approve')
    expect(approved.status).toBe('running')
    await waitDispatched(1)
    agents.finish(agents.lastCall().id, 'completed', 'shipped')
    const done = await waitRun(started.id, 'completed')
    expect(done.results.deploy).toBe('shipped')
  })

  it('pauses after a stage until the user approves or rejects, keeping the result', async () => {
    const workflow = service.save({
      name: '后审批',
      stages: [stage('review', { approval: 'after', promptTemplate: '审查' })]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    agents.finish(agents.lastCall().id, 'completed', 'looks good')

    const paused = await waitRun(started.id, 'awaiting_approval')
    expect(paused.stageRuns[0]).toMatchObject({ status: 'waiting_approval', result: 'looks good' })

    // after 审批通过后该阶段即完成；单阶段工作流会同步收尾为 completed。
    service.approve(started.id, 'review', 'approve')
    const done = await waitRun(started.id, 'completed')
    expect(done.results.review).toBe('looks good')
  })

  it('keeps the result of an after-gate stage when the user rejects it', async () => {
    const workflow = service.save({ name: '后审批拒绝', stages: [stage('review', { approval: 'after' })] })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    agents.finish(agents.lastCall().id, 'completed', '如实报告风险')
    const paused = await waitRun(started.id, 'awaiting_approval')
    expect(paused.results.review).toBe('如实报告风险')

    const rejected = service.approve(started.id, 'review', 'reject', '不接受这个结论')
    expect(rejected.status).toBe('cancelled')
    expect(rejected.results.review).toBe('如实报告风险')
    expect(rejected.stageRuns[0]).toMatchObject({ status: 'cancelled', error: '不接受这个结论' })
  })

  it('cancels the run when the user rejects a paused stage', async () => {
    const workflow = service.save({
      name: '拒绝',
      stages: [stage('review', { approval: 'before' })]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitRun(started.id, 'awaiting_approval')
    const rejected = service.approve(started.id, 'review', 'reject', '不需要这一步')
    expect(rejected.status).toBe('cancelled')
    expect(rejected.stageRuns[0]).toMatchObject({ status: 'cancelled', error: '不需要这一步' })
    expect(agents.dispatched).toHaveLength(0)
  })

  it('stops on failure and never dispatches later stages', async () => {
    const workflow = service.save({
      name: '失败停止',
      stages: [stage('a'), stage('b'), stage('c')]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    agents.finish(agents.lastCall().id, 'completed', 'ok-a')
    await waitDispatched(2)
    agents.finish(agents.lastCall().id, 'failed', null, 'b 失败了')

    const run = await waitRun(started.id, 'failed')
    expect(agents.dispatched).toHaveLength(2)
    expect(run.error).toBe('b 失败了')
    expect(run.errors).toEqual([{ stageId: 'b', message: 'b 失败了' }])
    expect(run.stageRuns.map((each) => each.status)).toEqual(['completed', 'failed', 'pending'])
  })

  it('waits for a free delegation slot instead of failing the run', async () => {
    const workflow = service.save({
      name: '排队',
      stages: [stage('a'), stage('b', { mode: 'parallel' }), stage('c', { mode: 'parallel' })]
    })
    // 第一次派发先被 core 的并发上限拒绝，应回到 pending 而不是把运行判失败。
    agents.rejectNext = 'agent-call-limit'
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(2)
    for (const call of agents.all.slice()) agents.finish(call.id, 'completed', 'ok')
    await waitDispatched(3)
    agents.finish(agents.lastCall().id, 'completed', 'ok')
    await waitRun(started.id, 'completed')
  })

  it('can approve a paused run after a restart', async () => {
    const workflow = service.save({
      name: '重启审批',
      stages: [stage('go', { approval: 'before' })]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitRun(started.id, 'awaiting_approval')

    service.close()
    const restarted = new WorkflowService({ file, agents, pollMs: 2 })
    // 等待审批的运行不会被重启标记为失败，仍然可批准继续。
    expect(restarted.runs({ limit: 10 }).find((run) => run.id === started.id)?.status).toBe('awaiting_approval')
    restarted.approve(started.id, 'go', 'approve')
    await expect.poll(() => agents.dispatched.length, { timeout: 3000, interval: 5 }).toBe(1)
    agents.finish(agents.lastCall().id, 'completed', 'resumed')
    await expect.poll(() => restarted.runs({ limit: 10 }).find((run) => run.id === started.id)?.status, { timeout: 3000, interval: 5 }).toBe('completed')
    restarted.close()
  })

  it('cancels a parallel sibling when one stage fails', async () => {
    const workflow = service.save({
      name: '并行失败',
      stages: [stage('a'), stage('b', { mode: 'parallel' })]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(2)
    const [first, second] = agents.all
    if (!first || !second) throw new Error('expected two calls')
    agents.finish(first.id, 'failed', null, 'a 失败')

    const run = await waitRun(started.id, 'failed')
    const sibling = agents.calls(run.conversationId).find((call) => call.id === second.id)
    expect(sibling?.state).toBe('cancelled')
    expect(run.stageRuns.find((each) => each.stageId === 'b')?.status).toBe('cancelled')
  })

  it('passes agent, model, permission and worktree choices to the real delegation', async () => {
    const workflow = service.save({
      name: '阶段选项',
      stages: [stage('build', {
        agent: 'codex',
        model: 'gpt-5',
        effort: 'high',
        modelProvider: 'openrouter',
        permission: 'develop',
        workspace: 'worktree'
      })]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    expect(agents.dispatched[0]).toMatchObject({
      workspace: 'worktree',
      target: {
        agent: 'codex',
        model: 'gpt-5',
        effort: 'high',
        modelProvider: 'openrouter',
        capability: 'develop'
      }
    })
    agents.finish(agents.lastCall().id, 'completed', 'built')
    const run = await waitRun(started.id, 'completed')
    expect(run.results.build).toBe('built')
  })

  it('turns a provider failure into an actionable failed stage, not a success', async () => {
    const workflow = service.save({ name: '提供方失败', stages: [stage('work')] })
    agents.rejectNext = 'agent-quota-exhausted'
    agents.rejectMessage = '提供方额度已用完'
    const started = service.start(workflow.id, randomUUID(), {})
    const run = await waitRun(started.id, 'failed')
    expect(agents.dispatched).toHaveLength(0)
    expect(run.stageRuns[0]).toMatchObject({ status: 'failed', error: '提供方额度已用完' })
    expect(run.results).toEqual({})
    expect(run.error).toBe('提供方额度已用完')
  })

  it('does not mark a stage completed when the agent returned no result', async () => {
    const workflow = service.save({ name: '空结果', stages: [stage('work')] })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    agents.finish(agents.lastCall().id, 'completed', null)
    const run = await waitRun(started.id, 'failed')
    expect(run.stageRuns[0]).toMatchObject({ status: 'failed', error: '阶段完成但没有返回结果' })
    expect(run.results).toEqual({})
  })

  it('retries a failed stage with a fresh delegation reference and attempt count', async () => {
    const workflow = service.save({ name: '重试', stages: [stage('work')] })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    agents.finish(agents.lastCall().id, 'failed', null, '第一次失败')
    await waitRun(started.id, 'failed')

    const retried = service.retry(started.id, 'work')
    expect(retried.status).toBe('running')
    expect(retried.stageRuns[0]).toMatchObject({ status: 'pending', attempt: 1, error: null })
    await waitDispatched(2)
    expect(agents.dispatched[1]?.ref).toMatch(/workflow:.+:work#1$/)
    agents.finish(agents.lastCall().id, 'completed', '第二次成功')

    const done = await waitRun(started.id, 'completed')
    expect(done.stageRuns[0]).toMatchObject({ status: 'completed', attempt: 1, result: '第二次成功' })
  })

  it('resumes a cancelled run from persisted stages and re-asks before gates', async () => {
    const workflow = service.save({
      name: '恢复取消',
      stages: [stage('first'), stage('second', { approval: 'before' })]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    const cancelled = service.cancel(started.id)
    expect(cancelled.status).toBe('cancelled')
    await expect.poll(() => agents.calls(cancelled.conversationId).every((call) => call.state === 'cancelled'), { timeout: 3000, interval: 5 }).toBe(true)

    const resumed = service.resume(started.id)
    expect(resumed.status).toBe('running')
    await waitDispatched(2)
    expect(agents.dispatched[1]?.ref).toMatch(/workflow:.+:first#1$/)
    agents.finish(agents.lastCall().id, 'completed', 'first again')
    const waiting = await waitRun(started.id, 'awaiting_approval')
    expect(waiting.stageRuns.find((each) => each.stageId === 'second')).toMatchObject({ approvedAt: null, status: 'waiting_approval' })

    service.approve(started.id, 'second', 'approve')
    await waitDispatched(3)
    agents.finish(agents.lastCall().id, 'completed', 'second done')
    const done = await waitRun(started.id, 'completed')
    expect(done.results).toEqual({ first: 'first again', second: 'second done' })
  })

  it('recovers a running stage after restart without dispatching it again', async () => {
    const workflow = service.save({ name: '重启恢复', stages: [stage('work')] })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    await expect.poll(() => service.runs({ limit: 10 }).find((run) => run.id === started.id)?.stageRuns[0]?.callId, { timeout: 3000, interval: 5 }).not.toBeNull()

    service.close()
    const restarted = new WorkflowService({ file, agents, pollMs: 2 })
    // 新进程先接管原 callId，等原委派结束后落定，不会重新派发。
    await expect.poll(() => restarted.runs({ limit: 10 }).find((run) => run.id === started.id)?.stageRuns[0]?.status, { timeout: 3000, interval: 5 }).toBe('running')
    agents.finish(agents.lastCall().id, 'completed', 'survived restart')
    await expect.poll(
      () => restarted.runs({ limit: 10 }).find((run) => run.id === started.id)?.status,
      { timeout: 3000, interval: 5 }
    ).toBe('completed')
    const done = restarted.runs({ limit: 10 }).find((run) => run.id === started.id)
    expect(done?.results.work).toBe('survived restart')
    expect(agents.dispatched).toHaveLength(1)
    restarted.close()
  })

  it('adopts a completed stage after restart and continues with the next stage', async () => {
    const workflow = service.save({ name: '收下完成结果', stages: [stage('first'), stage('second')] })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(1)
    await expect.poll(() => service.runs({ limit: 10 }).find((run) => run.id === started.id)?.stageRuns[0]?.callId, { timeout: 3000, interval: 5 }).not.toBeNull()
    // 结果已写入委派，但工作流还没轮询到就重启；恢复时应直接采用，不重跑。
    agents.finish(agents.lastCall().id, 'completed', 'completed before restart')
    service.close()

    const restarted = new WorkflowService({ file, agents, pollMs: 2 })
    await expect.poll(() => agents.dispatched.length, { timeout: 3000, interval: 5 }).toBe(2)
    expect(agents.dispatched[1]?.instruction).toBe('do second')
    agents.finish(agents.lastCall().id, 'completed', 'second done')
    await expect.poll(
      () => restarted.runs({ limit: 10 }).find((run) => run.id === started.id)?.status,
      { timeout: 3000, interval: 5 }
    ).toBe('completed')
    const done = restarted.runs({ limit: 10 }).find((run) => run.id === started.id)
    expect(done?.results).toEqual({ first: 'completed before restart', second: 'second done' })
    expect(agents.dispatched).toHaveLength(2)
    restarted.close()
  })

  it('cancels a single running stage and cancels its persisted workers', async () => {
    const workflow = service.save({
      name: '取消阶段',
      stages: [stage('a'), stage('b', { mode: 'parallel' })]
    })
    const started = service.start(workflow.id, randomUUID(), {})
    await waitDispatched(2)
    const cancelled = service.cancelStage(started.id, 'a')
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.stageRuns.map((each) => each.status)).toEqual(['cancelled', 'cancelled'])
    await expect.poll(() => agents.calls(cancelled.conversationId).every((call) => call.state === 'cancelled'), { timeout: 3000, interval: 5 }).toBe(true)
  })
})
