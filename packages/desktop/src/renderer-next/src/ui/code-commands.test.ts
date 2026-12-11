import { describe, expect, it } from 'vitest'
import { blockCommand, runsAtOnce } from './code-commands'

describe('runnable code blocks', () => {
  it('takes a shell fence and runs only a single line at once', () => {
    expect(blockCommand('bash', 'npm test\n')).toBe('npm test')
    expect(runsAtOnce('npm test')).toBe(true)
    expect(blockCommand('sh', 'cd app\nnpm test')).toBe('cd app\nnpm test')
    expect(runsAtOnce('cd app\nnpm test')).toBe(false)
  })

  it('takes only prompted lines from a console block', () => {
    expect(blockCommand('console', '$ npm test\nrunning...\n$ npm run build')).toBe(
      'npm test\nnpm run build'
    )
    expect(blockCommand('shell-session', 'no prompt here')).toBeNull()
  })

  it('leaves other languages alone', () => {
    expect(blockCommand('ts', 'const answer = 42')).toBeNull()
    expect(blockCommand(null, 'echo hi')).toBeNull()
    expect(blockCommand('bash', '   ')).toBeNull()
  })
})
