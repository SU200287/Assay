import type { ChatItem } from '@antumi/protocol'

// zustand 直接比较选择器的返回值：新会话在首屏条目到达前还没有缓存项，
// 如果此时每次返回新的空数组，useSyncExternalStore 会认为快照一直在变，
// 触发无限重渲染（React #185）。所以所有“没有条目”的情况共用同一个数组。
const NO_ITEMS: ChatItem[] = []

/** 右栏看到的会话条目；无活动会话或尚未加载时返回稳定的空数组。 */
export function dockItemsOf(
  activeId: string | null,
  itemsByConversation: Record<string, ChatItem[]>
): ChatItem[] {
  return activeId ? (itemsByConversation[activeId] ?? NO_ITEMS) : NO_ITEMS
}
