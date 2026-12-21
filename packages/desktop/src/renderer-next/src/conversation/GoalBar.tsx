import { useCallback, useEffect, useState } from 'react'
import type { Goal, GoalState, GoalUpdateAction, RpcConnection } from '@antumi/protocol'
import './goal-bar.css'

const PHASE_TEXT: Record<Goal['phase'], string> = {
  active: '进行中',
  paused: '已暂停',
  blocked: '受阻',
  complete: '已完成'
}

// A conversation's long-running goal, shown right above the composer. The bar is driven by the
// `goal.changed` notification (any create/edit/pause/resume/complete/block or driver round), and
// every button here is a direct human action: it may do anything the agent tools may not
// (resume a paused goal, clear a goal).
export function GoalBar({ conversationId, rpc }: { conversationId: string; rpc: RpcConnection | null }) {
  const [state, setState] = useState<GoalState | null>(null)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState('')
  const [draftRounds, setDraftRounds] = useState('256')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setState(null)
    setCreating(false)
    setDraft('')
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

  const update = useCallback(async (action: GoalUpdateAction, extra?: { objective?: string; maxGoalRounds?: number }) => {
    if (!rpc || !state?.goal || busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await rpc.call('goal.update', {
        conversationId,
        goalId: state.goal.id,
        revision: state.goal.revision,
        action,
        ...(extra ?? {})
      })
      setState(next)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }, [rpc, conversationId, state, busy])

  const create = useCallback(async () => {
    if (!rpc || busy) return
    const objective = draft.trim()
    if (!objective) {
      setError('先写清要完成的目标。')
      return
    }
    const rounds = Number.parseInt(draftRounds, 10)
    if (!Number.isFinite(rounds) || rounds < 1 || rounds > 1000) {
      setError('最大续行轮数需要是 1–1000 的整数。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const next = await rpc.call('goal.create', { conversationId, objective, maxGoalRounds: rounds })
      setState(next)
      setCreating(false)
      setDraft('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }, [rpc, conversationId, draft, draftRounds, busy])

  const startNew = useCallback(async () => {
    if (!rpc || !state?.goal || busy) return
    try {
      await update('clear')
      setCreating(true)
    } catch {
      // update() already set the error for display.
    }
  }, [rpc, state, busy, update])

  if (!rpc || state === null) return null
  const goal = state.goal

  if (!goal) {
    if (!creating) {
      return (
        <div className="goal-strip">
          <button type="button" className="goal-new" onClick={() => { setCreating(true); setError(null) }}>
            ＋ 长期目标
          </button>
          {error ? <span className="goal-error" role="alert">{error}</span> : null}
        </div>
      )
    }
    return (
      <div className="goal-bar goal-form" role="form" aria-label="设置长期目标">
        <div className="goal-head">
          <span className="goal-phase">设置长期目标</span>
          <span className="goal-meta">每轮结束后由 core 自动续行，直到完成、受阻、暂停或达到最大轮数</span>
        </div>
        <textarea
          autoFocus
          rows={2}
          value={draft}
          placeholder="例如：把这次依赖升级做完，直到所有测试通过、没有遗留告警"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') { setCreating(false); setError(null) }
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void create() }
          }}
        />
        <div className="goal-form-row">
          <label className="goal-rounds">
            最大轮数
            <input
              type="number"
              min={1}
              max={1000}
              value={draftRounds}
              onChange={(event) => setDraftRounds(event.target.value)}
            />
          </label>
          <div className="goal-actions">
            <button type="button" className="btn ghost" disabled={busy} onClick={() => { setCreating(false); setError(null) }}>取消</button>
            <button type="button" className="btn primary" disabled={busy || draft.trim().length === 0} onClick={() => void create()}>开始推进</button>
          </div>
        </div>
        {error ? <div className="goal-error" role="alert">{error}</div> : null}
      </div>
    )
  }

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
        {goal.phase === 'complete' ? (
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void startNew()}>新目标</button>
        ) : null}
        <button type="button" className="btn ghost" disabled={busy} onClick={() => void update('clear')}>清除</button>
      </div>
      {error ? <div className="goal-error" role="alert">{error}</div> : null}
    </div>
  )
}
