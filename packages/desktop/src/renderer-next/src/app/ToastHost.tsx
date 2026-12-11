import { useEffect } from 'react'
import { Icon, type IconName } from '../ui/Icon'
import { useShell, type ToastMessage, type ToastTone } from './store'

// 同时最多三条；其余留在 store 里排队，前一条结束后才挂载下一条。
const MAX_VISIBLE = 3
// 与 CSS 进度线时长保持一致；两者都从挂载时开始计时。
const TOAST_LIFETIME_MS = 2500

const toneIcon: Record<ToastTone, IconName> = {
  info: 'spark',
  success: 'check',
  error: 'stop'
}

function ToastCard({ toast }: { toast: ToastMessage }) {
  const dismiss = useShell((state) => state.dismissToast)

  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(toast.id), TOAST_LIFETIME_MS)
    return () => window.clearTimeout(timer)
  }, [dismiss, toast.id])

  const runAction = () => {
    try {
      toast.action?.run()
    } catch (error) {
      // 动作失败不能把通知卡住；错误留给控制台，调用方仍可自行 notify。
      console.error('通知动作执行失败', error)
    } finally {
      dismiss(toast.id)
    }
  }

  return (
    <div className={`toast-card tone-${toast.tone}`}>
      <span className="toast-icon" aria-hidden="true">
        <Icon name={toneIcon[toast.tone]} size={13} />
      </span>
      <span className="toast-title" title={toast.message}>
        {toast.message}
      </span>
      {toast.action ? (
        <button type="button" className="toast-action" onClick={runAction}>
          {toast.action.label}
        </button>
      ) : null}
      <span className="toast-progress" aria-hidden="true" />
    </div>
  )
}

// 通知层独立于 App 渲染，即使某个页面面板崩溃，操作结果仍然可见。
export function ToastHost() {
  const toasts = useShell((state) => state.toasts)
  const visible = toasts.slice(0, MAX_VISIBLE)

  return (
    <div className="toast-stack" role="region" aria-label="通知" aria-live="polite" aria-relevant="additions">
      {visible.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </div>
  )
}
