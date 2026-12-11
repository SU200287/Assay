import { describe, expect, it } from 'vitest'
import { needsFreshSession } from './chat-recovery'

describe('needsFreshSession', () => {
  it('recognizes the provider-history incompatibility', () => {
    expect(needsFreshSession('API Error: 422 Failed to deserialize: tool_definition, expected tool_reference')).toBe(true)
    expect(needsFreshSession('unknown variant `tool_definition`')).toBe(true)
  })

  it('leaves ordinary failures retryable', () => {
    expect(needsFreshSession('Agent exited with code 1')).toBe(false)
    expect(needsFreshSession('unrecognized_model')).toBe(false)
  })
})
