import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { getPrompts, settlePrompt, subscribePrompts, type QueuedPrompt } from './prompt'
import './confirm-dialog.css'

function PromptDialog({ request, onSettled }: { request: QueuedPrompt; onSettled: (value: string | null) => void }) {
  const baseId = useId()
  const titleId = `${baseId}-title`
  const descriptionId = `${baseId}-description`
  const inputRef = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(request.initial ?? '')

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [])

  const settle = (next: string | null) => {
    onSettled(next)
  }
  const submit = () => settle(value)

  return (
    <div
      className="confirm-backdrop popup-overlay"
      onMouseDown={(event) => {
        // 只在遮罩本身按下时取消；面板内拖动选择文字不会误关。
        if (event.target === event.currentTarget) settle(null)
      }}
    >
      <div
        className="confirm-dialog popup-surface prompt-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={request.description ? descriptionId : undefined}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            settle(null)
          }
        }}
      >
        <div className="confirm-copy prompt-copy">
          <h2 id={titleId} className="confirm-title">
            {request.title}
          </h2>
          {request.description ? (
            <p id={descriptionId} className="confirm-description">
              {request.description}
            </p>
          ) : null}
          <label className="prompt-field">
            <span>{request.label ?? '名称'}</span>
            <input
              ref={inputRef}
              className="prompt-input"
              value={value}
              placeholder={request.placeholder}
              maxLength={request.maxLength}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  submit()
                }
              }}
            />
          </label>
        </div>
        <div className="confirm-actions">
          <button type="button" className="btn ghost" onClick={() => settle(null)}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={submit}>
            {request.confirmLabel ?? '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** 主入口挂载一次；只显示队列中的第一个输入框，关闭后自动接上下一个。 */
export function PromptHost() {
  const queue = useSyncExternalStore(subscribePrompts, getPrompts)
  const request = queue[0]
  if (!request) return null

  const settle = (value: string | null) => {
    const last = getPrompts().length <= 1
    settlePrompt(request.id, value)
    if (!last) return
    const trigger = request.trigger
    window.requestAnimationFrame(() => {
      if (getPrompts().length > 0) return
      if (trigger && trigger.isConnected && trigger !== document.body) trigger.focus()
    })
  }

  return <PromptDialog key={request.id} request={request} onSettled={settle} />
}
