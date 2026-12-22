import type { ChatItem } from './chat'

export type TextMatch = { start: number; end: number }

// 字面量、忽略大小写匹配；保留 UTF-16 偏移，避免小写转换后长度变化导致高亮错位。
export function textMatches(text: string, query: string): TextMatch[] {
  const needle = query.trim()
  if (!needle) return []
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  return [...text.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length
  }))
}

/**
 * 从 ChatItem 的数据取可搜索文本，而不是只搜索 DOM：
 * 折叠的工具输出、计划详情和思考过程也能被找到。
 *
 * core 的全量会话查找和客户端的当前会话查找共用这一份规则，命中的 occurrence 才能对齐。
 */
export function chatItemSearchTexts(item: ChatItem): string[] {
  // 客户端为“跳转到较早消息”插入的缺口提示不是真实消息，不参与搜索。
  if (item.kind === 'notice' && item.id.startsWith('gap:')) return []
  switch (item.kind) {
    case 'user':
    case 'assistant':
    case 'reasoning':
      return [item.text]
    case 'tool':
      return [
        item.title,
        item.description ?? '',
        item.output ?? '',
        ...item.diffs.map((diff) => diff.path)
      ]
    case 'approval':
      return [item.title, item.detail ?? '']
    case 'question':
      return item.questions.flatMap((question) => [
        question.header,
        question.question,
        ...question.options.flatMap((option) => [option.label, option.description ?? ''])
      ])
    case 'notice':
      return [item.text]
    case 'usageLimit':
      return [item.message ?? '']
    case 'todos':
      return item.todos.flatMap((todo) => [todo.content, todo.activeForm ?? ''])
    case 'turn':
      return [item.error ?? '']
    case 'contextClear':
    case 'state':
      return []
  }
}
