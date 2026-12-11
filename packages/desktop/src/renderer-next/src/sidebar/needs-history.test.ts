import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearHandledNeedsHistory,
  markNeedsHistoryHandled,
  mergeNeedsHistory,
  NEEDS_HISTORY_KEY,
  NEEDS_HISTORY_MAX,
  NEEDS_PREFERENCES_DEFAULT,
  readNeedsHistory,
  readNeedsPreferences,
  restoreNeedsHistory,
  saveNeedsHistory,
  saveNeedsPreferences,
  type NeedsHistoryEntry,
  type NeedsHistoryItem
} from './needs-history'

const storage = new Map<string, string>()

function item(key: string, overrides: Partial<NeedsHistoryItem> = {}): NeedsHistoryItem {
  return {
    key,
    title: `title ${key}`,
    meta: '',
    category: 'task',
    conversationId: null,
    ...overrides
  }
}

function entry(key: string, overrides: Partial<NeedsHistoryEntry> = {}): NeedsHistoryEntry {
  return {
    ...item(key),
    seenAt: 1,
    handledAt: null,
    outcome: null,
    ...overrides
  }
}

function activeItems(entries: readonly NeedsHistoryEntry[]): NeedsHistoryItem[] {
  return entries.map((each) => ({
    key: each.key,
    title: each.title,
    meta: each.meta,
    category: each.category,
    conversationId: each.conversationId
  }))
}

beforeEach(() => {
  storage.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value)
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('mergeNeedsHistory', () => {
  it('records a new reminder with the sync time', () => {
    const result = mergeNeedsHistory([], [item('task:1')], null, 100)

    expect(result).toEqual([
      { key: 'task:1', title: 'title task:1', meta: '', category: 'task', conversationId: null, seenAt: 100, handledAt: null, outcome: null }
    ])
  })

  it('refreshes what an active reminder says but keeps the time it first appeared', () => {
    const history = [entry('task:1', { seenAt: 10, title: 'old title' })]

    const result = mergeNeedsHistory(history, [item('task:1', { title: 'new title' })], new Set(['task:1']), 100)

    expect(result[0]).toMatchObject({ title: 'new title', seenAt: 10, handledAt: null, outcome: null })
  })

  it('keeps a read reminder read while it stays in the inbox', () => {
    const history = [entry('task:1', { seenAt: 10, handledAt: 20, outcome: 'read' })]

    const result = mergeNeedsHistory(history, [item('task:1')], new Set(['task:1']), 100)

    expect(result[0]).toMatchObject({ seenAt: 10, handledAt: 20, outcome: 'read' })
  })

  it('starts a reminder again after it was resolved and came back', () => {
    const history = [entry('task:1', { seenAt: 10, handledAt: 20, outcome: 'resolved' })]

    const result = mergeNeedsHistory(history, [item('task:1')], new Set(['task:1']), 100)

    expect(result[0]).toMatchObject({ seenAt: 100, handledAt: null, outcome: null })
  })

  it('resolves a reminder that left the inbox', () => {
    const history = [entry('task:1', { seenAt: 10 })]

    const result = mergeNeedsHistory(history, [], new Set(['task:1']), 100)

    expect(result[0]).toMatchObject({ handledAt: 100, outcome: 'resolved' })
  })

  it('resolves leftovers on the first sync after launch', () => {
    const history = [entry('task:1', { seenAt: 10 })]

    const result = mergeNeedsHistory(history, [], null, 100)

    expect(result[0]).toMatchObject({ handledAt: 100, outcome: 'resolved' })
  })

  it('leaves a reminder that was not in the previous inbox alone', () => {
    const history = [entry('task:1', { seenAt: 10 })]

    // 启动早期数据可能还没就绪，不能把上一次本就不在收件箱的条目误判为已处理。
    expect(mergeNeedsHistory(history, [], new Set(['task:2']), 100)).toBe(history)
  })

  it('returns the same history when nothing changed', () => {
    const history = [entry('task:1', { seenAt: 10 })]

    expect(mergeNeedsHistory(history, [item('task:1')], new Set(['task:1']), 100)).toBe(history)
  })

  it('caps handled records, dropping the oldest first', () => {
    const handled = Array.from({ length: NEEDS_HISTORY_MAX + 5 }, (_, index) =>
      entry(`task:${index}`, { seenAt: index, handledAt: index + 1, outcome: 'read' })
    )

    const result = mergeNeedsHistory(handled, [], new Set(handled.map((each) => each.key)), 1_000)

    expect(result).toHaveLength(NEEDS_HISTORY_MAX)
    expect(result.map((each) => each.key)).toContain(`task:${NEEDS_HISTORY_MAX + 4}`)
    expect(result.map((each) => each.key)).not.toContain('task:0')
  })

  it('keeps reminders still in the inbox when trimming handled records', () => {
    const pending = [entry('task:p1', { seenAt: 1 }), entry('task:p2', { seenAt: 2 }), entry('task:p3', { seenAt: 3 })]
    const handled = Array.from({ length: NEEDS_HISTORY_MAX + 5 }, (_, index) =>
      entry(`task:${index}`, { seenAt: index, handledAt: index + 1, outcome: 'read' })
    )

    const result = mergeNeedsHistory(
      [...pending, ...handled],
      activeItems(pending),
      new Set([...pending, ...handled].map((each) => each.key)),
      1_000
    )

    expect(result).toHaveLength(NEEDS_HISTORY_MAX)
    expect(result.filter((each) => each.handledAt === null).map((each) => each.key).sort()).toEqual([
      'task:p1',
      'task:p2',
      'task:p3'
    ])
    expect(result.filter((each) => each.handledAt !== null)).toHaveLength(NEEDS_HISTORY_MAX - pending.length)
  })
})

describe('markNeedsHistoryHandled', () => {
  it('marks an existing reminder read without resetting when it appeared', () => {
    const history = [entry('task:1', { seenAt: 10 })]

    const result = markNeedsHistoryHandled(history, [item('task:1')], 100)

    expect(result[0]).toMatchObject({ key: 'task:1', seenAt: 10, handledAt: 100, outcome: 'read' })
  })

  it('adds a reminder the inbox had not seen yet', () => {
    const result = markNeedsHistoryHandled([], [item('task:new')], 50)

    expect(result[0]).toMatchObject({ key: 'task:new', seenAt: 50, handledAt: 50, outcome: 'read' })
  })

  it('does nothing when there is nothing to mark', () => {
    const history = [entry('task:1')]

    expect(markNeedsHistoryHandled(history, [], 100)).toBe(history)
  })
})

describe('restoreNeedsHistory', () => {
  it('puts handled reminders back into the inbox', () => {
    const history = [
      entry('task:1', { handledAt: 10, outcome: 'read' }),
      entry('task:2'),
      entry('task:3', { handledAt: 20, outcome: 'resolved' })
    ]

    const result = restoreNeedsHistory(history, new Set(['task:1', 'task:3', 'task:missing']))

    expect(result[0]).toMatchObject({ handledAt: null, outcome: null })
    expect(result[1]).toBe(history[1])
    expect(result[2]).toMatchObject({ handledAt: null, outcome: null })
  })

  it('returns the same history when no selected reminder was handled', () => {
    const history = [entry('task:1'), entry('task:2', { handledAt: 10, outcome: 'read' })]

    expect(restoreNeedsHistory(history, new Set(['task:1']))).toBe(history)
  })
})

describe('clearHandledNeedsHistory', () => {
  it('drops handled records and keeps reminders still in the inbox', () => {
    const history = [
      entry('task:1'),
      entry('task:2', { handledAt: 10, outcome: 'read' }),
      entry('task:3', { handledAt: 20, outcome: 'resolved' })
    ]

    expect(clearHandledNeedsHistory(history).map((each) => each.key)).toEqual(['task:1'])
  })

  it('returns the same history when nothing was handled', () => {
    const history = [entry('task:1')]

    expect(clearHandledNeedsHistory(history)).toBe(history)
  })
})

describe('history persistence', () => {
  it('round-trips history', () => {
    const history = [entry('task:1', { seenAt: 10 }), entry('chat:2', { handledAt: 20, outcome: 'read' })]

    saveNeedsHistory(history)

    expect(readNeedsHistory()).toEqual(history)
  })

  it('skips malformed entries and keeps the valid ones', () => {
    localStorage.setItem(NEEDS_HISTORY_KEY, JSON.stringify([entry('task:1'), { key: 'bad' }, null]))

    expect(readNeedsHistory()).toEqual([entry('task:1')])
  })

  it('returns no history for corrupted or non-array data', () => {
    localStorage.setItem(NEEDS_HISTORY_KEY, '{')
    expect(readNeedsHistory()).toEqual([])

    localStorage.setItem(NEEDS_HISTORY_KEY, '{"key":"not-an-array"}')
    expect(readNeedsHistory()).toEqual([])
  })

  it('saves no more than the capacity', () => {
    const many = Array.from({ length: NEEDS_HISTORY_MAX + 5 }, (_, index) => entry(`task:${index}`))

    saveNeedsHistory(many)

    expect(readNeedsHistory()).toHaveLength(NEEDS_HISTORY_MAX)
  })

  it('survives storage that throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      }
    })

    expect(readNeedsHistory()).toEqual([])
    expect(() => saveNeedsHistory([entry('task:1')])).not.toThrow()
  })
})

describe('notification preferences', () => {
  it('defaults both switches on', () => {
    expect(readNeedsPreferences()).toEqual(NEEDS_PREFERENCES_DEFAULT)
  })

  it('round-trips both switches', () => {
    saveNeedsPreferences({ systemNotifications: false, inactiveOnly: false })

    expect(readNeedsPreferences()).toEqual({ systemNotifications: false, inactiveOnly: false })
    expect(localStorage.getItem('assay.needsNotifySystem')).toBe('off')
    expect(localStorage.getItem('assay.needsNotifyInactiveOnly')).toBe('off')
  })

  it('falls back for values it does not understand', () => {
    localStorage.setItem('assay.needsNotifySystem', 'yes')
    localStorage.setItem('assay.needsNotifyInactiveOnly', 'off')

    expect(readNeedsPreferences()).toEqual({ systemNotifications: true, inactiveOnly: false })
  })

  it('falls back when storage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      }
    })

    expect(readNeedsPreferences()).toEqual(NEEDS_PREFERENCES_DEFAULT)
    expect(() => saveNeedsPreferences({ systemNotifications: false, inactiveOnly: false })).not.toThrow()
  })
})
