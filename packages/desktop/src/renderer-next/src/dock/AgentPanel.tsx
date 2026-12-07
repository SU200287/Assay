import { useEffect, useState } from 'react'
import { agentDescriptor, type AgentCall, type DelegationTarget } from '@antumi/protocol'
import { useCore } from '../core/core'

const stateLabel: Record<string, string> = {
  queued: '排队',
  starting: '启动中',
  running: '执行中',
  awaiting: '等待回答',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消'
}

const waitingLabel: Record<string, string> = {
  parent: '等主 Agent 本轮结束',
  writer: '等同一目录的写入结束',
  capacity: '等空闲名额'
}

export function AgentPanel({ conversationId }: { conversationId: string }) {
  const rpc = useCore((state) => state.rpc)
  const [calls, setCalls] = useState<AgentCall[]>([])
  const [targets, setTargets] = useState<DelegationTarget[]>([])
  const [targetIndex, setTargetIndex] = useState(0)
  const [instruction, setInstruction] = useState('')
  const [dispatching, setDispatching] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!rpc) return
    let disposed = false
    const off = rpc.on('agentCalls.changed', ({ call }) => {
      if (disposed || call.parentId !== conversationId) return
      setCalls((calls) => {
        const index = calls.findIndex((each) => each.id === call.id)
        if (index === -1) return [call, ...calls]
        const next = [...calls]
        next[index] = call
        return next
      })
    })
    void rpc
      .call('agentCalls.targets', { id: conversationId })
      .then((next) => {
        if (!disposed) setTargets(next)
      })
      .catch(() => {
        if (!disposed) setTargets([])
      })
    void rpc
      .call('agentCalls.list', { id: conversationId })
      .then((next) => {
        if (!disposed) setCalls(next)
      })
      .catch((reason) => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      disposed = true
      off()
    }
  }, [rpc, conversationId])

  const dispatch = async () => {
    const target = targets[targetIndex]
    const body = instruction.trim()
    if (!rpc || !target || !body) return
    setDispatching(true)
    setError(null)
    try {
      const call = target.profileId
        ? await rpc.call('agentCalls.dispatch', { id: conversationId, profileId: target.profileId, instruction: body })
        : await rpc.call('agentCalls.dispatch', { id: conversationId, agent: target.agent, instruction: body })
      setCalls((calls) => [call, ...calls.filter((each) => each.id !== call.id)])
      setInstruction('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setDispatching(false)
    }
  }

  const cancel = async (call: AgentCall) => {
    if (!rpc) return
    setError(null)
    const next = await rpc.call('agentCalls.cancel', { id: conversationId, callId: call.id }).catch((reason) => {
      setError(reason instanceof Error ? reason.message : String(reason))
      return null
    })
    if (next) setCalls((calls) => calls.map((each) => (each.id === next.id ? next : each)))
  }

  return (
    <div className="real-agents">
      {error ? <div className="note real-error">{error}</div> : null}
      <div className="agent-dispatch">
        <select
          value={String(targetIndex)}
          onChange={(event) => setTargetIndex(Number(event.target.value))}
          aria-label="选择子 Agent"
          disabled={!targets.length}
        >
          {targets.length ? (
            targets.map((target, index) => (
              <option key={String(target.profileId ?? target.agent) + '-' + String(index)} value={String(index)}>
                {target.name} · {agentDescriptor(target.agent).label}
              </option>
            ))
          ) : (
            <option value="0">没有可委派的 Agent</option>
          )}
        </select>
        <textarea
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
          rows={2}
          placeholder="给子 Agent 的指令，例如：检查这个改动并报告风险"
          aria-label="委派指令"
        />
        <button
          type="button"
          className="btn primary"
          disabled={dispatching || !targets.length || !instruction.trim()}
          onClick={() => void dispatch()}
        >
          委派
        </button>
      </div>
      {calls.length === 0 ? (
        <div className="note">这个会话还没有委派子任务。Agent 调用子 Agent 后，进度和结果会出现在这里。</div>
      ) : (
        calls.map((call) => {
          const live = ['queued', 'starting', 'running', 'awaiting'].includes(call.state)
          const tone =
            call.state === 'running' || call.state === 'starting'
              ? 'run'
              : call.state === 'awaiting'
                ? 'wait'
                : call.state === 'failed'
                  ? 'bad'
                  : 'ok'
          return (
            <div className="agent-call" key={call.id}>
              <div className="agent-call-head">
                <span className={`state-dot ${tone}`} aria-hidden="true" />
                <strong>{call.profile.name}</strong>
                <span className="agent-call-agent">{agentDescriptor(call.profile.agent).label}</span>
                <span className="agent-call-state">{stateLabel[call.state] ?? call.state}</span>
                {live ? (
                  <button type="button" className="tool-btn agent-call-cancel" onClick={() => void cancel(call)}>
                    停止
                  </button>
                ) : null}
              </div>
              <p className="agent-call-instruction">{call.instruction}</p>
              {call.waiting ? <div className="note">{waitingLabel[call.waiting] ?? call.waiting}</div> : null}
              {call.result ? <pre className="agent-call-result">{call.result}</pre> : null}
              {call.error ? <div className="note real-error">{call.error}</div> : null}
            </div>
          )
        })
      )}
    </div>
  )
}
