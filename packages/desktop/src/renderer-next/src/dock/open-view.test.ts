import { describe, expect, it } from 'vitest'
import { focusForOpenDiff, parseOpenDiffDetail } from './open-view'

describe('parseOpenDiffDetail', () => {
  it('reads project, file, line and column', () => {
    expect(parseOpenDiffDetail({ project: '/repo', file: 'src/app.ts', line: 12, col: 3 })).toEqual({
      project: '/repo',
      file: 'src/app.ts',
      line: 12,
      col: 3,
      side: 'new'
    })
  })

  it('accepts a path that already carries line and column', () => {
    expect(parseOpenDiffDetail({ file: 'src/app.ts:12:3' })).toEqual({
      file: 'src/app.ts',
      line: 12,
      col: 3,
      side: 'new'
    })
    expect(parseOpenDiffDetail({ file: 'C:\\repo\\src\\app.ts:12' })).toEqual({
      file: 'C:\\repo\\src\\app.ts',
      line: 12,
      side: 'new'
    })
  })

  it('lets explicit detail fields win over the path suffix', () => {
    expect(parseOpenDiffDetail({ file: 'src/app.ts:12', line: 20, side: 'old' })).toMatchObject({
      file: 'src/app.ts',
      line: 20,
      side: 'old'
    })
  })

  it('keeps a plain file without a focus', () => {
    const target = parseOpenDiffDetail({ file: 'src/app.ts' })
    expect(target).toEqual({ file: 'src/app.ts', side: 'new' })
    expect(target && focusForOpenDiff(target)).toBeNull()
  })

  it('rejects details without a file', () => {
    expect(parseOpenDiffDetail(null)).toBeNull()
    expect(parseOpenDiffDetail({})).toBeNull()
    expect(parseOpenDiffDetail({ file: '' })).toBeNull()
    expect(parseOpenDiffDetail({ file: 42 })).toBeNull()
  })
})

describe('focusForOpenDiff', () => {
  it('focuses the new side by default and the old side for deleted rows', () => {
    expect(focusForOpenDiff({ file: 'a.ts', line: 5, side: 'new' })).toEqual({ newNo: 5, oldNo: null })
    expect(focusForOpenDiff({ file: 'a.ts', line: 5, side: 'old' })).toEqual({ newNo: null, oldNo: 5 })
  })

  it('opens the whole file without a line', () => {
    expect(focusForOpenDiff({ file: 'a.ts', side: 'new' })).toBeNull()
  })
})
