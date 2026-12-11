import { describe, expect, it } from 'vitest'
import { Task, type ChatItem, type TaskCheck, type TaskRepo } from '@antumi/protocol'
import { TurnEvidenceRecorder, type EvidenceRevision } from './turn-evidence'

function repo(path: string, worktreePath: string | null, extra: Partial<TaskRepo> = {}): TaskRepo {
  return { path, worktreePath, branch: 'assay/task', startRef: null, start: null, ...extra }
}

function task(repos: TaskRepo[]): Task {
  return Task.parse({
    id: 'task-1',
    title: 'Evidence',
    details: '',
    status: 'running',
    repos,
    dependsOn: [],
    agent: 'claude',
    createdAt: 1,
    updatedAt: 1
  })
}

function revisions(initial: Record<string, EvidenceRevision>) {
  const current = new Map(Object.entries(initial))
  return {
    current,
    revisionOf: async (dir: string): Promise<EvidenceRevision> =>
      current.get(dir) ?? { head: null, diffHash: null }
  }
}

const edit = {
  id: 'tool:edit',
  stageId: 'stage-1',
  revision: 1,
  at: 120,
  kind: 'tool',
  name: 'Edit',
  title: 'src/a.ts',
  input: null,
  status: 'done',
  output: null,
  diffs: [{ path: '/wt/app/src/a.ts', change: 'update', patch: '@@\n+one\n-old' }]
} satisfies ChatItem

const shot = {
  id: 'tool:shot',
  stageId: 'stage-1',
  revision: 1,
  at: 130,
  kind: 'tool',
  name: 'antumi.browser_screenshot',
  title: 'Screenshot',
  input: null,
  status: 'done',
  output: null,
  diffs: [],
  images: [{ id: 'image-a', width: 800, height: 600 }]
} satisfies ChatItem

const otherStageEdit = {
  ...edit,
  id: 'tool:later',
  stageId: 'stage-2',
  diffs: [{ path: '/wt/app/src/later.ts', change: 'add' as const, patch: '@@\n+later' }]
} satisfies ChatItem

const turn = {
  id: 'turn:new',
  stageId: 'stage-1',
  revision: 1,
  at: 140,
  kind: 'turn',
  state: 'completed',
  error: null,
  durationMs: 1000
} satisfies ChatItem

function check(overrides: Partial<TaskCheck> = {}): TaskCheck {
  return {
    id: 'check-1',
    taskId: 'task-1',
    command: 'pnpm test',
    cwd: '/wt/app',
    exitCode: 0,
    durationMs: 500,
    output: '',
    head: 'bbb',
    diffHash: 'd2',
    status: 'passed',
    summary: null,
    baseline: null,
    createdAt: 150,
    ...overrides
  }
}

describe('TurnEvidenceRecorder', () => {
  it('captures the before revision at begin and the after revision at settle', async () => {
    const fake = revisions({ '/wt/app': { head: 'aaa', diffHash: 'd1' } })
    const recorder = new TurnEvidenceRecorder(fake.revisionOf)
    const current = task([repo('/repo/app', '/wt/app')])
    recorder.begin(current, 'conv-1', 100, 'turn:old')
    // 开始之后工作区才被 Agent 改动：结束时应读到新版本，before 仍是开始时的版本。
    fake.current.set('/wt/app', { head: 'bbb', diffHash: 'd2' })

    const evidence = await recorder.settle({
      task: current,
      conversationId: 'conv-1',
      stageId: 'stage-1',
      turn: { id: turn.id, state: turn.state },
      items: [edit, shot, otherStageEdit, turn],
      checks: [check()],
      settledAt: 200
    })

    expect(evidence).toMatchObject({
      taskId: 'task-1',
      conversationId: 'conv-1',
      stageId: 'stage-1',
      turnId: 'turn:new',
      state: 'completed',
      startedAt: 100,
      settledAt: 200
    })
    expect(evidence?.repos).toEqual([
      { path: '/repo/app', worktreePath: '/wt/app', beforeHead: 'aaa', beforeDiffHash: 'd1', afterHead: 'bbb', afterDiffHash: 'd2' }
    ])
    // 只取本 stage 的 diff，不把另一个 stage 的改动混进这一轮。
    expect(evidence?.files).toEqual([
      { path: '/wt/app/src/a.ts', project: '/repo/app', change: 'update', additions: 1, deletions: 1 }
    ])
    expect(evidence?.screenshots.map((image) => image.id)).toEqual(['image-a'])
    expect(evidence?.checks.map((each) => each.id)).toEqual(['check-1'])
  })

  it('marks the evidence and its passed checks stale when the workspace moved after the turn', async () => {
    const fake = revisions({ '/wt/app': { head: 'aaa', diffHash: 'd1' } })
    const recorder = new TurnEvidenceRecorder(fake.revisionOf)
    const current = task([repo('/repo/app', '/wt/app')])
    recorder.begin(current, 'conv-1', 100, null)
    fake.current.set('/wt/app', { head: 'bbb', diffHash: 'd2' })
    await recorder.settle({
      task: current,
      conversationId: 'conv-1',
      stageId: 'stage-1',
      turn: { id: turn.id, state: turn.state },
      items: [edit],
      checks: [check()],
      settledAt: 200
    })

    const fresh = await recorder.list('task-1', [check()])
    expect(fresh[0]?.staleReason).toBeNull()
    expect(fresh[0]?.checks[0]?.status).toBe('passed')

    // 回合结束后用户又改了工作区：同一份证据不能再代表当前状态。
    fake.current.set('/wt/app', { head: 'ccc', diffHash: 'd3' })
    const stale = await recorder.list('task-1', [check()])
    expect(stale[0]?.staleReason).toContain('/repo/app')
    expect(stale[0]?.checks[0]?.status).toBe('stale')
  })

  it('keeps a record when the turn had no files, screenshots or checks', async () => {
    const fake = revisions({ '/wt/app': { head: 'aaa', diffHash: 'd1' } })
    const recorder = new TurnEvidenceRecorder(fake.revisionOf)
    const current = task([repo('/repo/app', '/wt/app')])
    recorder.begin(current, 'conv-1', 100, null)
    const evidence = await recorder.settle({
      task: current,
      conversationId: 'conv-1',
      stageId: 'stage-1',
      turn: { id: turn.id, state: turn.state },
      items: [turn],
      checks: [],
      settledAt: 200
    })

    expect(evidence).not.toBeNull()
    expect(evidence?.files).toEqual([])
    expect(evidence?.screenshots).toEqual([])
    expect(evidence?.checks).toEqual([])
    expect(evidence?.repos[0]).toMatchObject({ beforeHead: 'aaa', afterHead: 'aaa' })
  })

  it('records no evidence for a turn it never saw begin, or an old idle event', async () => {
    const fake = revisions({ '/wt/app': { head: 'aaa', diffHash: 'd1' } })
    const recorder = new TurnEvidenceRecorder(fake.revisionOf)
    const current = task([repo('/repo/app', '/wt/app')])

    const unobserved = await recorder.settle({
      task: current,
      conversationId: 'conv-1',
      stageId: 'stage-1',
      turn: { id: turn.id, state: turn.state },
      items: [edit],
      checks: [check()],
      settledAt: 200
    })
    expect(unobserved).toBeNull()
    expect(await recorder.list('task-1', [check()])).toEqual([])

    // begin 记录了上一轮的 id；同一轮旧的空闲事件不能用来落证据。
    recorder.begin(current, 'conv-1', 100, 'turn:old')
    const oldIdle = await recorder.settle({
      task: current,
      conversationId: 'conv-1',
      stageId: 'stage-1',
      turn: { id: 'turn:old', state: 'completed' },
      items: [],
      checks: [],
      settledAt: 200
    })
    expect(oldIdle).toBeNull()
    expect(recorder.hasPending('conv-1')).toBe(false)
  })

  it('keeps only checks recorded between the turn start and settle', async () => {
    const fake = revisions({ '/wt/app': { head: 'aaa', diffHash: 'd1' } })
    const recorder = new TurnEvidenceRecorder(fake.revisionOf)
    const current = task([repo('/repo/app', '/wt/app')])
    recorder.begin(current, 'conv-1', 100, null)
    const evidence = await recorder.settle({
      task: current,
      conversationId: 'conv-1',
      stageId: 'stage-1',
      turn: { id: turn.id, state: turn.state },
      items: [turn],
      checks: [
        check({ id: 'check-before', createdAt: 90 }),
        check({ id: 'check-during', createdAt: 120 }),
        check({ id: 'check-after', createdAt: 210 })
      ],
      settledAt: 200
    })

    expect(evidence?.checks.map((each) => each.id)).toEqual(['check-during'])
  })

  it('ignores reference projects and repos without a worktree', async () => {
    const fake = revisions({ '/wt/app': { head: 'aaa', diffHash: 'd1' } })
    const recorder = new TurnEvidenceRecorder(fake.revisionOf)
    const current = task([
      repo('/repo/app', '/wt/app'),
      repo('/repo/ref', '/repo/ref', { reference: true }),
      repo('/repo/pending', null)
    ])
    recorder.begin(current, 'conv-1', 100, null)
    const evidence = await recorder.settle({
      task: current,
      conversationId: 'conv-1',
      stageId: 'stage-1',
      turn: { id: turn.id, state: turn.state },
      items: [turn],
      checks: [],
      settledAt: 200
    })

    expect(evidence?.repos.map((each) => each.path)).toEqual(['/repo/app'])
  })
})
