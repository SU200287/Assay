import { randomUUID } from 'node:crypto'
import type { ChatItem, ConversationStage } from '@antumi/protocol'

// 每次 /clear 的分界条目使用唯一 id，避免同一 stage 多次清空时客户端按 id 合并相互覆盖。
export function contextClearItemId(): string {
  return `context-clear:${randomUUID()}`
}

// stage 被标记清空后只保留 state（输入框配置）和最新分界之后的条目；分界前的内容仍留在
// 日志与消息表里供导出、统计使用，但不再进入当前对话。
export function contextClearedStageItems(items: readonly ChatItem[]): ChatItem[] {
  let divider = -1
  for (let index = items.length - 1; index >= 0; index--) {
    if (items[index]?.kind === 'contextClear') {
      divider = index
      break
    }
  }
  if (divider < 0) return [...items]
  return items.filter((item, index) => item.kind === 'state' || index >= divider)
}

// 最新一个被 /clear 过的 stage 下标；没有则返回 null。
export function latestContextClearedStage(stages: readonly ConversationStage[]): number | null {
  for (let index = stages.length - 1; index >= 0; index--) {
    if (stages[index]?.contextClearedAt != null) return index
  }
  return null
}
