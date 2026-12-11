import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type AnimationEvent as ReactAnimationEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import {
  getConfirms,
  settleConfirm,
  subscribeConfirms,
  type QueuedConfirm
} from './confirm'
import './confirm-dialog.css'

// 把焦点限制在弹窗内；详情区可聚焦，键盘用户也能用方向键滚动它。
const FOCUSABLE = 'button:not([disabled]), [tabindex="0"]'

// 关闭动画的时长与 CSS 保持一致；减少动态效果时由调用方直接结束，不等待事件。
const EXIT_FALLBACK_MS = 200

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function ConfirmDialog({
  request,
  onSettled
}: {
  request: QueuedConfirm
  onSettled: (confirmed: boolean) => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`
  const descriptionId = `${baseId}-description`
  const detailsId = `${baseId}-details`
  // 退场期间保持挂载，动画结束（或兜底计时器到点）才真正结算。
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
  const finalizedRef = useRef(false)
  const resultRef = useRef(false)

  // 打开时先聚焦对话框本身：此时按 Enter 就是确认，Tab 再进入按钮和可滚动的详情。
  useEffect(() => {
    dialogRef.current?.focus()
  }, [])

  const finish = () => {
    if (finalizedRef.current) return
    finalizedRef.current = true
    onSettled(resultRef.current)
  }

  const settle = (confirmed: boolean) => {
    if (finalizedRef.current || closingRef.current) return
    resultRef.current = confirmed
    if (prefersReducedMotion()) {
      finalizedRef.current = true
      onSettled(confirmed)
      return
    }
    closingRef.current = true
    setClosing(true)
  }

  useEffect(() => {
    if (!closing) return
    // 动画事件在个别环境可能被吞掉，兜底保证请求一定结算。
    const timer = window.setTimeout(finish, EXIT_FALLBACK_MS)
    return () => window.clearTimeout(timer)
  }, [closing])

  const onAnimationEnd = (event: ReactAnimationEvent<HTMLDivElement>) => {
    if (!closing || event.target !== event.currentTarget) return
    if (event.animationName !== 'popup-surface-out') return
    finish()
  }

  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const dialog = dialogRef.current
    if (!dialog) return
    const focusables = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (!first || !last) {
      event.preventDefault()
      return
    }
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || active === dialog) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || active === dialog) {
      event.preventDefault()
      first.focus()
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      settle(false)
      return
    }
    if (event.key === 'Enter') {
      // 焦点在按钮上时交给按钮自身的默认行为，避免把「取消」按成确认。
      if (event.target instanceof HTMLButtonElement) return
      if (event.target === dialogRef.current) {
        event.preventDefault()
        event.stopPropagation()
        settle(true)
      }
      return
    }
    if (event.key === 'Tab') trapFocus(event)
  }

  const describedBy =
    [request.description ? descriptionId : '', request.details ? detailsId : '']
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <div
      className={`confirm-backdrop popup-overlay${closing ? ' is-closing' : ''}`}
      onMouseDown={(event) => {
        // 只在遮罩本身按下时取消；面板内拖动选中文字不会误关。
        if (event.target === event.currentTarget) settle(false)
      }}
    >
      <div
        ref={dialogRef}
        className={`confirm-dialog popup-surface${request.danger ? ' is-danger' : ''}${
          closing ? ' is-closing' : ''
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onAnimationEnd={onAnimationEnd}
      >
        <div className="confirm-top">
          <span className="confirm-mark" aria-hidden="true">
            !
          </span>
          <div className="confirm-copy">
            <h2 id={titleId} className="confirm-title">
              {request.title}
            </h2>
            {request.description ? (
              <p id={descriptionId} className="confirm-description">
                {request.description}
              </p>
            ) : null}
            {request.details ? (
              // 细节是独立区域：标题说明“这是什么”，内容仍可聚焦滚动。
              <section id={detailsId} className="confirm-impact" aria-label="操作详情">
                <div className="confirm-impact-label">操作详情</div>
                <pre className="confirm-details" tabIndex={0}>
                  {request.details}
                </pre>
              </section>
            ) : null}
          </div>
        </div>
        <div className="confirm-actions">
          <button type="button" className="btn ghost" onClick={() => settle(false)}>
            {request.cancelLabel ?? '取消'}
          </button>
          <button
            type="button"
            className={`btn${request.danger ? ' danger' : ' primary'}`}
            onClick={() => settle(true)}
          >
            {request.confirmLabel ?? '确认'}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * 主入口挂载一次；只显示队列中的第一个请求，关闭后自动接上下一个。
 */
export function ConfirmHost() {
  const queue = useSyncExternalStore(subscribeConfirms, getConfirms)
  const request = queue[0]
  if (!request) return null

  const settle = (confirmed: boolean) => {
    // 队列清空后把焦点还给触发确认的元素；若它已随操作消失则留在原处。
    const last = getConfirms().length <= 1
    settleConfirm(request.id, confirmed)
    if (!last) return
    const trigger = request.trigger
    window.requestAnimationFrame(() => {
      // 期间若又排入了新的确认请求，焦点交给新弹窗，不能抢回旧触发点。
      if (getConfirms().length > 0) return
      if (trigger && trigger.isConnected && trigger !== document.body) trigger.focus()
    })
  }

  return <ConfirmDialog key={request.id} request={request} onSettled={settle} />
}
