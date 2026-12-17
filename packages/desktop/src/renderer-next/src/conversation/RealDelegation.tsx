import { useCallback, useEffect, useState } from 'react'
import type { AgentCall, RpcConnection } from '@antumi/protocol'
import { useCore } from '../core/core'
import { AgentMark } from '../ui/AgentMark'
import { Icon } from '../ui/Icon'
import { DelegationDetailSheet } from './DelegationDetail'
import { selectedCall } from './delegation-detail'
import { durationLabel } from './duration-text'

function callColor(call: AgentCall): 'live' | 'done' | 'failed' {
  if (call.state === 'completed') return 'done'
  if (call.state === 'failed' || call.state === 'cancelled') return 'failed'
  return 'live'
}

// The parent conversation and the sub-agents it dispatched, drawn as one fan-out with a line per
// child. It appears once a call exists and updates as calls start, settle or fail.
export function RealDelegation({
  rpc,
  conversationId,
  parentAgent
}: {
  rpc: RpcConnection
  conversationId: string
  parentAgent: string
}) {
  const [calls, setCalls] = useState<AgentCall[]>([])
  const [now, setNow] = useState(Date.now())
  // 选中的调用 id 而不是整条记录：core 推送更新时详情跟着刷新，记录消失时面板自动关闭。
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = selectedCall(calls, selectedId)

  // 子会话由 core 记录在 AgentCall.conversationId 上。先取回记录放进列表，再走正常的切换流程，
  // 这样侧栏高亮、线程订阅和请求面板都和从侧栏打开一致。
  const openChildConversation = useCallback(
    async (call: AgentCall) => {
      const child = await rpc.call('conversations.get', { id: call.conversationId })
      useCore.setState((state) => ({
        conversations: [child, ...state.conversations.filter((each) => each.id !== child.id)]
      }))
      await useCore.getState().select(child.id)
      // select 对已归档会话会直接返回；别让用户点了“打开子会话”却什么都没发生。
      if (useCore.getState().activeId !== child.id) {
        throw new Error('子会话已归档，无法打开')
      }
    },
    [rpc]
  )

  useEffect(() => {
    let disposed = false
    const merge = (call: AgentCall) => {
      if (call.parentId !== conversationId) return
      setCalls((current) => {
        const index = current.findIndex((each) => each.id === call.id)
        if (index === -1) return [...current, call]
        const next = [...current]
        next[index] = call
        return next
      })
    }
    void rpc
      .call('agentCalls.list', { id: conversationId })
      .then((list) => {
        if (!disposed) setCalls(list.filter((call) => call.parentId === conversationId))
      })
      .catch(() => {})
    const off = rpc.on('agentCalls.changed', ({ call }) => merge(call))
    return () => {
      disposed = true
      off()
    }
  }, [rpc, conversationId])

  const live = calls.some((call) => callColor(call) === 'live')
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])

  if (!calls.length) return null

  return (
    <>
      <div className="delegation" aria-label={`${parentAgent} 派出的子执行`}>
        <svg className="delegation-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {calls.map((call, index) => {
            const y = ((index + 0.5) / calls.length) * 100
            return <path key={call.id} d={`M 15 50 C 21 50, 21 ${y}, 27 ${y}`} />
          })}
        </svg>
        <div className="delegation-main">
          <span className="agent-avatar" data-agent={parentAgent} aria-hidden="true">
            <AgentMark agent={parentAgent} size={12} />
          </span>
          <div>
            <strong>主执行</strong>
            <small>{calls.length} 个委派</small>
          </div>
        </div>
        <div className="delegation-children">
          {calls.map((call) => {
            const state = callColor(call)
            const end = call.endedAt ?? now
            const elapsed = durationLabel(end - call.createdAt)
            return (
              <button
                key={call.id}
                type="button"
                className={`agent-card ${state}`}
                aria-haspopup="dialog"
                aria-label={`查看委派详情：${call.profile.name}`}
                title={`查看委派详情：${call.profile.name}`}
                onClick={() => setSelectedId(call.id)}
              >
                {state === 'done' ? (
                  <span className="ok-dot" aria-hidden="true">
                    <Icon name="check" size={9} />
                  </span>
                ) : state === 'failed' ? (
                  <span className="agent-failed" aria-hidden="true">
                    ×
                  </span>
                ) : (
                  <span className="live-dot" aria-hidden="true" />
                )}
                <span className="agent-name">{call.profile.name}</span>
                <span className="agent-task">{call.instruction}</span>
                <span className="agent-time">{elapsed}</span>
                <Icon name="chevron" size={10} className="delegation-card-chevron" />
              </button>
            )
          })}
        </div>
      </div>
      {selected ? (
        <DelegationDetailSheet
          call={selected}
          features={rpc.features}
          rpc={rpc}
          now={now}
          onClose={() => setSelectedId(null)}
          onOpenConversation={openChildConversation}
        />
      ) : null}
    </>
  )
}
