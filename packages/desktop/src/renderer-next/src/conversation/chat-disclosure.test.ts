import { afterEach, describe, expect, it } from 'vitest'
import { disclosureKey, readDisclosure, resetDisclosures, writeDisclosure } from './chat-disclosure'

afterEach(() => resetDisclosures())

describe('chat disclosure memory', () => {
  it('remembers a group per conversation and stage', () => {
    const key = disclosureKey('chat-1', 'stage-1', 'tool-1')
    expect(readDisclosure(key)).toBeNull()
    writeDisclosure(key, true)
    expect(readDisclosure(key)).toBe(true)
    expect(readDisclosure(disclosureKey('chat-2', 'stage-1', 'tool-1'))).toBeNull()
    writeDisclosure(key, false)
    expect(readDisclosure(key)).toBe(false)
  })

  it('keeps the most recently used entries', () => {
    for (let index = 0; index < 600; index++) {
      writeDisclosure(disclosureKey('chat', 'stage', `tool-${index}`), true)
    }
    expect(readDisclosure(disclosureKey('chat', 'stage', 'tool-0'))).toBeNull()
    expect(readDisclosure(disclosureKey('chat', 'stage', 'tool-599'))).toBe(true)
  })
})
