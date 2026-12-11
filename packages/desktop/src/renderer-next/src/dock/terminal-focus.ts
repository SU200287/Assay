// 代码块运行后要让终端面板选中刚打开的终端。面板可能还没挂载（Dock 在另一个标签），
// 所以同时保存一个待处理 id，等面板挂载后再取走。
const listeners = new Set<(id: string) => void>()
let pending: string | null = null

export function focusTerminal(id: string): void {
  if (!listeners.size) pending = id
  for (const listener of listeners) listener(id)
}

export function subscribeTerminalFocus(listener: (id: string) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 面板挂载时取走最近一次运行请求；取走后不再重复选中。 */
export function takePendingTerminal(): string | null {
  const id = pending
  pending = null
  return id
}
