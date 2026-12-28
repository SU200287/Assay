import { chatItemKey, type ChatItem } from '@antumi/protocol'

/**
 * The newest chat item batches per conversation, for a client that reconnects and asks what it
 * missed. Sequences live with this core instance: a restart starts over, and a client whose cursor
 * is older than the buffer (or from before the restart) gets the usual tail snapshot instead.
 */
const MAX_BATCHES = 128
const MAX_CONVERSATIONS = 50
// 长回合里每个条目更新都可能带着整段文本/工具输出；按字符量再设一道上限，避免重连缓存随会话越积越大。
const MAX_CONVERSATION_WEIGHT = 1_500_000
const MAX_TOTAL_WEIGHT = 12_000_000

type Batch = { sequence: number; items: ChatItem[]; weight: number }

function itemWeight(item: ChatItem): number {
  let weight = 256
  if ('text' in item && typeof item.text === 'string') weight += item.text.length
  if (item.kind === 'tool') {
    weight += (item.output?.length ?? 0) + (item.input?.length ?? 0) + (item.title?.length ?? 0)
    for (const diff of item.diffs) weight += diff.patch.length
  }
  return weight
}

export class ChatItemReplay {
  private readonly sequences = new Map<string, number>()
  private readonly batches = new Map<string, Batch[]>()
  private readonly weights = new Map<string, number>()
  private totalWeight = 0

  sequenceOf(conversationId: string): number {
    return this.sequences.get(conversationId) ?? 0
  }

  /** Records one emitted batch and returns its sequence. */
  remember(conversationId: string, items: readonly ChatItem[]): number {
    const sequence = (this.sequences.get(conversationId) ?? 0) + 1
    this.sequences.set(conversationId, sequence)
    const batches = this.batches.get(conversationId) ?? []
    const batchWeight = items.reduce((total, item) => total + itemWeight(item), 0)
    let conversationWeight = (this.weights.get(conversationId) ?? 0) + batchWeight
    batches.push({ sequence, items: [...items], weight: batchWeight })
    this.totalWeight += batchWeight
    // 超出条数或字符量时从最旧的批次丢起；至少保留最新的一批，保证游标仍能拿到当前状态。
    while (batches.length > MAX_BATCHES || (batches.length > 1 && conversationWeight > MAX_CONVERSATION_WEIGHT)) {
      const dropped = batches.shift()!
      conversationWeight -= dropped.weight
      this.totalWeight -= dropped.weight
    }
    this.weights.set(conversationId, conversationWeight)
    // Touch the conversation as most recent and evict the oldest whole conversation.
    this.batches.delete(conversationId)
    this.batches.set(conversationId, batches)
    while (
      this.batches.size > MAX_CONVERSATIONS ||
      (this.batches.size > 1 && this.totalWeight > MAX_TOTAL_WEIGHT)
    ) {
      const oldest = this.batches.keys().next()
      if (oldest.done || oldest.value === conversationId) break
      const dropped = this.batches.get(oldest.value) ?? []
      this.totalWeight -= dropped.reduce((total, batch) => total + batch.weight, 0)
      this.batches.delete(oldest.value)
      this.weights.delete(oldest.value)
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
    const batches = this.batches.get(conversationId) ?? []
    this.totalWeight -= batches.reduce((total, batch) => total + batch.weight, 0)
    this.sequences.delete(conversationId)
    this.batches.delete(conversationId)
    this.weights.delete(conversationId)
  }
}

// tail 是按时间排列的最新一页；游标之后的补发可能包含比尾页更早的条目，也包含尾页里已有条目的
// 新版本。以尾页为骨架，尾页外的旧条目按补发顺序放到前面，重复条目用补发的新值，保持时间顺序。
export function mergeReplayChatItems(missed: readonly ChatItem[], tail: readonly ChatItem[]): ChatItem[] {
  const replay = new Map<string, ChatItem>()
  for (const item of missed) replay.set(chatItemKey(item), item)
  const inTail = new Set(tail.map(chatItemKey))
  const older = [...replay.entries()].filter(([key]) => !inTail.has(key)).map(([, item]) => item)
  return [...older, ...tail.map((item) => replay.get(chatItemKey(item)) ?? item)]
}
