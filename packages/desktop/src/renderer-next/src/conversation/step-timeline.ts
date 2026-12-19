import type { ChatItem } from '@antumi/protocol'

type StepStatus = Extract<ChatItem, { kind: 'todos' }>['todos'][number]['status']

/**
 * 步骤是否自动展开。
 *
 * 正在执行的步骤始终展开；本回合还没结束时，最后一个已开始的步骤也保持展开：
 * Agent 可能先把计划全部勾成完成，再在这一步里继续思考或收尾，这时全部折叠会让人看不出它在做什么。
 * 后一步开始执行或回合结束后，已完成的步骤自动折叠成摘要。
 */
export function stepAutoOpen(status: StepStatus, turnLive: boolean, current: boolean): boolean {
  if (status === 'in_progress') return true
  return status === 'completed' && turnLive && current
}
