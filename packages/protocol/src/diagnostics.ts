import { z } from 'zod'

// A diagnostic entry is already redacted by core; the report never carries credentials or the
// user's absolute paths.
export const DiagnosticsError = z.object({
  at: z.number(),
  level: z.enum(['warn', 'error']),
  message: z.string().max(4000)
})
export type DiagnosticsError = z.infer<typeof DiagnosticsError>

export const DiagnosticsAgent = z.object({
  agent: z.string(),
  availability: z.string(),
  version: z.string().nullable(),
  channel: z.string()
})
export type DiagnosticsAgent = z.infer<typeof DiagnosticsAgent>

export const DiagnosticsReport = z.object({
  format: z.literal('assay-diagnostics'),
  formatVersion: z.literal(1),
  generatedAt: z.number(),
  app: z.object({
    name: z.literal('Assay'),
    version: z.string(),
    protocolVersion: z.number().int().nonnegative(),
    node: z.string(),
    platform: z.string(),
    arch: z.string()
  }),
  // The database file is named, never addressed by an absolute path.
  database: z.object({
    file: z.literal('antumi.db'),
    userVersion: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative()
  }),
  agents: z.array(DiagnosticsAgent).max(32),
  rpc: z.object({
    calls: z.number().int().nonnegative(),
    failures: z.number().int().nonnegative(),
    failureRate: z.number().min(0).max(1),
    byMethod: z.array(z.object({
      method: z.string(),
      calls: z.number().int().nonnegative(),
      failures: z.number().int().nonnegative()
    })).max(50)
  }),
  errors: z.array(DiagnosticsError).max(200),
  // The rolling log beside the report, when core keeps one.
  logFile: z.string().nullable()
})
export type DiagnosticsReport = z.infer<typeof DiagnosticsReport>
