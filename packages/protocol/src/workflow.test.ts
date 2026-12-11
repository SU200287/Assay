import { describe, expect, it } from 'vitest'
import { WorkflowStage, WorkflowStageRun, workflowStageDependencies } from './workflow'

const stage = (id: string, patch: Record<string, unknown> = {}) =>
  WorkflowStage.parse({ id, name: id, agent: 'claude', promptTemplate: `do ${id}`, ...patch })

describe('workflowStageDependencies', () => {
  it('runs sequential stages in order', () => {
    expect(workflowStageDependencies([stage('a'), stage('b'), stage('c')])).toEqual(new Map([
      ['a', []],
      ['b', ['a']],
      ['c', ['b']]
    ]))
  })

  it('lets a parallel stage share its group entry dependencies', () => {
    expect(workflowStageDependencies([
      stage('a'),
      stage('b', { mode: 'parallel' }),
      stage('c', { mode: 'parallel' }),
      stage('d')
    ])).toEqual(new Map([
      ['a', []],
      ['b', []],
      ['c', []],
      ['d', ['a', 'b', 'c']]
    ]))
  })

  it('prefers explicit dependencies and can join separate branches', () => {
    expect(workflowStageDependencies([
      stage('a'),
      stage('b', { mode: 'parallel' }),
      stage('c', { dependsOn: ['a', 'b'] }),
      stage('d', { mode: 'parallel' })
    ])).toEqual(new Map([
      ['a', []],
      ['b', []],
      ['c', ['a', 'b']],
      ['d', ['a', 'b']]
    ]))
  })
})

describe('WorkflowStage', () => {
  it('defaults to a direct read-only shared call with the agent model', () => {
    const parsed = stage('a')
    expect(parsed).toMatchObject({
      agent: 'claude',
      model: null,
      effort: null,
      modelProvider: null,
      permission: 'readOnly',
      workspace: 'shared'
    })
  })

  it('keeps explicit model, permission and worktree choices', () => {
    const parsed = stage('a', {
      agent: 'codex',
      model: 'gpt-5',
      effort: 'high',
      modelProvider: 'openrouter',
      permission: 'develop',
      workspace: 'worktree'
    })
    expect(parsed).toMatchObject({
      agent: 'codex',
      model: 'gpt-5',
      effort: 'high',
      modelProvider: 'openrouter',
      permission: 'develop',
      workspace: 'worktree'
    })
  })
})

describe('WorkflowStageRun', () => {
  it('defaults attempts to the first dispatch for runs saved by an older core', () => {
    const parsed = WorkflowStageRun.parse({
      stageId: 'a',
      name: 'a',
      status: 'pending',
      approval: 'none',
      callId: null,
      conversationId: null,
      approvedAt: null,
      result: null,
      error: null,
      startedAt: null,
      endedAt: null
    })
    expect(parsed.attempt).toBe(0)
  })
})
