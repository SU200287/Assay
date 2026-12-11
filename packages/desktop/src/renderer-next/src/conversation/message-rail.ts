import type { ChatItem } from '@antumi/protocol'

export type UserChatItem = Extract<ChatItem, { kind: 'user' }>

/**
 * 右侧消息刻度最多画这么多格。
 *
 * 和 Orca 的 rail 一致：更长的会话均匀抽样，首尾和当前、悬停、键盘选中的消息始终保留；
 * 发过的全部消息由悬停打开的列表承载，而不是把刻度挤满。
 */
export const MESSAGE_RAIL_MAX_TICKS = 20

export function isUserChatItem(item: ChatItem): item is UserChatItem {
  return item.kind === 'user'
}

/** 刻度预览：压平换行与连续空白；只有图片时用固定说明，避免出现空白刻度。 */
export function messageRailPreview(item: UserChatItem, maxLength = 160): string {
  const text = item.text.replace(/\s+/g, ' ').trim()
  if (text) {
    return text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text
  }
  return item.images.length > 0 ? '图片消息' : '空消息'
}

const TIME_ONLY = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
})
const DATE_TIME = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
})

/** 列表里的时间：今天的消息只显示时分，更早的补上月日，避免不同日期的消息看起来一样。 */
export function messageRailTime(at: number, now = Date.now()): string {
  const sent = new Date(at)
  const current = new Date(now)
  const sameDay =
    sent.getFullYear() === current.getFullYear() &&
    sent.getMonth() === current.getMonth() &&
    sent.getDate() === current.getDate()
  return (sameDay ? TIME_ONLY : DATE_TIME).format(sent)
}

/**
 * 从全部消息里挑出要画的刻度。
 *
 * 均匀抽样覆盖整个会话，再补上调用方要求保留的消息（当前阅读位置、正在悬停或键盘选中的一条）。
 * 补位时只淘汰相邻的未保留刻度，避免抽样结果暗示错误的会话开头或结尾。
 */
export function selectMessageRailTicks<T extends { id: string }>(
  items: readonly T[],
  keepIds: readonly (string | null)[] = [],
  maxTicks = MESSAGE_RAIL_MAX_TICKS
): readonly T[] {
  if (maxTicks <= 0 || items.length === 0) {
    return []
  }
  if (maxTicks === 1) {
    const first = items[0]
    return first ? [first] : []
  }
  if (items.length <= maxTicks) {
    return items
  }

  const maxIndex = items.length - 1
  const sampled = new Set<number>()
  for (let slot = 0; slot < maxTicks; slot += 1) {
    sampled.add(Math.round((slot * maxIndex) / (maxTicks - 1)))
  }

  const kept = new Set<number>([0, maxIndex])
  for (const id of keepIds) {
    if (id === null) {
      continue
    }
    const index = items.findIndex((item) => item.id === id)
    if (index >= 0) {
      kept.add(index)
    }
  }

  for (const keep of kept) {
    if (sampled.has(keep)) {
      continue
    }
    sampled.add(keep)
    let evict: number | null = null
    let evictDistance = Number.POSITIVE_INFINITY
    for (const index of sampled) {
      const distance = Math.abs(index - keep)
      if (!kept.has(index) && distance < evictDistance) {
        evict = index
        evictDistance = distance
      }
    }
    if (evict !== null) {
      sampled.delete(evict)
    }
  }

  const ordered: T[] = []
  for (const index of Array.from(sampled).sort((left, right) => left - right)) {
    const item = items[index]
    if (item) {
      ordered.push(item)
    }
  }
  return ordered
}
