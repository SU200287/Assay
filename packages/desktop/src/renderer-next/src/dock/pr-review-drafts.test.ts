import { describe, expect, it } from 'vitest'
import {
  draftsOnOtherHead,
  loadReviewDrafts,
  parseReviewDrafts,
  reviewDraftKey,
  reviewDraftPayload,
  saveReviewDrafts,
  type PendingReviewDraft
} from './pr-review-drafts'

const draft = (overrides: Partial<PendingReviewDraft> = {}): PendingReviewDraft => ({
  id: 'draft-1',
  path: 'src/app.ts',
  line: 12,
  side: 'new',
  body: 'Please rename',
  headSha: 'a'.repeat(40),
  createdAt: 1_000,
  ...overrides
})

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
    has: (key: string) => values.has(key)
  }
}

describe('review draft persistence', () => {
  it('keys drafts by task, repo and PR, and keeps them per key', () => {
    expect(reviewDraftKey('task', '/repo', 7)).toBe('antumi:pr-review-drafts:v1:task:/repo:7')
    const storage = memoryStorage()
    saveReviewDrafts(storage, 'a', [draft()])
    saveReviewDrafts(storage, 'b', [draft({ id: 'draft-2', body: 'Other' })])
    expect(loadReviewDrafts(storage, 'a')).toEqual([draft()])
    expect(loadReviewDrafts(storage, 'b').map((entry) => entry.body)).toEqual(['Other'])
  })

  it('drops malformed entries and duplicate ids instead of drawing them as drafts', () => {
    const raw = JSON.stringify([
      draft(),
      draft(),
      { ...draft({ id: 'draft-2' }), line: 0 },
      { ...draft({ id: 'draft-3' }), body: '' },
      { ...draft({ id: 'draft-4' }), side: 'other' },
      { ...draft({ id: 'draft-5', headSha: 'b'.repeat(40) }) }
    ])
    expect(parseReviewDrafts(raw).map((entry) => entry.id)).toEqual(['draft-1', 'draft-5'])
  })

  it('treats corrupt storage as no drafts', () => {
    expect(parseReviewDrafts('not json')).toEqual([])
    expect(parseReviewDrafts('{"drafts":[]}')).toEqual([])
    expect(parseReviewDrafts(null)).toEqual([])
  })

  it('removes the key when the last draft is cleared', () => {
    const storage = memoryStorage()
    saveReviewDrafts(storage, 'a', [draft()])
    expect(storage.has('a')).toBe(true)
    saveReviewDrafts(storage, 'a', [])
    expect(storage.has('a')).toBe(false)
  })

  it('marks drafts written on another head, so a moved PR blocks submission', () => {
    const current = 'a'.repeat(40)
    expect(draftsOnOtherHead([draft(), draft({ id: 'draft-2', headSha: 'b'.repeat(40) })], current).map((entry) => entry.id)).toEqual(['draft-2'])
    expect(draftsOnOtherHead([draft()], current)).toEqual([])
  })

  it('sends only the provider fields, not the local id, head or timestamp', () => {
    expect(reviewDraftPayload([draft({ oldPath: 'src/old.ts', oldLine: 11 }), draft({ id: 'draft-2', side: 'old', line: 4 })])).toEqual([
      { path: 'src/app.ts', oldPath: 'src/old.ts', line: 12, side: 'new', oldLine: 11, body: 'Please rename' },
      { path: 'src/app.ts', line: 4, side: 'old', body: 'Please rename' }
    ])
  })
})
