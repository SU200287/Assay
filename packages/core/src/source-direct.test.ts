import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AutoInvestigationConfig, type SourceIssue, type Task } from '@antumi/protocol'
import { Rejection } from './rejection'
import { SourceInvestigationService, type InvestigationSnapshot } from './source-investigation-service'
import { SourceInvestigationStore, type InvestigationRun } from './source-investigation-store'
import { TaskStore } from './task-store'

const issue = (key: string, overrides: Partial<SourceIssue> = {}): SourceIssue => ({
  key, title: `Task ${key}`, url: `https://zentao.test/task/${key}`, status: '未开始', statusCategory: 'todo', type: '任务', priority: null, updatedAt: 0,
  scope: { id: 'p1', name: 'Orca' }, ...overrides
})

const directConfig = (overrides: Partial<AutoInvestigationConfig> = {}): AutoInvestigationConfig => AutoInvestigationConfig.parse({
  enabled: true, mode: 'direct', agent: 'claude', projectMappings: [], ...overrides
})

describe('direct source pickup', () => {
  let dir: string
  let database: string
  let taskStore: TaskStore
  let store: SourceInvestigationStore
  let service: SourceInvestigationService
  let clock: number
  let issues: SourceIssue[]
  let handled: Set<string>
  let projects: string[]
  let views: Map<string, Task>
  let directCalls: Array<{ run: InvestigationRun; project: string }>
  let runCalls: string[]
  let startFailures: string[]
  let createFailure: Error | null

  const snapshot = (): InvestigationSnapshot => ({
    provider: 'demo', instance: 'default', binding: 'binding-1', scope: 'scope-1',
    issues, handled, healthy: true, refreshedAt: clock
  })

  function makeService(): void {
    store = new SourceInvestigationStore(database)
    service = new SourceInvestigationService(store, {
      snapshot: () => snapshot(),
      validate: async () => {},
      available: () => null,
      capacity: () => true,
      getConversation: () => null,
      idle: () => false,
      receipt: () => null,
      launch: async () => { throw new Error('direct runs must not open an analysis conversation') },
      retry: async () => { throw new Error('direct runs must not retry an analysis conversation') },
      changed: () => {},
      projects: () => projects,
      directTask: (id) => views.get(id) ?? null,
      directStart: async (run, project, link) => {
        directCalls.push({ run, project })
        if (createFailure) { const failure = createFailure; createFailure = null; throw failure }
        const task = taskStore.create(run.title, {
          details: 'direct task',
          agent: run.config?.agent ?? 'claude',
          repos: [{ path: project, worktreePath: null, branch: null, startRef: null, start: null, reference: false }],
          source: { provider: 'demo', instance: 'default', name: 'Demo', key: run.key, url: run.url },
          sourceSnapshot: { markdown: `# ${run.key}`, fetchedAt: clock, images: [] },
          sourceAutomation: { mode: 'direct', at: clock }
        }, link([run.key]))
        const view = { ...task, conversationId: null }
        views.set(task.id, view)
        return view
      },
      directRun: async (task) => {
        runCalls.push(task.id)
        const failure = startFailures.shift()
        if (failure) throw new Rejection(failure)
        const view = { ...views.get(task.id)!, status: 'running' as const, conversationId: randomUUID() }
        views.set(task.id, view)
        return view
      }
    }, () => clock)
    service.reconciled()
  }

  async function discover(): Promise<void> {
    service.accept(snapshot())
    await service.tick()
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-direct-'))
    database = path.join(dir, 'antumi.db')
    taskStore = new TaskStore(database)
    clock = 1_000_000
    issues = [issue('T-1')]
    handled = new Set()
    projects = ['C:/work/Orca']
    views = new Map()
    directCalls = []
    runCalls = []
    startFailures = []
    createFailure = null
    makeService()
  })

  afterEach(async () => {
    if (service) { service.suspend(); await service.stop() }
    taskStore.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('baselines existing issues, then opens and starts a task in the project matched by name', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    expect(directCalls).toHaveLength(0)

    issues.push(issue('T-2'))
    await discover()
    expect(directCalls).toHaveLength(1)
    expect(directCalls[0]?.project).toBe('C:/work/Orca')
    expect(runCalls).toHaveLength(1)
    const run = store.runs().find((entry) => entry.key === 'T-2')!
    expect(run).toMatchObject({ key: 'T-2', status: 'running', mode: 'direct', directProject: 'C:/work/Orca', directStartedAt: clock })
    expect(run.conversationId).toMatch(/^[0-9a-f-]{36}$/)
    const task = taskStore.get(run.directTaskId!)!
    expect(task).toMatchObject({ title: 'Task T-2', agent: 'claude', source: { provider: 'demo', key: 'T-2' }, sourceAutomation: { mode: 'direct', at: clock } })
    expect(task.repos.map((repo) => repo.path)).toEqual(['C:/work/Orca'])
    expect(service.issue('demo', 'default', 'T-2')).toMatchObject({ status: 'running', mode: 'direct' })

    // Completing the task marks the run complete.
    views.set(run.directTaskId!, { ...views.get(run.directTaskId!)!, status: 'done' })
    await service.tick()
    expect(store.run(run.id)?.status).toBe('completed')
  })

  it('never claims an issue this app already opened a task for, across refreshes and restarts', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    issues.push(issue('T-2'))
    await discover()
    expect(directCalls).toHaveLength(1)

    // A later poll sees the still-open tracker issue again: it is not picked up again.
    issues = [issue('T-1'), issue('T-2')]
    await discover()
    expect(directCalls).toHaveLength(1)
    expect(taskStore.list()).toHaveLength(1)

    // A restart with the same database keeps the ledger; only a new issue is claimed.
    service.suspend()
    await service.stop()
    makeService()
    issues = [issue('T-1'), issue('T-2'), issue('T-3')]
    await discover()
    expect(directCalls.map((call) => call.run.key)).toEqual(['T-2', 'T-3'])
    expect(taskStore.list()).toHaveLength(2)
  })

  it('still claims a new issue whose tracker status is already in progress', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    issues.push(issue('T-2', { status: '进行中', statusCategory: 'doing' }))
    await discover()
    expect(directCalls.map((call) => call.run.key)).toEqual(['T-2'])
  })

  it('uses explicit project mappings by tracker project name', async () => {
    await service.save('demo', 'default', directConfig({ projectMappings: [{ scopeName: '禅道项目', projectPath: 'D:/code/mapped' }] }))
    await discover()
    issues.push(issue('T-2', { scope: { id: 'p9', name: '禅道项目' } }))
    await discover()
    expect(directCalls[0]?.project).toBe('D:/code/mapped')
  })

  it('leaves an unmatched project waiting, then retries with the updated mapping', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    issues.push(issue('T-2', { scope: { id: 'p9', name: '未登记项目' } }))
    await discover()
    expect(directCalls).toHaveLength(0)
    const run = store.runs().find((entry) => entry.key === 'T-2')!
    expect(run).toMatchObject({ status: 'skipped', reason: 'project-unmatched', canRetry: true })
    expect(service.list('demo', 'default', undefined, 10).items[0]?.reason).toBe('project-unmatched')

    await service.save('demo', 'default', directConfig({ projectMappings: [{ scopeName: '未登记项目', projectPath: 'C:/work/Orca' }] }))
    await service.retry(run.id)
    await service.tick()
    expect(directCalls).toHaveLength(1)
    expect(directCalls[0]?.project).toBe('C:/work/Orca')
    expect(store.run(run.id)?.status).toBe('running')
  })

  it('does not guess between local folders with the same name', async () => {
    const secondDir = mkdtempSync(path.join(os.tmpdir(), 'antumi-direct-ambiguous-'))
    const secondTasks = new TaskStore(path.join(secondDir, 'antumi.db'))
    const secondStore = new SourceInvestigationStore(path.join(secondDir, 'antumi.db'))
    const secondIssues: SourceIssue[] = []
    const second = new SourceInvestigationService(secondStore, {
      snapshot: () => ({ provider: 'demo', instance: 'default', binding: 'b', scope: 's', issues: secondIssues, handled: new Set(), healthy: true, refreshedAt: clock }),
      validate: async () => {}, available: () => null, capacity: () => true, getConversation: () => null, idle: () => false, receipt: () => null,
      launch: async () => {}, retry: async () => {}, changed: () => {},
      projects: () => ['C:/a/Orca', 'D:/b/orca'],
      directTask: () => null,
      directStart: async () => { throw new Error('must not start an ambiguous project') },
      directRun: async (task) => task
    }, () => clock)
    try {
      second.reconciled()
      await second.save('demo', 'default', directConfig())
      secondIssues.push(issue('T-2'))
      second.accept({ provider: 'demo', instance: 'default', binding: 'b', scope: 's', issues: secondIssues, handled: new Set(), healthy: true, refreshedAt: clock })
      await second.tick()
      expect(secondStore.runs()[0]).toMatchObject({ key: 'T-2', status: 'skipped', reason: 'project-ambiguous', canRetry: true })
    } finally {
      second.suspend()
      await second.stop()
      secondTasks.close()
      rmSync(secondDir, { recursive: true, force: true })
    }
  })

  it('resumes starting a pending direct task after a restart without opening another task', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    startFailures = ['run-in-progress']
    issues.push(issue('T-2'))
    await discover()
    const run = store.runs().find((entry) => entry.key === 'T-2')!
    const taskId = run.directTaskId!
    expect(run).toMatchObject({ status: 'retry-wait', reason: 'run-in-progress' })
    expect(taskStore.list()).toHaveLength(1)
    expect(views.get(taskId)?.status).toBe('pending')

    // 软件重启：开关仍开着，待启动的任务接着启动，不新建任务。
    service.suspend()
    await service.stop()
    makeService()
    const startsBefore = runCalls.length
    clock += 60_000
    await service.tick()
    expect(directCalls).toHaveLength(1)
    expect(taskStore.list()).toHaveLength(1)
    expect(runCalls).toHaveLength(startsBefore + 1)
    expect(store.run(run.id)).toMatchObject({ status: 'running', directTaskId: taskId })
  })

  it('skips issues with Word or Excel attachments reported by the tracker', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    issues.push(
      issue('T-2', { attachments: [{ name: '需求说明.docx' }] }),
      issue('T-3', { attachments: [{ name: '工时统计.XLSX' }] }),
      issue('T-4', { attachments: [{ name: '截图.png' }] })
    )
    await discover()
    expect(directCalls.map((call) => call.run.key)).toEqual(['T-4'])
    expect(taskStore.list()).toHaveLength(1)
    expect(store.runs().find((entry) => entry.key === 'T-2')).toMatchObject({ status: 'skipped', reason: 'office-attachment', canRetry: false })
    expect(store.runs().find((entry) => entry.key === 'T-3')).toMatchObject({ status: 'skipped', reason: 'office-attachment', canRetry: false })
  })

  it('skips a task when its fetched detail reports a Word or Excel attachment', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    createFailure = new Rejection('source-office-attachment', '事项包含 Word/Excel 附件「需求.docx」，已跳过')
    issues.push(issue('T-2'))
    await discover()
    expect(directCalls).toHaveLength(1)
    expect(taskStore.list()).toHaveLength(0)
    expect(store.runs().find((entry) => entry.key === 'T-2')).toMatchObject({ status: 'skipped', reason: 'office-attachment', canRetry: false })
  })

  it('skips issues already handled by an imported task without opening another', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    handled = new Set(['T-2'])
    issues.push(issue('T-2'))
    await discover()
    expect(directCalls).toHaveLength(0)
    expect(store.runs()[0]).toMatchObject({ key: 'T-2', status: 'skipped', reason: 'already-handled' })
  })

  it('waits for agent capacity and starts the same task once it is free, without creating another', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    startFailures = ['agent-capacity']
    issues.push(issue('T-2'))
    await discover()
    expect(directCalls).toHaveLength(1)
    expect(taskStore.list()).toHaveLength(1)
    const run = store.runs().find((entry) => entry.key === 'T-2')!
    expect(run).toMatchObject({ status: 'retry-wait', reason: 'agent-capacity', canRetry: false })
    expect(run.directTaskId).toBeTruthy()

    clock += 60_000
    await service.tick()
    expect(directCalls).toHaveLength(1)
    expect(runCalls).toEqual([run.directTaskId, run.directTaskId])
    expect(store.run(run.id)?.status).toBe('running')
    expect(taskStore.list()).toHaveLength(1)
  })

  it('fails visibly and retries a creation error without duplicating the task', async () => {
    await service.save('demo', 'default', directConfig())
    await discover()
    createFailure = new Rejection('missing-repo', '项目不存在')
    issues.push(issue('T-2'))
    await discover()
    expect(directCalls).toHaveLength(1)
    expect(taskStore.list()).toHaveLength(0)
    const run = store.runs().find((entry) => entry.key === 'T-2')!
    expect(run).toMatchObject({ status: 'failed', reason: 'missing-repo', canRetry: true })
    // A project error is fatal to the attempt: a retry is the user's to ask for.
    clock += 60 * 60_000
    await service.tick()
    expect(directCalls).toHaveLength(1)

    await service.retry(run.id)
    await service.tick()
    expect(directCalls).toHaveLength(2)
    expect(taskStore.list()).toHaveLength(1)
    expect(store.run(run.id)?.status).toBe('running')
  })
})
