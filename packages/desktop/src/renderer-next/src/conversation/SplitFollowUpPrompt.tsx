import { useEffect, useRef } from 'react'
import type { SplitFollowUpRoute } from '@antumi/protocol'
import './split-preview.css'

export type SplitFollowUpPromptProps = {
  route: SplitFollowUpRoute | null
  loading?: boolean
  busy?: boolean
  error?: string | null
  onConfirm: () => void
  onSendToMain: () => void
  onCancel: () => void
}

/**
 * 追问路由确认弹层：新消息看起来是已有子会话的追问时，让用户决定发送到子会话还是仍发到主会话。
 * 只负责展示与确认，发送由父组件调用 core RPC 完成。
 */
export function SplitFollowUpPrompt({
  route,
  loading = false,
  busy = false,
  error = null,
  onConfirm,
  onSendToMain,
  onCancel
}: SplitFollowUpPromptProps) {
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    dialogRef.current?.focus()
  }, [route])

  useEffect(() => {
    if (busy) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onCancel])

  return (
    <div className="split-preview-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="split-preview split-followup"
        role="dialog"
        aria-modal="true"
        aria-label="追问路由"
        tabIndex={-1}
      >
        {!route ? (
          <div className="split-preview-loading" aria-busy={loading}>
            <span className="step-spinner" aria-hidden="true" />
            <span>正在判断这条消息是否属于已有子会话…</span>
          </div>
        ) : (
          <>
            <header className="split-preview-head">
              <div>
                <h2>发送到已有子会话？</h2>
                <p>
                  这条消息看起来是子会话「{route.title}」的追问
                  {route.confidence === 'low' ? '（匹配把握不高，请确认）' : ''}。
                </p>
              </div>
            </header>
            <div className="split-followup-detail">
              <div>
                <span>目标子会话</span>
                <strong>{route.title}</strong>
              </div>
              {route.reason ? <p>{route.reason}</p> : null}
            </div>
            {error ? (
              <div className="split-preview-message" role="alert">
                {error}
              </div>
            ) : null}
          </>
        )}
        <footer className="split-preview-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <div className="split-preview-actions-main">
            <button type="button" className="btn" disabled={busy} onClick={onSendToMain}>
              仍发到主会话
            </button>
            {route ? (
              <button type="button" className="btn primary" disabled={busy} onClick={onConfirm}>
                {busy ? '正在发送…' : `发送到子会话「${route.title}」`}
              </button>
            ) : null}
          </div>
        </footer>
      </div>
    </div>
  )
}
