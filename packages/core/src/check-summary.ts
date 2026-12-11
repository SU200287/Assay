import type { CheckDelta, CheckSummary, CheckVerdict } from '@antumi/protocol'

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g
const EPSILON = 0.05

function testsFrom(text: string): CheckSummary['tests'] {
  // Vitest: "Tests  3 failed | 809 passed (812)" or "Tests  812 passed (812)".
  let match = /(?:^|\n)\s*Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed(?:\s*\|\s*(\d+)\s+skipped)?\s*\((\d+)\)/i.exec(text)
  if (match) {
    return { failed: Number(match[1] ?? 0), passed: Number(match[2]), skipped: Number(match[3] ?? 0), total: Number(match[4]) }
  }
  // Jest: "Tests:       3 failed, 809 passed, 812 total".
  match = /(?:^|\n)\s*Tests:\s*(?:(\d+)\s+failed,\s*)?(?:(\d+)\s+skipped,\s*)?(\d+)\s+passed,\s*(\d+)\s+total/i.exec(text)
  if (match) {
    return { failed: Number(match[1] ?? 0), skipped: Number(match[2] ?? 0), passed: Number(match[3]), total: Number(match[4]) }
  }
  // Cargo: "test result: FAILED. 809 passed; 3 failed; 0 ignored".
  match = /test result:.*?(\d+)\s+passed;\s*(\d+)\s+failed/i.exec(text)
  if (match) {
    const passed = Number(match[1])
    const failed = Number(match[2])
    return { total: passed + failed, passed, failed, skipped: 0 }
  }
  // Pytest: "3 failed, 809 passed in 1.2s" (either order on the summary line).
  match = /(?:^|\n)[^\n]*?(\d+)\s+failed[^\n]*?(\d+)\s+passed[^\n]*(?:\n|$)/i.exec(text)
  if (match) {
    const failed = Number(match[1])
    const passed = Number(match[2])
    return { total: passed + failed, passed, failed, skipped: 0 }
  }
  match = /(?:^|\n)[^\n]*?(\d+)\s+passed[^\n]*(?:\n|$)/i.exec(text)
  if (match) {
    const passed = Number(match[1])
    return { total: passed, passed, failed: 0, skipped: 0 }
  }
  // Mocha: "812 passing" and "3 failing".
  const passing = /(\d+)\s+passing/.exec(text)
  if (passing) {
    const passed = Number(passing[1])
    const failed = Number(/(\d+)\s+failing/.exec(text)?.[1] ?? 0)
    return { total: passed + failed, passed, failed, skipped: 0 }
  }
  return null
}

function typeErrorsFrom(text: string): number | null {
  const found = /Found\s+(\d+)\s+errors?\b/i.exec(text)
  if (found) return Number(found[1])
  const errors = text.match(/\berror TS\d+\b/g)
  return errors ? errors.length : null
}

function coverageFrom(text: string): number | null {
  const percent = /All files[^\n]*?(\d+(?:\.\d+)?)\s*%/i.exec(text)
  if (percent) return Number(percent[1])
  const table = /All files\s*\|\s*(\d+(?:\.\d+)?)/i.exec(text)
  return table ? Number(table[1]) : null
}

// Reads the summary lines common runners print. A metric the output does not name stays null:
// "not reported" must never become "zero", or every custom check would look like a regression.
export function parseCheckSummary(output: string): CheckSummary | null {
  const text = output.replace(ANSI, '')
  const tests = testsFrom(text)
  const typeErrors = typeErrorsFrom(text)
  const coverage = coverageFrom(text)
  if (!tests && typeErrors === null && coverage === null) return null
  return { tests, typeErrors, coverage }
}

export function compareCheckSummary(current: CheckSummary, baseline: CheckSummary): { verdict: CheckVerdict; delta: CheckDelta } {
  const testsPassed = current.tests && baseline.tests ? current.tests.passed - baseline.tests.passed : null
  const testsFailed = current.tests && baseline.tests ? current.tests.failed - baseline.tests.failed : null
  const typeErrors = current.typeErrors !== null && baseline.typeErrors !== null ? current.typeErrors - baseline.typeErrors : null
  const coverage = current.coverage !== null && baseline.coverage !== null
    ? Math.round((current.coverage - baseline.coverage) * 10) / 10
    : null
  const regressed = (testsFailed !== null && testsFailed > 0)
    || (testsPassed !== null && testsPassed < 0)
    || (typeErrors !== null && typeErrors > 0)
    || (coverage !== null && coverage < -EPSILON)
  const improved = (testsFailed !== null && testsFailed < 0)
    || (testsPassed !== null && testsPassed > 0)
    || (typeErrors !== null && typeErrors < 0)
    || (coverage !== null && coverage > EPSILON)
  const comparable = testsPassed !== null || testsFailed !== null || typeErrors !== null || coverage !== null
  return {
    verdict: regressed ? 'regressed' : improved ? 'improved' : comparable ? 'unchanged' : 'unknown',
    delta: { testsPassed, testsFailed, typeErrors, coverage }
  }
}
