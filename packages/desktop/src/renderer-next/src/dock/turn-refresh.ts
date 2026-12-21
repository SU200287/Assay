// 右栏只关心当前会话的回合改动通知；旧 core 没有该能力声明时保持原有的打开页签刷新。
type TurnChangeSource = {
  features: readonly string[]
  on(
    name: 'conversations.turnChangesChanged',
    listener: (payload: { conversationId: string }) => void
  ): () => void
}

export function subscribeTurnChangesRefresh(
  rpc: TurnChangeSource,
  conversationId: string,
  refresh: () => void
): () => void {
  if (!rpc.features.includes('conversation-turn-changes')) return () => {}
  return rpc.on('conversations.turnChangesChanged', ({ conversationId: changed }) => {
    if (changed === conversationId) refresh()
  })
}
