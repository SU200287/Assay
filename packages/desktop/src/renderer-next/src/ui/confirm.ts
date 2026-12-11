// 统一的确认框入口：任意模块调用 confirmAction 得到一个 Promise，由主入口挂载的
// ConfirmHost 负责渲染。调用方不必持有 React 状态，也就能从 zustand action、事件回调或
// 异步流程里一致地询问用户。
//
// 队列语义：同时有多个确认请求时按调用顺序逐个显示；每个请求只 resolve 一次，
// 关闭当前弹窗后自动显示下一个。

export type ConfirmOptions = {
  /** 弹窗标题，说明要执行的动作本身，而不是“确定吗”这类空话。 */
  title: string
  /** 一句话说明后果、影响范围和能否恢复。 */
  description?: string
  /** 主按钮文字；默认「确认」。 */
  confirmLabel?: string
  /** 取消按钮文字；默认「取消」。 */
  cancelLabel?: string
  /** 危险操作用红色主按钮；默认 false。 */
  danger?: boolean
  /** 需要原样展示、可滚动查看的细节，例如命令或文件列表。 */
  details?: string
}

export type QueuedConfirm = ConfirmOptions & {
  readonly id: number
  /** 打开确认框时拥有焦点的元素；队列清空后把焦点还给它。 */
  readonly trigger: HTMLElement | null
  readonly resolve: (confirmed: boolean) => void
}

let nextId = 1
// useSyncExternalStore 要求快照在两次变更之间保持同一引用，所以每次变更都整体替换数组。
let pending: readonly QueuedConfirm[] = []
const listeners = new Set<() => void>()

function publish(): void {
  for (const listener of listeners) listener()
}

export function subscribeConfirms(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getConfirms(): readonly QueuedConfirm[] {
  return pending
}

/**
 * 打开确认框并等待用户选择。
 * @returns 确认返回 true；Esc、取消按钮或点击遮罩返回 false。
 */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    pending = [...pending, { ...options, id: nextId, trigger, resolve }]
    nextId += 1
    publish()
  })
}

/** 结束一个请求；重复调用对同一 id 无效果，避免 Enter 与点击同时触发。 */
export function settleConfirm(id: number, confirmed: boolean): void {
  const item = pending.find((each) => each.id === id)
  if (!item) return
  pending = pending.filter((each) => each.id !== id)
  item.resolve(confirmed)
  publish()
}
