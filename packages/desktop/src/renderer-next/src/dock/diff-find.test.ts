import { describe, expect, it } from 'vitest'
import { buildReviewLines } from './diff-review'
import { findDiffMatches, stepDiffMatch } from './diff-find'

const diff = [
  '@@ -1,5 +1,6 @@',
  ' const needle = 1',
  '-const oldNeedle = 2',
  '+const newNeedle = 2',
  '+NEEDLE',
  ' done'
].join('\n')

describe('findDiffMatches', () => {
  it('matches code case-insensitively, not hunk headers', () => {
    const lines = buildReviewLines(diff)
    expect(findDiffMatches(lines, 'needle')).toEqual([1, 2, 3, 4])
    expect(findDiffMatches(lines, 'NEEDLE')).toEqual([1, 2, 3, 4])
  })

  it('ignores surrounding whitespace and empty queries', () => {
    const lines = buildReviewLines(diff)
    expect(findDiffMatches(lines, '  needle  ')).toEqual([1, 2, 3, 4])
    expect(findDiffMatches(lines, '   ')).toEqual([])
  })

  it('does not match the +/- prefix as part of the code', () => {
    const lines = buildReviewLines(diff)
    expect(findDiffMatches(lines, '+const')).toEqual([])
    expect(findDiffMatches(lines, 'const new')).toEqual([3])
  })
})

describe('stepDiffMatch', () => {
  it('wraps forward and backward', () => {
    expect(stepDiffMatch(-1, 4, 1)).toBe(0)
    expect(stepDiffMatch(3, 4, 1)).toBe(0)
    expect(stepDiffMatch(0, 4, -1)).toBe(3)
    expect(stepDiffMatch(-1, 4, -1)).toBe(3)
  })

  it('stays empty without matches', () => {
    expect(stepDiffMatch(0, 0, 1)).toBe(-1)
    expect(stepDiffMatch(2, 0, -1)).toBe(-1)
  })
})
