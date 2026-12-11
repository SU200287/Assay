import type { ChatItem } from '@antumi/protocol'

/**
 * The newest chat item batches per conversation, for a client that reconnects and asks what it
 * missed. Sequences live with this core instance: a restart starts over, and a client whose cursor
 * is older than the buffer (or from before the restart) gets the usual tail snapshot instead.
 */
const MAX_BATCHES = 128
const MAX_CONVERSATIONS = 100

type Batch = { sequence: number; items: ChatItem[] }

export class ChatItemReplay {
  private readonly sequences = new Map<string, number>()
  private readonly batches = new Map<string, Batch[]>()

  sequenceOf(conversationId: string): number {
    return this.sequences.get(conversationId) ?? 0
  }

  /** Records one emitted batch and returns its sequence. */
  remember(conversationId: string, items: readonly ChatItem[]): number {
    const sequence = (this.sequences.get(conversationId) ?? 0) + 1
    this.sequences.set(conversationId, sequence)
    const batches = this.batches.get(conversationId) ?? []
    batches.push({ sequence, items: [...items] })
    if (batches.length > MAX_BATCHES) batches.splice(0, batches.length - MAX_BATCHES)
    // Touch the conversation as most recent and evict the oldest whole conversation.
    this.batches.delete(conversationId)
    this.batches.set(conversationId, batches)
    while (this.batches.size > MAX_CONVERSATIONS) {
      const oldest = this.batches.keys().next()
      if (oldest.done) break
      this.batches.delete(oldest.value)
      this.sequences.delete(oldest.value)
    }
    return sequence
  }

  /**
   * Items emitted after `after`, oldest first; [] when the client is already current; null when the
   * cursor is ahead of this core (a restart) or fell behind the retained batches.
   */
  since(conversationId: string, after: number): ChatItem[] | null {
    const current = this.sequenceOf(conversationId)
    if (after > current) return null
    const batches = this.batches.get(conversationId)
    if (!batches?.length) return null
    if (after < batches[0]!.sequence - 1) return null
    return batches.flatMap((batch) => (batch.sequence > after ? batch.items : []))
  }

  forget(conversationId: string): void {
    this.sequences.delete(conversationId)
    this.batches.delete(conversationId)
  }
}
