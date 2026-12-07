import type { Plan } from '../app/demo'
import { Icon } from '../ui/Icon'

export function PlanCard({
  plan,
  approved,
  onApprove,
  onModify,
  onPartial,
  onView
}: {
  plan: Plan
  approved: boolean
  onApprove?: () => void
  onModify?: () => void
  onPartial?: () => void
  onView?: () => void
}) {
  return (
    <div className="plan-card" aria-label="执行方案">
      <div className="plan-head">
        <span className="plan-badge">规划模式</span>
        <span className="plan-title">{plan.title}</span>
        <span className="plan-meta">{plan.meta}</span>
      </div>

      <ol className="plan-steps">
        {plan.steps.map((step, index) => (
          <li key={step.title} className={`plan-step${approved && step.done ? ' done' : ''}`}>
            <span className="step-num">{index + 1}</span>
            <div>
              <strong>{step.title}</strong>
              <p>{step.detail}</p>
              <div className="plan-files">
                {step.files.map((file) => (
                  <span key={file} className="path">
                    {file}
                  </span>
                ))}
              </div>
            </div>
            <span className="step-time">{step.time}</span>
          </li>
        ))}
      </ol>

      <div className="plan-scope">
        <span>
          将修改 <strong>{plan.scope.files}</strong> 个文件
        </span>
        <span className="add">+{plan.scope.add}</span>
        <span className="del">−{plan.scope.del}</span>
        <span className="mono">{plan.scope.check}</span>
      </div>
      <div className="plan-risk">
        <span className="label">风险</span>
        <span>{plan.risk}</span>
      </div>

      <div className="plan-foot">
        {approved ? (
          <>
            <span className="plan-status">
              <Icon name="check" size={12} />
              已批准
            </span>
            <span className="spacer" />
            <button type="button" className="btn ghost small" onClick={onView}>
              查看执行
            </button>
            <button type="button" className="btn small" onClick={onModify}>
              修改方案
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn ghost small" onClick={onModify}>
              修改方案
            </button>
            <button type="button" className="btn small" onClick={onPartial}>
              只做前两步
            </button>
            <span className="spacer" />
            <button type="button" className="btn primary small" onClick={onApprove}>
              批准并执行
            </button>
          </>
        )}
      </div>
    </div>
  )
}
