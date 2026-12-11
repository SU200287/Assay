import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const BACKUP_KEEP = 5

// SQLite string literal, including the quotes. Paths come from the user's home, so a quote there
// must not end the statement.
function sqliteString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

// The database is intact but cannot be read; never recreate it and never back it up over itself.
export class DatabaseUnreadable extends Error {
  constructor(
    readonly file: string,
    readonly problem: string,
    options?: ErrorOptions
  ) {
    super(`database ${file} could not be opened or failed its integrity check: ${problem}`, options)
    this.name = 'DatabaseUnreadable'
  }
}

// A consistent copy of the database before the first store opens it. VACUUM INTO includes WAL
// frames, so a crash between the last commit and shutdown does not lose the trailing write.
export async function backupDatabase(
  file: string,
  directory: string,
  options: { now?: () => number; keep?: number } = {}
): Promise<string | null> {
  if (!(await stat(file).catch(() => null))?.isFile()) return null
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const now = options.now ?? Date.now
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-')
  const target = join(directory, `antumi-${stamp}-${randomUUID().slice(0, 8)}.db`)
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file)
    db.exec('PRAGMA busy_timeout = 5000')
    const problem = db.prepare('PRAGMA quick_check').all().find((row) => row.quick_check !== 'ok')
    if (problem) throw new DatabaseUnreadable(file, String(problem.quick_check))
    db.exec(`VACUUM INTO ${sqliteString(target)}`)
    await chmod(target, 0o600)
  } catch (error) {
    if (error instanceof DatabaseUnreadable) throw error
    throw new DatabaseUnreadable(file, error instanceof Error ? error.message : String(error), { cause: error })
  } finally {
    db?.close()
  }
  await pruneBackups(directory, options.keep ?? BACKUP_KEEP)
  return target
}

// Only files this module writes are considered: the timestamp prefix keeps the newest last.
export async function pruneBackups(directory: string, keep = BACKUP_KEEP): Promise<void> {
  const names = (await readdir(directory).catch(() => []))
    .filter((name) => /^antumi-\d{4}-\d{2}-\d{2}T.*\.db$/.test(name))
    .sort()
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    await rm(join(directory, name), { force: true }).catch(() => {})
  }
}
