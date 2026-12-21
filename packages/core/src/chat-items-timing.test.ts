import { describe, expect, it } from 'vitest'
import { ChatItems } from './chat-items'

const STAGE = '00000000-0000-4000-8000-000000000001'

describe('ChatItems turn timing', () => {
  it('records TTFT, streamed decode spans and tool time on the turn, then resets for the next turn', () => {
    let now = 0
    const items = new ChatItems(STAGE, () => now)
    now = 1000
    items.put({ id: 'u:1', kind: 'user', text: 'hi', images: [] }, 1000)
    items.put({ id: 'a:1', kind: 'assistant', text: '', streaming: true }, 1100)
    items.append('a:1', 'he', 1200)
    items.append('a:1', 'llo', 1500)
    now = 1600
    items.append('a:1', '', 1600) // empty text is not a delta and must not extend the span
    items.put({ id: 'tool:1', kind: 'tool', name: 't', title: 'x', input: null, status: 'running', output: null, diffs: [] }, 2100)
    items.put({ id: 'tool:1', kind: 'tool', name: 't', title: 'x', input: null, status: 'done', output: null, diffs: [], durationMs: 800 }, 2900)
    items.put({ id: 'a:2', kind: 'assistant', text: '', streaming: true }, 3100)
    items.append('a:2', 'bye', 3200)
    items.append('a:2', '!', 3500)
    const turn = items.put({ id: 'turn:1', kind: 'turn', state: 'completed', error: null, durationMs: 5000, usage: { input: 10, output: 20 } }, 6000)
    expect(turn.kind === 'turn' ? turn.timing : undefined).toEqual({ ttftMs: 200, decodeMs: 600, toolMs: 800 })
    // A later re-put of the same turn keeps its timing instead of dropping or recomputing it.
    const again = items.put({ id: 'turn:1', kind: 'turn', state: 'completed', error: null, durationMs: 5000, usage: { input: 10, output: 20 } }, 6100)
    expect(again.kind === 'turn' ? again.timing : undefined).toEqual({ ttftMs: 200, decodeMs: 600, toolMs: 800 })
  })

  it('leaves timing absent when the turn streamed no text and finished no timed tool', () => {
    const items = new ChatItems(STAGE, () => 0)
    items.put({ id: 'u:1', kind: 'user', text: 'hi', images: [] }, 100)
    const turn = items.put({ id: 'turn:1', kind: 'turn', state: 'completed', error: null, durationMs: 500, usage: null }, 600)
    expect(turn.kind === 'turn' ? turn.timing : 'not-turn').toBeUndefined()
  })

  it('does not attribute an earlier turn\'s stream deltas to the next turn', () => {
    const items = new ChatItems(STAGE, () => 0)
    items.put({ id: 'a:1', kind: 'assistant', text: '', streaming: true }, 100)
    items.append('a:1', 'old', 150)
    items.append('a:1', ' old', 250)
    items.put({ id: 'turn:1', kind: 'turn', state: 'completed', error: null, durationMs: 400, usage: null }, 500)
    items.put({ id: 'a:2', kind: 'assistant', text: '', streaming: true }, 800)
    items.append('a:2', 'new', 1000)
    items.append('a:2', ' new', 1200)
    const second = items.put({ id: 'turn:2', kind: 'turn', state: 'completed', error: null, durationMs: 600, usage: null }, 1400)
    // Turn 2 starts at 800: first delta at 1000 (TTFT 200), span 1000..1200 (decode 200).
    expect(second.kind === 'turn' ? second.timing : undefined).toEqual({ ttftMs: 200, decodeMs: 200, toolMs: null })
  })
})
