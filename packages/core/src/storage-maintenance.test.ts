import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  cleanupStorage,
  pruneWireLogs,
  runStorageMaintenance,
  storageUsage,
  type StoragePaths
} from './storage-maintenance'

const root = mkdtempSync(path.join(os.tmpdir(), 'antumi-storage-'))
const DAY = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000
afterAll(() => rmSync(root, { recursive: true, force: true }))

const paths: StoragePaths = {
  sessions: path.join(root, 'sessions'),
  exports: path.join(root, 'exports'),
  backups: path.join(root, 'backups'),
  attachments: path.join(root, 'attachments')
}

function put(relative: string, bytes: number, ageMs = 0): string {
  const file = path.join(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, 'x'.repeat(bytes))
  // Every fixture gets an explicit mtime relative to NOW, including the fresh ones.
  const at = new Date(NOW - ageMs)
  utimesSync(file, at, at)
  return file
}

describe('storage maintenance', () => {
  it('reports usage by category', async () => {
    put('sessions/conv-a/stages/s1.jsonl', 1000)
    put('sessions/conv-a/wire/w.jsonl', 200)
    put('sessions/conv-a.spill/spill.txt', 100)
    put('exports/session.md', 150, 40 * DAY)
    put('backups/antumi.db', 700)
    put('attachments/a.png', 50)
    const usage = await storageUsage(paths)
    expect(usage).toMatchObject({
      stagesBytes: 1000,
      wireBytes: 200,
      spillBytes: 100,
      sessionsBytes: 1300,
      exportsBytes: 150,
      backupsBytes: 700,
      attachmentsBytes: 50,
      totalBytes: 2200
    })
  })

  it('prunes old wire logs, spills and exports, keeping stage logs and the newest files', async () => {
    const oldWire = put('sessions/conv-b/wire/old.jsonl', 300, 8 * DAY)
    const newWire = put('sessions/conv-b/wire/new.jsonl', 250)
    const oldSpill = put('sessions/conv-b.spill/old.txt', 400, 20 * DAY)
    const newSpill = put('sessions/conv-c.spill/new.txt', 120)
    const stage = put('sessions/conv-b/stages/s2.jsonl', 900)
    const oldExport = put('exports/old.md', 500, 40 * DAY)
    const newExport = put('exports/new.md', 100)

    // Includes the old export the usage test left behind.
    const freed = await runStorageMaintenance(paths, NOW)
    expect(freed).toBe(150 + 300 + 400 + 500)
    expect(existsSync(oldWire)).toBe(false)
    expect(existsSync(newWire)).toBe(true)
    expect(existsSync(oldSpill)).toBe(false)
    expect(existsSync(newSpill)).toBe(true)
    expect(existsSync(stage)).toBe(true)
    expect(existsSync(oldExport)).toBe(false)
    expect(existsSync(newExport)).toBe(true)

    // Explicit cleanup removes everything in the chosen categories only (including the fresh files
    // the first test left behind: wire 200 + 250, spills 100 + 120, exports 150 + 100).
    const cleaned = await cleanupStorage(paths, ['wire', 'spills', 'exports'])
    expect(cleaned.freedBytes).toBe(200 + 250 + 100 + 120 + 100)
    expect(existsSync(newWire)).toBe(false)
    expect(existsSync(newSpill)).toBe(false)
    expect(existsSync(newExport)).toBe(false)
    expect(existsSync(stage)).toBe(true)
    expect(cleaned.status).toMatchObject({ wireBytes: 0, spillBytes: 0, exportsBytes: 0, stagesBytes: 1900 })
  })

  it('caps wire logs by total bytes while always keeping the newest file', async () => {
    const dir = path.join(root, 'budget')
    const file = (name: string, bytes: number, ageMs = 0) => {
      const target = path.join(dir, 'c', 'wire', name)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, 'x'.repeat(bytes))
      const at = new Date(NOW - ageMs)
      utimesSync(target, at, at)
      return target
    }
    const newest = file('newest.jsonl', 80)
    const middle = file('middle.jsonl', 60, 1000)
    const oldest = file('oldest.jsonl', 60, 2000)
    const freed = await pruneWireLogs(dir, { now: NOW, maxBytes: 100, maxAgeMs: 30 * DAY })
    expect(freed).toBe(60 + 60)
    expect(existsSync(newest)).toBe(true)
    expect(existsSync(middle)).toBe(false)
    expect(existsSync(oldest)).toBe(false)
  })
})
