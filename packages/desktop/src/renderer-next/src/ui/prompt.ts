// 应用内的单行输入框：Electron 不实现 window.prompt，重命名、建分支这类需要输入的动作
// 只能由主入口挂载的 PromptHost 提供；调用方拿到 Promise，不必持有 React 状态。

export type PromptOptions = {
  title: string
  description?: string
  /** 输入框上方的字段名；默认「名称」。 */
  label?: string
  /** 打开时预填并全选的值。 */
  initial?: string
  placeholder?: string
  maxLength?: number
  confirmLabel?: string
}

export type QueuedPrompt = PromptOptions & {
  readonly id: number
  readonly trigger: HTMLElement | null
  readonly resolve: (value: string | null) => void
}

let nextId = 1
let pending: readonly QueuedPrompt[] = []
const listeners = new Set<() => void>()

function publish(): void {
  for (const listener of listeners) listener()
}

export function subscribePrompts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPrompts(): readonly QueuedPrompt[] {
  return pending
}

/** 打开输入框；确认返回文字（可能为空），Esc、取消或点击遮罩返回 null。 */
export function promptAction(options: PromptOptions): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    pending = [...pending, { ...options, id: nextId, trigger, resolve }]
    nextId += 1
    publish()
  })
}

/** 结束一个请求；重复调用对同一 id 无效果。 */
export function settlePrompt(id: number, value: string | null): void {
  const item = pending.find((each) => each.id === id)
  if (!item) return
  pending = pending.filter((each) => each.id !== id)
  item.resolve(value)
  publish()
}
