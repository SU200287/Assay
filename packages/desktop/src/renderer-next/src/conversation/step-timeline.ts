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

type StepLike = { status: StepStatus }

/**
 * 把一份步骤清单规整为「同时只有一个进行中」。
 *
 * Agent 更新清单时可能短暂留下两个 in_progress（旧步骤还没被勾完成，下一步已经开始）。
 * 界面只让最靠后的那个 in_progress 继续显示为进行中；更早的按已完成处理，
 * 避免两个步骤同时转圈/展开，也让头部的 x/y 进度与实际一致。
 */
export function settleStepStatuses<T extends StepLike>(todos: readonly T[]): T[] {
  let lastActive = -1
  todos.forEach((todo, index) => {
    if (todo.status === 'in_progress') lastActive = index
  })
  if (lastActive < 0) return [...todos]
  return todos.map((todo, index) =>
    todo.status === 'in_progress' && index !== lastActive
      ? { ...todo, status: 'completed' as const }
      : todo
  )
}
