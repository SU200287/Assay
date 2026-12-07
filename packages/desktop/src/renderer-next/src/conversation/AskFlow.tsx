import { useEffect } from 'react'
import { questions } from '../app/demo'
import { useShell } from '../app/store'
import { Icon } from '../ui/Icon'

export function AskFlow() {
  const answers = useShell((state) => state.answers)
  const custom = useShell((state) => state.custom)
  const submitted = useShell((state) => state.askSubmitted)
  const summary = useShell((state) => state.askSummary)
  const answer = useShell((state) => state.answer)
  const answerCustom = useShell((state) => state.answerCustom)
  const submitAsk = useShell((state) => state.submitAsk)

  const answered = Object.keys(answers).length

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      if (submitted) return
      const key = ['1', '2', '3'][Number(event.key) - 1]
      const next = questions.find((question) => !answers[question.key])
      const option = next?.options[Number(event.key) - 1]
      if (key && next && option) answer(next.key, option.value)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [answers, submitted, answer])

  if (submitted) {
    return (
      <div className="ask-summary">
        <div className="ask-head">
          <span className="ask-badge ok">已回答</span>
          <span className="ask-from">三个回答已一起提交给 Claude</span>
        </div>
        <ul className="ask-summary-list">
          {summary.map((row) => (
            <li key={row.question}>
              <span>{row.question}</span>
              <strong>
                {row.answer}
                {row.custom ? '（自定义）' : ''}
              </strong>
            </li>
          ))}
        </ul>
        <div className="ask-foot">
          <span>Agent 会按这些回答继续；方案需要你批准后才会执行。</span>
        </div>
      </div>
    )
  }

  return (
    <div className="ask-flow">
      <div className="ask-flow-head">
        <span className="ask-badge">需要你回答</span>
        <span className="ask-flow-title">每个问题可选推荐项，也可以自己写；最后一起提交。</span>
        <span className="ask-flow-progress mono">
          已答 {answered} / {questions.length}
        </span>
      </div>

      {questions.map((question, index) => {
        const selected = answers[question.key]
        const last = index === questions.length - 1
        return (
          <div key={question.key} className={`ask-card ask-step${question.key === 'scope' ? ' ask-first' : ''}`}>
            <div className="ask-head">
              <span className="ask-step-num">{index + 1}</span>
              <span className="ask-q-title">{question.title}</span>
              {index === 0 ? <span className="ask-time">12:34</span> : null}
            </div>
            <p className="ask-q">{question.question}</p>
            {question.context ? (
              <div className="ask-context">
                {question.context.map((item) => (
                  <span key={item}>{item}</span>
                ))}
              </div>
            ) : null}

            <div className="ask-options" role="radiogroup" aria-label={question.title}>
              {question.options.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  className="ask-option"
                  aria-checked={selected?.answer === option.label && !selected.custom}
                  onClick={() => answer(question.key, option.value)}
                >
                  <span className="opt-key">{question.options.indexOf(option) + 1}</span>
                  <span>
                    <strong>
                      {option.label}
                      {option.recommended ? <span className="rec">（推荐）</span> : null}
                    </strong>
                    <small>{option.detail}</small>
                  </span>
                  <span className="opt-check">
                    <Icon name="check" size={11} />
                  </span>
                </button>
              ))}
            </div>

            <div className="ask-other">
              <input
                className="ask-custom"
                value={custom[question.key] ?? ''}
                onChange={(event) => answerCustom(question.key, event.target.value)}
                aria-label={`${question.title}的自定义回答`}
                placeholder={
                  question.key === 'scope'
                    ? '或者自己写一个范围，例如：只改账单和质检日报'
                    : question.key === 'header'
                      ? '或者自己写表头，例如：重量(g)'
                      : '或者自己写，例如：模板先发给业务确认'
                }
              />
            </div>

            {last ? (
              <div className="ask-submit">
                <span className="ask-submit-hint">
                  {answered < questions.length ? `还有 ${questions.length - answered} 个问题未回答` : '全部已回答，可以提交'}
                </span>
                <button type="button" className="btn primary" disabled={answered < questions.length} onClick={submitAsk}>
                  提交回答
                </button>
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
