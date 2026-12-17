import type { ConversationSplitBatch } from '@antumi/protocol'

// 主会话 → 已知拆分批次的内存缓存。拆分面板和发送入口都会更新它，
// 用于在没有额外 RPC 的情况下判断“这个会话是否已有拆分子会话”，从而决定要不要做追问路由。
const batchesByParent = new Map<string, ConversationSplitBatch[]>()

const MAX_PARENTS = 40

function rememberParent(parentId: string, batches: ConversationSplitBatch[]): void {
  if (!batches.some((batch) => batch.children.length > 0)) {
    batchesByParent.delete(parentId)
    return
  }
  batchesByParent.delete(parentId)
  batchesByParent.set(parentId, batches.slice(0, 20))
  while (batchesByParent.size > MAX_PARENTS) {
    const oldest = batchesByParent.keys().next().value
    if (oldest === undefined) break
    batchesByParent.delete(oldest)
  }
}

export function rememberSplitBatches(parentId: string, batches: readonly ConversationSplitBatch[]): void {
  rememberParent(parentId, [...batches])
}

export function upsertSplitBatch(batch: ConversationSplitBatch): void {
  const current = batchesByParent.get(batch.parentConversationId) ?? []
  const exists = current.some((each) => each.id === batch.id)
  const next = exists
    ? current.map((each) => (each.id === batch.id ? batch : each))
    : [batch, ...current]
  rememberParent(batch.parentConversationId, next)
}

export function hasSplitChildren(parentId: string): boolean {
  return (batchesByParent.get(parentId) ?? []).some((batch) =>
    batch.children.some((child) => child.conversationId !== null)
  )
}

export function clearSplitCache(): void {
  batchesByParent.clear()
}
