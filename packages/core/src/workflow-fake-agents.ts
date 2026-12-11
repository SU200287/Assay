import { randomUUID } from 'node:crypto'
import { AgentCall, AgentProfile, type AgentCallWorkspace, type DirectAgentCall } from '@antumi/protocol'
import type { WorkflowAgentCalls } from './workflow-service'

// 本地端到端验收用的 Agent 替身：只有 core 以 ANTUMI_WORKFLOW_FAKE_AGENTS=1 启动时才会
// 被 main 选中。它不接触真实 Agent 进程，只把委派推进到完成或取消，让工作流、RPC、
// 通知和 UI 的完整链路可以在不产生真实模型调用的情况下跑通。
export function fakeWorkflowAgents(options: { completeAfterMs?: number } = {}): WorkflowAgentCalls {
  const byParent = new Map<string, AgentCall[]>()
  const timers = new Map<string, NodeJS.Timeout>()
  const completeAfterMs = options.completeAfterMs ?? 1500

  const replace = (callId: string, patch: Partial<AgentCall>): AgentCall => {
    for (const calls of byParent.values()) {
      const at = calls.findIndex((call) => call.id === callId)
      const call = at < 0 ? undefined : calls[at]
      if (!call) continue
      const next = AgentCall.parse({ ...call, ...patch, updatedAt: Date.now() })
      calls[at] = next
      return next
    }
    throw new Error(`no fake agent call ${callId}`)
  }

  const stopTimer = (callId: string): void => {
    const timer = timers.get(callId)
    if (!timer) return
    clearTimeout(timer)
    timers.delete(callId)
  }

  return {
    async dispatch(parentId: string, target: string | DirectAgentCall, instruction: string, ref?: string, workspace: AgentCallWorkspace = 'shared'): Promise<AgentCall> {
      const at = Date.now()
      const agent = typeof target === 'string' ? 'claude' : target.agent
      const profile = AgentProfile.parse({
        id: typeof target === 'string' ? target : randomUUID(),
        name: agent,
        agent,
        model: typeof target === 'string' ? null : target.model ?? null,
        effort: typeof target === 'string' ? null : target.effort ?? null,
        modelProvider: typeof target === 'string' ? null : target.modelProvider ?? null,
        capability: typeof target === 'string' ? 'readOnly' : target.capability ?? 'readOnly',
        archivedAt: null,
        createdAt: at,
        updatedAt: at
      })
      const call = AgentCall.parse({
        id: randomUUID(),
        parentId,
        conversationId: randomUUID(),
        profile,
        instruction,
        ref: ref ?? null,
        permissionMode: 'ask',
        readOnly: profile.capability === 'readOnly',
        workspace,
        state: 'running',
        result: null,
        error: null,
        delivered: false,
        createdAt: at,
        updatedAt: at
      })
      const calls = byParent.get(parentId) ?? []
      calls.push(call)
      byParent.set(parentId, calls)
      // 模拟一个短暂的 Agent 回合；unref 让 core 不必等它才退出。
      const timer = setTimeout(() => {
        timers.delete(call.id)
        replace(call.id, { state: 'completed', result: `fake result: ${instruction.slice(0, 160)}` })
      }, completeAfterMs)
      timer.unref()
      timers.set(call.id, timer)
      return call
    },

    calls(parentId: string): AgentCall[] {
      return byParent.get(parentId) ?? []
    },

    async cancel(parentId: string, callId: string): Promise<AgentCall> {
      stopTimer(callId)
      return replace(callId, { state: 'cancelled', error: '用户取消了委派' })
    }
  }
}
