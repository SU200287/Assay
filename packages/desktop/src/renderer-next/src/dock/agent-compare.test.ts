import { describe, expect, it } from 'vitest'
import { AgentCall, type AgentCall as AgentCallType } from '@antumi/protocol'
import { compareModel, compareOutput, groupAgentCalls } from './AgentCompare'

function call(id: string, instruction: string, patch: Partial<AgentCallType> = {}): AgentCallType {
  const suffix = id.padStart(12, '0')
  return AgentCall.parse({
    id: `00000000-0000-4000-8000-${suffix}`,
    parentId: '00000000-0000-4000-8000-000000000001',
    conversationId: `00000000-0000-4000-8000-${suffix}`,
    profile: {
      id: '00000000-0000-4000-8000-000000000002',
      name: `worker ${id}`,
      agent: 'codex',
      model: null,
      capability: 'readOnly',
      archivedAt: null,
      createdAt: 0,
      updatedAt: 0
    },
    instruction,
    permissionMode: 'read-only',
    readOnly: true,
    state: 'completed',
    result: `result ${id}`,
    error: null,
    delivered: true,
    createdAt: 0,
    updatedAt: 0,
    ...patch
  })
}

describe('AgentCompare real outputs', () => {
  it('groups calls by the instruction they were sent with', () => {
    const groups = groupAgentCalls([
      call('1', 'same'),
      call('2', 'same'),
      call('3', 'other')
    ])
    expect(groups.map((group) => [group.instruction, group.calls.map((each) => each.id.slice(-1))])).toEqual([
      ['same', ['1', '2']],
      ['other', ['3']]
    ])
  })

  it('returns only the exact result the model returned and never fills one in', () => {
    expect(compareOutput(call('1', 'same'))).toBe('result 1')
    expect(compareOutput(call('2', 'same', { result: null }))).toBeNull()
    expect(compareOutput(call('3', 'same', { result: '   ' }))).toBeNull()
    expect(compareOutput(call('4', 'same', { state: 'running', result: null }))).toBeNull()
    expect(compareOutput(call('5', 'same', { state: 'failed', result: null, error: 'provider failed' }))).toBeNull()
  })

  it('labels the actual model from the call or says it is the default', () => {
    expect(compareModel(call('1', 'same'))).toBe('默认模型')
    expect(compareModel(call('2', 'same', { profile: { ...call('2', 'same').profile, model: 'gpt-5' } }))).toBe('gpt-5')
  })
})
