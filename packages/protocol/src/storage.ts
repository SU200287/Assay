import { z } from 'zod'

// Storage housekeeping for the data directory: what occupies it and which cached/log files a
// cleanup may remove. Source logs (stages), conversations, attachments and backups stay untouched
// by the cleanup targets except the explicit exports directory.
export const STORAGE_TARGETS = ['wire', 'spills', 'exports'] as const
export const StorageTarget = z.enum(STORAGE_TARGETS)
export type StorageTarget = z.infer<typeof StorageTarget>

export const StorageUsage = z.object({
  sessionsBytes: z.number().int().nonnegative(),
  stagesBytes: z.number().int().nonnegative(),
  wireBytes: z.number().int().nonnegative(),
  spillBytes: z.number().int().nonnegative(),
  exportsBytes: z.number().int().nonnegative(),
  backupsBytes: z.number().int().nonnegative(),
  attachmentsBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative()
})
export type StorageUsage = z.infer<typeof StorageUsage>

export const StorageCleanupParams = z.object({
  targets: z.array(StorageTarget).min(1).max(STORAGE_TARGETS.length)
})
export type StorageCleanupParams = z.infer<typeof StorageCleanupParams>

export const StorageCleanupResult = z.object({
  freedBytes: z.number().int().nonnegative(),
  status: StorageUsage
})
export type StorageCleanupResult = z.infer<typeof StorageCleanupResult>
