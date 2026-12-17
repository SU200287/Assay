import { useEffect, useState } from 'react'
import type { TurnWorkspaceChange } from '@antumi/protocol'
import { useCore } from '../core/core'

// 读取当前会话由 core 记录的每轮工作区实际改动；旧 core 不支持时返回空表，界面退回工具 diff。
export function useTurnWorkspaceChanges(
  conversationId: string | null,
  lastTurnKey: string | null
): ReadonlyMap<string, TurnWorkspaceChange> {
  const rpc = useCore((state) => state.rpc)
  const supported = Boolean(rpc?.features.includes('conversation-turn-changes'))
  const [changes, setChanges] = useState<ReadonlyMap<string, TurnWorkspaceChange>>(() => new Map())

  // 切换会话时先清空，避免上一个会话的记录短暂显示在新对话里。
  useEffect(() => {
    setChanges(new Map())
  }, [conversationId])

  useEffect(() => {
    if (!rpc || !conversationId || !supported) return
    let cancelled = false
    const load = () => {
      void rpc
        .call('conversations.turnChanges', { id: conversationId })
        .then((list) => {
          if (!cancelled) setChanges(new Map(list.map((each) => [each.turnId, each])))
        })
        .catch(() => {
          // 记录读取失败时保留已有内容；没有记录就继续用工具 diff。
        })
    }
    // 回合结束和 core 落盘完成分别触发一次读取：前者可能太早，后者保证拿到最新记录。
    load()
    const off = rpc.on('conversations.turnChangesChanged', ({ conversationId: changed }) => {
      if (changed === conversationId) load()
    })
    return () => {
      cancelled = true
      off()
    }
  }, [rpc, conversationId, supported, lastTurnKey])

  return changes
}
