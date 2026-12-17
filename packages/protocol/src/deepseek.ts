import { z } from 'zod'

// One currency row DeepSeek's /user/balance returns. Amounts are already in major units (CNY/USD).
export const DeepSeekBalanceEntry = z.object({
  currency: z.string(),
  total: z.number(),
  granted: z.number(),
  toppedUp: z.number()
})
export type DeepSeekBalanceEntry = z.infer<typeof DeepSeekBalanceEntry>

// not-configured: the active agent is not using a DeepSeek key, so no chip is shown.
export const DeepSeekStatus = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), available: z.boolean(), entries: z.array(DeepSeekBalanceEntry) }),
  z.object({ status: z.literal('not-configured') }),
  z.object({ status: z.literal('failed'), message: z.string().nullable() })
])
export type DeepSeekStatus = z.infer<typeof DeepSeekStatus>
