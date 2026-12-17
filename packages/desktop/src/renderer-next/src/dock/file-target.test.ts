import { describe, expect, it } from 'vitest'
import { isFileTarget, lineStartOffset, parseFileTarget, resolveFilePath } from './file-target'

describe('parseFileTarget', () => {
  it('parses an absolute path with a line and column', () => {
    expect(parseFileTarget('C:\\repo\\src\\app.ts:12:3')).toEqual({ path: 'C:\\repo\\src\\app.ts', line: 12, col: 3 })
    expect(parseFileTarget('/repo/src/app.ts:12')).toEqual({ path: '/repo/src/app.ts', line: 12 })
  })

  it('leaves a plain absolute path alone', () => {
    expect(parseFileTarget('C:\\repo\\src\\app.ts')).toEqual({ path: 'C:\\repo\\src\\app.ts' })
    expect(parseFileTarget('/repo/src/app.ts')).toEqual({ path: '/repo/src/app.ts' })
  })

  it('parses relative project paths and line ranges', () => {
    expect(parseFileTarget('Scripts/2026-12-16/uspChangeSMTMaterial.sql')).toEqual({
      path: 'Scripts/2026-12-16/uspChangeSMTMaterial.sql'
    })
    expect(parseFileTarget('src/app.ts:12')).toEqual({ path: 'src/app.ts', line: 12 })
    expect(parseFileTarget('Code/Web/MobileApp/SMTCheckMaterial.aspx:1017-1020')).toEqual({
      path: 'Code/Web/MobileApp/SMTCheckMaterial.aspx',
      line: 1017
    })
    expect(parseFileTarget('app.ts:12')).toBeNull()
  })

  it('does not treat a drive colon as a line suffix', () => {
    expect(parseFileTarget('C:\\repo\\a.ts')).toEqual({ path: 'C:\\repo\\a.ts' })
  })

  it('rejects zero, non-numeric and over-long suffixes', () => {
    expect(parseFileTarget('C:\\repo\\a.ts:0')).toBeNull()
    expect(parseFileTarget('C:\\repo\\a.ts:line')).toBeNull()
    expect(parseFileTarget('C:\\repo\\a.ts:12:0')).toBeNull()
    expect(parseFileTarget('C:\\repo\\a.ts:12-3')).toBeNull()
  })
})

describe('isFileTarget', () => {
  it('accepts paths and paths with locations only', () => {
    expect(isFileTarget('C:\\repo\\a.ts')).toBe(true)
    expect(isFileTarget('C:\\repo\\a.ts:12')).toBe(true)
    expect(isFileTarget('src/app.ts:12')).toBe(true)
    expect(isFileTarget('Scripts/2026-12-16/uspChangeSMTMaterial.sql')).toBe(true)
    expect(isFileTarget('https://example.com/a/b.js')).toBe(false)
    expect(isFileTarget('app.ts')).toBe(false)
    expect(isFileTarget('just text')).toBe(false)
  })

  it('resolves relative paths against the workspace root', () => {
    expect(resolveFilePath('Scripts/a.sql', 'E:\\repo\\app')).toBe('E:\\repo\\app\\Scripts\\a.sql')
    expect(resolveFilePath('src/app.ts', '/repo')).toBe('/repo/src/app.ts')
    expect(resolveFilePath('C:\\repo\\a.ts', '/other')).toBe('C:\\repo\\a.ts')
    expect(resolveFilePath('src/app.ts', null)).toBe('src/app.ts')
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
