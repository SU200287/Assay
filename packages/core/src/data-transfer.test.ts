import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

const cli = join(process.cwd(), 'packages/core/bin/assay.mjs')

describe('assay export and import', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function folder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'assay-transfer-test-'))
    dirs.push(dir)
    return dir
  }

  function home(value: string): string {
    const dir = folder()
    const db = new DatabaseSync(join(dir, 'antumi.db'))
    try {
      db.exec('CREATE TABLE t (value TEXT)')
      db.prepare('INSERT INTO t VALUES (?)').run(value)
    } finally {
      db.close()
    }
    writeFileSync(join(dir, 'chat-settings.json'), JSON.stringify({ value }))
    mkdirSync(join(dir, 'sessions', 'chat'), { recursive: true })
    writeFileSync(join(dir, 'sessions', 'chat', 'chat.jsonl'), `${value}\n`)
    return dir
  }

  function run(args: string[], root: string) {
    return spawnSync(process.execPath, [cli, ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ANTUMI_HOME: root },
      encoding: 'utf8',
      timeout: 30_000
    })
  }

  function exported(): string {
    const source = home('exported')
    const out = join(folder(), 'export')
    const result = run(['export', '--out', out], source)
    expect(result.status, result.stderr).toBe(0)
    return out
  }

  function valueOf(root: string): unknown {
    const db = new DatabaseSync(join(root, 'antumi.db'), { readOnly: true })
    try {
      return db.prepare('SELECT value FROM t').get()
    } finally {
      db.close()
    }
  }

  it('exports the database, settings and sessions, then imports them', () => {
    const out = exported()
    expect(existsSync(join(out, 'manifest.json'))).toBe(true)
    expect(existsSync(join(out, 'sessions', 'chat', 'chat.jsonl'))).toBe(true)

    const target = home('old')
    const result = run(['import', out, '--yes'], target)
    expect(result.status, result.stderr).toBe(0)
    expect(valueOf(target)).toMatchObject({ value: 'exported' })
    expect(readFileSync(join(target, 'chat-settings.json'), 'utf8')).toBe(JSON.stringify({ value: 'exported' }))
    expect(readFileSync(join(target, 'sessions', 'chat', 'chat.jsonl'), 'utf8')).toBe('exported\n')
    const backup = readdirSync(join(target, 'backups')).find((name) => name.startsWith('pre-import-'))
    if (!backup) throw new Error('no pre-import backup')
    expect(readFileSync(join(target, 'backups', backup, 'sessions', 'chat', 'chat.jsonl'), 'utf8')).toBe('old\n')
  })

  it('refuses an import without --yes and leaves the destination alone', () => {
    const out = exported()
    const target = home('old')
    const result = run(['import', out], target)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('--yes')
    expect(valueOf(target)).toMatchObject({ value: 'old' })
  })

  it('refuses an export from a newer protocol', () => {
    const out = exported()
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
    writeFileSync(join(out, 'manifest.json'), JSON.stringify({ ...manifest, protocolVersion: manifest.protocolVersion + 1 }))
    const target = home('old')
    const result = run(['import', out, '--yes'], target)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('协议')
    expect(valueOf(target)).toMatchObject({ value: 'old' })
  })

  it('refuses a tampered export before touching the destination', () => {
    const out = exported()
    writeFileSync(join(out, 'antumi.db'), `${readFileSync(join(out, 'antumi.db'), 'utf8')}x`)
    const target = home('old')
    const result = run(['import', out, '--yes'], target)
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/大小不一致|校验失败/)
    expect(valueOf(target)).toMatchObject({ value: 'old' })
  })
})
