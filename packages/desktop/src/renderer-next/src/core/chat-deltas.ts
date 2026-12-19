import type { ChatItem } from '@antumi/protocol'

/** 一条流式输出增量；同一帧内到达的增量会合并成一次 store 更新。 */
export type ChatDelta = {
  conversationId: string
  itemId: string
  append: string
}

/**
 * 把一批流式增量按会话和条目合并后写进 itemsByConversation。
 *
 * 保持与逐条处理相同的语义：只向已加载会话里的 assistant/reasoning 条目追加文本；
 * 条目不存在或类型不符时忽略该增量。没有任何条目改变时返回 null，让调用方跳过渲染。
 */
export function applyChatDeltas(
  itemsByConversation: Record<string, ChatItem[]>,
  deltas: readonly ChatDelta[]
): Record<string, ChatItem[]> | null {
  const grouped = new Map<string, Map<string, string>>()
  for (const delta of deltas) {
    if (!delta.append) continue
    let appends = grouped.get(delta.conversationId)
    if (!appends) {
      appends = new Map()
      grouped.set(delta.conversationId, appends)
    }
    appends.set(delta.itemId, (appends.get(delta.itemId) ?? '') + delta.append)
  }
  if (!grouped.size) return null

  let changed = false
  const next = { ...itemsByConversation }
  for (const [conversationId, appends] of grouped) {
    const items = itemsByConversation[conversationId]
    if (!items) continue
    let itemsChanged = false
    const updated = items.map((item) => {
      if (item.kind !== 'assistant' && item.kind !== 'reasoning') return item
      const append = appends.get(item.id)
      if (!append) return item
      itemsChanged = true
      return { ...item, text: item.text + append }
    })
    if (itemsChanged) {
      next[conversationId] = updated
      changed = true
    }
  }
  return changed ? next : null
}
