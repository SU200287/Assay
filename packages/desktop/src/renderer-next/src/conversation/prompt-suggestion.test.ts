import { describe, expect, it } from 'vitest'
import { promptSuggestionFor } from './prompt-suggestion'

const idle = {
  suggestion: '继续补齐这个功能的测试',
  dismissed: null as string | null,
  text: '',
  imageCount: 0,
  reply: false,
  pending: false,
  idle: true,
  sending: false,
  triggerOpen: false
}

describe('composer prompt suggestion', () => {
  it('offers the suggestion only in an empty idle composer', () => {
    expect(promptSuggestionFor(idle)).toBe('继续补齐这个功能的测试')
    expect(promptSuggestionFor({ ...idle, idle: false })).toBeNull()
    expect(promptSuggestionFor({ ...idle, text: 'x' })).toBeNull()
    expect(promptSuggestionFor({ ...idle, imageCount: 1 })).toBeNull()
    expect(promptSuggestionFor({ ...idle, reply: true })).toBeNull()
    expect(promptSuggestionFor({ ...idle, pending: true })).toBeNull()
    expect(promptSuggestionFor({ ...idle, sending: true })).toBeNull()
    expect(promptSuggestionFor({ ...idle, triggerOpen: true })).toBeNull()
  })

  it('stays dismissed until the agent offers a different suggestion', () => {
    expect(promptSuggestionFor({ ...idle, dismissed: idle.suggestion })).toBeNull()
    expect(promptSuggestionFor({ ...idle, dismissed: '旧建议' })).toBe(idle.suggestion)
  })

  it('ignores a blank suggestion', () => {
    expect(promptSuggestionFor({ ...idle, suggestion: '   ' })).toBeNull()
    expect(promptSuggestionFor({ ...idle, suggestion: null })).toBeNull()
  })
})
