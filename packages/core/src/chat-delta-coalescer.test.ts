import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatDeltaCoalescer, type CoalescedChatDelta } from './chat-delta-coalescer'

afterEach(() => {
  vi.useRealTimers()
})

describe('ChatDeltaCoalescer', () => {
  it('merges consecutive appends for the same item inside the window', () => {
    vi.useFakeTimers()
    const sent: CoalescedChatDelta[] = []
    const coalescer = new ChatDeltaCoalescer((delta) => sent.push(delta), 25)
    coalescer.push('c1', 's1', 'a:1', 'hel')
    coalescer.push('c1', 's1', 'a:1', 'lo')
    expect(sent).toEqual([])
    vi.advanceTimersByTime(25)
    expect(sent).toEqual([{ conversationId: 'c1', stageId: 's1', itemId: 'a:1', append: 'hello' }])
  })

  it('keeps items separate and preserves their relative arrival order', () => {
    vi.useFakeTimers()
    const sent: CoalescedChatDelta[] = []
    const coalescer = new ChatDeltaCoalescer((delta) => sent.push(delta), 25)
    coalescer.push('c1', 's1', 'a:1', 'a')
    coalescer.push('c1', 's1', 'b:2', 'b')
    coalescer.push('c1', 's1', 'a:1', 'a2')
    vi.advanceTimersByTime(25)
    expect(sent).toEqual([
      { conversationId: 'c1', stageId: 's1', itemId: 'a:1', append: 'aa2' },
      { conversationId: 'c1', stageId: 's1', itemId: 'b:2', append: 'b' }
    ])
  })

  it('flushes one conversation early without disturbing another pending conversation', () => {
    vi.useFakeTimers()
    const sent: CoalescedChatDelta[] = []
    const coalescer = new ChatDeltaCoalescer((delta) => sent.push(delta), 25)
    coalescer.push('c1', 's1', 'a:1', 'one')
    coalescer.push('c2', 's2', 'a:1', 'two')
    coalescer.flush('c1')
    expect(sent).toEqual([{ conversationId: 'c1', stageId: 's1', itemId: 'a:1', append: 'one' }])
    // The timer for c2 is still armed even though c1 is gone.
    coalescer.push('c2', 's2', 'a:1', '!')
    vi.advanceTimersByTime(25)
    expect(sent.at(-1)).toEqual({ conversationId: 'c2', stageId: 's2', itemId: 'a:1', append: 'two!' })
  })

  it('flushes everything on demand and can be disposed', () => {
    vi.useFakeTimers()
    const sent: CoalescedChatDelta[] = []
    const coalescer = new ChatDeltaCoalescer((delta) => sent.push(delta), 25)
    coalescer.push('c1', 's1', 'a:1', 'x')
    coalescer.flush()
    expect(sent).toHaveLength(1)
    coalescer.push('c1', 's1', 'a:1', 'y')
    coalescer.dispose()
    vi.advanceTimersByTime(100)
    expect(sent).toHaveLength(1)
  })
})
