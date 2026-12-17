export type WorktreeOpenRow = {
  conversation: { id: string } | null
  task: { conversationId: string | null } | null
  worktree: {
    conversationId?: string | null
    agentCall?: { parentId: string } | null
  }
}

/** The conversation a worktree row opens: its own, its task's, or a delegated member's parent. */
export function worktreeConversationId(row: WorktreeOpenRow): string | null {
  return (
    row.conversation?.id ??
    row.task?.conversationId ??
    row.worktree.conversationId ??
    row.worktree.agentCall?.parentId ??
    null
  )
}

/** Read the preload's open-with app list without trusting its bridge shape. */
export function openWithAppsOf(value: unknown): { id: string; name: string }[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return []
    const id = Reflect.get(entry, 'id')
    const name = Reflect.get(entry, 'name')
    return typeof id === 'string' && typeof name === 'string' ? [{ id, name }] : []
  })
}
