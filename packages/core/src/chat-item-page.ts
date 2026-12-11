import type { ChatItem } from '@antumi/protocol'

/**
 * 历史会话按条分页的预算。
 *
 * 首屏只取最近一小段，避免长 stage 一次传完整段；用户向上翻时再由 item 游标
 * 精确接着取。字节上限保证单个工具输出很大时也不会把一页撑爆。
 */
export const CHAT_ITEM_PAGE_LIMIT = 120
export const CHAT_ITEM_PAGE_MAX_BYTES = 1_048_576
// 首屏为了带上最近一条用户消息，允许比普通页多取一些；超过仍会截断并交给「加载更早」。
export const CHAT_TAIL_MAX_ITEMS = 800
export const CHAT_TAIL_MAX_BYTES = 2_097_152

/** 一条消息所在的位置；跨 stage 读取时用它精确续页。 */
export type ChatItemCursor = { stageId: string; itemId: string }

export type ChatStageItems = { id: string; items: readonly ChatItem[] }

export type ChatItemPage = {
  items: ChatItem[]
  /** 下一页的游标：本页最旧一条的位置；没有更早内容时为 null。 */
  cursor: string | null
  /** 兼容旧客户端的 stage 游标：本页最旧一条所在的 stage。 */
  before: string | null
  /** 本页是否已经读到会话开头。 */
  exhausted: boolean
}

export function encodeChatItemCursor(stageId: string, itemId: string): string {
  return Buffer.from(JSON.stringify([stageId, itemId]), 'utf8').toString('base64url')
}

export function decodeChatItemCursor(value: string): ChatItemCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    if (!Array.isArray(parsed) || parsed.length !== 2) return null
    const [stageId, itemId] = parsed
    if (typeof stageId !== 'string' || stageId.length === 0) return null
    if (typeof itemId !== 'string' || itemId.length === 0) return null
    return { stageId, itemId }
  } catch {
    return null
  }
}

function itemBytes(item: ChatItem): number {
  // 一页最多几百条，逐条序列化换来的字节上限比估算更可靠。
  return Buffer.byteLength(JSON.stringify(item), 'utf8')
}

/**
 * 从会话末尾（或某个 item 之前）往回取一页。
 *
 * @param stageCount 会话的 stage 数，旧到新排列。
 * @param readStage 读取一个 stage 的条目；调用方可以缓存，避免同一页重复解析。
 * @param options.end 从该 stage 的 itemIndex 之前开始（itemIndex 不含）；不给则从最新开始。
 * @param options.tail 首屏：条数到了仍没有用户消息时继续往前找，直到用户消息或首屏上限。
 */
export function takeChatItemPage(
  stageCount: number,
  readStage: (index: number) => ChatStageItems,
  options: { limit?: number; end?: { stageIndex: number; itemIndex: number }; tail?: boolean } = {}
): ChatItemPage {
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? CHAT_ITEM_PAGE_LIMIT), 1000))
  const tail = options.tail === true
  let stageIndex = options.end ? options.end.stageIndex : stageCount - 1
  let endItem = options.end?.itemIndex
  // 新到旧收集，最后反转成页面顺序。
  const collected: ChatItem[] = []
  let bytes = 0
  let exhausted = true

  outer: while (stageIndex >= 0) {
    const stage = readStage(stageIndex)
    const start = Math.min(endItem ?? stage.items.length, stage.items.length)
    for (let index = start - 1; index >= 0; index--) {
      const item = stage.items[index]!
      collected.push(item)
      bytes += itemBytes(item)
      if (collected.length < limit && bytes < CHAT_ITEM_PAGE_MAX_BYTES) continue
      // 首屏还缺用户消息时先不截：一轮通常以用户消息开头，带上它首屏才不会像从半截开始。
      if (tail && !collected.some((each) => each.kind === 'user')) {
        if (collected.length < CHAT_TAIL_MAX_ITEMS && bytes < CHAT_TAIL_MAX_BYTES) continue
      }
      exhausted = index === 0 && stageIndex === 0
      break outer
    }
    stageIndex--
    endItem = undefined
  }

  const items = collected.reverse()
  const oldest = items[0]
  return {
    items,
    cursor: !exhausted && oldest ? encodeChatItemCursor(oldest.stageId, oldest.id) : null,
    before: oldest ? oldest.stageId : null,
    exhausted
  }
}
