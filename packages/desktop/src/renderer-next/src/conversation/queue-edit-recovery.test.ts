import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatQueued } from '@antumi/protocol'
import { forgetQueuedEditRecovery, readQueuedEditRecovery, rememberQueuedEditRecovery } from './queue-edit-recovery'

function storage(): Storage {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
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

const entry: ChatQueued = {
  ref: 'ref-1',
  text: 'see file',
  held: false,
  images: [{ id: 'a'.repeat(64) + '.png', width: 4, height: 3 }],
  references: [{ start: 4, end: 8, target: { kind: 'file', path: '/repo/file.ts', relative: 'file.ts' } }]
}

beforeEach(() => vi.stubGlobal('localStorage', storage()))
afterEach(() => vi.unstubAllGlobals())

describe('queued edit recovery', () => {
  it('keeps the withdrawn message until it is back in the composer', () => {
    rememberQueuedEditRecovery('chat-1', entry)
    expect(readQueuedEditRecovery('chat-1')).toMatchObject({
      ref: 'ref-1',
      text: 'see file',
      images: entry.images,
      references: entry.references
    })
    forgetQueuedEditRecovery('chat-1')
    expect(readQueuedEditRecovery('chat-1')).toBeNull()
  })

  it('drops malformed references instead of trusting stored JSON', () => {
    localStorage.setItem('assay.queuedEditRecovery.chat-2', JSON.stringify({
      ref: 'ref-2',
      text: '1234',
      references: [{ start: 9, end: 12, target: { kind: 'file', path: '/x', relative: null } }],
      images: [{ id: 'bad' }]
    }))
    expect(readQueuedEditRecovery('chat-2')).toMatchObject({ ref: 'ref-2', references: [], images: [] })
  })
})
