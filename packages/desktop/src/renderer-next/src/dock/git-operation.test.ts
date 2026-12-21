import { describe, expect, it } from 'vitest'
import { pausedOperation, pausedOperationText } from './git-operation'

describe('paused git operations', () => {
  it('tells a paused merge, rebase, cherry-pick and revert apart', () => {
    expect(pausedOperation(null)).toBeNull()
    expect(pausedOperation({ operation: null })).toBeNull()
    expect(pausedOperation({ operation: 'merge', rebase: false })).toBe('merge')
    expect(pausedOperation({ operation: 'other', rebase: true })).toBe('rebase')
    expect(pausedOperation({ operation: 'other', rebase: false, picking: 'cherry-pick' })).toBe('cherry-pick')
    expect(pausedOperation({ operation: 'other', rebase: false, picking: 'revert' })).toBe('revert')
    expect(pausedOperation({ operation: 'other', rebase: false })).toBe('other')
  })

  it('offers words for each operation', () => {
    expect(pausedOperationText('merge')).toEqual({ title: '合并尚未完成', continueLabel: '完成合并', abortLabel: '中止合并' })
    expect(pausedOperationText('rebase').continueLabel).toBe('继续变基')
    expect(pausedOperationText('revert').abortLabel).toBe('中止回滚')
  })
})
