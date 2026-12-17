// 代码块运行后要让终端面板选中刚打开的终端。面板可能还没挂载（Dock 在另一个标签），
// 所以同时保存一个待处理 id，等面板挂载后再取走。
const listeners = new Set<(id: string) => void>()
// Terminals opened for a worktree from outside the panel. They are not under the panel's cwd,
// so the panel keeps them visible by id instead of filtering them out.
const kept = new Set<string>()
const keepListeners = new Set<(id: string) => void>()
let pending: string | null = null

export function keepTerminal(id: string): void {
  kept.add(id)
  for (const listener of keepListeners) listener(id)
}

/** A mounted panel re-reads its list when an outside caller keeps a terminal it had filtered out. */
export function subscribeKeptTerminal(listener: (id: string) => void): () => void {
  keepListeners.add(listener)
  return () => {
    keepListeners.delete(listener)
  }
}

export function keptTerminalIds(): ReadonlySet<string> {
  return kept
}

export function forgetKeptTerminal(id: string): void {
  kept.delete(id)
}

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
