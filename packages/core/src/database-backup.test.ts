import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { backupDatabase, DatabaseUnreadable, pruneBackups } from './database-backup'

describe('database backup', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function folder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'assay-backup-test-'))
    dirs.push(dir)
    return dir
  }

  function database(file: string, value: string): void {
    const db = new DatabaseSync(file)
    try {
      db.exec('CREATE TABLE t (value TEXT)')
      db.prepare('INSERT INTO t VALUES (?)').run(value)
    } finally {
      db.close()
    }
  }

  it('copies a readable database before it is opened', async () => {
    const dir = folder()
    const file = join(dir, 'antumi.db')
    database(file, 'kept')
    const backup = await backupDatabase(file, join(dir, 'backups'), { now: () => Date.UTC(2026, 11, 11, 12, 0, 0) })
    expect(backup).not.toBeNull()
    const copy = new DatabaseSync(backup ?? '')
    try {
      expect(copy.prepare('SELECT value FROM t').get()).toMatchObject({ value: 'kept' })
    } finally {
      copy.close()
    }
  })

  it('does nothing when the home has never run', async () => {
    const dir = folder()
    expect(await backupDatabase(join(dir, 'missing.db'), join(dir, 'backups'))).toBeNull()
    expect(existsSync(join(dir, 'backups'))).toBe(false)
  })

  it('refuses a corrupt database and leaves it in place', async () => {
    const dir = folder()
    const file = join(dir, 'antumi.db')
    writeFileSync(file, 'not a sqlite database')
    await expect(backupDatabase(file, join(dir, 'backups'))).rejects.toThrow(DatabaseUnreadable)
    expect(readFileSync(file, 'utf8')).toBe('not a sqlite database')
  })

  it('keeps the newest five backups and leaves other files alone', async () => {
    const dir = folder()
    const backups = join(dir, 'backups')
    mkdirSync(backups)
    for (let i = 0; i < 7; i++) writeFileSync(join(backups, `antumi-2026-12-11T12-00-0${i}-000Z-0000000${i}.db`), 'x')
    writeFileSync(join(backups, 'notes.txt'), 'keep')
    await pruneBackups(backups, 5)
    expect(readdirSync(backups).sort()).toEqual([
      'antumi-2026-12-11T12-00-02-000Z-00000002.db',
      'antumi-2026-12-11T12-00-03-000Z-00000003.db',
      'antumi-2026-12-11T12-00-04-000Z-00000004.db',
      'antumi-2026-12-11T12-00-05-000Z-00000005.db',
      'antumi-2026-12-11T12-00-06-000Z-00000006.db',
      'notes.txt'
    ])
  })
})
