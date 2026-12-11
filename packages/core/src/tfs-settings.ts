import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// A project's own TFVC ignore lines, kept in core's database. The built-in defaults live in
// tfs-service and are not stored: a later release can tighten them without rewriting user data.
export class TfsSettingsStore {
  private readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('CREATE TABLE IF NOT EXISTS tfs_ignore (project TEXT PRIMARY KEY, rules TEXT NOT NULL)')
  }

  close(): void {
    this.db.close()
  }

  rules(project: string): string[] {
    const row = this.db.prepare('SELECT rules FROM tfs_ignore WHERE project = ?').get(key(project))
    if (!row) return []
    const raw = row.rules
    if (typeof raw !== 'string') return []
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
    } catch {
      return []
    }
  }

  set(project: string, rules: readonly string[]): void {
    this.db.prepare('INSERT INTO tfs_ignore(project, rules) VALUES (?, ?) ON CONFLICT(project) DO UPDATE SET rules = excluded.rules')
      .run(key(project), JSON.stringify([...rules]))
  }
}

// Windows paths are case-insensitive: the same project reached with different casing keeps one row.
function key(project: string): string {
  const resolved = path.resolve(project)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
