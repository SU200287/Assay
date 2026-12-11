import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { DiagnosticLog } from './diagnostics-log'
import { DiagnosticsService } from './diagnostics-service'

describe('diagnostics export', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function folder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'assay-report-test-'))
    dirs.push(dir)
    return dir
  }

  it('writes a redacted report with versions, schema and RPC stats', async () => {
    const home = folder()
    const database = join(home, 'antumi.db')
    const db = new DatabaseSync(database)
    try {
      db.exec('PRAGMA user_version = 7')
    } finally {
      db.close()
    }
    const log = new DiagnosticLog(join(home, 'diagnostics.log'), home)
    log.append('error', [`failed at ${join(home, 'core.json')} token=secret`])
    const service = new DiagnosticsService({
      home,
      version: '1.2.3',
      protocolVersion: 20,
      database,
      log,
      stats: () => ({ calls: 10, failures: 2, byMethod: [{ method: 'system.hello', calls: 10, failures: 2 }] }),
      agents: async () => [{ agent: 'claude', availability: 'current', version: '2.0.0', channel: 'native' }],
      now: () => Date.UTC(2026, 11, 11, 12, 0, 0)
    })
    const result = await service.export()
    expect(result.report.database.userVersion).toBe(7)
    expect(result.report.rpc.failureRate).toBeCloseTo(0.2)
    expect(result.report.agents).toHaveLength(1)
    expect(result.report.errors[0]?.message).not.toContain('secret')
    expect(result.report.errors[0]?.message).not.toContain(home)
    const written = JSON.parse(readFileSync(result.path, 'utf8'))
    expect(written.format).toBe('assay-diagnostics')
    expect(written.app.version).toBe('1.2.3')
    expect(written.database.file).toBe('antumi.db')
    expect(written.logFile).toBe('diagnostics.log')
  })
})
