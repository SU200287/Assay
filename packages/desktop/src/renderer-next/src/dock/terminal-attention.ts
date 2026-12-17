import { create } from 'zustand'

// Which terminals printed something while the user was not looking at them. Terminal ids are
// stable across panel remounts, so the Dock tab can show a badge even when the panel is hidden.
type TerminalAttention = {
  unread: ReadonlySet<string>
  mark: (id: string) => void
  clear: (id: string) => void
  /** 只保留仍然存在的终端；外部关闭的终端不会留下永久未读徽标。 */
  retain: (ids: ReadonlySet<string>) => void
}

export const useTerminalAttention = create<TerminalAttention>()((set) => ({
  unread: new Set(),
  mark: (id) =>
    set((state) => {
      if (state.unread.has(id)) return state
      const unread = new Set(state.unread)
      unread.add(id)
      return { unread }
    }),
  clear: (id) =>
    set((state) => {
      if (!state.unread.has(id)) return state
      const unread = new Set(state.unread)
      unread.delete(id)
      return { unread }
    }),
  retain: (ids) =>
    set((state) => {
      const unread = new Set([...state.unread].filter((id) => ids.has(id)))
      return unread.size === state.unread.size ? state : { unread }
    })
}))
