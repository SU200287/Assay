import { describe, expect, it } from 'vitest'
import type { AgentCall } from '@antumi/protocol'
import { buildCallTree, type CallTreeLimits } from './orchestration-tree'

const PROFILE: AgentCall['profile'] = {
  id: 'profile-1',
  name: 'worker',
  description: '',
  instructions: '',
  agent: 'codex',
  model: null,
  effort: null,
  modelProvider: null,
  capability: 'readOnly',
  delegationMode: null,
  skills: null,
  mcpServers: null,
  callableProfiles: [],
  callableSquads: [],
  audience: 'user',
  archivedAt: null,
  createdAt: 0,
  updatedAt: 0
}

function call(id: string, parentId: string, conversationId: string, patch: Partial<AgentCall> = {}): AgentCall {
  return {
    id,
    parentId,
    conversationId,
    profile: PROFILE,
    instruction: `指令 ${id}`,
    ref: null,
    permissionMode: 'ask',
    readOnly: true,
    workspace: 'shared',
    worktree: null,
    scope: null,
    state: 'completed',
    result: `结果 ${id}`,
    error: null,
    delivered: true,
    waiting: null,
    attempt: 0,
    endedAt: 10,
    resumedFrom: null,
    redirects: 0,
    createdAt: 1,
    updatedAt: 10,
    ...patch
  }
}

function levels(entries: Record<string, AgentCall[]>): Map<string, AgentCall[]> {
  return new Map(Object.entries(entries))
}

function ids(nodes: ReturnType<typeof buildCallTree>['nodes']): string[] {
  return nodes.map((node) => node.call.id)
}

const LIMITS: CallTreeLimits = { maxDepth: 5, maxNodes: 200 }

describe('buildCallTree', () => {
  it('nests workers three levels deep from each call conversation', () => {
    const tree = buildCallTree(
      'root',
      levels({
        root: [call('c1', 'root', 'conv-1')],
        'conv-1': [call('c2', 'conv-1', 'conv-2')],
        'conv-2': [call('c3', 'conv-2', 'conv-3')]
      }),
      LIMITS
    )

    expect(tree.truncated).toBe(false)
    expect(ids(tree.nodes)).toEqual(['c1'])
    expect(ids(tree.nodes[0]?.children ?? [])).toEqual(['c2'])
    expect(ids(tree.nodes[0]?.children[0]?.children ?? [])).toEqual(['c3'])
    expect(tree.nodes[0]?.children[0]?.children[0]?.children).toEqual([])
  })

  it('keeps failed and cancelled workers with their error and state', () => {
    const tree = buildCallTree(
      'root',
      levels({
        root: [
          call('failed', 'root', 'conv-failed', { state: 'failed', result: null, error: '构建失败' }),
          call('cancelled', 'root', 'conv-cancelled', { state: 'cancelled', result: null, endedAt: 5 })
        ],
        'conv-failed': [call('retry', 'conv-failed', 'conv-retry', { state: 'running', endedAt: null })]
      }),
      LIMITS
    )

    expect(tree.truncated).toBe(false)
    expect(ids(tree.nodes)).toEqual(['failed', 'cancelled'])
    expect(tree.nodes[0]?.call.state).toBe('failed')
    expect(tree.nodes[0]?.call.error).toBe('构建失败')
    expect(ids(tree.nodes[0]?.children ?? [])).toEqual(['retry'])
    expect(tree.nodes[1]?.call.state).toBe('cancelled')
  })

  it('drops a repeated call id and stops instead of looping', () => {
    const duplicate = call('same', 'root', 'conv-same')
    const tree = buildCallTree(
      'root',
      levels({
        root: [duplicate, duplicate],
        'conv-same': [call('same', 'conv-same', 'conv-same')]
      }),
      LIMITS
    )

    expect(tree.truncated).toBe(true)
    expect(ids(tree.nodes)).toEqual(['same'])
    expect(tree.nodes[0]?.children).toEqual([])
  })

  it('breaks a conversation cycle and reports truncation', () => {
    const tree = buildCallTree(
      'root',
      levels({
        root: [call('c1', 'root', 'conv-a')],
        'conv-a': [call('c2', 'conv-a', 'root'), call('c3', 'conv-a', 'conv-a')]
      }),
      LIMITS
    )

    expect(tree.truncated).toBe(true)
    expect(ids(tree.nodes)).toEqual(['c1'])
    expect(ids(tree.nodes[0]?.children ?? [])).toEqual(['c2', 'c3'])
    expect(tree.nodes[0]?.children[0]?.children).toEqual([])
    expect(tree.nodes[0]?.children[1]?.children).toEqual([])
  })

  it('stops at the depth limit', () => {
    const tree = buildCallTree(
      'root',
      levels({
        root: [call('c1', 'root', 'conv-1')],
        'conv-1': [call('c2', 'conv-1', 'conv-2')],
        'conv-2': [call('c3', 'conv-2', 'conv-3')]
      }),
      { maxDepth: 2, maxNodes: 200 }
    )

    expect(tree.truncated).toBe(true)
    expect(ids(tree.nodes)).toEqual(['c1'])
    expect(ids(tree.nodes[0]?.children ?? [])).toEqual(['c2'])
    expect(tree.nodes[0]?.children[0]?.children).toEqual([])
  })

  it('stops at the node limit', () => {
    const tree = buildCallTree(
      'root',
      levels({
        root: [
          call('c1', 'root', 'conv-1'),
          call('c2', 'root', 'conv-2'),
          call('c3', 'root', 'conv-3')
        ]
      }),
      { maxDepth: 5, maxNodes: 2 }
    )

    expect(tree.truncated).toBe(true)
    expect(ids(tree.nodes)).toEqual(['c1', 'c2'])
  })
})
