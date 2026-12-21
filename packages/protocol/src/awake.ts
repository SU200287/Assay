import { z } from 'zod'

export const COMPUTER_AWAKE_MODES = ['on', 'auto', 'off'] as const
export const ComputerAwakeMode = z.enum(COMPUTER_AWAKE_MODES)
export type ComputerAwakeMode = z.infer<typeof ComputerAwakeMode>

export const ComputerAwakeStatus = z.object({
  mode: ComputerAwakeMode,
  // 保持电脑唤醒时是否同时让屏幕常亮；旧 core 没有这个字段。
  keepScreenOn: z.boolean().optional(),
  active: z.boolean(),
  workingAgents: z.number().int().nonnegative(),
  // Scheduled runs still waiting, which keep it awake as working agents do. Older cores leave it out.
  scheduledRuns: z.number().int().nonnegative().optional(),
  supported: z.boolean(),
  problem: z.string().nullable(),
  // Whether the machine can hold the display on too (keep-screen-on). Older cores leave it out.
  screenSupported: z.boolean().optional()
})
export type ComputerAwakeStatus = z.infer<typeof ComputerAwakeStatus>
