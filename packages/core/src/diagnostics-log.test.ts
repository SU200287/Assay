import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DiagnosticLog, redactDiagnosticText } from './diagnostics-log'

describe('diagnostic log', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function folder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'assay-diagnostics-test-'))
    dirs.push(dir)
    return dir
  }

  it('redacts home paths, tokens and known key shapes', () => {
    const home = join('C:', 'Users', 'jing.su', 'AppData', 'Local', 'assay')
    const text = `open ${join(home, 'core.json')} token=abc123 Bearer xyz sk-abcdefghijklmnop`
    const redacted = redactDiagnosticText(text, home)
    expect(redacted).toContain('~')
    expect(redacted).not.toContain('abc123')
    expect(redacted).not.toContain('xyz')
    expect(redacted).not.toContain('sk-abcdefghijklmnop')
  })

  it('keeps only the newest entries in memory and writes every entry to disk', () => {
    const dir = folder()
    const file = join(dir, 'diagnostics.log')
    const log = new DiagnosticLog(file, dir, 2)
    log.append('warn', ['one'])
    log.append('error', ['two'])
    log.append('error', ['three'])
    expect(log.recent().map((entry) => entry.message)).toEqual(['two', 'three'])
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(lines.map((line) => line.message)).toEqual(['one', 'two', 'three'])
  })

  it('rotates the file when it grows past the limit', () => {
    const dir = folder()
    const file = join(dir, 'diagnostics.log')
    const log = new DiagnosticLog(file, dir, 10, 10)
    log.append('warn', ['first entry'])
    expect(existsSync(`${file}.1`)).toBe(false)
    log.append('warn', ['second entry'])
    expect(existsSync(`${file}.1`)).toBe(true)
  })

  it('captures console errors while installed and restores them', () => {
    const dir = folder()
    const log = new DiagnosticLog(join(dir, 'diagnostics.log'), dir)
    log.install()
    try {
      console.error('captured', { token: 'secret' })
    } finally {
      log.uninstall()
    }
    const entry = log.recent().at(-1)
    expect(entry?.level).toBe('error')
    expect(entry?.message).toContain('captured')
    expect(entry?.message).not.toContain('secret')
  })
})
