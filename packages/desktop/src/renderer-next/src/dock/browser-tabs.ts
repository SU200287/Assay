import type { BrowserTab, Conversation } from '@antumi/protocol'

/** Prefer an explicitly requested tab, then the one on screen, then the core's active tab. */
export function pickBrowserTab(
  tabs: readonly BrowserTab[],
  currentId: string | null,
  wanted?: string | null
): string | null {
  if (wanted && tabs.some((tab) => tab.id === wanted)) return wanted
  if (currentId && tabs.some((tab) => tab.id === currentId)) return currentId
  return tabs.find((tab) => tab.active)?.id ?? tabs.at(-1)?.id ?? null
}

export function browserTabLabel(tab: Pick<BrowserTab, 'title' | 'url'>): string {
  if (tab.title.trim()) return tab.title.trim()
  if (!tab.url || tab.url === 'about:blank') return '新标签页'
  try {
    return new URL(tab.url).hostname || tab.url
  } catch {
    return tab.url
  }
}

export function browserTabOwner(
  tab: Pick<BrowserTab, 'conversationId' | 'userOwned'>,
  conversations: readonly Pick<Conversation, 'id' | 'title'>[]
): { short: string; title: string } {
  if (!tab.conversationId) return { short: '我的', title: '你自己的标签页，Agent 看不到' }
  const name = conversations.find((conversation) => conversation.id === tab.conversationId)?.title ?? 'Agent'
  return tab.userOwned
    ? { short: '共享', title: `共享给你的会话：${name}` }
    : { short: 'Agent', title: `会话的标签页：${name}` }
}
