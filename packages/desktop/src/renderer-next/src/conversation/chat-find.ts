import { chatItemSearchTexts, textMatches, type ChatItem, type TextMatch } from '@antumi/protocol'

/** 一条消息里的一次命中；跳转时用 itemId 找到已渲染的消息。 */
export type ChatFindHit = {
  itemId: string
  /** 该消息内部第几次命中，用于在可见文本里选中对应片段。 */
  occurrence: number
}

// 搜索规则在 protocol 里，core 的全量查找与这里共用，命中序号才能对齐。
export { textMatches }
export type { TextMatch }

const IGNORE =
  'script, style, input, textarea, select, [hidden], [aria-hidden="true"], [data-find-ignore], .message-action-bar'
const BLOCK = 'div, p, pre, li, td, th, blockquote, h1, h2, h3, h4, h5, h6, article, section'

/** 按消息顺序列出全部命中；count 是一次查询在当前对话里的总命中数。 */
export function findChatHits(items: readonly ChatItem[], query: string): ChatFindHit[] {
  if (!query.trim()) return []
  const hits: ChatFindHit[] = []
  for (const item of items) {
    let occurrence = 0
    for (const text of chatItemSearchTexts(item)) {
      for (const _match of textMatches(text, query)) {
        hits.push({ itemId: item.id, occurrence })
        occurrence += 1
      }
    }
  }
  return hits
}

export function nextFindIndex(index: number, direction: number, count: number): number {
  return count > 0 ? (index + direction + count) % count : 0
}

/**
 * 当前已渲染文本里的命中范围，用于 CSS Custom Highlight 打亮。
 * 只负责显示；命中计数来自 ChatItem 数据，因此折叠内容仍计入总数。
 */
export function chatFindRanges(container: HTMLElement, query: string): Range[] {
  if (!query.trim()) return []
  const groups: Text[][] = []
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let group: Element | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue
    const parent = node.parentElement
    if (!parent || parent.closest(IGNORE) || !parent.getClientRects().length) {
      group = null
      continue
    }
    const block = parent.closest(BLOCK)
    if (block !== group || groups.length === 0) groups.push([])
    groups[groups.length - 1]?.push(node)
    group = block
  }
  return groups.flatMap((nodes) => {
    const text = nodes.map((node) => node.data).join('')
    const locate = (position: number, end: boolean): { node: Text; offset: number } | null => {
      let before = 0
      for (const node of nodes) {
        const after = before + node.length
        if (position < after || (end && position === after)) return { node, offset: position - before }
        before = after
      }
      return null
    }
    return textMatches(text, query).flatMap((match) => {
      const start = locate(match.start, false)
      const end = locate(match.end, true)
      if (!start || !end) return []
      const range = document.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      return [range]
    })
  })
}
