import type { ChatContextUse, ChatItem } from '@antumi/protocol'

type StateItem = Extract<ChatItem, { kind: 'state' }>

function latestState(
  items: readonly ChatItem[],
  usable: (item: StateItem) => boolean
): StateItem | null {
  let latest: StateItem | null = null
  for (const item of items) {
    if (item.kind !== 'state' || !usable(item)) continue
    if (!latest || item.at >= latest.at) latest = item
  }
  return latest
}

// 用户发出 /clear 时，CLI 会丢掉整段会话；这条消息就是新的上下文边界。
// 旧 core 不会在 state 上留下 contextCleared，历史会话仍能靠它把清空前的读数挡掉。
const CLEAR_PROMPT = /^\/clear(?:\s|$)/i

function latestClearAt(items: readonly ChatItem[]): number | null {
  let at: number | null = null
  for (const item of items) {
    // 新 core 的 /clear 是宿主机写入的 contextClear 分界条目；旧 core 则是用户消息里的 /clear。
    const cleared = item.kind === 'contextClear' || (item.kind === 'user' && CLEAR_PROMPT.test(item.text.trim()))
    if (!cleared) continue
    if (at === null || item.at > at) at = item.at
  }
  return at
}

/**
 * 输入框右下角的上下文刻度。与 Orca 的 context-clear boundary 一致：
 * /clear 或没有剩余量的压缩之后，清空前的读数不再代表当前会话，
 * 先留空等下一次请求；其余情况沿用最近一次读数，模型切换丢掉上下文时
 * 再回退到会话保存的读数，避免刻度无故消失。
 */
export function contextUseFor(
  items: readonly ChatItem[],
  fallback: ChatContextUse | null
): ChatContextUse | null {
  const clearAt = latestClearAt(items)
  const latest = latestState(items, () => true)
  // core 明确说过上下文被清空（较新的 core），且这条更新在 /clear 之后。
  if (latest?.contextCleared && (clearAt === null || latest.at > clearAt)) return null
  const current = latestState(
    items,
    (item) => item.context !== null && (clearAt === null || item.at > clearAt)
  )?.context
  if (current) return current
  // 清空之后还没有新读数：留空，不要回退到清空前的数字。
  return clearAt === null ? fallback : null
}
