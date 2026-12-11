import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CoreEndpoint, connectRpc, coreUrl, type RpcConnection, type WorkflowRun, type WorkflowRunStatus } from '@antumi/protocol'

// 真实 core + 真实 WebSocket RPC 的端到端验收。只有显式设置 ANTUMI_WORKFLOW_E2E=1 才运行，
// 以免普通测试每次都拉起一个 core。Agent 执行由 main 在 ANTUMI_WORKFLOW_FAKE_AGENTS=1 下
// 注入的 fake agentCalls 承担，因此不会产生真实模型调用。
const enabled = process.env.ANTUMI_WORKFLOW_E2E === '1'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => boolean | Promise<boolean>, timeout = 30_000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await check()) return
    await wait(100)
  }
  throw new Error('timed out waiting for the expected state')
}

describe.skipIf(!enabled)('workflow RPC end to end', () => {
  let home: string
  let project: string
  let child: ChildProcess
  let rpc: RpcConnection
  let output = ''

  beforeAll(async () => {
    home = mkdtempSync(path.join(os.tmpdir(), 'antumi-workflow-rpc-'))
    project = path.join(home, 'project')
    mkdirSync(project)
    const loader = new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).href
    const entry = fileURLToPath(new URL('./main.ts', import.meta.url))
    child = spawn(process.execPath, ['--import', loader, entry], {
      cwd: path.dirname(entry),
      env: {
        ...process.env,
        ANTUMI_HOME: home,
        ANTUMI_WORKFLOW_FAKE_AGENTS: '1',
        ANTUMI_WORKFLOW_FAKE_AGENT_DELAY_MS: '2500'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString() })

    const endpointFile = path.join(home, 'core.json')
    await until(() => existsSync(endpointFile), 90_000)
    const endpoint = CoreEndpoint.parse(JSON.parse(readFileSync(endpointFile, 'utf8')))
    rpc = await connectRpc(coreUrl(endpoint))
  }, 120_000)

  afterAll(async () => {
    rpc?.close()
    if (!child) return
    if (child.exitCode === null) child.kill('SIGKILL')
    await once(child, 'close').catch(() => {})
    rmSync(home, { recursive: true, force: true })
  })

  const latest = (runId: string): Promise<WorkflowRun | undefined> =>
    rpc.call('workflows.runs', { limit: 200 }).then((runs) => runs.find((run) => run.id === runId))

  it('advertises the workflows feature over the real core', () => {
    expect(rpc.features).toContain('workflows')
  })

  it('saves, starts, pauses for approval and completes a workflow', async () => {
    const conversation = await rpc.call('conversations.create', {
      agent: 'claude',
      projectPaths: [project],
      allowBypass: false,
      deferStart: true
    })
    const workflow = await rpc.call('workflows.save', {
      name: 'E2E 审批',
      description: '真实 core 与 fake agentCalls',
      inputs: [{ key: 'topic', label: '主题', default: '登录', required: false }],
      stages: [{
        id: 'review',
        name: '审查',
        agent: 'claude',
        profileId: null,
        promptTemplate: '审查 {{topic}}',
        mode: 'sequential',
        approval: 'before',
        dependsOn: []
      }]
    })
    expect((await rpc.call('workflows.list', {})).some((each) => each.id === workflow.id)).toBe(true)

    const seen = new Map<string, Set<WorkflowRunStatus>>()
    const off = rpc.on('workflows.changed', ({ run }) => {
      const statuses = seen.get(run.id) ?? new Set<WorkflowRunStatus>()
      statuses.add(run.status)
      seen.set(run.id, statuses)
    })
    const start = await rpc.call('workflows.start', {
      workflowId: workflow.id,
      conversationId: conversation.id,
      inputs: { topic: '登录' }
    })
    try {
      await until(async () => (await latest(start.id))?.status === 'awaiting_approval')
      // 审批前不应派发 Agent。
      const paused = await latest(start.id)
      expect(paused?.stageRuns[0]).toMatchObject({ status: 'waiting_approval', callId: null })

      await rpc.call('workflows.approve', { runId: start.id, stageId: 'review', decision: 'approve' })
      await until(async () => (await latest(start.id))?.status === 'completed', 60_000)
      const done = await latest(start.id)
      expect(done?.stageRuns[0]?.status).toBe('completed')
      expect(done?.results.review).toContain('fake result')
      // 通知确实经过真实 WebSocket 到达客户端。
      expect(seen.get(start.id)?.has('awaiting_approval')).toBe(true)
      expect(seen.get(start.id)?.has('completed')).toBe(true)
    } finally {
      off()
    }
  }, 90_000)

  it('retries a cancelled stage through the real RPC and completes it', async () => {
    const conversation = await rpc.call('conversations.create', {
      agent: 'claude',
      projectPaths: [project],
      allowBypass: false,
      deferStart: true
    })
    const workflow = await rpc.call('workflows.save', {
      name: 'E2E 重试',
      description: '取消后重试同一个阶段',
      inputs: [],
      stages: [{
        id: 'work',
        name: '执行',
        agent: 'claude',
        profileId: null,
        promptTemplate: '执行',
        mode: 'sequential',
        approval: 'none',
        dependsOn: []
      }]
    })
    const start = await rpc.call('workflows.start', { workflowId: workflow.id, conversationId: conversation.id, inputs: {} })
    await until(async () => (await latest(start.id))?.stageRuns[0]?.status === 'running')
    await rpc.call('workflows.cancel', { runId: start.id })
    await until(async () => (await latest(start.id))?.stageRuns[0]?.status === 'cancelled')
    // 取消写入运行记录后，底层委派的停止是异步的；等它落定再重试，避免撞上仍在执行的旧委派。
    await until(async () => (await rpc.call('agentCalls.list', { id: conversation.id })).every((call) => call.state === 'cancelled'))

    const retried = await rpc.call('workflows.retry', { runId: start.id, stageId: 'work' })
    expect(retried.status).toBe('running')
    expect(retried.stageRuns[0]?.attempt).toBe(1)
    await until(async () => (await latest(start.id))?.status === 'completed', 60_000)
    expect((await latest(start.id))?.results.work).toContain('fake result')
  }, 90_000)

  it('cancels a running workflow through the real RPC', async () => {
    const conversation = await rpc.call('conversations.create', {
      agent: 'claude',
      projectPaths: [project],
      allowBypass: false,
      deferStart: true
    })
    const workflow = await rpc.call('workflows.save', {
      name: 'E2E 取消',
      inputs: [],
      stages: [{
        id: 'work',
        name: '执行',
        agent: 'claude',
        profileId: null,
        promptTemplate: '执行',
        mode: 'sequential',
        approval: 'none',
        dependsOn: []
      }]
    })
    const start = await rpc.call('workflows.start', { workflowId: workflow.id, conversationId: conversation.id, inputs: {} })
    await until(async () => (await latest(start.id))?.stageRuns[0]?.status === 'running')
    const cancelled = await rpc.call('workflows.cancel', { runId: start.id })
    expect(cancelled.status).toBe('cancelled')
    expect((await latest(start.id))?.stageRuns[0]?.status).toBe('cancelled')
  }, 60_000)
})
