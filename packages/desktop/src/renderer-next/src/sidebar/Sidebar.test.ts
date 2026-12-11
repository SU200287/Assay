import { describe, expect, it } from 'vitest'
import { buildLifecycleUndo, type LifecycleSnapshot } from './Sidebar'

const plain: LifecycleSnapshot = {
  settledAt: null,
  snoozedUntil: null,
  pinnedAt: null,
  archivedAt: null,
  autoSettleDisabled: false
}

describe('buildLifecycleUndo', () => {
  it('restores the pin and snooze a settle cleared, in order', () => {
    expect(
      buildLifecycleUndo('settle', { ...plain, snoozedUntil: 900, pinnedAt: 400 }, 'c1')
    ).toEqual([
      { kind: 'unsettle', id: 'c1' },
      { kind: 'snooze', id: 'c1', until: 900 },
      { kind: 'pin', id: 'c1', pinned: true }
    ])
    expect(buildLifecycleUndo('settle', plain, 'c1')).toEqual([{ kind: 'unsettle', id: 'c1' }])
    expect(buildLifecycleUndo('settle', { ...plain, settledAt: 1 }, 'c1')).toEqual([])
  })

  it('restores snooze by waking first, then the state it hid', () => {
    expect(
      buildLifecycleUndo('snooze', { ...plain, snoozedUntil: 900, pinnedAt: 400 }, 'c1')
    ).toEqual([
      { kind: 'wake', id: 'c1' },
      { kind: 'snooze', id: 'c1', until: 900 },
      { kind: 'pin', id: 'c1', pinned: true }
    ])
    expect(
      buildLifecycleUndo('snooze', { ...plain, settledAt: 300, pinnedAt: 400 }, 'c1')
    ).toEqual([
      { kind: 'wake', id: 'c1' },
      { kind: 'settle', id: 'c1' },
      { kind: 'pin', id: 'c1', pinned: true }
    ])
  })

  it('restores a wake, a pin, an archive and the auto-settle switch', () => {
    expect(
      buildLifecycleUndo('wake', { ...plain, snoozedUntil: 900 }, 'c1')
    ).toEqual([{ kind: 'snooze', id: 'c1', until: 900 }])
    expect(buildLifecycleUndo('wake', plain, 'c1')).toEqual([])
    expect(buildLifecycleUndo('pin', { ...plain, pinnedAt: 400 }, 'c1')).toEqual([
      { kind: 'pin', id: 'c1', pinned: true }
    ])
    expect(buildLifecycleUndo('pin', plain, 'c1')).toEqual([{ kind: 'pin', id: 'c1', pinned: false }])
    expect(buildLifecycleUndo('archive', plain, 'c1')).toEqual([
      { kind: 'archive', id: 'c1', archived: false }
    ])
    expect(buildLifecycleUndo('unarchive', { ...plain, archivedAt: 400 }, 'c1')).toEqual([
      { kind: 'archive', id: 'c1', archived: true }
    ])
    expect(
      buildLifecycleUndo('autoSettle', { ...plain, autoSettleDisabled: true }, 'c1')
    ).toEqual([{ kind: 'autoSettle', id: 'c1', disabled: true }])
  })
})
