/** 回复某条消息时带在输入框上方的引用。 */
export type ReplyQuote = {
  /** 显示在引用块里的作者：你、Claude、Codex 或 Agent。 */
  author: string
  /** 被引用消息的纯文本。 */
  text: string
}

// 引用只保留足够定位上下文的一小段，避免一条长回复把新消息撑得过大。
const QUOTE_LIMIT = 280

/** 压成一行 Markdown 引用块，Agent 和新消息正文一眼就能分开。 */
export function quoteBlockOf(quote: ReplyQuote): string {
  const compact = quote.text.replace(/\s+/g, ' ').trim()
  const excerpt = compact.length > QUOTE_LIMIT ? `${compact.slice(0, QUOTE_LIMIT - 1)}…` : compact
  return `> ${quote.author}：${excerpt}`
}

/** 把引用块放到实际发送文本前面；没有引用时保持原文不变。 */
export function withQuote(quote: ReplyQuote | null, body: string): string {
  const trimmed = body.trim()
  return quote ? `${quoteBlockOf(quote)}\n\n${trimmed}`.trim() : trimmed
}

/** 多条引用按添加顺序叠在一起；输入框和正文使用同一顺序。 */
export function withQuotes(quotes: readonly ReplyQuote[], body: string): string {
  const trimmed = body.trim()
  if (!quotes.length) return trimmed
  return `${quotes.map(quoteBlockOf).join('\n\n')}\n\n${trimmed}`.trim()
}
