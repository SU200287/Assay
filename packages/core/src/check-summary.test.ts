import { describe, expect, it } from 'vitest'
import { compareCheckSummary, parseCheckSummary } from './check-summary'

describe('parseCheckSummary', () => {
  it('reads the vitest summary and ignores the file count', () => {
    const summary = parseCheckSummary(`
 Test Files  12 passed (12)
      Tests  3 failed | 809 passed (812)
`)
    expect(summary?.tests).toEqual({ total: 812, passed: 809, failed: 3, skipped: 0 })
    expect(summary?.typeErrors).toBeNull()
    expect(summary?.coverage).toBeNull()
  })

  it('reads jest, pytest, cargo and mocha summaries', () => {
    expect(parseCheckSummary('Tests:       3 failed, 809 passed, 812 total')?.tests).toEqual({ total: 812, passed: 809, failed: 3, skipped: 0 })
    expect(parseCheckSummary('= 3 failed, 809 passed in 1.20s =')?.tests).toEqual({ total: 812, passed: 809, failed: 3, skipped: 0 })
    expect(parseCheckSummary('test result: FAILED. 809 passed; 3 failed; 0 ignored')?.tests).toEqual({ total: 812, passed: 809, failed: 3, skipped: 0 })
    expect(parseCheckSummary('812 passing\n3 failing')?.tests).toEqual({ total: 815, passed: 812, failed: 3, skipped: 0 })
  })

  it('reads type errors and coverage without inventing missing metrics', () => {
    expect(parseCheckSummary('Found 3 errors in 2 files.')?.typeErrors).toBe(3)
    expect(parseCheckSummary('src/a.ts(1,1): error TS2322: bad\nsrc/b.ts(2,2): error TS2339: bad')?.typeErrors).toBe(2)
    expect(parseCheckSummary('All files | 85.2 | 80.0 | 90.0 |')?.coverage).toBe(85.2)
    expect(parseCheckSummary('All files | 85.2% |')?.coverage).toBe(85.2)
  })

  it('returns null when nothing recognizable was printed', () => {
    expect(parseCheckSummary('build finished in 2s')).toBeNull()
  })
})

describe('compareCheckSummary', () => {
  const tests = (passed: number, failed: number) => ({ total: passed + failed, passed, failed, skipped: 0 })

  it('marks fewer passing tests, more failures and more type errors as regressed', () => {
    const baseline = { tests: tests(812, 0), typeErrors: 0, coverage: 85 }
    expect(compareCheckSummary({ tests: tests(809, 3), typeErrors: 0, coverage: 85 }, baseline).verdict).toBe('regressed')
    expect(compareCheckSummary({ tests: tests(812, 0), typeErrors: 2, coverage: 85 }, baseline).verdict).toBe('regressed')
    expect(compareCheckSummary({ tests: tests(812, 0), typeErrors: 0, coverage: 84.5 }, baseline).verdict).toBe('regressed')
  })

  it('marks more passing tests and fewer errors as improved', () => {
    const baseline = { tests: tests(809, 3), typeErrors: 2, coverage: 80 }
    const compared = compareCheckSummary({ tests: tests(812, 0), typeErrors: 0, coverage: 82 }, baseline)
    expect(compared.verdict).toBe('improved')
    expect(compared.delta).toEqual({ testsPassed: 3, testsFailed: -3, typeErrors: -2, coverage: 2 })
  })

  it('stays unknown when neither side has a comparable metric', () => {
    expect(compareCheckSummary({ tests: null, typeErrors: null, coverage: null }, { tests: null, typeErrors: null, coverage: null }).verdict).toBe('unknown')
  })
})
