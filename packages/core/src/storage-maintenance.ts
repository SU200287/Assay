import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { StorageTarget, StorageUsage } from '@antumi/protocol'

// Housekeeping for the data directory. Debug wire logs, spilled tool outputs and old exports can
// grow without bound; the chat stages, conversations, attachments and database backups stay.
export const WIRE_LOG_MAX_BYTES = 256 * 1024 * 1024
export const WIRE_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const SPILL_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
export const EXPORT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000

export type StoragePaths = {
  sessions: string
  exports: string
  backups: string
  attachments: string
}

type FoundFile = { path: string; relative: string; size: number; mtimeMs: number }

async function listFiles(root: string, prefix = ''): Promise<FoundFile[]> {
  const found: FoundFile[] = []
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    const full = join(root, entry.name)
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      found.push(...await listFiles(full, relative))
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => null)
      if (info) found.push({ path: full, relative, size: info.size, mtimeMs: info.mtimeMs })
    }
  }
  return found
}

const sumBytes = (files: readonly FoundFile[]): number => files.reduce((total, file) => total + file.size, 0)

export async function storageUsage(paths: StoragePaths): Promise<StorageUsage> {
  const sessionFiles = await listFiles(paths.sessions)
  const exports = await listFiles(paths.exports)
  const backups = await listFiles(paths.backups)
  const attachments = await listFiles(paths.attachments)
  let stagesBytes = 0
  let wireBytes = 0
  let spillBytes = 0
  for (const file of sessionFiles) {
    const parts = file.relative.split('/')
    if (parts[0]?.endsWith('.spill')) spillBytes += file.size
    else if (parts.includes('wire')) wireBytes += file.size
    else if (parts.includes('stages')) stagesBytes += file.size
  }
  const sessionsBytes = sumBytes(sessionFiles)
  const exportsBytes = sumBytes(exports)
  const backupsBytes = sumBytes(backups)
  const attachmentsBytes = sumBytes(attachments)
  return {
    sessionsBytes,
    stagesBytes,
    wireBytes,
    spillBytes,
    exportsBytes,
    backupsBytes,
    attachmentsBytes,
    totalBytes: sessionsBytes + exportsBytes + backupsBytes + attachmentsBytes
  }
}

// Debug wire logs: drop files older than the age limit, then the oldest beyond the byte budget.
// The newest file is never removed, so a live stage keeps writing to its file.
export async function pruneWireLogs(
  sessions: string,
  options: { now?: number; maxBytes?: number; maxAgeMs?: number } = {}
): Promise<number> {
  const now = options.now ?? Date.now()
  const maxBytes = options.maxBytes ?? WIRE_LOG_MAX_BYTES
  const maxAgeMs = options.maxAgeMs ?? WIRE_LOG_MAX_AGE_MS
  const files = (await listFiles(sessions))
    .filter((file) => file.relative.split('/').includes('wire'))
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.relative.localeCompare(a.relative))
  let kept = 0
  let freed = 0
  for (const [index, file] of files.entries()) {
    const expired = now - file.mtimeMs > maxAgeMs
    const overBudget = index > 0 && kept + file.size > maxBytes
    if (expired || overBudget) {
      await rm(file.path, { force: true }).catch(() => {})
      freed += file.size
    } else {
      kept += file.size
    }
  }
  return freed
}

async function spillDirectories(sessions: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(sessions, { withFileTypes: true })
  } catch {
    return []
  }
  return entries.filter((entry) => entry.isDirectory() && entry.name.endsWith('.spill')).map((entry) => join(sessions, entry.name))
}

export async function pruneSpillDirs(
  sessions: string,
  options: { now?: number; maxAgeMs?: number } = {}
): Promise<number> {
  const now = options.now ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? SPILL_MAX_AGE_MS
  let freed = 0
  for (const directory of await spillDirectories(sessions)) {
    const files = await listFiles(directory)
    const newest = files.reduce((latest, file) => Math.max(latest, file.mtimeMs), 0)
    if (newest !== 0 && now - newest <= maxAgeMs) continue
    const dir = await stat(directory).catch(() => null)
    if (newest === 0 && (!dir || now - dir.mtimeMs <= maxAgeMs)) continue
    freed += sumBytes(files)
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
  return freed
}

export async function pruneExports(
  exports: string,
  options: { now?: number; maxAgeMs?: number } = {}
): Promise<number> {
  const now = options.now ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? EXPORT_MAX_AGE_MS
  let freed = 0
  for (const file of await listFiles(exports)) {
    if (now - file.mtimeMs <= maxAgeMs) continue
    await rm(file.path, { force: true }).catch(() => {})
    freed += file.size
  }
  return freed
}

async function removeWireLogs(sessions: string): Promise<number> {
  const files = (await listFiles(sessions)).filter((file) => file.relative.split('/').includes('wire'))
  let freed = 0
  for (const file of files) {
    await rm(file.path, { force: true }).catch(() => {})
    freed += file.size
  }
  return freed
}

async function removeSpillDirs(sessions: string): Promise<number> {
  let freed = 0
  for (const directory of await spillDirectories(sessions)) {
    freed += sumBytes(await listFiles(directory))
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
  return freed
}

async function removeExports(exports: string): Promise<number> {
  const files = await listFiles(exports)
  let freed = 0
  for (const file of files) {
    await rm(file.path, { force: true }).catch(() => {})
    freed += file.size
  }
  return freed
}

export async function cleanupStorage(
  paths: StoragePaths,
  targets: readonly StorageTarget[]
): Promise<{ freedBytes: number; status: StorageUsage }> {
  let freedBytes = 0
  if (targets.includes('wire')) freedBytes += await removeWireLogs(paths.sessions)
  if (targets.includes('spills')) freedBytes += await removeSpillDirs(paths.sessions)
  if (targets.includes('exports')) freedBytes += await removeExports(paths.exports)
  return { freedBytes, status: await storageUsage(paths) }
}

// Automatic retention run at core start and periodically afterwards.
export async function runStorageMaintenance(paths: StoragePaths, now = Date.now()): Promise<number> {
  let freedBytes = 0
  freedBytes += await pruneWireLogs(paths.sessions, { now })
  freedBytes += await pruneSpillDirs(paths.sessions, { now })
  freedBytes += await pruneExports(paths.exports, { now })
  return freedBytes
}
