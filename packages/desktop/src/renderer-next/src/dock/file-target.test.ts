import { describe, expect, it } from 'vitest'
import { isFileTarget, lineStartOffset, parseFileTarget } from './file-target'

describe('parseFileTarget', () => {
  it('parses an absolute path with a line and column', () => {
    expect(parseFileTarget('C:\\repo\\src\\app.ts:12:3')).toEqual({ path: 'C:\\repo\\src\\app.ts', line: 12, col: 3 })
    expect(parseFileTarget('/repo/src/app.ts:12')).toEqual({ path: '/repo/src/app.ts', line: 12 })
  })

  it('leaves a plain absolute path alone', () => {
    expect(parseFileTarget('C:\\repo\\src\\app.ts')).toEqual({ path: 'C:\\repo\\src\\app.ts' })
    expect(parseFileTarget('/repo/src/app.ts')).toEqual({ path: '/repo/src/app.ts' })
  })

  it('does not treat a drive colon or a relative name as a line suffix', () => {
    expect(parseFileTarget('C:\\repo\\a.ts')).toEqual({ path: 'C:\\repo\\a.ts' })
    expect(parseFileTarget('src/app.ts:12')).toBeNull()
    expect(parseFileTarget('app.ts:12')).toBeNull()
  })

  it('rejects zero, non-numeric and over-long suffixes', () => {
    expect(parseFileTarget('C:\\repo\\a.ts:0')).toBeNull()
    expect(parseFileTarget('C:\\repo\\a.ts:line')).toBeNull()
    expect(parseFileTarget('C:\\repo\\a.ts:12:0')).toBeNull()
  })
})

describe('isFileTarget', () => {
  it('accepts paths and paths with locations only', () => {
    expect(isFileTarget('C:\\repo\\a.ts')).toBe(true)
    expect(isFileTarget('C:\\repo\\a.ts:12')).toBe(true)
    expect(isFileTarget('src/app.ts:12')).toBe(false)
    expect(isFileTarget('just text')).toBe(false)
  })
})

describe('lineStartOffset', () => {
  it('returns the start of a 1-based line and clamps at the end', () => {
    const text = 'one\ntwo\nthree'
    expect(lineStartOffset(text, 1)).toBe(0)
    expect(lineStartOffset(text, 2)).toBe(4)
    expect(lineStartOffset(text, 3)).toBe(8)
    expect(lineStartOffset(text, 99)).toBe(text.length)
  })
})
