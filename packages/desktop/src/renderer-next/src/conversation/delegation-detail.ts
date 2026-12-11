import {
  AGENT_CALL_NOT_STARTED,
  agentCallOpen,
  checkResumeAgentCall,
  type AgentCall,
  type AgentCallResumeCheck,
  type ChatItem
} from '@antumi/protocol'

/** 子 Agent 的调用以工具项进入会话记录，没有独立的 AgentCall。 */
export type ToolItem = Extract<ChatItem, { kind: 'tool' }>

/** core 用这个功能位声明 agentCalls.resume / resumeCheck 可用。 */
export const RESUME_FEATURE = 'agent-call-resume'

export type ResumeBlocker = NonNullable<AgentCallResumeCheck['blocker']> | 'worktree'

/**
 * 详情面板能提供哪些继续入口。
 * unsupported / blocked 都要把原因直接写给用户，面板不渲染点不动的按钮。
 */
export type ResumeGate =
  | { kind: 'unsupported'; reason: string }
  | { kind: 'blocked'; blocker: ResumeBlocker; reason: string }
  | { kind: 'ready' }

/** 卡片被点开时按 id 取最新的调用；列表里已经没有就返回 null，详情随卡片一起消失。 */
export function selectedCall(calls: readonly AgentCall[], id: string | null): AgentCall | null {
  if (!id) return null
  return calls.find((call) => call.id === id) ?? null
}

export function selectedSubagent(tools: readonly ToolItem[], id: string | null): ToolItem | null {
  if (!id) return null
  return tools.find((tool) => tool.id === id) ?? null
}

export function cancelGate(call: Pick<AgentCall, 'state'>): { kind: 'ready' } | { kind: 'blocked'; reason: string } {
  return agentCallOpen(call)
    ? { kind: 'ready' }
    : { kind: 'blocked', reason: '委派已经结束，不能取消。' }
}

/**
 * 继续入口的第一道判断，完全由协议里的规则和功能位决定：
 * - 旧 core 没有 agent-call-resume 时不提供；
 * - worktree 委派 core 明确拒绝续跑；
 * - 其余状态（进行中、已完成、未启动、次数上限、只读、父会话消失）由协议函数判断。
 * 真正的二次确认（额度、子会话是否还在）仍由 core 的 resumeCheck 给出。
 */
export function resumeGate(call: Pick<AgentCall, 'state' | 'error' | 'attempt' | 'readOnly' | 'redirects' | 'workspace'>, features: readonly string[]): ResumeGate {
  if (!features.includes(RESUME_FEATURE)) {
    return { kind: 'unsupported', reason: '当前 core 不支持继续执行委派，只能重新委派。' }
  }
  if (call.workspace === 'worktree') {
    return { kind: 'blocked', blocker: 'worktree', reason: 'worktree 委派不支持续跑，请重新委派。' }
  }
  const blocker = checkResumeAgentCall(call, { readOnly: false })
  if (blocker) return { kind: 'blocked', blocker, reason: resumeBlockerReason(blocker) }
  return { kind: 'ready' }
}

/**
 * 子会话在卡上能不能打开：排队或启动中的成员还没有会话，启动中断的调用也没有。
 * 其余状态直接打开 core 记录的子会话，而不是伪造一份转写。
 */
export function childConversationOpenable(call: Pick<AgentCall, 'conversationId' | 'state' | 'error'>): boolean {
  if (!call.conversationId) return false
  if (call.state === 'queued' || call.state === 'starting') return false
  return call.error !== AGENT_CALL_NOT_STARTED
}

const STATE_LABELS: Record<AgentCall['state'], string> = {
  queued: '排队中',
  starting: '启动中',
  running: '执行中',
  awaiting: '等待回答',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

export function callStateLabel(state: AgentCall['state']): string {
  return STATE_LABELS[state] ?? state
}

export type CallTone = 'live' | 'wait' | 'done' | 'failed' | 'queued'

export function callTone(state: AgentCall['state']): CallTone {
  if (state === 'running' || state === 'starting') return 'live'
  if (state === 'awaiting') return 'wait'
  if (state === 'completed') return 'done'
  if (state === 'failed' || state === 'cancelled') return 'failed'
  return 'queued'
}

/** 等待原因沿用 core 的 waiting 字段；未知值不假装知道。 */
export function waitingReason(waiting: AgentCall['waiting']): string | null {
  if (waiting === 'parent') return '等主 Agent 本轮结束'
  if (waiting === 'writer') return '等同一目录的写入结束'
  if (waiting === 'capacity') return '等空闲名额'
  return null
}

export function resumeBlockerReason(blocker: NonNullable<AgentCallResumeCheck['blocker']>): string {
  switch (blocker) {
    case 'open':
      return '委派仍在执行，结束后才能继续。'
    case 'completed':
      return '委派已经完成，无需继续。'
    case 'not-started':
      return '成员启动中断，没有可继续的会话；请重新委派。'
    case 'limit':
      return '继续次数已达上限，请重新委派。'
    case 'read-only':
      return '当前会话只能只读，不能继续会修改文件的委派。'
    case 'parent-gone':
      return '发起委派的主会话已归档或不存在，无法继续。'
    case 'quota':
      return '成员所用账号的额度已用尽，暂时无法继续。'
    case 'gone':
      return '子会话已不存在，无法继续。'
  }
}

/** 用时读法：不足一秒、秒、分秒；只用于详情里的时间事实。 */
export function formatDuration(ms: number): string {
  const value = Math.max(0, ms)
  if (value < 1000) return '<1s'
  if (value < 60_000) return `${Math.round(value / 1000)}s`
  const minutes = Math.floor(value / 60_000)
  const seconds = Math.round((value % 60_000) / 1000)
  return seconds ? `${minutes}m${seconds}s` : `${minutes}m`
}

/** 进行中的调用按当前时间算，结束的按 endedAt 算，避免继续走表。 */
export function callElapsed(call: Pick<AgentCall, 'createdAt' | 'endedAt'>, now: number): string {
  return formatDuration((call.endedAt ?? now) - call.createdAt)
}

export function timestampLabel(at: number): string {
  const date = new Date(at)
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
