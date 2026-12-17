import type { ChatItem } from '@antumi/protocol'

/**
 * 请求出现前 Agent 写的上文（设计、方案或说明），用于在确认卡片之外单独阅读。
 */
export type RequestContext = {
  /** 请求前同一轮里 Agent 的回复正文，多条按原顺序拼接。 */
  markdown: string
  /** 正文的第一个标题，作为阅读窗口的标题；没有标题时为 null。 */
  title: string | null
  /** 是否像一份需要先读完的文档（有标题或篇幅较长），决定请求到来时是否自动展开窗口。 */
  substantial: boolean
}

const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/
const FENCE = /^\s*(```|~~~)/
// 不带标题的短句多半只是提问的引子，只有长正文才值得自动弹窗。
const SUBSTANTIAL_CHARS = 240

/** 从 Markdown 正文里找第一个真正的标题，跳过代码围栏里的注释行。 */
export function contextTitle(markdown: string): string | null {
  let fenced = false
  for (const raw of markdown.split('\n')) {
    if (FENCE.test(raw)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const match = HEADING.exec(raw.trim())
    if (!match?.[1]) continue
    const title = match[1].replace(/[*_`]/g, '').trim()
    if (title) return title
  }
  return null
}

/**
 * 找出一条待处理请求之前、本轮还没有用户的干预时 Agent 写下的回复。
 *
 * 请求前的文字常是“上述设计”这类上下文；卡片只显示问题本身，阅读窗口需要这段正文。
 * 只回溯到最近的用户消息或上一轮结束，避免把上一轮的结论带进这一轮。
 */
export function requestContextFor(items: readonly ChatItem[], requestItemId: string): RequestContext | null {
  const index = items.findIndex((item) => item.id === requestItemId)
  if (index < 0) return null
  const parts: string[] = []
  for (let at = index - 1; at >= 0; at--) {
    const item = items[at]
    if (!item) continue
    if (item.kind === 'user' || item.kind === 'turn') break
    if (item.kind === 'assistant') {
      const text = item.text.trim()
      if (text) parts.unshift(text)
    }
  }
  if (parts.length === 0) return null
  const markdown = parts.join('\n\n')
  const title = contextTitle(markdown)
  return {
    markdown,
    title,
    substantial: title !== null || markdown.length >= SUBSTANTIAL_CHARS
  }
}
