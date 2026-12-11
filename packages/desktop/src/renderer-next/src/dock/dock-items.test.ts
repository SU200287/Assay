import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { dockItemsOf } from './dock-items'

// 选择器每次返回新数组会让 useSyncExternalStore 认为快照一直在变：
// 新会话首屏条目到达前，右栏会因此无限重渲染（React #185）。
describe('dock items snapshot', () => {
  it('shares one empty array while the active chat has no loaded items', () => {
    expect(dockItemsOf(null, {})).toBe(dockItemsOf('chat-a', {}))
    expect(dockItemsOf('chat-a', {})).toBe(dockItemsOf('chat-b', {}))
  })

  it('passes through the cached items array unchanged', () => {
    const items: ChatItem[] = []
    expect(dockItemsOf('chat-a', { 'chat-a': items })).toBe(items)
  })
})
