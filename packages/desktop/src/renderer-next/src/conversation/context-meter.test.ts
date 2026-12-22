import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { contextUseFor } from './context-meter'

const state = (at: number, fields: { context?: { used: number; window: number | null } | null; contextCleared?: boolean }): ChatItem => ({
  id: 'state',
  kind: 'state',
  stageId: 'stage-1',
  revision: 1,
  at,
  permissionMode: null,
  permissionModes: [],
  model: null,
  models: [],
  effort: null,
  context: fields.context ?? null,
  ...(fields.contextCleared !== undefined ? { contextCleared: fields.contextCleared } : {}),
  todos: [],
  activity: null,
  turnUsage: null,
  queued: null,
  queue: [],
  steerable: false,
  commands: []
})

const user = (at: number, text: string): ChatItem => ({
  id: `u:${at}`,
  kind: 'user',
  stageId: 'stage-1',
  revision: 1,
  at,
  text,
  images: []
})

describe('contextUseFor', () => {
  it('shows the latest reported context', () => {
    const items = [state(1, { context: { used: 1_000, window: 10_000 } }), state(2, { context: { used: 2_000, window: 10_000 } })]
    expect(contextUseFor(items, null)).toEqual({ used: 2_000, window: 10_000 })
  })

  it('shows nothing after a clear instead of the figure from before', () => {
    const items = [
      state(1, { context: { used: 162_000, window: 1_000_000 } }),
      state(2, { context: null, contextCleared: true })
    ]
    expect(contextUseFor(items, { used: 162_000, window: 1_000_000 })).toBeNull()
  })

  it('uses an older core’s /clear prompt as the boundary too', () => {
    // 旧 core 不会写 contextCleared：/clear 消息之前的读数不再算数。
    const items = [
      state(1, { context: { used: 162_000, window: 1_000_000 } }),
      user(2, '/clear')
    ]
    expect(contextUseFor(items, { used: 162_000, window: 1_000_000 })).toBeNull()
    const next = [...items, state(3, { context: { used: 90, window: 1_000_000 } })]
    expect(contextUseFor(next, null)).toEqual({ used: 90, window: 1_000_000 })
  })

  it('treats the host contextClear divider as the boundary', () => {
    const items: ChatItem[] = [
      state(1, { context: { used: 162_000, window: 1_000_000 } }),
      { id: 'context-clear:1', kind: 'contextClear', stageId: 'stage-1', revision: 1, at: 2 }
    ]
    expect(contextUseFor(items, { used: 162_000, window: 1_000_000 })).toBeNull()
    const next = [...items, state(3, { context: { used: 90, window: 1_000_000 } })]
    expect(contextUseFor(next, null)).toEqual({ used: 90, window: 1_000_000 })
  })

  it('lights up again with the first reading after the clear', () => {
    const items = [
      state(1, { context: { used: 162_000, window: 1_000_000 } }),
      state(2, { context: null, contextCleared: true }),
      state(3, { context: { used: 120, window: 1_000_000 }, contextCleared: false })
    ]
    expect(contextUseFor(items, { used: 162_000, window: 1_000_000 })).toEqual({ used: 120, window: 1_000_000 })
  })

  it('falls back to the saved reading when a model switch dropped the live one', () => {
    const items = [state(1, { context: null })]
    expect(contextUseFor(items, { used: 3_000, window: 10_000 })).toEqual({ used: 3_000, window: 10_000 })
    expect(contextUseFor([], null)).toBeNull()
  })
})
