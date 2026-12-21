import { z } from 'zod'
import { GOAL_BLOCKED_AFTER_ROUNDS, GOAL_DEFAULT_MAX_ROUNDS, GOAL_MAX_ROUNDS_LIMIT, type Goal, type RpcConnection } from '@antumi/protocol'
import type { ToolOutcome } from './mcp-browser-tools'

export type GoalToolKind = 'get' | 'create' | 'update'

export type GoalTools = {
  call(kind: GoalToolKind, args: Record<string, unknown>): Promise<ToolOutcome>
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const
const acts = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const

export const GOAL_ARGUMENTS: Record<GoalToolKind, z.ZodType<Record<string, unknown>>> = {
  get: z.object({}),
  create: z.object({
    objective: z.string().trim().min(1).max(4000),
    maxGoalRounds: z.number().int().min(1).max(GOAL_MAX_ROUNDS_LIMIT).optional()
  }),
  update: z.object({
    goalId: z.string().uuid(),
    revision: z.number().int().positive(),
    action: z.enum(['edit', 'pause', 'resume', 'complete', 'block']),
    objective: z.string().trim().min(1).max(4000).optional(),
    maxGoalRounds: z.number().int().min(1).max(GOAL_MAX_ROUNDS_LIMIT).optional(),
    blockedReason: z.string().trim().min(1).max(2000).optional()
  })
}

const PHASE_LABELS: Record<Goal['phase'], string> = {
  active: '进行中',
  paused: '已暂停（等待用户恢复）',
  blocked: '受阻',
  complete: '已完成'
}

export function formatGoal(goal: Goal | null): string {
  if (!goal) return '当前会话没有长期目标。'
  const lines = [
    '当前长期目标：',
    `- id：${goal.id}`,
    `- 状态：${goal.phase}（${PHASE_LABELS[goal.phase]}）`,
    `- 目标：${goal.objective}`,
    `- 已进行续行轮次：${goal.roundsStarted}/${goal.maxGoalRounds}`,
    `- revision：${goal.revision}`
  ]
  if (goal.blocker) lines.push(`- 阻碍（${goal.blocker.code}）：${goal.blocker.message}`)
  return lines.join('\n')
}

export const GOAL_TOOL_SPECS = [
  {
    kind: 'get' as const,
    name: 'goal_get',
    title: '读取当前长期目标',
    description:
      '读取当前会话的长期目标，包括 id、revision、phase、已进行/最大轮次和阻碍原因。长期目标在每轮结束后由 core 按上限自动续行，直到完成、受阻、用户暂停或清除。只读。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readOnly
  },
  {
    kind: 'create' as const,
    name: 'goal_create',
    title: '创建长期目标',
    description:
      `当用户的直接请求是一件需要跨多轮持续推进、直到完成的长任务时，为当前会话创建持久目标（objective 必填，maxGoalRounds 可选，默认 ${GOAL_DEFAULT_MAX_ROUNDS}）。单轮工作不要创建。创建要在用户直接请求的这一轮完成；自动续行轮次里不能创建。已有未完成目标时先用 goal_get 读取并更新或完成它。`,
    inputSchema: {
      type: 'object',
      properties: {
        objective: { type: 'string', description: '从用户直接请求里得到的、具体的完成目标' },
        maxGoalRounds: { type: 'integer', minimum: 1, maximum: GOAL_MAX_ROUNDS_LIMIT, description: `最多自动续行多少轮，默认 ${GOAL_DEFAULT_MAX_ROUNDS}` }
      },
      required: ['objective'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'update' as const,
    name: 'goal_update',
    title: '更新长期目标',
    description:
      `更新当前长期目标，必须带 goal_get 返回的 goalId 和 revision。action：edit（改 objective 或 maxGoalRounds）、pause、resume、complete、block（必须带 blockedReason；自动续行里至少已进行 ${GOAL_BLOCKED_AFTER_ROUNDS} 轮才能 block）。edit/pause/resume 只在用户直接要求时使用；complete 和 block 也可以在自动续行轮次里使用。暂停中的目标只能由用户恢复；清除目标只能由用户操作。`,
    inputSchema: {
      type: 'object',
      properties: {
        goalId: { type: 'string', description: 'goal_get 返回的 id' },
        revision: { type: 'integer', minimum: 1, description: 'goal_get 返回的 revision（乐观并发）' },
        action: { type: 'string', enum: ['edit', 'pause', 'resume', 'complete', 'block'], description: '要执行的操作' },
        objective: { type: 'string', description: 'edit：新的目标（至少给 objective 或 maxGoalRounds 之一）' },
        maxGoalRounds: { type: 'integer', minimum: 1, maximum: GOAL_MAX_ROUNDS_LIMIT, description: 'edit：新的最大自动续行轮数' },
        blockedReason: { type: 'string', description: 'block：具体是什么阻碍连续多轮没有进展' }
      },
      required: ['goalId', 'revision', 'action'],
      additionalProperties: false
    },
    annotations: acts
  }
]

export function goalToolsOverCore(withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>, conversationId: string): GoalTools {
  return {
    async call(kind, args) {
      try {
        return await withCore(async (rpc) => {
          const state = await (async () => {
            if (kind === 'get') return rpc.call('goal.get', { conversationId })
            if (kind === 'create') {
              return rpc.call('goal.create', {
                conversationId,
                objective: args.objective as string,
                ...(args.maxGoalRounds !== undefined ? { maxGoalRounds: args.maxGoalRounds as number } : {}),
                asAgent: true
              })
            }
            return rpc.call('goal.update', {
              conversationId,
              goalId: args.goalId as string,
              revision: args.revision as number,
              action: args.action as 'edit' | 'pause' | 'resume' | 'complete' | 'block',
              ...(args.objective !== undefined ? { objective: args.objective as string } : {}),
              ...(args.maxGoalRounds !== undefined ? { maxGoalRounds: args.maxGoalRounds as number } : {}),
              ...(args.blockedReason !== undefined ? { blockedReason: args.blockedReason as string } : {}),
              asAgent: true
            })
          })()
          const activation = state.goal?.phase === 'active' && !state.armed
            ? '\n- 自动续行：未激活（重启后需要用户发一条消息，或在界面点「恢复」）'
            : ''
          const created = kind === 'create' ? '\n\n目标已创建；这一轮结束后，只要目标仍是进行中且没有被阻挡，core 会自动开始下一轮续行。' : ''
          return { text: formatGoal(state.goal) + activation + created }
        })
      } catch (error) {
        return { text: `目标操作失败：${error instanceof Error ? error.message : String(error)}`, isError: true }
      }
    }
  }
}
