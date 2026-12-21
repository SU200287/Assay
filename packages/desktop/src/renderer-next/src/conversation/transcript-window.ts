import type { ChatItem } from '@antumi/protocol'

/**
 * 长会话的行窗口参数。
 *
 * 一轮（stage）通常是一行：工具、思考、回复都留在同一行里，避免把 ActivityGroup 从中间切开。
 * 单个 stage 很长（连续多轮都在同一进程里）时，在用户/助手消息边界再拆成多个块，避免一次挂载
 * 整段历史。最新 6 块始终挂载；向上读时每次多挂 6 块，作为视口外的 overscan。
 */
export const TRANSCRIPT_TAIL_CHUNKS = 6
export const TRANSCRIPT_WINDOW_OVERSCAN = 6
/**
 * 最多同时挂载的块数。只向尾部保留而不设上限时，一路向上读会把整段历史重新挂进 DOM；
 * 超过这个数就让窗口滑动，卸掉最新一侧的块，DOM 和内存因此有界。
 */
export const TRANSCRIPT_WINDOW_LIMIT = TRANSCRIPT_TAIL_CHUNKS + TRANSCRIPT_WINDOW_OVERSCAN
/** 一个块最多挂多少条；超过后在用户/助手消息处另起一块。上限越小，超长单阶段会话的
 *  最坏挂载条数（窗口块数 × 每块条数）越低，回收不可见 DOM 也更快。 */
export const TRANSCRIPT_CHUNK_ITEMS = 100
/** 距已挂载内容顶部还有 600px 时开始补齐更早的轮次。 */
export const TRANSCRIPT_WINDOW_OVERSCAN_PX = 600

/** 一个可整体挂载/卸载的轮次。 */
export type TranscriptChunk = {
  /** 稳定标识：stageId + 该轮第一条流程项，避免同一 stage 被拆成两段时 key 重复。 */
  key: string
  stageId: string
  items: ChatItem[]
  /** 会在 DOM 里带 data-find-id 的条目；聊天查找据此把旧轮次重新挂载。 */
  itemIds: string[]
}

/** `state` 是阶段元数据，不参与对话流，也不单独构成一轮。 */
function isFlowItem(item: ChatItem): boolean {
  return item.kind !== 'state'
}

/**
 * 按 stage 把条目切成轮次。
 *
 * 正常只在 stage 变化处切分，所以同一轮里的连续工具/思考不会被拆开；`state` 附在当前轮里。
 * 单个 stage 超过 TRANSCRIPT_CHUNK_ITEMS 时，在用户/助手消息处另起一块（不拆工具组），
 * 让很长的单进程会话也能窗口化。
 */
export function buildTranscriptChunks(items: readonly ChatItem[]): TranscriptChunk[] {
  const chunks: TranscriptChunk[] = []
  let current: ChatItem[] = []
  let stageId: string | null = null
  let firstFlow: ChatItem | null = null

  const flush = () => {
    if (!firstFlow) {
      current = []
      stageId = null
      return
    }
    chunks.push({
      key: `chunk:${stageId ?? firstFlow.stageId}:${firstFlow.id}`,
      stageId: stageId ?? firstFlow.stageId,
      items: current,
      itemIds: current.filter(isFlowItem).map((item) => item.id)
    })
    current = []
    stageId = null
    firstFlow = null
  }

  for (const item of items) {
    if (item.kind === 'state') {
      if (firstFlow) current.push(item)
      continue
    }
    const stageChanged = stageId !== null && item.stageId !== stageId
    // 只在用户/助手消息前另起一块：工具和思考留在自己的 ActivityGroup 里，turn 留在本轮末尾。
    const splitForSize =
      current.length >= TRANSCRIPT_CHUNK_ITEMS && (item.kind === 'user' || item.kind === 'assistant')
    if (stageChanged || splitForSize) flush()
    current.push(item)
    stageId = item.stageId
    if (!firstFlow) firstFlow = item
  }
  flush()
  return chunks
}

/** 只有条目引用完全一致时才复用旧轮次对象，让 memo 的行不随每次流式更新重渲染。 */
export function sameChunkItems(left: readonly ChatItem[], right: readonly ChatItem[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * 条目里属于“还没结束的这一轮”的起点下标。
 *
 * 一轮以 turn 项收尾；它之后的条目属于新的一轮（可能还在跑），之前的都是已结束的历史。
 * 这样上一条消息的步骤不会因为下一条消息正在运行就重新展开、继续计时，看起来像跟着新消息走。
 */
export function liveTurnStart(items: readonly ChatItem[], running: boolean): number {
  if (!running) return items.length
  for (let index = items.length - 1; index >= 0; index--) {
    if (items[index]?.kind === 'turn') return index + 1
  }
  return 0
}

/** 跟随最新内容时，窗口从倒数第 N 轮开始。 */
export function transcriptTailStart(chunkCount: number, tail = TRANSCRIPT_TAIL_CHUNKS): number {
  return Math.max(0, chunkCount - Math.max(0, tail))
}

/** 窗口起点只能落在 [0, 最新尾窗起点]，避免把最新轮次卸载掉。 */
export function clampTranscriptStart(start: number, chunkCount: number, tail = TRANSCRIPT_TAIL_CHUNKS): number {
  const limit = transcriptTailStart(chunkCount, tail)
  if (!Number.isFinite(start)) return limit
  return Math.max(0, Math.min(Math.trunc(start), limit))
}

/** 当前窗口的 [start, end)；end 由上限截断，最新一侧的块在向上读时被卸掉。 */
export function transcriptWindowRange(
  chunkCount: number,
  start: number | null,
  limit = TRANSCRIPT_WINDOW_LIMIT
): { start: number; end: number } {
  const from = start === null ? transcriptTailStart(chunkCount) : clampTranscriptStart(start, chunkCount)
  return { start: from, end: Math.min(chunkCount, from + Math.max(0, limit)) }
}

/** 再向上补一页更早的轮次（overscan）。 */
export function olderTranscriptStart(
  current: number | null,
  chunkCount: number,
  page = TRANSCRIPT_WINDOW_OVERSCAN
): number {
  const base = current === null ? transcriptTailStart(chunkCount) : clampTranscriptStart(current, chunkCount)
  return Math.max(0, base - Math.max(0, page))
}

/**
 * 滚动位置记录。
 *
 * 只存绝对 scrollTop 时，重开长会话会落在另一段内容上；带一个已挂载轮次的 key 和视口偏移，
 * 恢复时先补挂该轮，再把它的位置放回原处。旧版本留下的纯数字仍按绝对偏移读取。
 */
export type SavedTranscriptScroll = {
  top: number
  key: string | null
  offset: number | null
}

type ScrollStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const SCROLL_RECORD_VERSION = 2

function scrollStorageKey(conversationId: string): string {
  return `assay.scroll.${conversationId}`
}

export function readSavedTranscriptScroll(storage: ScrollStorage, conversationId: string): SavedTranscriptScroll | null {
  let raw: string | null = null
  try {
    raw = storage.getItem(scrollStorageKey(conversationId))
  } catch {
    return null
  }
  if (!raw) return null

  // 旧版本只写 scrollTop。
  const legacy = Number(raw)
  if (Number.isFinite(legacy) && legacy >= 0) {
    return { top: legacy, key: null, offset: null }
  }

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as { version?: unknown; top?: unknown; key?: unknown; offset?: unknown }
    if (record.version !== SCROLL_RECORD_VERSION) return null
    if (typeof record.top !== 'number' || !Number.isFinite(record.top) || record.top < 0) return null
    const key = typeof record.key === 'string' && record.key ? record.key : null
    const offset = typeof record.offset === 'number' && Number.isFinite(record.offset) ? record.offset : null
    return key !== null && offset !== null ? { top: record.top, key, offset } : { top: record.top, key: null, offset: null }
  } catch {
    return null
  }
}

export function writeSavedTranscriptScroll(
  storage: ScrollStorage,
  conversationId: string,
  record: SavedTranscriptScroll
): void {
  if (!Number.isFinite(record.top) || record.top < 0) return
  try {
    storage.setItem(
      scrollStorageKey(conversationId),
      JSON.stringify({
        version: SCROLL_RECORD_VERSION,
        top: Math.round(record.top),
        key: record.key,
        offset: record.offset === null ? null : Math.round(record.offset)
      })
    )
  } catch {
    // 存储被禁用时只丢失“上次读到哪里”。
  }
}

/**
 * 延迟渲染 Markdown 时的高度缓存。
 *
 * 只保存数字，并限制条数：长会话滚动时旧条目会被淘汰，缓存不会随会话无限增长。
 */
export const DEFERRED_HEIGHT_CACHE_LIMIT = 400
const deferredHeights = new Map<string, number>()

export function rememberDeferredHeight(id: string, height: number): void {
  if (!Number.isFinite(height) || height <= 0) return
  // 先删再插，让 Map 的插入顺序充当 LRU。
  deferredHeights.delete(id)
  deferredHeights.set(id, Math.round(height))
  while (deferredHeights.size > DEFERRED_HEIGHT_CACHE_LIMIT) {
    const oldest = deferredHeights.keys().next()
    if (oldest.done) break
    deferredHeights.delete(oldest.value)
  }
}

export function deferredHeightOf(id: string): number {
  return deferredHeights.get(id) ?? 0
}

export function resetDeferredHeights(): void {
  deferredHeights.clear()
}

/**
 * 第一次渲染前没有测量值时的占位估算。
 *
 * 按行数与字符数取一个偏保守的高度，并限制在折叠高度附近；真正的 ResizeObserver 测量
 * 会覆盖它，因此它只影响尚未滚动到的行。
 */
export function estimateDeferredHeight(text: string): number {
  const lines = text ? text.split('\n').length : 1
  const estimate = lines * 22 + text.length * 0.28
  return Math.max(40, Math.min(640, Math.round(estimate)))
}
