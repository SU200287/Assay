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

type DockStageSnapshot = {
  stageId: string | undefined
  tools: Extract<ChatItem, { kind: 'tool' }>[]
  latestTurn: Extract<ChatItem, { kind: 'turn' }> | undefined
  streaming: boolean
}

/**
 * 右栏只展示最新阶段。流式正文增量不会改变工具项，因此保留工具数组引用，
 * 避免每个 token 都重复解析本阶段已完成的编辑工具输入。
 */
export function createDockStageSelector(): (items: readonly ChatItem[]) => DockStageSnapshot {
  let lastItems: readonly ChatItem[] | undefined
  let previous: DockStageSnapshot = {
    stageId: undefined,
    tools: [],
    latestTurn: undefined,
    streaming: false
  }

  return (items) => {
    if (items === lastItems) return previous
    lastItems = items
    const stageId = items.at(-1)?.stageId
    let latestTurn: DockStageSnapshot['latestTurn']
    let streaming = false
    const nextTools: DockStageSnapshot['tools'] = []
    // 重放历史时同一阶段的记录可能不连续，按阶段筛选并保持工具原顺序。
    for (const item of items) {
      if (stageId && item.stageId !== stageId) continue
      if (item.kind === 'tool') nextTools.push(item)
      if (item.kind === 'turn') latestTurn = item
      if ((item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming) {
        streaming = true
      }
    }
    const tools =
      nextTools.length === previous.tools.length &&
      nextTools.every((item, index) => item === previous.tools[index])
        ? previous.tools
        : nextTools
    // Zustand 按引用判断是否更新右栏，正文变化时连快照本身也要复用。
    if (
      stageId !== previous.stageId ||
      latestTurn !== previous.latestTurn ||
      tools !== previous.tools ||
      streaming !== previous.streaming
    ) {
      previous = { stageId, tools, latestTurn, streaming }
    }
    return previous
  }
}
