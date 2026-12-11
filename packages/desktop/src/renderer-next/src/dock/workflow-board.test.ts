import { describe, expect, it } from 'vitest'
import {
  AgentCall,
  WorkflowRun,
  WorkflowStage,
  type AgentCall as AgentCallType,
  type WorkflowStage as WorkflowStageType,
  type WorkflowStageRun
} from '@antumi/protocol'
import {
  formatWorkflowDuration,
  workflowDependencyNames,
  workflowRunProgress,
  workflowStageAgent,
  workflowStageElapsed,
  workflowStageLayers,
  workflowStageModel,
  workflowStagePermission,
  workflowStageWorkspace
} from './workflow-board'

const stage = (id: string, patch: Partial<WorkflowStageType> = {}): WorkflowStageType =>
  WorkflowStage.parse({ id, name: `阶段 ${id}`, agent: 'claude', promptTemplate: `do ${id}`, ...patch })

const stageRun = (id: string, patch: Partial<WorkflowStageRun> = {}): WorkflowStageRun => ({
  stageId: id,
  name: `阶段 ${id}`,
  status: 'pending',
  approval: 'none',
  attempt: 0,
  callId: null,
  conversationId: null,
  approvedAt: null,
  result: null,
  error: null,
  startedAt: null,
  endedAt: null,
  ...patch
})

function run(stages: WorkflowStageType[], stageRuns: WorkflowStageRun[]): WorkflowRun {
  return WorkflowRun.parse({
    id: '00000000-0000-4000-8000-000000000001',
    workflowId: '00000000-0000-4000-8000-000000000002',
    workflowName: '发布检查',
    conversationId: '00000000-0000-4000-8000-000000000003',
    stages,
    stageRuns,
    results: {},
    errors: [],
    inputs: {},
    status: 'running',
    error: null,
    startedAt: 0,
    endedAt: null,
    updatedAt: 0
  })
}

function call(patch: Partial<AgentCallType> = {}): AgentCallType {
  return AgentCall.parse({
    id: '00000000-0000-4000-8000-000000000010',
    parentId: '00000000-0000-4000-8000-000000000003',
    conversationId: '00000000-0000-4000-8000-000000000011',
    profile: {
      id: '00000000-0000-4000-8000-000000000012',
      name: 'worker',
      agent: 'codex',
      model: 'gpt-5',
      capability: 'develop',
      archivedAt: null,
      createdAt: 0,
      updatedAt: 0
    },
    instruction: 'do a',
    permissionMode: 'acceptEdits',
    readOnly: false,
    workspace: 'worktree',
    worktree: {
      source: 'C:/repo',
      dir: 'C:/worktrees/a',
      branch: 'antumi/a',
      base: 'abc',
      stage: 'ready',
      setupFailures: [],
      outcome: null,
      removed: false
    },
    state: 'running',
    result: null,
    error: null,
    delivered: false,
    createdAt: 0,
    updatedAt: 0,
    ...patch
  })
}

describe('workflowStageLayers', () => {
  it('puts a parallel group on one layer and its dependants on the next', () => {
    const layers = workflowStageLayers([
      stage('a'),
      stage('b', { mode: 'parallel' }),
      stage('c'),
      stage('d')
    ])
    expect(layers.map((layer) => layer.stages.map((each) => each.id))).toEqual([
      ['a', 'b'],
      ['c'],
      ['d']
    ])
  })

  it('follows explicit dependency edges between branches', () => {
    const layers = workflowStageLayers([
      stage('a'),
      stage('b', { mode: 'parallel' }),
      stage('c', { dependsOn: ['a', 'b'] })
    ])
    expect(layers.map((layer) => layer.stages.map((each) => each.id))).toEqual([
      ['a', 'b'],
      ['c']
    ])
  })
})

describe('workflow board labels', () => {
  it('reports dependency names instead of ids', () => {
    const workflow = run(
      [stage('review'), stage('test', { dependsOn: ['review'] })],
      [stageRun('review'), stageRun('test')]
    )
    expect(workflowDependencyNames(workflow, 'test')).toEqual(['阶段 review'])
  })

  it('counts completed and failed stages', () => {
    const workflow = run(
      [stage('a'), stage('b'), stage('c')],
      [stageRun('a', { status: 'completed' }), stageRun('b', { status: 'failed' }), stageRun('c')]
    )
    expect(workflowRunProgress(workflow)).toEqual({ completed: 1, total: 3, failed: 1 })
  })

  it('uses the real delegation model and worktree, never a made-up result', () => {
    const worker = call()
    expect(workflowStageModel(stage('a'), worker)).toBe('gpt-5')
    expect(workflowStagePermission(stage('a'), worker)).toBe('可修改 · acceptEdits')
    expect(workflowStageWorkspace(stage('a'), worker)).toBe('worktree antumi/a')
    expect(workflowStageAgent(stage('a'), worker)).toBe('Codex')
    expect(worker.result).toBeNull()
  })

  it('falls back to the stage configuration before a worker exists', () => {
    expect(workflowStageModel(stage('a', { model: 'claude-sonnet-4' }), null)).toBe('claude-sonnet-4')
    expect(workflowStageWorkspace(stage('a', { workspace: 'worktree', permission: 'develop' }), null)).toBe('worktree · 待创建')
  })

  it('formats elapsed time and a missing start as a dash', () => {
    expect(formatWorkflowDuration(65_000)).toBe('1m 5s')
    expect(workflowStageElapsed(stageRun('a'), null, 5000)).toBe('—')
    expect(workflowStageElapsed(stageRun('a', { startedAt: 1000, endedAt: 66_000 }), null, 100_000)).toBe('1m 5s')
  })
})
