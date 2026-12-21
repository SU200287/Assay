import { describe, expect, it } from 'vitest'
import type { RpcConnection } from '@antumi/protocol'
import { formatGoal, goalToolsOverCore } from './mcp-goal-tools'

const CONVERSATION = '00000000-0000-4000-8000-0000000000c3'
const goal = {
  id: '00000000-0000-4000-8000-0000000000d4',
  conversationId: CONVERSATION,
  objective: '把迁移做完',
  phase: 'active' as const,
  blocker: null,
  revision: 2,
  maxGoalRounds: 5,
  roundsStarted: 1,
  createdAt: 1,
  updatedAt: 2
}

describe('goal MCP tools', () => {
  it('reads, creates and updates through core, marking agent calls with asAgent', async () => {
    const calls: Array<[string, unknown]> = []
    const rpc = {
      call: async (method: string, params: unknown) => {
        calls.push([method, params])
        if (method === 'goal.update' && (params as { action?: string }).action === 'complete') return { goal: { ...goal, phase: 'complete', revision: 3 }, armed: false }
        return { goal, armed: true }
      }
    } as unknown as RpcConnection
    const tools = goalToolsOverCore(async (work) => work(rpc), CONVERSATION)

    const got = await tools.call('get', {})
    expect(got.isError).toBeFalsy()
    expect(got.text).toContain('把迁移做完')
    expect(got.text).toContain('1/5')
    expect(got.text).not.toContain('未激活')

    const created = await tools.call('create', { objective: '把测试做完', maxGoalRounds: 5 })
    expect(created.text).toContain('目标已创建')
    expect(calls[1]).toEqual(['goal.create', { conversationId: CONVERSATION, objective: '把测试做完', maxGoalRounds: 5, asAgent: true }])

    const completed = await tools.call('update', { goalId: goal.id, revision: 2, action: 'complete' })
    expect(completed.text).toContain('已完成')
    expect(calls[2]).toEqual(['goal.update', { conversationId: CONVERSATION, goalId: goal.id, revision: 2, action: 'complete', asAgent: true }])
  })

  it('marks an active but disarmed goal and turns core rejections into readable tool errors', async () => {
    const rpc = {
      call: async () => {
        throw new Error('自动续行轮次里只能 complete 或 block')
      }
    } as unknown as RpcConnection
    const tools = goalToolsOverCore(async (work) => work(rpc), CONVERSATION)
    const refused = await tools.call('create', { objective: 'x' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('目标操作失败')
    expect(refused.text).toContain('自动续行')

    const disarmedRpc = { call: async () => ({ goal, armed: false }) } as unknown as RpcConnection
    const disarmedTools = goalToolsOverCore(async (work) => work(disarmedRpc), CONVERSATION)
    const outcome = await disarmedTools.call('get', {})
    expect(outcome.text).toContain('自动续行：未激活')
  })

  it('formats blocked and empty goals', () => {
    expect(formatGoal(null)).toBe('当前会话没有长期目标。')
    const blocked = formatGoal({ ...goal, phase: 'blocked', blocker: { code: 'model-reported', message: '缺少依赖' } })
    expect(blocked).toContain('受阻')
    expect(blocked).toContain('缺少依赖')
    expect(blocked).toContain('model-reported')
  })
})
