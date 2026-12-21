import { useCallback, useEffect, useState } from 'react'
import type { Goal, GoalState, GoalUpdateAction, RpcConnection } from '@antumi/protocol'
import './goal-bar.css'

const PHASE_TEXT: Record<Goal['phase'], string> = {
  active: '进行中',
  paused: '已暂停',
  blocked: '受阻',
  complete: '已完成'
}

// A conversation's long-running goal, shown above the composer once one exists. Goals are opened
// and managed from the /goal command (or by the agent when the user asks for a long-running
// objective); this bar only reports the state and offers the same user-level controls. Without a
// goal it renders nothing at all.
export function GoalBar({ conversationId, rpc }: { conversationId: string; rpc: RpcConnection | null }) {
  const [state, setState] = useState<GoalState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setState(null)
    setError(null)
    if (!rpc || !conversationId) return
    let cancelled = false
    void rpc.call('goal.get', { conversationId }).then((next) => {
      if (!cancelled) setState(next)
    }).catch(() => {
      if (!cancelled) setState({ goal: null, armed: false })
    })
    const off = rpc.on('goal.changed', (change) => {
      if (change.conversationId === conversationId) setState({ goal: change.goal, armed: change.armed })
    })
    return () => {
      cancelled = true
      off()
    }
  }, [rpc, conversationId])

  const update = useCallback(async (action: GoalUpdateAction) => {
    if (!rpc || !state?.goal || busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await rpc.call('goal.update', {
        conversationId,
        goalId: state.goal.id,
        revision: state.goal.revision,
        action
      })
      setState(next)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }, [rpc, conversationId, state, busy])

  if (!rpc || !state?.goal) return null
  const goal = state.goal
  const active = goal.phase === 'active'
  const canResume = goal.phase === 'paused' || goal.phase === 'blocked' || (active && !state.armed)
  return (
    <div className="goal-bar" data-phase={goal.phase} role="region" aria-label="长期目标">
      <div className="goal-head">
        <span className="goal-dot" data-phase={goal.phase} aria-hidden="true" />
        <span className="goal-phase">{PHASE_TEXT[goal.phase]}</span>
        <span className="goal-meta">第 {goal.roundsStarted}/{goal.maxGoalRounds} 轮</span>
        {active && state.armed ? <span className="goal-meta">每轮结束后自动续行</span> : null}
        {active && !state.armed ? <span className="goal-meta goal-muted">自动续行未激活：发一条消息，或点“恢复”</span> : null}
      </div>
      <div className="goal-objective">{goal.objective}</div>
      {goal.blocker ? <div className="goal-blocker">{goal.blocker.message}（{goal.blocker.code}）</div> : null}
      <div className="goal-actions">
        {canResume ? (
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void update('resume')}>
            {goal.phase === 'paused' ? '恢复' : goal.phase === 'blocked' ? '重试' : '恢复自动续行'}
          </button>
        ) : null}
        {active && state.armed ? (
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void update('pause')}>暂停</button>
        ) : null}
        {goal.phase !== 'complete' ? (
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void update('complete')}>标记完成</button>
        ) : null}
        <button type="button" className="btn ghost" disabled={busy} onClick={() => void update('clear')}>清除</button>
      </div>
      {error ? <div className="goal-error" role="alert">{error}</div> : null}
    </div>
  )
}
