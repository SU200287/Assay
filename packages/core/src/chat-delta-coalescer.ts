export type CoalescedChatDelta = {
  conversationId: string
  stageId: string
  itemId: string
  append: string
}

// Coalesces streamed chat text appends before they are broadcast to RPC clients. Appends for the
// same conversation and item arriving inside the window are concatenated in order; anything that
// changes how an item is merged (chatItems, conversation state changes) must flush first.
export class ChatDeltaCoalescer {
  private readonly pending = new Map<string, Map<string, { stageId: string; itemId: string; append: string }>>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly send: (delta: CoalescedChatDelta) => void,
    private readonly windowMs: number = 25
  ) {}

  push(conversationId: string, stageId: string, itemId: string, append: string): void {
    let byItem = this.pending.get(conversationId)
    if (!byItem) {
      byItem = new Map()
      this.pending.set(conversationId, byItem)
    }
    const key = `${stageId}\u0000${itemId}`
    const existing = byItem.get(key)
    if (existing) existing.append += append
    else byItem.set(key, { stageId, itemId, append })
    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null
        this.flush()
      }, this.windowMs)
      this.timer.unref?.()
    }
  }

  flush(conversationId?: string): void {
    const ids = conversationId !== undefined ? [conversationId] : [...this.pending.keys()]
    for (const id of ids) {
      const byItem = this.pending.get(id)
      if (!byItem) continue
      this.pending.delete(id)
      for (const delta of byItem.values()) this.send({ conversationId: id, ...delta })
    }
    if (this.pending.size === 0 && this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pending.clear()
  }
}
