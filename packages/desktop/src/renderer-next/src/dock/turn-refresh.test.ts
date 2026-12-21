import { describe, expect, it } from 'vitest'
import { subscribeTurnChangesRefresh } from './turn-refresh'

function fakeRpc(features: string[]) {
  const listeners = new Set<(payload: { conversationId: string }) => void>()
  return {
    features,
    listeners,
    on(_name: 'conversations.turnChangesChanged', listener: (payload: { conversationId: string }) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

describe('subscribeTurnChangesRefresh', () => {
  it('refreshes only when the active conversation settles a turn', () => {
    const rpc = fakeRpc(['conversation-turn-changes'])
    let calls = 0
    const stop = subscribeTurnChangesRefresh(rpc, 'active', () => {
      calls += 1
    })
    for (const listener of rpc.listeners) listener({ conversationId: 'other' })
    expect(calls).toBe(0)
    for (const listener of rpc.listeners) listener({ conversationId: 'active' })
    expect(calls).toBe(1)
    stop()
    expect(rpc.listeners.size).toBe(0)
  })

  it('does nothing when the core does not support turn changes', () => {
    const rpc = fakeRpc([])
    let calls = 0
    const stop = subscribeTurnChangesRefresh(rpc, 'active', () => {
      calls += 1
    })
    expect(rpc.listeners.size).toBe(0)
    expect(calls).toBe(0)
    expect(() => stop()).not.toThrow()
  })
})
