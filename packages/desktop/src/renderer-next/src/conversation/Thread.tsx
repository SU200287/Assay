import { useRef, useState } from 'react'
import type { Evidence, Process, Turn } from '../app/demo'
import { approvedPlan, delegation, nextPlan, thread, turns } from '../app/demo'
import { useShell } from '../app/store'
import { useElapsed } from '../app/useElapsed'
import { Icon } from '../ui/Icon'
import { AskFlow } from './AskFlow'
import { DelegationCards } from './DelegationCards'
import { PlanCard } from './PlanCard'

function ProcessSummary({ process }: { process: Process }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="run">
      <button type="button" className="run-bar" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`run-flag${process.failed ? ' fail' : ''}`} aria-hidden="true" />
        <span className="run-title">过程</span>
        <span className="run-stats">
          {process.stats.map((stat) => (
            <span key={stat} className={stat.includes('失败') ? 'fail' : stat === '通过' ? 'ok' : undefined}>
              {stat}
            </span>
          ))}
        </span>
        <span className="run-time">{process.time}</span>
        <Icon name="chevron" size={11} className="chev" />
      </button>
      {open ? (
        <div className="run-detail">
          {process.rows.map((row) => (
            <div key={`${row.kind}:${row.what}`} className="run-row">
              <span className="run-kind">{row.kind}</span>
              <span className="run-what">{row.what}</span>
              {row.tag ? <span className={`run-tag ${row.tone ?? ''}`}>{row.tag}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function EvidenceStrip({ number, evidence }: { number: number; evidence: Evidence }) {
  const setView = useShell((state) => state.setView)
  const acceptTurn = useShell((state) => state.acceptTurn)
  const acceptedTurn = useShell((state) => state.acceptedTurn)
  const passed = evidence.check === 'passed'
  return (
    <div className="evidence">
      <span className="label">第 {number} 轮</span>
      <span className="ev-item">
        <span className="num">{evidence.files}</span> 个文件 <span className="add">+{evidence.add}</span>{' '}
        <span className="del">−{evidence.del}</span>
      </span>
      <span className="ev-sep" />
      <span className="ev-item">
        <Icon name={passed ? 'check' : 'stop'} size={12} className={passed ? 'ok' : 'bad'} />
        {evidence.checkNote}
      </span>
      <span className="ev-sep" />
      <span className="ev-item">
        指纹 <span className="mono">{evidence.fingerprint}</span>
      </span>
      <span className="ev-actions">
        <button type="button" className="btn small" onClick={() => setView(number === 3 ? 'accept' : 'dock')}>
          {number === 3 ? '查看本轮' : '查看证据'}
        </button>
        {number === 3 ? (
          <button type="button" className="btn small primary" disabled={acceptedTurn} onClick={acceptTurn}>
            {acceptedTurn ? '已接受' : '接受本轮'}
          </button>
        ) : null}
      </span>
    </div>
  )
}

function TurnView({ turn }: { turn: Turn }) {
  return (
    <div className="turn" id={turn.id}>
      <div className="agent-line">
        <span className="avatar">
          <Icon name="spark" size={12} />
        </span>
        Claude <span>·</span> {turn.chapter} <span>·</span> 第 {turn.number} 轮 <span>·</span> {turn.time}
      </div>
      <ProcessSummary process={turn.process} />
      {turn.reply ? (
        <div className="reply">
          {turn.reply.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
      ) : null}
      {turn.evidence ? <EvidenceStrip number={turn.number} evidence={turn.evidence} /> : null}
    </div>
  )
}

export function Thread() {
  const setView = useShell((state) => state.setView)
  const notify = useShell((state) => state.notify)
  const nextPlanVisible = useShell((state) => state.nextPlanVisible)
  const nextPlanApproved = useShell((state) => state.nextPlanApproved)
  const approveNextPlan = useShell((state) => state.approveNextPlan)
  const stop = useShell((state) => state.stop)
  const scroll = useRef<HTMLDivElement>(null)
  const elapsed = useElapsed(12.4)

  const toBottom = () => scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' })

  return (
    <>
      <div className="thread-scroll" ref={scroll}>
        <div className="column">
          <div className="day">今天 12:04</div>
          <div className="msg-user">{thread.userMessage}</div>

          <PlanCard
            plan={approvedPlan}
            approved
            onView={() => document.getElementById('turn-1')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            onModify={() => notify('重新打开方案（下一步接入）')}
          />

          {turns.map((turn) => (
            <TurnView key={turn.id} turn={turn} />
          ))}

          <div className="turn live-turn" id="turn-4">
            <div className="agent-line live">
              <span className="avatar live">
                <Icon name="spark" size={12} />
              </span>
              Claude <span>·</span> 复审中 <span className="live-dot" aria-hidden="true" />
            </div>
            <div className="live-action">
              <span className="live-dot" aria-hidden="true" />
              <span className="mono">只读复审 · 回归影响</span>
              <span className="live-time mono">{elapsed}</span>
            </div>
            <DelegationCards delegation={delegation} />
          </div>

          <AskFlow />

          {nextPlanVisible ? (
            <PlanCard
              plan={nextPlan}
              approved={nextPlanApproved}
              onApprove={approveNextPlan}
              onModify={() => notify('修改方案（下一步接入）')}
              onPartial={() => notify('只做前两步（下一步接入）')}
              onView={() => setView('dock')}
            />
          ) : null}
        </div>
      </div>

      <button type="button" className="back-to-latest" onClick={toBottom}>
        <Icon name="down" size={12} />
        回到最新
      </button>

      <div className="composer-wrap">
        <div className="composer">
          <textarea rows={2} placeholder="继续让 Agent 改，或输入 / 查看命令" aria-label="继续这个聊天" />
          <div className="composer-bar">
            <button type="button" className="tool-btn" title="附件" aria-label="附件" onClick={() => notify('附件在下一步接入')}>
              <Icon name="plus" size={14} />
            </button>
            <button type="button" className="tool-btn" onClick={() => notify('提及 Agent 在下一步接入')}>
              @ 提及
            </button>
            <button type="button" className="tool-btn" onClick={() => notify('斜杠命令在下一步接入')}>
              / 命令
            </button>
            <span className="grow" />
            <button type="button" className="select-chip">
              Claude · deepseek-flash <Icon name="chevron" size={10} />
            </button>
            <button type="button" className="select-chip">
              按项目权限 <Icon name="chevron" size={10} />
            </button>
            <button type="button" className="send stop" aria-label="停止" onClick={stop}>
              <Icon name="stop" size={12} />
            </button>
          </div>
        </div>
      </div>
    </>
  )
}
