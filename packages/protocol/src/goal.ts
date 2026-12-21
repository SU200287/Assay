import { z } from 'zod'

// A long-running conversation goal: one persistent objective per conversation plus the state that
// lets core automatically continue the work in rounds after each turn settles. Rounds are bounded
// by maxGoalRounds; the round counter only advances when core actually admits another round.

export const GOAL_DEFAULT_MAX_ROUNDS = 256
export const GOAL_MAX_ROUNDS_LIMIT = 1000
export const GOAL_BLOCKED_AFTER_ROUNDS = 3

export const GoalPhase = z.enum(['active', 'paused', 'blocked', 'complete'])
export type GoalPhase = z.infer<typeof GoalPhase>

export const GoalBlocker = z.object({
  code: z.string().min(1).max(64),
  message: z.string().min(1).max(2000)
})
export type GoalBlocker = z.infer<typeof GoalBlocker>

export const Goal = z.object({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  objective: z.string().min(1).max(4000),
  phase: GoalPhase,
  blocker: GoalBlocker.nullable(),
  // Optimistic concurrency: every durable mutation advances revision by one.
  revision: z.number().int().positive(),
  maxGoalRounds: z.number().int().min(1).max(GOAL_MAX_ROUNDS_LIMIT),
  roundsStarted: z.number().int().nonnegative(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type Goal = z.infer<typeof Goal>

// What clients see: the durable goal plus the process-local continuation activation (after a
// restart an active goal is not armed until a human message or resume arms it again).
export const GoalState = z.object({
  goal: Goal.nullable(),
  armed: z.boolean()
})
export type GoalState = z.infer<typeof GoalState>

export const GoalGetParams = z.object({ conversationId: z.string().uuid() })
export type GoalGetParams = z.infer<typeof GoalGetParams>

export const GoalCreateParams = z.object({
  conversationId: z.string().uuid(),
  objective: z.string().trim().min(1).max(4000),
  maxGoalRounds: z.number().int().min(1).max(GOAL_MAX_ROUNDS_LIMIT).optional(),
  // True when an agent calls through its MCP tool; the caller then has to be a direct human turn
  // for state-changing actions that need human authority.
  asAgent: z.boolean().optional()
})
export type GoalCreateParams = z.infer<typeof GoalCreateParams>

export const GoalUpdateAction = z.enum(['edit', 'pause', 'resume', 'complete', 'block', 'clear'])
export type GoalUpdateAction = z.infer<typeof GoalUpdateAction>

export const GoalUpdateParams = z.object({
  conversationId: z.string().uuid(),
  goalId: z.string().uuid(),
  revision: z.number().int().positive(),
  action: GoalUpdateAction,
  objective: z.string().trim().min(1).max(4000).optional(),
  maxGoalRounds: z.number().int().min(1).max(GOAL_MAX_ROUNDS_LIMIT).optional(),
  blockedReason: z.string().trim().min(1).max(2000).optional(),
  // See GoalCreateParams.asAgent.
  asAgent: z.boolean().optional()
})
export type GoalUpdateParams = z.infer<typeof GoalUpdateParams>
