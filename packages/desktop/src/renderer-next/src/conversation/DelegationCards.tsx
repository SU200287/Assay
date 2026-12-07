import type { Delegation } from '../app/demo'
import { useElapsed } from '../app/useElapsed'
import { Icon } from '../ui/Icon'

export function DelegationCards({ delegation }: { delegation: Delegation }) {
  const live = delegation.cards.find((card) => card.state === 'live')
  const elapsed = useElapsed(Number(live?.time?.replace('s', '') ?? 0))

  return (
    <div className="delegation" aria-label={`${delegation.name} 派出的并行复审`}>
      <svg className="delegation-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M 15 50 C 21 50, 21 16, 27 16" />
        <path d="M 15 50 C 21 50, 21 50, 27 50" />
        <path d="M 15 50 C 21 50, 21 84, 27 84" />
      </svg>
      <div className="delegation-main">
        <span className="avatar">
          <Icon name="spark" size={12} />
        </span>
        <div>
          <strong>{delegation.name}</strong>
          <small>{delegation.meta}</small>
        </div>
      </div>
      <div className="delegation-children">
        {delegation.cards.map((card) => (
          <div key={card.task} className={`agent-card ${card.state}`}>
            {card.state === 'done' ? (
              <span className="ok-dot" aria-hidden="true">
                <Icon name="check" size={9} />
              </span>
            ) : (
              <span className="live-dot" aria-hidden="true" />
            )}
            <span className="agent-name">{card.agent}</span>
            <span className="agent-task">{card.task}</span>
            {card.state === 'live' ? <span className="agent-time">{elapsed}</span> : null}
          </div>
        ))}
      </div>
    </div>
  )
}
