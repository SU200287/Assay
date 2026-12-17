import { describe, expect, it } from 'vitest'
import { findFileLinks, resolveTerminalPath } from './terminal-file-links'

const line = (text: string) => [{ text, wrapped: false }]

describe('terminal file links', () => {
  it('finds relative and absolute paths with line and column', () => {
    expect(findFileLinks(line('edited src/app.ts:12:3 and /repo/lib/a.py.'))).toEqual([
      {
        path: 'src/app.ts',
        line: 12,
        col: 3,
        startLine: 0,
        startCol: 7,
        endLine: 0,
        endCol: 22
      },
      {
        path: '/repo/lib/a.py',
        startLine: 0,
        startCol: 27,
        endLine: 0,
        endCol: 41
      }
    ])
  })

  it('links a bare filename only when it carries a line', () => {
    expect(findFileLinks(line('see app.ts:4, or app.ts'))).toEqual([
      {
        path: 'app.ts',
        line: 4,
        startLine: 0,
        startCol: 4,
        endLine: 0,
        endCol: 12
      }
    ])
  })

  it('does not treat URL path segments or prose slashes as files', () => {
    expect(findFileLinks(line('https://a.test/src/app.ts and/or other'))).toEqual([])
  })

  it('resolves relative paths against the terminal cwd and folds dot segments', () => {
    expect(resolveTerminalPath('/repo/worktree', 'src/a.ts')).toBe('/repo/worktree/src/a.ts')
    expect(resolveTerminalPath('/repo/worktree', '../shared/a.ts')).toBe('/repo/shared/a.ts')
    expect(resolveTerminalPath('C:\\repo\\worktree', 'src\\a.ts')).toBe('C:\\repo\\worktree\\src\\a.ts')
    expect(resolveTerminalPath('/repo', '/abs/a.ts')).toBe('/abs/a.ts')
  })
})
