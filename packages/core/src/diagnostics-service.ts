import { statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DiagnosticsReport as Report, type DiagnosticsReport } from '@antumi/protocol'
import type { DiagnosticLog } from './diagnostics-log'
import type { RpcStats } from './rpc-server'

export type DiagnosticsAgent = {
  agent: string
  availability: string
  version: string | null
  channel: string
}

export type DiagnosticsDependencies = {
  home: string
  version: string
  protocolVersion: number
  database: string
  log: Pick<DiagnosticLog, 'recent' | 'path'>
  stats: () => RpcStats
  agents: () => Promise<DiagnosticsAgent[]>
  now?: () => number
}

// Writes a report the user can hand to support. It names files but never includes their absolute
// paths, credentials, prompts or chat contents.
export class DiagnosticsService {
  constructor(private readonly deps: DiagnosticsDependencies) {}

  async export(): Promise<{ path: string; report: DiagnosticsReport }> {
    const now = this.deps.now?.() ?? Date.now()
    const stats = this.deps.stats()
    let agents: DiagnosticsAgent[] = []
    try {
      agents = await this.deps.agents()
    } catch {
      // An agent probe that fails is not a reason to fail the whole report.
    }
    const report = Report.parse({
      format: 'assay-diagnostics',
      formatVersion: 1,
      generatedAt: now,
      app: {
        name: 'Assay',
        version: this.deps.version,
        protocolVersion: this.deps.protocolVersion,
        node: process.versions.node,
        platform: process.platform,
        arch: process.arch
      },
      database: {
        file: 'antumi.db',
        userVersion: this.databaseVersion(),
        bytes: statSync(this.deps.database, { throwIfNoEntry: false })?.size ?? 0
      },
      agents,
      rpc: {
        calls: stats.calls,
        failures: stats.failures,
        failureRate: stats.calls === 0 ? 0 : stats.failures / stats.calls,
        byMethod: stats.byMethod
      },
      errors: this.deps.log.recent(),
      logFile: basename(this.deps.log.path())
    })

    const directory = join(this.deps.home, 'diagnostics')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const file = join(directory, `diagnostics-${new Date(now).toISOString().replace(/[:.]/g, '-')}.json`)
    await writeFile(file, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
    return { path: file, report }
  }

  private databaseVersion(): number {
    try {
      const db = new DatabaseSync(this.deps.database, { readOnly: true })
      try {
        return Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
      } finally {
        db.close()
      }
    } catch {
      return 0
    }
  }
}
