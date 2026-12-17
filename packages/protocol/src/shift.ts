import { z } from 'zod'
import { AgentKind } from './task'

// 值班班次设置：本地时间的分钟数（0..1439）；startMinute > endMinute 表示跨午夜班次。
// 未启用时仍可生成交班摘要，只是不标记“当前值班中”。
export const ShiftSettings = z.object({
  enabled: z.boolean(),
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(0).max(1439),
  // 上一次交班/查看摘要的时间；下一次摘要按它统计“上次交班以来”的变化。
  lastSeenAt: z.number().nullable()
})
export type ShiftSettings = z.infer<typeof ShiftSettings>

export const ShiftPatch = z.object({
  enabled: z.boolean().optional(),
  startMinute: z.number().int().min(0).max(1439).optional(),
  endMinute: z.number().int().min(0).max(1439).optional(),
  markSeen: z.boolean().optional()
})
export type ShiftPatch = z.infer<typeof ShiftPatch>

export const ShiftQuota = z.object({
  agent: AgentKind,
  state: z.enum(['ok', 'tight', 'exhausted', 'unknown']),
  usedPercent: z.number().nullable(),
  resetsAt: z.number().nullable()
})
export type ShiftQuota = z.infer<typeof ShiftQuota>

export const ShiftAction = z.object({
  kind: z.enum(['task', 'conversation']),
  id: z.string(),
  title: z.string(),
  reason: z.string()
})
export type ShiftAction = z.infer<typeof ShiftAction>

export const ShiftDigest = z.object({
  generatedAt: z.number(),
  active: z.boolean(),
  settings: ShiftSettings,
  since: z.number().nullable(),
  summary: z.string(),
  tasks: z.object({
    running: z.number().int().nonnegative(),
    review: z.number().int().nonnegative(),
    awaiting: z.number().int().nonnegative(),
    doneSince: z.number().int().nonnegative(),
    abandonedSince: z.number().int().nonnegative()
  }),
  conversations: z.object({
    running: z.number().int().nonnegative(),
    awaiting: z.number().int().nonnegative()
  }),
  // 按当前值班应优先使用的顺序排列。
  quota: z.array(ShiftQuota),
  recommendedAgent: AgentKind.nullable(),
  actions: z.array(ShiftAction)
})
export type ShiftDigest = z.infer<typeof ShiftDigest>
