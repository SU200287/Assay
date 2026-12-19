import { useEffect, useState } from 'react'
import { agentDescriptor, type AgentCall, type DelegationTarget } from '@antumi/protocol'
import { useCore } from '../core/core'
import { AgentCompare } from './AgentCompare'
import { OrchestrationBoard } from './OrchestrationBoard'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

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
  const [intervening, setIntervening] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [broadcast, setBroadcast] = useState(false)
  const [view, setView] = useState<'list' | 'compare' | 'orchestration'>('list')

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
      const chosen = broadcast ? targets : [target]
      const calls = await Promise.all(
        chosen.map((each) =>
          each.profileId
            ? rpc.call('agentCalls.dispatch', { id: conversationId, profileId: each.profileId, instruction: body })
            : rpc.call('agentCalls.dispatch', { id: conversationId, agent: each.agent, instruction: body })
        )
      )
      setCalls((current) => [...calls, ...current.filter((each) => !calls.some((call) => call.id === each.id))])
      setInstruction('')
      // 广播的目标就是横向比较，委派成功后直接切到对比视图；单个委派仍留在列表。
      if (broadcast) setView('compare')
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

  const steer = async (call: AgentCall) => {
    if (!rpc || !note.trim()) return
    setError(null)
    try {
      await rpc.call('agentCalls.steer', { id: conversationId, callId: call.id, text: note.trim() })
      setNote('')
      setIntervening(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const redirect = async (call: AgentCall) => {
    if (!rpc || !note.trim()) return
    setError(null)
    try {
      const next = await rpc.call('agentCalls.redirect', { id: conversationId, callId: call.id, note: note.trim() })
      setCalls((calls) => calls.map((each) => (each.id === next.id ? next : each)))
      setNote('')
      setIntervening(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const resume = async (call: AgentCall) => {
    if (!rpc) return
    setError(null)
    try {
      const next = await rpc.call('agentCalls.resume', {
        id: conversationId,
        callId: call.id,
        ...(note.trim() ? { note: note.trim() } : {})
      })
      setCalls((calls) => calls.map((each) => (each.id === next.id ? next : each)))
      setNote('')
      setIntervening(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  return (
    <div className="real-agents">
      {/* 列表保留逐条干预；对比把同一指令的多份结果并排；编排按父会话→子 Agent 展示 worker 树。 */}
      <div className="agent-view-toggle" role="group" aria-label="子 Agent 视图">
        <button
          type="button"
          aria-pressed={view === 'list'}
          className={view === 'list' ? 'agent-view-tab active' : 'agent-view-tab'}
          onClick={() => setView('list')}
        >
          列表
        </button>
        <button
          type="button"
          aria-pressed={view === 'compare'}
          className={view === 'compare' ? 'agent-view-tab active' : 'agent-view-tab'}
          onClick={() => setView('compare')}
        >
          对比
        </button>
        <button
          type="button"
          aria-pressed={view === 'orchestration'}
          className={view === 'orchestration' ? 'agent-view-tab active' : 'agent-view-tab'}
          onClick={() => setView('orchestration')}
        >
          编排
        </button>
      </div>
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
        <label className="agent-broadcast">
          <input type="checkbox" checked={broadcast} onChange={(event) => setBroadcast(event.target.checked)} />
          同一指令同时发给全部可用 Agent，便于对比
        </label>
        <AutoGrowTextarea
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
          {broadcast ? `同时委派 ${targets.length}` : '委派'}
        </button>
      </div>
      {view === 'compare' ? (
        <AgentCompare calls={calls} />
      ) : view === 'orchestration' ? (
        <OrchestrationBoard conversationId={conversationId} />
      ) : calls.length === 0 ? (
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
                  <>
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => {
                        setIntervening(intervening === call.id ? null : call.id)
                        setNote('')
                      }}
                    >
                      干预
                    </button>
                    <button type="button" className="tool-btn agent-call-cancel" onClick={() => void cancel(call)}>
                      停止
                    </button>
                  </>
                ) : call.state === 'failed' || call.state === 'cancelled' ? (
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => {
                      setIntervening(intervening === call.id ? null : call.id)
                      setNote('')
                    }}
                  >
                    继续
                  </button>
                ) : null}
              </div>
              <p className="agent-call-instruction">{call.instruction}</p>
              {intervening === call.id ? (
                <div className="agent-call-intervene">
                  <AutoGrowTextarea
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    rows={2}
                    placeholder={live ? '补充要求，或改成新的方向' : '继续时的说明，可选'}
                    aria-label="子 Agent 干预内容"
                  />
                  <div className="agent-call-intervene-actions">
                    {live ? (
                      <>
                        <button type="button" className="btn small" disabled={!note.trim()} onClick={() => void steer(call)}>
                          补充要求
                        </button>
                        <button type="button" className="btn small" disabled={!note.trim()} onClick={() => void redirect(call)}>
                          转向
                        </button>
                      </>
                    ) : (
                      <button type="button" className="btn small primary" onClick={() => void resume(call)}>
                        继续执行
                      </button>
                    )}
                  </div>
                </div>
              ) : null}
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
