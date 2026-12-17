import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFollowUpBehavior, writeFollowUpBehavior } from './follow-up-preference'

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, String(value))
    },
    removeItem: (key) => {
      values.delete(key)
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size
    }
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('follow-up preference', () => {
  it('queues while the agent works unless the user chose to steer', () => {
    expect(readFollowUpBehavior()).toBe('queue')
    writeFollowUpBehavior('steer')
    expect(readFollowUpBehavior()).toBe('steer')
    writeFollowUpBehavior('queue')
    expect(readFollowUpBehavior()).toBe('queue')
  })

  it('keeps queueing when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      }
    })
    expect(readFollowUpBehavior()).toBe('queue')
    expect(() => writeFollowUpBehavior('steer')).not.toThrow()
  })
})
