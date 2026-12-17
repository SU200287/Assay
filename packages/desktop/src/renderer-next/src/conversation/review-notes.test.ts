import { afterEach, expect, it, vi } from 'vitest'
import { readReviewNotes, updateReviewNotes } from './review-notes'

afterEach(() => vi.unstubAllGlobals())

it('按会话保留标注和核对结果，损坏本机记录时拒绝覆盖', () => {
  const records = new Map<string, string>()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value)
  })
  const original = { id: 'page', label: '检查页脚', createdAt: 1, verifiedBy: null }
  expect(updateReviewNotes('a', () => [original])).toBe(true)
  expect(readReviewNotes('b')).toEqual([])
  expect(updateReviewNotes('a', (items) => items.map((item) => ({
    ...item,
    verifiedBy: 'evidence-1'
  })))).toBe(true)
  expect(readReviewNotes('a')).toEqual([{ ...original, verifiedBy: 'evidence-1' }])
  const key = [...records.keys()][0]!
  records.set(key, 'invalid')
  expect(readReviewNotes('a')).toBeNull()
  expect(updateReviewNotes('a', () => [])).toBe(false)
  expect(records.get(key)).toBe('invalid')
})
